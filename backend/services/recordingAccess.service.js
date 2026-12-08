const pool = require('../config/pg');
const { listPermissions, createReaderPermission, deletePermission } = require('./googleDrive.service');

const BATCH_SIZE = 10;

function driveEmbedClassIds() {
  return (process.env.RECORDING_DRIVE_EMBED_CLASS_IDS || '').split(',')
    .map((id) => id.trim().toLowerCase()).filter(Boolean);
}

function driveEmbedEnabled(classId) {
  const classIds = driveEmbedClassIds();
  return process.env.RECORDING_PLAYBACK_DELIVERY === 'drive_embed' &&
    (!classIds.length || classIds.includes(classId.toLowerCase()));
}

// Use the same current assignments and verified identities for sharing and playback.
const recordingViewers = `
  SELECT u.id, 'student' AS role, u.token_version, lower(i.google_email) AS google_email
    FROM class_students s
    JOIN users u ON u.id = s.student_id AND u.deleted_at IS NULL
    JOIN roles role ON role.id = u.role_id AND role.role_key = 'STUDENT'
    LEFT JOIN student_google_identities i ON i.student_id = u.id
      AND i.status = 'verified' AND i.verified_at IS NOT NULL AND i.meet_user_id IS NOT NULL
   WHERE s.class_id = c.id AND s.roster_status = 'eligible'
  UNION ALL
  SELECT u.id, 'facilitator' AS role, u.token_version, lower(i.google_email) AS google_email
    FROM users u
    JOIN roles role ON role.id = u.role_id AND role.role_key = 'FACILITATOR'
    LEFT JOIN facilitator_google_identities i ON i.facilitator_id = u.id
   WHERE u.id = c.facilitator_id AND u.deleted_at IS NULL
`;

async function getRecordingAccess(recordingId, classId, user) {
  const { rows } = await pool.query(
    `SELECT r.drive_file_id, viewer.google_email,
            CASE WHEN r.drive_access_failed THEN 'failed'
                 WHEN r.drive_access_file_id = r.drive_file_id THEN p.status END AS permission_status
       FROM class_recordings r
       JOIN classes c ON c.id = r.class_id AND c.actual_end_at IS NOT NULL AND c.status <> 'cancelled'
       JOIN LATERAL (${recordingViewers}) viewer ON viewer.id = $3 AND viewer.role = $4
       LEFT JOIN class_recording_permissions p ON p.recording_id = r.id
         AND p.drive_file_id = r.drive_file_id AND p.google_email = viewer.google_email
      WHERE r.id = $1 AND c.id = $2 AND r.available
        AND ($5::int IS NULL OR viewer.token_version = $5)
        AND NOT EXISTS (SELECT 1 FROM class_recordings other
                        WHERE other.drive_file_id = r.drive_file_id AND other.id <> r.id)`,
    [recordingId, classId, user.id, user.role, user.token_version ?? null],
  );
  return rows[0];
}

async function eligibleEmails(recording, email = null) {
  const { rows } = await pool.query(
    `SELECT DISTINCT viewer.google_email AS email
       FROM class_recordings r
       JOIN classes c ON c.id = r.class_id AND c.actual_end_at IS NOT NULL AND c.status <> 'cancelled'
       CROSS JOIN LATERAL (${recordingViewers}) viewer
      WHERE r.id = $1 AND r.available AND r.drive_file_id = $2
        AND viewer.google_email <> '' AND ($3::text IS NULL OR viewer.google_email = $3)
        AND NOT EXISTS (SELECT 1 FROM class_recordings other
                        WHERE other.drive_file_id = r.drive_file_id AND other.id <> r.id)
      ORDER BY email`,
    [recording.id, recording.drive_file_id, email],
  );
  return new Set(rows.map((row) => row.email));
}

function saveGrant(recording, email, permissionId, managed, status) {
  return pool.query(
    `INSERT INTO class_recording_permissions
       (recording_id, drive_file_id, google_email, permission_id, app_managed, status, retry_at)
     VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 = 'failed'
       THEN NOW() + INTERVAL '5 minutes' ELSE NOW() END)
     ON CONFLICT (recording_id, drive_file_id, google_email) DO UPDATE SET
       permission_id = EXCLUDED.permission_id, app_managed = EXCLUDED.app_managed,
       status = EXCLUDED.status, retry_at = EXCLUDED.retry_at`,
    [recording.id, recording.drive_file_id, email, permissionId, managed, status],
  );
}

function logFailure(recording, action, error) {
  console.error('[recording-access]', { recordingId: recording.id, action, code: error.status || error.code || error.name });
}

async function reconcileRecording(recording, meet, enabled) {
  let remaining = BATCH_SIZE;
  const desired = enabled ? await eligibleEmails(recording) : new Set();
  const { rows: grants } = await pool.query(
    'SELECT *, retry_at > NOW() AS waiting FROM class_recording_permissions WHERE recording_id = $1',
    [recording.id],
  );
  const obsolete = grants.filter((grant) =>
    grant.drive_file_id !== recording.drive_file_id || !desired.has(grant.google_email));
  for (const grant of obsolete) {
    if (remaining === 0) return true;
    if (grant.app_managed && grant.waiting) continue;
    if (enabled && grant.drive_file_id === recording.drive_file_id &&
        (await eligibleEmails(recording, grant.google_email)).size) continue;
    remaining -= 1;
    try {
      if (grant.app_managed) await deletePermission(meet, grant.drive_file_id, grant.permission_id);
      await pool.query(
        'DELETE FROM class_recording_permissions WHERE recording_id = $1 AND drive_file_id = $2 AND google_email = $3',
        [recording.id, grant.drive_file_id, grant.google_email],
      );
    } catch (error) {
      logFailure(recording, 'revoke', error);
      await pool.query(
        `UPDATE class_recording_permissions SET retry_at = NOW() + INTERVAL '1 minute'
          WHERE recording_id = $1 AND drive_file_id = $2 AND google_email = $3`,
        [recording.id, grant.drive_file_id, grant.google_email],
      );
    }
  }
  if (!desired.size) return false;

  const permissions = await listPermissions(meet, recording.drive_file_id);
  if (permissions.some(({ type, role, emailAddress }) =>
    type !== 'user' || (role !== 'owner' && !desired.has(emailAddress?.toLowerCase())))) {
    const error = new Error('Recording has unexpected Drive sharing');
    error.code = 'UNEXPECTED_DRIVE_SHARING';
    throw error;
  }
  const byEmail = new Map(permissions.map((permission) => [permission.emailAddress?.toLowerCase(), permission]));
  const known = new Map(grants.filter((grant) => grant.drive_file_id === recording.drive_file_id)
    .map((grant) => [grant.google_email, grant]));

  const staleEmails = [...known.values()].filter((grant) => grant.status === 'granted' &&
    byEmail.get(grant.google_email)?.id !== grant.permission_id).map((grant) => grant.google_email);
  if (staleEmails.length) {
    await pool.query(
      `UPDATE class_recording_permissions SET status = 'failed', retry_at = NOW()
        WHERE recording_id = $1 AND drive_file_id = $2 AND google_email = ANY($3::text[])`,
      [recording.id, recording.drive_file_id, staleEmails],
    );
  }
  await pool.query(
    `UPDATE class_recordings SET drive_access_file_id = $2, drive_access_failed = FALSE
      WHERE id = $1 AND drive_file_id = $2`,
    [recording.id, recording.drive_file_id],
  );
  for (const email of desired) {
    const previous = known.get(email);
    const existing = byEmail.get(email);
    if (existing?.id && previous?.permission_id === existing.id && previous.status === 'granted') continue;
    if (previous?.status === 'failed' && previous.waiting && !existing) continue;
    if (remaining === 0) return true;
    remaining -= 1;
    if (!(await eligibleEmails(recording, email)).size) continue;
    if (existing?.id) {
      if (previous?.permission_id !== existing.id) {
        console.warn('[recording-access] pre-existing Drive access', { recordingId: recording.id });
      }
      await saveGrant(recording, email, existing.id,
        previous?.permission_id === existing.id && previous.app_managed, 'granted');
      continue;
    }
    let permission;
    try {
      permission = await createReaderPermission(meet, recording.drive_file_id, email);
      if (!permission?.id) throw new Error('Drive did not return a permission ID');
    } catch (error) {
      logFailure(recording, 'grant', error);
      await saveGrant(recording, email, null, false, 'failed');
      continue;
    }
    await saveGrant(recording, email, permission.id, true, 'granted');
  }
  return false;
}

async function reconcileDueRecordingAccess(getMeetService) {
  const enabled = process.env.RECORDING_PLAYBACK_DELIVERY === 'drive_embed';
  // A durable lease allows multiple workers and recovers interrupted work. A
  // batch is bounded so Drive requests finish well within the lease.
  const { rows: [recording] } = await pool.query(
    `WITH due AS (
       SELECT r.id FROM class_recordings r
        WHERE r.drive_access_check_at <= NOW()
          AND (($1 AND (cardinality($2::text[]) = 0 OR r.class_id::text = ANY($2::text[]))
            AND r.available AND r.drive_file_id IS NOT NULL)
            OR EXISTS (SELECT 1 FROM class_recording_permissions p WHERE p.recording_id = r.id))
        ORDER BY r.drive_access_check_at, r.id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE class_recordings r SET drive_access_check_at = NOW() + INTERVAL '15 minutes'
       FROM due WHERE r.id = due.id
       RETURNING r.id, r.class_id, r.drive_file_id`,
    [enabled, driveEmbedClassIds()],
  );
  if (!recording) return;
  let delay = 300;
  try {
    if (await reconcileRecording(recording, getMeetService(), driveEmbedEnabled(recording.class_id))) delay = 10;
  } catch (error) {
    logFailure(recording, 'reconcile', error);
    await pool.query(
      'UPDATE class_recordings SET drive_access_file_id = NULL, drive_access_failed = TRUE WHERE id = $1',
      [recording.id],
    );
    delay = 60;
  } finally {
    await pool.query(
      `UPDATE class_recordings SET drive_access_check_at = NOW() + $2 * INTERVAL '1 second'
        WHERE id = $1`,
      [recording.id, delay],
    );
  }
}

module.exports = { driveEmbedEnabled, getRecordingAccess, reconcileDueRecordingAccess };
