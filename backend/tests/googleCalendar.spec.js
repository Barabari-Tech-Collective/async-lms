const assert = require('node:assert/strict');
const test = require('node:test');

test('Calendar sync invites the facilitator once and patches the same event on reschedule', async () => {
  const classId = '12345678-abcd-4123-8123-abcdef012345';
  const eventId = classId.replace(/-/g, '');
  const organizerEmail = 'organizer@example.com';
  const calls = [];
  let event;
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
    async query(sql, params) {
      if (sql.includes('FOR UPDATE OF c')) return { rows: [row] };
      if (sql.includes('UPDATE classes')) {
        row.google_calendar_event_id = params[1];
        row.google_calendar_id = params[2];
        row.calendar_sync_status = 'synced';
      }
      return { rows: [] };
    },
    release() {},
  };
  const modules = {
    [require.resolve('../config/pg')]: { connect: async () => client },
    [require.resolve('../services/googleMeet.service')]: {
      GoogleMeetService: class {
        config = { requestTimeoutMs: 1000 };
        async getAccessToken() { return 'test-token'; }
      },
    },
    [require.resolve('axios')]: async (request) => {
      calls.push(request);
      if (request.method === 'POST' && event) {
        throw { response: { status: 409 } };
      }
      if (request.method !== 'GET') {
        event = { ...event, ...request.data, organizer: { email: organizerEmail } };
      }
      return { data: event };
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

    // Simulate a lost database commit following a successful Calendar insert.
    row.google_calendar_event_id = null;
    row.google_calendar_id = null;
    row.calendar_sync_status = 'pending';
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
    assert.equal(calls[4].params.sendUpdates, 'all');
    assert.equal(event.summary, row.title);
    assert.equal(event.start.dateTime, '2026-12-10T06:00:00.000Z');
    assert.equal(event.end.dateTime, '2026-12-10T07:00:00.000Z');
  } finally {
    delete require.cache[calendarPath];
    delete require.cache[jobServicePath];
    for (const [path, cached] of previous) {
      if (cached) require.cache[path] = cached;
      else delete require.cache[path];
    }
  }
});
