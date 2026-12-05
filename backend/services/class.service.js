const crypto = require('crypto');
const pool = require('../config/pg');
const { createMeetJob } = require('./meetJob.service');
const { enqueueMeetJob } = require('./meetQueue.service');
const { GoogleMeetService } = require('./googleMeet.service');

let googleMeetService;
function getMeetService() {
  if (!googleMeetService) googleMeetService = new GoogleMeetService();
  return googleMeetService;
}

const ONE_MINUTE_MS = 60 * 1000;
const MAX_CLASS_DURATION_MS = 24 * 60 * ONE_MINUTE_MS;
const START_PAST_GRACE_MS = 2 * ONE_MINUTE_MS;
const FACILITATOR_PRESTART_MINUTES = 5;

function createHttpError(status, message, field, errors) {
  const error = new Error(message);
  error.status = status;
  if (field) error.field = field;
  if (errors) error.errors = errors;
  return error;
}

function normalizeIds(values) {
  return [...new Set((Array.isArray(values) ? values : []).map(String))];
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function parseDate(value, field, label) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) {
    throw createHttpError(400, `${label} must be a valid date and time.`, field);
  }
  return date;
}

function validateTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title) {
    throw createHttpError(400, 'Class title is required.', 'title');
  }
  if (title.length > 200) {
    throw createHttpError(400, 'Class title must be 200 characters or fewer.', 'title');
  }
  return title;
}

function validateSchedule(startValue, endValue, { requireFutureStart = false } = {}) {
  const start = parseDate(startValue, 'scheduledStartAt', 'Start time');
  const end = parseDate(endValue, 'plannedEndAt', 'End time');
  if (requireFutureStart && start.getTime() < Date.now() - START_PAST_GRACE_MS) {
    throw createHttpError(400, 'Start time cannot be in the past.', 'scheduledStartAt');
  }
  if (end <= start) {
    throw createHttpError(400, 'End time must be after the start time.', 'plannedEndAt');
  }
  if (end.getTime() - start.getTime() > MAX_CLASS_DURATION_MS) {
    throw createHttpError(400, 'Class duration cannot exceed 24 hours.', 'plannedEndAt');
  }
  return { start, end };
}

function parseNumericInput(value, fallback) {
  if (value === undefined) return fallback;
  if (value === null || typeof value === 'boolean') return Number.NaN;
  if (typeof value === 'string' && !value.trim()) return Number.NaN;
  return Number(value);
}

function validateThreshold(value, fallback = 70) {
  const threshold = parseNumericInput(value, fallback);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    throw createHttpError(
      400,
      'Attendance threshold must be between 0 and 100.',
      'attendanceThresholdPercent',
    );
  }
  return threshold;
}

function requireUuid(value, field) {
  if (!isUuid(String(value || ''))) {
    const message =
      field === 'subjectId'
        ? 'Please select a valid course.'
        : `${field} must be a valid UUID`;
    throw createHttpError(400, message, field);
  }
}

async function assertUniqueClassTitle(client, subjectId, title, excludeClassId = null) {
  const normalized = title.trim().toLowerCase();
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
    `class-title:${subjectId}:${normalized}`,
  ]);
  const duplicate = await client.query(
    `SELECT id
       FROM classes
      WHERE subject_id = $1
        AND LOWER(TRIM(title)) = $2
        AND status NOT IN ('cancelled', 'failed')
        AND ($3::uuid IS NULL OR id <> $3)
      LIMIT 1`,
    [subjectId, normalized, excludeClassId],
  );
  if (duplicate.rowCount) {
    throw createHttpError(
      409,
      'A class with this title already exists for this course.',
      'title',
    );
  }
}

async function verifySubjectAccess(client, facilitatorId, subjectId, isAdmin) {
  const subject = await client.query(
    `SELECT id, name, name AS title
       FROM subjects
      WHERE id = $1
        AND is_deleted = false`,
    [subjectId],
  );
  if (!subject.rowCount) {
    const error = new Error('Subject was not found');
    error.status = 404;
    throw error;
  }
  if (!isAdmin) {
    const access = await client.query(
      `SELECT 1 FROM facilitator_subjects
        WHERE facilitator_id = $1
          AND subject_id = $2
          AND is_deleted = false`,
      [facilitatorId, subjectId],
    );
    if (!access.rowCount) {
      const error = new Error('You are not assigned to this subject');
      error.status = 403;
      throw error;
    }
  }
  return subject.rows[0];
}

async function getEligibleStudents(client, subjectId, studentIds) {
  const ids = normalizeIds(studentIds);
  if (!ids.length || ids.some((id) => !isUuid(id))) {
    throw createHttpError(
      400,
      'At least one enrolled student is required for this course.',
      'subjectId',
    );
  }
  const result = await client.query(
    `SELECT u.id, u.full_name
     FROM users u
     JOIN user_subjects us ON us.user_id = u.id
    WHERE u.id = ANY($1::uuid[])
      AND us.subject_id = $2
      AND u.deleted_at IS NULL`,
    [ids, subjectId],
  );
  const found = new Set(result.rows.map((row) => row.id));
  const invalid = ids.filter((id) => !found.has(id));
  if (invalid.length) {
    throw createHttpError(
      400,
      'Every selected student must be active and enrolled in the selected course.',
      'subjectId',
    );
  }
  return result.rows;
}

async function createClass({ facilitatorId, isAdmin, input }) {
  const startedAt = Date.now();
  requireUuid(input.subjectId, 'subjectId');
  const title = validateTitle(input.title);
  const { start, end } = validateSchedule(input.scheduledStartAt, input.plannedEndAt, {
    requireFutureStart: true,
  });
  const threshold = validateThreshold(input.attendanceThresholdPercent);
  const gracePeriodMinutes = validateGracePeriod(input.gracePeriodMinutes);
  const autoRecordingEnabled = validateAutoRecording(input.autoRecordingEnabled, true);
  const idempotencyKey = String(input.idempotencyKey || crypto.randomUUID()).trim();
  if (!idempotencyKey || idempotencyKey.length > 200) {
    const error = new Error('idempotencyKey must be a non-empty value of at most 200 characters');
    error.status = 400;
    throw error;
  }

  const client = await pool.connect();
  let transactionFinished = false;
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      `SELECT id, status, title, grace_period_minutes, recording_auto_enabled, recording_status
         FROM classes
        WHERE idempotency_key = $1
        FOR UPDATE`,
      [idempotencyKey],
    );
    if (existing.rowCount) {
      let jobToEnqueue = null;
      if (existing.rows[0].status === 'creating') {
        jobToEnqueue = await createMeetJob({
          client,
          classId: existing.rows[0].id,
          operation: 'create_meet_space',
          idempotencyKey: `class:${existing.rows[0].id}:create-meet-space`,
        });
        if (['running', 'succeeded'].includes(jobToEnqueue.state)) {
          jobToEnqueue = null;
        }
      }
      await client.query('COMMIT');
      transactionFinished = true;
      if (jobToEnqueue) await enqueueMeetJob(jobToEnqueue);
      return { class: existing.rows[0], existing: true };
    }

    const subject = await verifySubjectAccess(client, facilitatorId, input.subjectId, isAdmin);
    await assertUniqueClassTitle(client, input.subjectId, title);
    const students = await getEligibleStudents(client, input.subjectId, input.studentIds);
    const classResult = await client.query(
      `INSERT INTO classes
         (subject_id, facilitator_id, title, scheduled_start_at,
          planned_end_at, attendance_threshold_percent, grace_period_minutes,
          recording_auto_enabled, recording_status, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        input.subjectId,
        facilitatorId,
        title,
        start,
        end,
        threshold,
        gracePeriodMinutes,
        autoRecordingEnabled,
        autoRecordingEnabled ? 'scheduled' : 'not_enabled',
        idempotencyKey,
      ],
    );
    const classRow = classResult.rows[0];
    const studentIds = students.map((student) => student.id);
    await client.query(
      `INSERT INTO class_students
         (class_id, student_id, source_subject_id)
       SELECT $1, student_id, $2
       FROM unnest($3::uuid[]) AS selected(student_id)`,
      [classRow.id, input.subjectId, studentIds],
    );
    await client.query(
      `INSERT INTO attendance (class_id, student_id)
       SELECT $1, student_id
       FROM unnest($2::uuid[]) AS selected(student_id)
       ON CONFLICT (class_id, student_id) DO NOTHING`,
      [classRow.id, studentIds],
    );
    const job = await createMeetJob({
      client,
      classId: classRow.id,
      operation: 'create_meet_space',
      idempotencyKey: `class:${classRow.id}:create-meet-space`,
    });
    await client.query('COMMIT');
    transactionFinished = true;
    console.info(JSON.stringify({
      component: 'class-service',
      operation: 'create_class',
      classId: classRow.id,
      stage: 'total',
      elapsedMilliseconds: Date.now() - startedAt,
      rosterCount: students.length,
    }));
    await enqueueMeetJob(job);
    return { class: classRow, subject, rosterCount: students.length, existing: false };
  } catch (error) {
    if (!transactionFinished) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function updateClass({ facilitatorId, isAdmin, classId, input }) {
  requireUuid(classId, 'classId');
  const startedAt = Date.now();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query(
      `SELECT * FROM classes
        WHERE id = $1
        FOR UPDATE`,
      [classId],
    );
    if (!current.rowCount) {
      const error = new Error('Class was not found');
      error.status = 404;
      throw error;
    }
    const row = current.rows[0];
    if (!isAdmin && row.facilitator_id !== facilitatorId) {
      const error = new Error('You do not own this class');
      error.status = 403;
      throw error;
    }
    if (!['creating', 'scheduled'].includes(row.status)) {
      const error = new Error('Only creating or scheduled classes can be edited');
      error.status = 409;
      throw error;
    }
    if (Date.now() >= new Date(row.scheduled_start_at).getTime()) {
      const error = new Error('Classes cannot be edited once they have started');
      error.status = 409;
      throw error;
    }
    const { start, end } = validateSchedule(
      input.scheduledStartAt || row.scheduled_start_at,
      input.plannedEndAt || row.planned_end_at,
      { requireFutureStart: input.scheduledStartAt !== undefined },
    );
    const nextTitle = input.title === undefined ? null : validateTitle(input.title);
    if (nextTitle !== null) {
      await assertUniqueClassTitle(client, row.subject_id, nextTitle, classId);
    }
    const threshold = validateThreshold(
      input.attendanceThresholdPercent,
      Number(row.attendance_threshold_percent),
    );
    const gracePeriodMinutes = input.gracePeriodMinutes === undefined
      ? Number(row.grace_period_minutes)
      : validateGracePeriod(input.gracePeriodMinutes);
    const autoRecordingEnabled = validateAutoRecording(
      input.autoRecordingEnabled,
      Boolean(row.recording_auto_enabled),
    );
    const selectedIds = input.studentIds === undefined
      ? null
      : normalizeIds(input.studentIds);
    if (selectedIds && (!selectedIds.length || selectedIds.some((id) => !isUuid(id)))) {
      const error = new Error('studentIds must contain valid student UUIDs');
      error.status = 400;
      throw error;
    }
    if (input.subjectId !== undefined && input.subjectId !== row.subject_id) {
      const error = new Error('A class subject cannot be changed');
      error.status = 400;
      throw error;
    }
    if (selectedIds) {
      const students = await getEligibleStudents(client, row.subject_id, selectedIds);
      const existingRoster = await client.query(
        `SELECT student_id FROM class_students
          WHERE class_id = $1 AND roster_status = 'eligible'`,
        [classId],
      );
      const next = new Set(selectedIds);
      for (const existing of existingRoster.rows) {
        if (!next.has(existing.student_id)) {
          await client.query(
            `UPDATE class_students
                SET roster_status = 'removed', removed_at = NOW(), roster_reason = 'removed_by_facilitator'
              WHERE class_id = $1 AND student_id = $2`,
            [classId, existing.student_id],
          );
        }
      }
      const studentIds = students.map((student) => student.id);
      await client.query(
        `INSERT INTO class_students
           (class_id, student_id, source_subject_id, roster_status, removed_at)
         SELECT $1, student_id, $2, 'eligible', NULL
         FROM unnest($3::uuid[]) AS selected(student_id)
         ON CONFLICT (class_id, student_id)
         DO UPDATE SET roster_status = 'eligible', removed_at = NULL, roster_reason = NULL`,
        [classId, row.subject_id, studentIds],
      );
      await client.query(
        `INSERT INTO attendance (class_id, student_id)
         SELECT $1, student_id
         FROM unnest($2::uuid[]) AS selected(student_id)
         ON CONFLICT (class_id, student_id) DO NOTHING`,
        [classId, studentIds],
      );
    }
    if (autoRecordingEnabled !== Boolean(row.recording_auto_enabled) && row.meet_space_name) {
      await getMeetService().setAutoRecording({ name: row.meet_space_name }, autoRecordingEnabled);
    }
    const updated = await client.query(
      `UPDATE classes
          SET title = COALESCE($2, title),
              scheduled_start_at = $3,
              planned_end_at = $4,
              attendance_threshold_percent = $5,
              grace_period_minutes = $6,
              recording_auto_enabled = $7,
              recording_status = CASE
                WHEN $7 THEN CASE WHEN recording_status = 'not_enabled' THEN 'scheduled' ELSE recording_status END
                ELSE 'not_enabled'
              END,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [classId, nextTitle, start, end, threshold, gracePeriodMinutes, autoRecordingEnabled],
    );
    await client.query('COMMIT');
    console.info(JSON.stringify({
      component: 'class-service',
      operation: 'update_class',
      classId,
      stage: 'database_transaction',
      elapsedMilliseconds: Date.now() - startedAt,
    }));
    return updated.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function getJoinState(row, now = new Date()) {
  if (!row.meet_space_name || !row.meet_uri) return 'creating';
  if (['ending', 'sync_pending', 'processing'].includes(row.status)) return row.status;
  if (['ended', 'cancelled', 'failed'].includes(row.status)) return 'ended';
  if (now < new Date(row.scheduled_start_at)) return 'too_early';
  if (row.actual_end_at && now >= new Date(row.actual_end_at)) return 'ended';
  const graceEnd = new Date(row.planned_end_at).getTime() +
    Number(row.grace_period_minutes || 30) * ONE_MINUTE_MS;
  if (now.getTime() >= graceEnd) return 'ended';
  return 'joinable';
}

function getFacilitatorJoinState(row, now = new Date()) {
  if (!row.meet_space_name || !row.meet_uri) return 'creating';
  if (['ending', 'sync_pending', 'processing'].includes(row.status)) return row.status;
  if (['ended', 'cancelled', 'failed'].includes(row.status)) return 'ended';
  const earliestJoin = new Date(row.scheduled_start_at).getTime() -
    FACILITATOR_PRESTART_MINUTES * ONE_MINUTE_MS;
  if (now.getTime() < earliestJoin) return 'too_early';
  if (row.actual_end_at && now >= new Date(row.actual_end_at)) return 'ended';
  return 'joinable';
}

function validateGracePeriod(value, fallback = 30) {
  const minutes = parseNumericInput(value, fallback);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 24 * 60) {
    throw createHttpError(
      400,
      'Grace period must be a whole number between 1 and 1440 minutes.',
      'gracePeriodMinutes',
    );
  }
  return minutes;
}

function validateAutoRecording(value, fallback = true) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    throw createHttpError(
      400,
      'Auto-recording setting must be true or false.',
      'autoRecordingEnabled',
    );
  }
  return value;
}

module.exports = {
  ONE_MINUTE_MS,
  FACILITATOR_PRESTART_MINUTES,
  createClass,
  updateClass,
  validateTitle,
  validateSchedule,
  validateThreshold,
  validateGracePeriod,
  validateAutoRecording,
  getJoinState,
  getFacilitatorJoinState,
  normalizeIds,
  requireUuid,
};
