const pool = require('../config/pg');

async function createMeetJob({
  classId = null,
  operation,
  idempotencyKey,
  availableAt = new Date(),
  client = pool,
}) {
  const result = await client.query(
    `INSERT INTO meet_jobs
       (class_id, operation, idempotency_key, available_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (idempotency_key)
     DO UPDATE SET
       state = CASE
         WHEN meet_jobs.state IN ('succeeded', 'failed') THEN 'pending'
         ELSE meet_jobs.state
       END,
       available_at = CASE
         WHEN meet_jobs.state IN ('succeeded', 'failed') THEN EXCLUDED.available_at
         ELSE meet_jobs.available_at
       END,
       attempt_count = CASE
         WHEN meet_jobs.state IN ('succeeded', 'failed') THEN 0
         ELSE meet_jobs.attempt_count
       END,
       started_at = CASE
         WHEN meet_jobs.state IN ('succeeded', 'failed') THEN NULL
         ELSE meet_jobs.started_at
       END,
       completed_at = CASE
         WHEN meet_jobs.state IN ('succeeded', 'failed') THEN NULL
         ELSE meet_jobs.completed_at
       END,
       error_summary = CASE
         WHEN meet_jobs.state IN ('succeeded', 'failed') THEN NULL
         ELSE meet_jobs.error_summary
       END,
       updated_at = NOW()
     RETURNING *`,
    [classId, operation, idempotencyKey, availableAt],
  );
  return result.rows[0];
}

async function getDueMeetJobs(limit = 50) {
  const result = await pool.query(
    `SELECT *
       FROM meet_jobs
      WHERE (state IN ('pending', 'retrying') AND available_at <= NOW())
         OR (operation = 'sync_calendar_event' AND state = 'running'
             AND started_at < NOW() - INTERVAL '5 minutes')
      ORDER BY available_at, id
      LIMIT $1`,
    [limit],
  );
  return result.rows;
}

async function getMeetJob(id) {
  const result = await pool.query('SELECT * FROM meet_jobs WHERE id = $1', [id]);
  return result.rows[0] || null;
}

async function claimMeetJob(id) {
  const result = await pool.query(
    `UPDATE meet_jobs
        SET state = 'running',
            attempt_count = attempt_count + 1,
            started_at = NOW(),
            updated_at = NOW()
      WHERE id = $1
        AND ((state IN ('pending', 'retrying') AND available_at <= NOW())
          OR (operation = 'sync_calendar_event' AND state = 'running'
              AND started_at < NOW() - INTERVAL '5 minutes'))
      RETURNING *`,
    [id],
  );
  return result.rows[0] || null;
}

async function getMeetJobAvailability(id) {
  const result = await pool.query(
    'SELECT id, state, available_at FROM meet_jobs WHERE id = $1',
    [id],
  );
  return result.rows[0] || null;
}

async function markMeetJobSucceeded(id) {
  await pool.query(
    `UPDATE meet_jobs
        SET state = 'succeeded',
            completed_at = NOW(),
            updated_at = NOW(),
            error_summary = NULL
      WHERE id = $1`,
    [id],
  );
}

async function markMeetJobRetrying(id, error, delayMs) {
  await pool.query(
    `UPDATE meet_jobs
        SET state = 'retrying',
            available_at = NOW() + ($2 * INTERVAL '1 millisecond'),
            updated_at = NOW(),
            error_summary = $3
      WHERE id = $1`,
    [id, delayMs, formatError(error)],
  );
}

async function markMeetJobFailed(id, error) {
  await pool.query(
    `UPDATE meet_jobs
        SET state = 'failed',
            completed_at = NOW(),
            updated_at = NOW(),
            error_summary = $2
      WHERE id = $1`,
    [id, formatError(error)],
  );
}

function formatError(error) {
  return error?.message || String(error);
}

module.exports = {
  createMeetJob,
  getDueMeetJobs,
  getMeetJob,
  claimMeetJob,
  getMeetJobAvailability,
  markMeetJobSucceeded,
  markMeetJobRetrying,
  markMeetJobFailed,
};
