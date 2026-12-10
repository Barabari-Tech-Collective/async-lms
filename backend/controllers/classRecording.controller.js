const jwt = require('jsonwebtoken');
const { createHmac } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const pool = require('../config/pg');
const { GoogleMeetService } = require('../services/googleMeet.service');
const { getFile } = require('../services/googleDrive.service');
const { recordingDiagnostic } = require('../services/recordingDiagnostics');
const { driveEmbedEnabled, getRecordingAccess } = require('../services/recordingAccess.service');
const { recordingStudents } = require('../services/recordingEligibility');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PLAYBACK_LIFETIME_SECONDS = 15 * 60;
let meet;

function playbackKey() {
  return createHmac('sha256', process.env.JWT_SECRET).update('class-recording-playback').digest();
}

async function findClass(classId, user, db = pool, lock = false) {
  if (!uuid.test(classId) || !['student', 'facilitator'].includes(user.role)) return null;
  const { rows } = await db.query(
    `SELECT c.id, c.title, c.scheduled_start_at, c.planned_end_at, c.actual_end_at,
            c.meet_space_name, c.recording_auto_enabled, c.recording_status,
            c.recording_checked_at, subject.name AS subject_title
       FROM classes c JOIN users u ON u.id = $2 AND u.deleted_at IS NULL
       JOIN subjects subject ON subject.id = c.subject_id
      WHERE c.id = $1 AND c.status <> 'cancelled'
        AND (($3 = 'facilitator' AND c.facilitator_id = $2)
          OR ($3 = 'student' AND EXISTS (${recordingStudents('$2')})))
        AND ($4::int IS NULL OR u.token_version = $4)
      ${lock ? 'FOR UPDATE OF c' : ''}`,
    [classId, user.id, user.role, user.token_version ?? null],
  );
  return rows[0];
}

function canCheckRecording(item) {
  return Boolean(item.actual_end_at && item.meet_space_name) &&
    ['not_enabled', 'processing', 'available', 'not_found', 'failed'].includes(item.recording_status);
}

async function findClip(classId, recordingId) {
  if (!uuid.test(recordingId)) return null;
  const { rows } = await pool.query(
    'SELECT drive_file_id FROM class_recordings WHERE class_id = $1 AND id = $2 AND available',
    [classId, recordingId],
  );
  return rows[0];
}

function unavailable(res) {
  return res.status(404).json({ message: 'Recording or class unavailable' });
}

function handle(action) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      await action(req, res);
    } catch (error) {
      console.error('[class-recording]', error.code || error.status || error.name);
      if (!res.headersSent && !res.destroyed) {
        res.status(503).json({ message: 'Recording service is temporarily unavailable' });
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  };
}

exports.list = handle(async (req, res) => {
  const item = await findClass(req.params.id, req.user);
  if (!item) return unavailable(res);
  const { rows } = await pool.query(
    `SELECT id, started_at, ended_at FROM class_recordings
      WHERE class_id = $1 AND available ORDER BY started_at, id`, [item.id],
  );
  const facilitator = req.user.role === 'facilitator';
  const status = rows.length ? 'available' : item.recording_status;
  const { rows: [job] } = await pool.query(
    'SELECT state, error_summary FROM meet_jobs WHERE idempotency_key = $1',
    [`class:${item.id}:sync-recordings`],
  );
  let diagnostic = null;
  if (facilitator && (job?.state === 'failed' || ['failed', 'not_found'].includes(status))) {
    diagnostic = recordingDiagnostic(job?.state === 'failed' ? job.error_summary : null, status);
  }
  return res.json({ data: {
    status,
    syncInProgress: ['pending', 'running', 'retrying'].includes(job?.state),
    classTitle: item.title,
    subjectTitle: item.subject_title,
    scheduledStartAt: item.scheduled_start_at,
    plannedEndAt: item.planned_end_at,
    autoRecordingEnabled: item.recording_auto_enabled,
    classEnded: Boolean(item.actual_end_at),
    lastCheckedAt: item.recording_checked_at,
    clips: rows,
    canRefetch: facilitator && canCheckRecording(item),
    ...(facilitator && { diagnostic }),
  } });
});

exports.refetch = handle(async (req, res) => {
  if (req.user.role !== 'facilitator') {
    return res.status(403).json({ message: 'Facilitator access required' });
  }
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const item = await findClass(req.params.id, req.user, db, true);
    if (!item) {
      await db.query('ROLLBACK');
      return unavailable(res);
    }
    if (!canCheckRecording(item)) {
      await db.query('ROLLBACK');
      return res.status(409).json({ message: 'This class is not eligible for recording refetch' });
    }
    const queued = await db.query(
      `INSERT INTO meet_jobs (class_id, operation, idempotency_key)
       VALUES ($1::uuid, 'sync_recordings', 'class:' || $1::uuid::text || ':sync-recordings')
       ON CONFLICT (idempotency_key) DO UPDATE SET state = 'pending', available_at = NOW(),
         attempt_count = CASE WHEN meet_jobs.state IN ('failed', 'succeeded') THEN 0
           ELSE meet_jobs.attempt_count END, completed_at = NULL, error_summary = NULL, updated_at = NOW()
       WHERE meet_jobs.state IN ('failed', 'succeeded', 'retrying', 'pending')`, [item.id],
    );
    if (queued.rowCount) {
      await db.query(
        `UPDATE classes SET recording_status = CASE
           WHEN EXISTS (SELECT 1 FROM class_recordings WHERE class_id = $1 AND available) THEN 'available'
           ELSE 'processing' END WHERE id = $1`,
        [item.id],
      );
    }
    await db.query('COMMIT');
    return res.status(202).json({
      message: queued.rowCount ? 'Recording check queued' : 'Recording check already in progress',
    });
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
});

exports.playback = handle(async (req, res) => {
  const { id, recordingId } = req.params;
  if (driveEmbedEnabled(id)) {
    if (!['student', 'facilitator'].includes(req.user.role)) return unavailable(res);
    if (!uuid.test(id) || !uuid.test(recordingId)) return unavailable(res);
    const access = await getRecordingAccess(recordingId, id, req.user);
    if (!access || !/^[a-zA-Z0-9_-]+$/.test(access.drive_file_id || '')) return unavailable(res);
    const delivery = 'drive_embed';
    if (!access.google_email) return res.json({ data: { delivery, state: 'identity_required' } });
    if (access.permission_status !== 'granted') {
      return res.json({ data: {
        delivery, state: access.permission_status === 'failed' ? 'access_failed' : 'preparing_access',
      } });
    }
    const fileUrl = 'https://drive.google.com/file/d/' + access.drive_file_id;
    return res.json({ data: {
      delivery, state: 'ready', embedUrl: fileUrl + '/preview', openUrl: fileUrl + '/view',
    } });
  }
  const item = await findClass(id, req.user);
  if (!item || !await findClip(id, recordingId)) return unavailable(res);
  const token = jwt.sign({
    id: req.user.id, role: req.user.role, token_version: req.user.token_version,
    classId: id, recordingId,
  }, playbackKey(), { expiresIn: PLAYBACK_LIFETIME_SECONDS, audience: 'class-recording' });
  return res.json({ data: {
    path: `/classes/${id}/recordings/${recordingId}/stream?token=${token}`,
    expiresInSeconds: PLAYBACK_LIFETIME_SECONDS,
  } });
});

exports.stream = handle(async (req, res) => {
  const { id, recordingId } = req.params;
  let user;
  try {
    user = jwt.verify(req.query.token, playbackKey(), { algorithms: ['HS256'], audience: 'class-recording' });
  } catch {
    return res.status(401).json({ message: 'Playback access expired or invalid' });
  }
  if (user.classId !== id || user.recordingId !== recordingId ||
      driveEmbedEnabled(id) || !await findClass(id, user)) {
    return unavailable(res);
  }
  const clip = await findClip(id, recordingId);
  if (!clip) return unavailable(res);
  const range = req.get('Range');
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
    return res.status(400).end();
  }
  const abort = new AbortController();
  const onClose = () => abort.abort();
  res.once('close', onClose);
  try {
    meet ||= new GoogleMeetService();
    const upstream = await getFile(meet, clip.drive_file_id, { media: true, range, signal: abort.signal });
    if (upstream.status === 416) {
      upstream.data.destroy();
      if (upstream.headers['content-range']) res.set('Content-Range', upstream.headers['content-range']);
      return res.status(416).end();
    }
    if (!upstream.headers['content-type']?.startsWith('video/')) {
      upstream.data.destroy();
      return res.status(502).json({ message: 'Drive did not return a video' });
    }
    res.status(upstream.status);
    res.set('X-Content-Type-Options', 'nosniff');
    for (const header of ['content-type', 'content-range', 'content-length', 'accept-ranges']) {
      if (upstream.headers[header]) res.set(header, upstream.headers[header]);
    }
    await pipeline(upstream.data, res);
  } finally {
    res.off('close', onClose);
  }
});
