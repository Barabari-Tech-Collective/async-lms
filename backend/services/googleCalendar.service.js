const axios = require('axios');
const pool = require('../config/pg');
const { GoogleMeetService } = require('./googleMeet.service');
const { createMeetJob } = require('./meetJob.service');

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
let organizerAuth;

function calendarJobKey(classId, revision) {
  return `class:${classId}:calendar:${revision}`;
}

function queueCalendarSync(client, row) {
  return createMeetJob({
    client,
    classId: row.id,
    operation: 'sync_calendar_event',
    idempotencyKey: calendarJobKey(row.id, row.calendar_sync_revision),
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

async function request(method, path, data, params, etag) {
  organizerAuth ??= new GoogleMeetService();
  const token = await organizerAuth.getAccessToken();
  try {
    const response = await axios({
      method,
      url: `${CALENDAR_API}/${path}`,
      data,
      params,
      timeout: organizerAuth.config.requestTimeoutMs,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(etag ? { 'If-Match': etag } : {}),
      },
    });
    return response.data;
  } catch (cause) {
    const status = cause.response?.status;
    const reason = cause.response?.data?.error?.errors?.[0]?.reason;
    const error = new Error(`Google Calendar request failed (${status || 'network error'})`);
    error.status = status;
    error.retryable = !status || status === 412 || status === 429 || status >= 500 ||
      (status === 403 && ['rateLimitExceeded', 'userRateLimitExceeded'].includes(reason));
    throw error;
  }
}

async function saveCalendarEvent(row) {
  const id = row.google_calendar_event_id || row.id.replace(/-/g, '');
  const calendarId = encodeURIComponent(row.google_calendar_id || 'primary');
  const collection = `calendars/${calendarId}/events`;
  const path = `${collection}/${id}`;
  const revision = String(row.calendar_sync_revision);
  const event = {
    summary: row.title,
    description: `Course: ${escapeHtml(row.subject_name)}<br>Join Google Meet: ${escapeHtml(row.meet_uri)}`,
    location: row.meet_uri,
    start: { dateTime: new Date(row.scheduled_start_at).toISOString() },
    end: { dateTime: new Date(row.planned_end_at).toISOString() },
    extendedProperties: { private: { classId: row.id, classRevision: revision } },
  };
  const notify = { sendUpdates: 'all' };

  if (!row.google_calendar_event_id) {
    try {
      return await request('POST', collection, {
        ...event,
        id,
        attendees: [{ email: row.facilitator_email }],
        guestsCanInviteOthers: false,
      }, notify);
    } catch (error) {
      if (error.status !== 409) throw error;
    }
  }

  const current = await request('GET', path);
  const properties = current.extendedProperties?.private;
  if (properties?.classId !== row.id) throw new Error('Calendar event does not belong to this class');
  if (properties.classRevision === revision) return current;
  if (Number(properties.classRevision) > row.calendar_sync_revision) return null;
  // A newer revision may update the event between this GET and PATCH.
  if (!current.etag) throw new Error('Calendar event has no ETag');
  return request('PATCH', path, event, notify, current.etag);
}

async function claimCalendarSync(job) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [row] } = await client.query(
      `SELECT c.*, u.email AS facilitator_email, s.name AS subject_name
         FROM classes c
         JOIN users u ON u.id = c.facilitator_id
         JOIN subjects s ON s.id = c.subject_id
        WHERE c.id = $1 FOR UPDATE OF c`,
      [job.class_id],
    );
    const shouldSync = row && row.calendar_sync_status !== 'synced' && row.meet_uri &&
        !['cancelled', 'failed'].includes(row.status) &&
        job.idempotency_key === calendarJobKey(row.id, row.calendar_sync_revision);
    if (shouldSync) {
      await client.query(
        `UPDATE classes SET calendar_sync_status = 'syncing'
         WHERE id = $1`,
        [row.id],
      );
    }
    await client.query('COMMIT');
    return shouldSync ? row : null;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function syncCalendarEvent(job) {
  const row = await claimCalendarSync(job);
  if (!row) return;

  const event = await saveCalendarEvent(row);
  if (!event) return;

  await pool.query(
    `UPDATE classes SET google_calendar_event_id = $3, google_calendar_id = $4,
       calendar_sync_status = 'synced', calendar_synced_at = NOW()
     WHERE id = $1 AND calendar_sync_revision = $2 AND status NOT IN ('cancelled', 'failed')`,
    [row.id, row.calendar_sync_revision, event.id, event.organizer?.email || row.google_calendar_id || 'primary'],
  );
}

async function markCalendarSyncFailed(job) {
  await pool.query(
    `UPDATE classes SET calendar_sync_status = 'failed'
      WHERE id = $1 AND calendar_sync_status IN ('pending', 'syncing')
        AND $2 = 'class:' || id::text || ':calendar:' || calendar_sync_revision::text`,
    [job.class_id, job.idempotency_key],
  );
}

module.exports = { queueCalendarSync, syncCalendarEvent, markCalendarSyncFailed };
