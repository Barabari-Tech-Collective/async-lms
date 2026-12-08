const pool = require('../config/pg');

const staleRunningJob = "state = 'running' AND updated_at < NOW() - INTERVAL '5 minutes'";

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
       updated_at = CASE WHEN meet_jobs.state = 'running' THEN meet_jobs.updated_at ELSE NOW() END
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
         OR (${staleRunningJob})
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
            started_at = clock_timestamp(),
            updated_at = NOW()
      WHERE id = $1
        AND ((state IN ('pending', 'retrying') AND available_at <= NOW())
          OR (${staleRunningJob}))
      RETURNING *, started_at::text AS claim_token`,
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

async function heartbeatMeetJob(job) {
  const result = await pool.query(
    `UPDATE meet_jobs SET updated_at = NOW()
      WHERE id = $1 AND state = 'running' AND started_at = $2::timestamptz`,
    [job.id, job.claim_token],
  );
  return result.rowCount > 0;
}

async function markMeetJobSucceeded(job) {
  await pool.query(
    `UPDATE meet_jobs
        SET state = 'succeeded',
            completed_at = NOW(),
            updated_at = NOW(),
            error_summary = NULL
      WHERE id = $1 AND state = 'running' AND started_at = $2::timestamptz`,
    [job.id, job.claim_token],
  );
}

async function markMeetJobRetrying(job, error, delayMs) {
  await pool.query(
    `UPDATE meet_jobs
        SET state = 'retrying',
            available_at = NOW() + ($2 * INTERVAL '1 millisecond'),
            updated_at = NOW(),
            error_summary = $3
      WHERE id = $1 AND state = 'running' AND started_at = $4::timestamptz`,
    [job.id, delayMs, formatError(error), job.claim_token],
  );
}

async function markMeetJobFailed(job, error) {
  await pool.query(
    `WITH failed_job AS (
       UPDATE meet_jobs
        SET state = 'failed',
            completed_at = NOW(),
            updated_at = NOW(),
            error_summary = $2
        WHERE id = $1 AND state = 'running' AND started_at = $3::timestamptz
        RETURNING class_id, operation
     )
     UPDATE classes c SET status = 'failed', updated_at = NOW()
       FROM failed_job j WHERE c.id = j.class_id
        AND ((j.operation = 'create_meet_space' AND c.status = 'creating')
          OR (j.operation = 'sync_meet_sessions' AND c.status IN ('sync_pending', 'processing')))`,
    [job.id, formatError(error), job.claim_token],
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
  heartbeatMeetJob,
  getMeetJobAvailability,
  markMeetJobSucceeded,
  markMeetJobRetrying,
  markMeetJobFailed,
};
