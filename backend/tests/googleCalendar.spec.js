const assert = require('node:assert/strict');
const test = require('node:test');

test('Calendar sync invites the facilitator once and patches the same event on reschedule', async () => {
  const classId = '12345678-abcd-4123-8123-abcdef012345';
  const eventId = classId.replace(/-/g, '');
  const organizerEmail = 'organizer@example.com';
  const calls = [];
  let event;
  let checkedOut = false;
  let transactionOpen = false;
  let beforePatch;
  let afterWrite;
  const row = {
    id: classId,
    status: 'scheduled',
    calendar_sync_revision: 1,
    calendar_sync_status: 'pending',
    subject_name: 'Web Development',
    title: 'REST APIs',
    meet_uri: 'https://meet.google.com/abc-defg-hij',
    scheduled_start_at: '2026-12-10T10:00:00+05:30',
    planned_end_at: '2026-12-10T11:00:00+05:30',
    facilitator_email: 'facilitator@example.com',
  };
  const client = {
    async query(sql) {
      assert.ok(checkedOut);
      if (sql === 'BEGIN') transactionOpen = true;
      else if (sql === 'COMMIT') transactionOpen = false;
      else if (sql.includes('FOR UPDATE OF c')) return { rows: [{ ...row }] };
      else if (sql.includes("calendar_sync_status = 'syncing'")) row.calendar_sync_status = 'syncing';
      else assert.fail(sql);
      return { rows: [] };
    },
    release() {
      assert.equal(transactionOpen, false);
      checkedOut = false;
    },
  };
  const modules = {
    [require.resolve('../config/pg')]: {
      async connect() {
        assert.equal(checkedOut, false);
        checkedOut = true;
        return client;
      },
      async query(sql, [id, revision, savedEventId, calendarId]) {
        assert.equal(checkedOut, false);
        assert.match(sql, /WHERE id = \$1 AND calendar_sync_revision = \$2/);
        assert.equal(id, classId);
        if (revision !== row.calendar_sync_revision) return;
        row.google_calendar_event_id = savedEventId;
        row.google_calendar_id = calendarId;
        row.calendar_sync_status = 'synced';
      },
    },
    [require.resolve('../services/googleMeet.service')]: {
      GoogleMeetService: class {
        config = { requestTimeoutMs: 1000 };
        async getAccessToken() {
          assert.equal(checkedOut, false);
          return 'test-token';
        }
      },
    },
    [require.resolve('axios')]: async (request) => {
      assert.equal(checkedOut, false);
      calls.push(request);
      if (request.method === 'POST' && event) {
        throw { response: { status: 409 } };
      }
      if (request.method === 'PATCH') {
        await beforePatch?.(request);
        if (request.headers['If-Match'] !== event.etag) throw { response: { status: 412 } };
      }
      if (request.method === 'GET') return { data: event };
      const saved = {
        ...event, ...request.data,
        organizer: { email: organizerEmail },
        etag: '"' + request.data.extendedProperties.private.classRevision + '"',
      };
      event = saved;
      await afterWrite?.();
      return { data: saved };
    },
  };
  const previous = new Map(Object.keys(modules).map((path) => [path, require.cache[path]]));
  for (const [path, exports] of Object.entries(modules)) {
    require.cache[path] = { id: path, filename: path, loaded: true, exports };
  }
  const calendarPath = require.resolve('../services/googleCalendar.service');
  const jobServicePath = require.resolve('../services/meetJob.service');
  try {
    const { syncCalendarEvent } = require(calendarPath);
    const run = (revision) => syncCalendarEvent({
      class_id: classId,
      idempotency_key: `class:${classId}:calendar:${revision}`,
    });

    await run(1);
    assert.equal(row.google_calendar_event_id, eventId);
    assert.equal(row.google_calendar_id, organizerEmail);
    assert.equal(calls[0].params.sendUpdates, 'all');
    assert.deepEqual(calls[0].data.attendees, [{ email: row.facilitator_email }]);
    assert.equal(calls[0].data.location, row.meet_uri);
    assert.equal(calls[0].data.start.dateTime, '2026-12-10T04:30:00.000Z');

    // Retry after a successful Calendar insert whose result wasn't saved locally.
    row.google_calendar_event_id = null;
    row.google_calendar_id = null;
    row.calendar_sync_status = 'syncing';
    await run(1);
    assert.deepEqual(calls.map(({ method }) => method), ['POST', 'POST', 'GET']);
    assert.equal(calls[1].data.id, eventId);

    row.calendar_sync_revision = 2;
    row.calendar_sync_status = 'pending';
    row.title = 'REST APIs, rescheduled';
    row.scheduled_start_at = '2026-12-10T11:30:00+05:30';
    row.planned_end_at = '2026-12-10T12:30:00+05:30';
    await run(1);
    await run(2);
    assert.deepEqual(calls.map(({ method }) => method), ['POST', 'POST', 'GET', 'GET', 'PATCH']);
    assert.match(calls[4].url, new RegExp(`/${eventId}$`));
    assert.equal(calls[4].headers['If-Match'], '"1"');
    assert.equal(calls[4].params.sendUpdates, 'all');
    assert.equal(event.summary, row.title);
    assert.equal(event.start.dateTime, '2026-12-10T06:00:00.000Z');
    assert.equal(event.end.dateTime, '2026-12-10T07:00:00.000Z');

    // A reschedule while Google responds must leave the newer local revision pending.
    Object.assign(row, { calendar_sync_revision: 3, calendar_sync_status: 'pending' });
    afterWrite = () => {
      assert.equal(row.calendar_sync_status, 'syncing');
      Object.assign(row, { calendar_sync_revision: 4, calendar_sync_status: 'pending' });
    };
    await run(3);
    afterWrite = undefined;
    assert.equal(row.calendar_sync_status, 'pending');

    // A newer PATCH between the older job's GET and PATCH must win on Calendar.
    beforePatch = async () => {
      beforePatch = undefined;
      Object.assign(row, { calendar_sync_revision: 5, calendar_sync_status: 'pending' });
      await run(5);
    };
    await assert.rejects(run(4), { status: 412, retryable: true });
    assert.equal(event.extendedProperties.private.classRevision, '5');
    assert.equal(row.calendar_sync_status, 'synced');
  } finally {
    delete require.cache[calendarPath];
    delete require.cache[jobServicePath];
    for (const [path, cached] of previous) {
      if (cached) require.cache[path] = cached;
      else delete require.cache[path];
    }
  }
});
