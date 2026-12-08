const assert = require('node:assert/strict');
const { mock, test } = require('node:test');

const pool = {};
require.cache[require.resolve('../config/pg')] = { exports: pool };
require.cache[require.resolve('../config/googleMeet')] = { loaded: true, exports: {} };
require.cache[require.resolve('../services/meetQueue.service')] = { loaded: true, exports: {} };
require.cache[require.resolve('../services/meetJob.service')] = {
  loaded: true, exports: { getDueMeetJobs: async () => [] },
};
require.cache[require.resolve('bullmq')] = {
  loaded: true, exports: { Worker: class { on() {} } },
};

const interval = mock.method(global, 'setInterval', () => {});
const { endMeetSpace, syncMeetSessions } = require('../meet-worker');
interval.mock.restore();
const { GoogleMeetError } = require('../services/googleMeet.service');
const controller = require('../controllers/class.controller');

test('parallel classes sync their own Meet records and resume after a partial sync', async (t) => {
  const schedule = {
    status: 'sync_pending',
    scheduled_start_at: '2026-12-08T10:00:00Z',
    planned_end_at: '2026-12-08T11:00:00Z',
    actual_end_at: '2026-12-08T11:45:00Z',
    grace_period_minutes: 30,
    attendance_threshold_percent: 70,
  };
  const rows = {
    a: { ...schedule, meet_space_name: 'spaces/a', meet_uri: 'https://meet.google.com/aaa-bbbb-ccc',
      conference_record_name: 'conferenceRecords/rejoin' },
    b: { ...schedule, meet_space_name: 'spaces/b', meet_uri: 'https://meet.google.com/ddd-eeee-fff' },
  };
  const main = { name: 'conferenceRecords/main', startTime: '2026-12-08T09:55:00Z', endTime: '2026-12-08T10:45:00Z' };
  const rejoin = { name: 'conferenceRecords/rejoin', startTime: '2026-12-08T10:40:00Z', endTime: schedule.planned_end_at };
  const parallel = { name: 'conferenceRecords/parallel', startTime: schedule.scheduled_start_at, endTime: '2026-12-08T10:15:00Z' };
  const earlier = { name: 'conferenceRecords/earlier', startTime: '2026-12-08T09:00:00Z', endTime: schedule.scheduled_start_at };
  const stored = { a: new Map(), b: new Map() };
  const attendance = {};
  const conferenceFilters = [];
  let failRejoinOnce = true;
  const service = {
    async listConferenceRecords({ filter }) {
      conferenceFilters.push(filter);
      if (filter === 'space.meeting_code = "aaa-bbbb-ccc"') return [main, rejoin, earlier];
      assert.equal(filter, 'space.meeting_code = "ddd-eeee-fff"');
      return [parallel];
    },
    async listParticipants(name) {
      assert.notEqual(name, earlier.name);
      if (name === rejoin.name && failRejoinOnce) {
        failRejoinOnce = false;
        throw new GoogleMeetError('Temporary Google error', { retryable: true });
      }
      return [{ name, signedinUser: { user: 'users/123' } }];
    },
    async listParticipantSessions(name) {
      const record = [main, rejoin, parallel].find((item) => item.name === name);
      return [{ name: `${name}/session`, startTime: record.startTime, endTime: record.endTime }];
    },
  };

  pool.query = async (sql, [id, second, , sessionName, , student, , joinedAt, leftAt]) => {
    if (sql.includes('SELECT id, meet_space_name')) return { rowCount: 1, rows: [{ ...rows[id] }] };
    if (sql.includes("SET status = 'processing'")) {
      if (!sql.includes(`'${rows[id].status}'`)) return { rowCount: 0 };
      rows[id].status = 'processing';
      return { rowCount: 1 };
    }
    if (sql.includes('COALESCE(conference_record_name')) rows[id].conference_record_name ??= second;
    else if (sql.includes('JOIN student_google_identities')) return { rows: [{ student_id: 'student' }] };
    else if (sql.includes('INSERT INTO meet_sessions')) {
      assert.match(sql, /ON CONFLICT \(class_id, participant_session_name\)/);
      stored[id].set(sessionName, { matched_student_id: student, joined_at: joinedAt, left_at: leftAt });
    } else if (sql.includes("SET status = 'ended'")) rows[id].status = 'ended';
    else assert.fail(`Unexpected worker query: ${sql}`);
  };
  pool.connect = async () => ({
    async query(sql, [id, , minutes, percentage, status] = []) {
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return;
      if (sql.includes('FOR UPDATE')) return { rowCount: 1, rows: [rows[id]] };
      if (sql.includes('FROM class_students')) return { rows: [{ student_id: 'student' }] };
      if (sql.includes('FROM meet_sessions')) return { rows: [...stored[id].values()] };
      if (sql.includes('INSERT INTO attendance')) attendance[id] = [minutes[0], percentage[0], status[0]];
      else assert.fail(`Unexpected attendance query: ${sql}`);
    },
    release() {},
  });
  t.mock.method(console, 'info', () => {});

  await Promise.all([
    assert.rejects(syncMeetSessions({ class_id: 'a' }, service), { retryable: true }),
    syncMeetSessions({ class_id: 'b' }, service),
  ]);
  assert.equal(rows.a.status, 'processing');
  assert.equal(stored.a.size, 1);
  await syncMeetSessions({ class_id: 'a' }, service);
  assert.equal(stored.a.size, 2);
  assert.equal(rows.a.status, 'ended');
  assert.equal(rows.b.status, 'ended');
  assert.deepEqual(attendance, { a: [60, 100, 'present'], b: [15, 25, 'absent'] });
  assert.equal(conferenceFilters.length, 3);
});

test('End rejects a future class before queuing a job or contacting Google Meet', async (t) => {
  const id = 'a43584be-c056-4c38-b746-b79af7e1442c';
  const row = { status: 'scheduled', scheduled_start_at: new Date(Date.now() + 60_000) };
  const queries = [];
  pool.connect = async () => ({
    async query(sql) {
      queries.push(sql);
      if (sql.includes('FOR UPDATE')) return { rowCount: 1, rows: [row] };
    },
    release() {},
  });
  const res = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  t.mock.method(console, 'error', () => {});
  await controller.end({ params: { id }, user: { role: 'admin' } }, res);
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /before its scheduled start/);
  assert.deepEqual(queries, ['BEGIN', 'SELECT * FROM classes WHERE id = $1 FOR UPDATE', 'ROLLBACK']);

  pool.query = async () => ({ rowCount: 1, rows: [{ ...row, meet_space_name: 'spaces/future', before_start: true }] });
  await assert.rejects(endMeetSpace({ class_id: id }, {
    endActiveConference: () => assert.fail('Google Meet must remain open'),
  }), /before its scheduled start/);
});
