const test = require('node:test');
const assert = require('node:assert/strict');

function loadClassServiceWithPoolMock(mockPool) {
  const pgPath = require.resolve('../config/pg');
  const queuePath = require.resolve('../services/meetQueue.service');
  const servicePath = require.resolve('../services/class.service');

  const prevPg = require.cache[pgPath];
  const prevQueue = require.cache[queuePath];
  const prevService = require.cache[servicePath];

  require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: mockPool };
  require.cache[queuePath] = {
    id: queuePath,
    filename: queuePath,
    loaded: true,
    exports: { enqueueMeetJob: async () => null },
  };
  delete require.cache[servicePath];

  const loaded = require('../services/class.service');

  return {
    service: loaded,
    restore() {
      if (prevPg) require.cache[pgPath] = prevPg;
      else delete require.cache[pgPath];
      if (prevQueue) require.cache[queuePath] = prevQueue;
      else delete require.cache[queuePath];
      if (prevService) require.cache[servicePath] = prevService;
      else delete require.cache[servicePath];
    },
  };
}

const VALID_SUBJECT = '11111111-1111-4111-8111-111111111111';
const VALID_STUDENT = '22222222-2222-4222-8222-222222222222';
const VALID_FACILITATOR = '33333333-3333-4333-8333-333333333333';

test('class validators reject empty title, invalid schedule, past start, and blank numeric fields', () => {
  const { service, restore } = loadClassServiceWithPoolMock({});
  try {
    assert.throws(
      () => service.validateTitle('   '),
      (err) => err.status === 400 && err.field === 'title',
    );
    assert.throws(
      () => service.validateTitle('a'.repeat(201)),
      (err) => err.status === 400 && err.field === 'title',
    );

    const futureStart = new Date(Date.now() + 30 * 60_000).toISOString();
    const earlierEnd = new Date(Date.now() + 15 * 60_000).toISOString();
    assert.throws(
      () => service.validateSchedule(futureStart, earlierEnd, { requireFutureStart: true }),
      (err) => err.status === 400 && err.field === 'plannedEndAt',
    );

    const pastStart = new Date(Date.now() - 10 * 60_000).toISOString();
    assert.throws(
      () => service.validateSchedule(pastStart, futureStart, { requireFutureStart: true }),
      (err) => err.status === 400 && err.field === 'scheduledStartAt',
    );

    const over24hEnd = new Date(Date.now() + 26 * 60 * 60_000).toISOString();
    assert.throws(
      () => service.validateSchedule(futureStart, over24hEnd, { requireFutureStart: true }),
      (err) => err.status === 400 && err.field === 'plannedEndAt',
    );

    assert.throws(
      () => service.validateThreshold(''),
      (err) => err.status === 400 && err.field === 'attendanceThresholdPercent',
    );
    assert.throws(
      () => service.validateThreshold(101),
      (err) => err.status === 400 && err.field === 'attendanceThresholdPercent',
    );
    assert.equal(service.validateAutoRecording(undefined, true), true);
    assert.equal(service.validateAutoRecording(false, true), false);
    assert.throws(
      () => service.validateAutoRecording('yes'),
      (err) => err.status === 400 && err.field === 'autoRecordingEnabled',
    );
    assert.throws(
      () => service.validateGracePeriod(''),
      (err) => err.status === 400 && err.field === 'gracePeriodMinutes',
    );
    assert.throws(
      () => service.validateGracePeriod(0),
      (err) => err.status === 400 && err.field === 'gracePeriodMinutes',
    );
  } finally {
    restore();
  }
});

test('createClass rejects duplicate active class title in the same course with HTTP 409', async () => {
  let rolledBack = false;
  let released = false;
  const mockClient = {
    async query(sql) {
      if (sql.includes('WHERE idempotency_key')) return { rowCount: 0, rows: [] };
      if (sql.includes('FROM subjects')) {
        return { rowCount: 1, rows: [{ id: VALID_SUBJECT, name: 'Web Dev', title: 'Web Dev' }] };
      }
      if (sql.includes('FROM facilitator_subjects')) return { rowCount: 1, rows: [{}] };
      if (sql.includes('LOWER(TRIM(title))')) {
        return { rowCount: 1, rows: [{ id: '44444444-4444-4444-8444-444444444444' }] };
      }
      if (sql === 'ROLLBACK') rolledBack = true;
      return { rowCount: 0, rows: [] };
    },
    release() {
      released = true;
    },
  };

  const { service, restore } = loadClassServiceWithPoolMock({
    connect: async () => mockClient,
  });

  try {
    const start = new Date(Date.now() + 10 * 60_000).toISOString();
    const end = new Date(Date.now() + 70 * 60_000).toISOString();
    await assert.rejects(
      () =>
        service.createClass({
          facilitatorId: VALID_FACILITATOR,
          isAdmin: false,
          input: {
            subjectId: VALID_SUBJECT,
            title: '  Class-1  ',
            studentIds: [VALID_STUDENT],
            scheduledStartAt: start,
            plannedEndAt: end,
            attendanceThresholdPercent: 70,
            gracePeriodMinutes: 30,
          },
        }),
      (err) =>
        err.status === 409 &&
        err.field === 'title' &&
        err.message === 'A class with this title already exists for this course.',
    );
    assert.equal(rolledBack, true);
    assert.equal(released, true);
  } finally {
    restore();
  }
});

test('updateClass rejects edits once scheduled_start_at has passed with HTTP 409', async () => {
  let rolledBack = false;
  let released = false;
  const startedClassId = '55555555-5555-4555-8555-555555555555';
  const mockClient = {
    async query(sql) {
      if (sql.includes('SELECT * FROM classes')) {
        return {
          rowCount: 1,
          rows: [{
            id: startedClassId,
            subject_id: VALID_SUBJECT,
            facilitator_id: VALID_FACILITATOR,
            status: 'scheduled',
            scheduled_start_at: new Date(Date.now() - 5 * 60_000).toISOString(),
            planned_end_at: new Date(Date.now() + 55 * 60_000).toISOString(),
            attendance_threshold_percent: 70,
            grace_period_minutes: 30,
            recording_auto_enabled: true,
          }],
        };
      }
      if (sql === 'ROLLBACK') rolledBack = true;
      return { rowCount: 0, rows: [] };
    },
    release() {
      released = true;
    },
  };

  const { service, restore } = loadClassServiceWithPoolMock({
    connect: async () => mockClient,
  });

  try {
    await assert.rejects(
      () =>
        service.updateClass({
          facilitatorId: VALID_FACILITATOR,
          isAdmin: false,
          classId: startedClassId,
          input: { title: 'Updated Mid-Class Title' },
        }),
      (err) =>
        err.status === 409 &&
        err.message === 'Classes cannot be edited once they have started',
    );
    assert.equal(rolledBack, true);
    assert.equal(released, true);
  } finally {
    restore();
  }
});
