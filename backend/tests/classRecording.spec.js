const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Readable, Writable } = require('node:stream');
const jwt = require('jsonwebtoken');
const { createHmac } = require('node:crypto');

const pgModule = require.resolve('../config/pg');
const pg = {};
require.cache[pgModule] = { exports: pg };
require.cache[require.resolve('../config/googleMeet')] = {
  exports: { getGoogleMeetConfig: () => ({}) },
};
const drive = {};
require.cache[require.resolve('../services/googleDrive.service')] = {
  exports: {
    getFile: (...args) => drive.getFile(...args),
    listPermissions: (...args) => drive.listPermissions(...args),
    createReaderPermission: (...args) => drive.createReaderPermission(...args),
    deletePermission: (...args) => drive.deletePermission(...args),
    restrictRecordingDownloads: async () => {},
    verifyRecordingDriveScope: (...args) => drive.verifyRecordingDriveScope(...args),
  },
};
const { list, playback, refetch, stream } = require('../controllers/classRecording.controller');
const { GoogleMeetError, GoogleMeetService } = require('../services/googleMeet.service');
const { recordingFailureCode } = require('../services/recordingDiagnostics');
const { nextRecordingCheckDelay, syncRecordings } = require('../services/meetArtifacts.service');
const { initializeRecordingAccess, reconcileDueRecordingAccess } = require('../services/recordingAccess.service');
process.env.JWT_SECRET = 'local-recording-test-key';

const classId = 'a43584be-c056-4c38-b746-b79af7e1442c';
const recordingId = 'c43584be-c056-4c38-b746-b79af7e1442c';

test('recording retries follow ten-minute slots through three hours after class ends', () => {
  const minute = 60_000;
  const end = new Date('2026-03-01T11:00:00Z');
  const delayAt = (elapsedMinutes) => nextRecordingCheckDelay(end, end.getTime() + elapsedMinutes * minute);

  assert.equal(delayAt(2), 8 * minute);
  for (let slot = 10; slot <= 170; slot += 10) {
    assert.equal(delayAt(slot), 10 * minute);
  }
  assert.equal(delayAt(23), 7 * minute);
  assert.equal(delayAt(179), minute);
  assert.equal(delayAt(180), null);
  assert.equal(delayAt(181), null);
  assert.equal(nextRecordingCheckDelay(null), null);
});

function enableDriveEmbed(t) {
  for (const [key, value] of Object.entries({
    RECORDING_PLAYBACK_DELIVERY: 'drive_embed',
    RECORDING_DRIVE_EMBED_CLASS_IDS: classId,
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

function response() {
  return {
    set() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('only the assigned facilitator can queue a recording refetch', async () => {
  for (const role of ['student', 'admin']) {
    const res = response();
    await refetch({ user: { role }, params: { id: classId } }, res);
    assert.equal(res.statusCode, 403);
  }

  for (const [assigned, recordingStatus, expected] of [
    [false, 'processing', 404],
    [true, 'available', 202],
    [true, 'processing', 202],
    [true, 'not_enabled', 202],
  ]) {
    const statements = [];
    pg.connect = async () => ({
      async query(sql) {
        statements.push(sql);
        if (sql.includes('FROM classes c')) {
          return { rows: assigned ? [{
            id: classId, actual_end_at: new Date(), meet_space_name: 'spaces/class', recording_status: recordingStatus,
          }] : [] };
        }
        return { rowCount: Number(sql.includes('INSERT INTO meet_jobs') && recordingStatus !== 'processing') };
      },
      release() {},
    });
    const res = response();
    await refetch({ user: { role: 'facilitator', id: classId }, params: { id: classId } }, res);
    assert.equal(res.statusCode, expected);
    assert.equal(statements.some((sql) => sql.includes('INSERT INTO meet_jobs')), expected === 202);
    assert.equal(statements.some((sql) => sql.includes('UPDATE classes')), assigned && recordingStatus !== 'processing');
    if (assigned && recordingStatus !== 'processing') {
      const statusUpdate = statements.find((sql) => sql.includes('UPDATE classes'));
      assert.match(statusUpdate, /EXISTS \(SELECT 1 FROM class_recordings WHERE class_id = \$1 AND available\) THEN 'available'/);
    }
  }
});

test('the stream rejects unauthorized playback before contacting Drive', async () => {
  const res = response();
  await stream({ params: { id: classId, recordingId: classId }, query: { token: 'invalid' } }, res);
  assert.equal(res.statusCode, 401);
});

test('Drive playback only issues URLs for eligible students and assigned facilitators with confirmed grants', async (t) => {
  enableDriveEmbed(t);
  const params = { id: classId, recordingId };
  const user = { id: classId, role: '', token_version: 2 };
  let row;
  pg.query = async (sql, bindings) => {
    assert.match(sql, /s\.roster_status = 'eligible'/);
    assert.match(sql, /enrollment\.subject_id = c\.subject_id/);
    assert.match(sql, /c\.target_batch/);
    assert.match(sql, /u\.id = c\.facilitator_id/);
    assert.match(sql, /viewer\.id = \$3 AND viewer\.role = \$4/);
    assert.match(sql, /i\.status = 'verified'/);
    assert.doesNotMatch(sql, /\battendance\b/);
    assert.deepEqual(bindings, [recordingId, classId, user.id, user.role, 2]);
    return { rows: row ? [row] : [] };
  };
  for (const role of ['student', 'facilitator']) {
    user.role = role;
    row = null;
    const res = response();
    await playback({ params, user }, res);
    assert.equal(res.statusCode, 404);
    for (const [email, permissionStatus, state] of [
      [null, null, 'identity_required'],
      ['viewer@example.test', null, 'preparing_access'],
      ['viewer@example.test', 'failed', 'access_failed'],
      ['viewer@example.test', 'granted', 'ready'],
    ]) {
      row = { drive_file_id: 'private-file', google_email: email, permission_status: permissionStatus };
      const result = response();
      await playback({ params, user }, result);
      assert.equal(result.body.data.state, state);
      assert.equal(result.body.data.embedUrl,
        state === 'ready' ? 'https://drive.google.com/file/d/private-file/preview' : undefined);
    }
  }
  const key = createHmac('sha256', process.env.JWT_SECRET).update('class-recording-playback').digest();
  pg.query = () => assert.fail('Enabled classes cannot use previously issued proxy tokens');
  for (const role of ['student', 'facilitator']) {
    const token = jwt.sign({ ...user, role, classId, recordingId }, key, { audience: 'class-recording' });
    const res = response();
    await stream({ params, query: { token } }, res);
    assert.equal(res.statusCode, 404);
  }
});

test('Drive reconciliation grants the roster and new facilitator, revokes the old facilitator, and reuses existing access', async (t) => {
  enableDriveEmbed(t);
  const file = 'private-file';
  const emails = ['absent@example.test', 'facilitator@example.test', 'present@example.test'];
  const creates = [];
  const revokes = [];
  const granted = [];
  pg.query = async (sql, bindings) => {
    if (sql.includes('WITH due AS')) {
      assert.deepEqual(bindings, [true, [classId]]);
      return { rows: [{ id: recordingId, class_id: classId, drive_file_id: file }] };
    }
    if (sql.includes('SELECT DISTINCT')) {
      assert.match(sql, /s\.roster_status = 'eligible'/);
      assert.match(sql, /enrollment\.subject_id = c\.subject_id/);
      assert.match(sql, /facilitator_google_identities/);
      assert.match(sql, /u\.id = c\.facilitator_id/);
      assert.doesNotMatch(sql, /\battendance\b/);
      return { rows: emails.filter((email) => !bindings[2] || email === bindings[2]).map((email) => ({ email })) };
    }
    if (sql.includes('AS waiting')) return { rows: [
      { drive_file_id: file, google_email: 'old-facilitator@example.test', app_managed: true, permission_id: 'old' },
      { drive_file_id: file, google_email: 'external@example.test', app_managed: false, permission_id: 'external' },
    ] };
    if (sql.includes('INSERT INTO') && bindings[5] === 'granted') granted.push(bindings.slice(2));
    return { rows: [] };
  };
  drive.listPermissions = async () => [
    { type: 'user', role: 'owner', id: 'owner', emailAddress: 'present@example.test' },
  ];
  drive.createReaderPermission = async (_meet, fileId, email) => {
    assert.equal(fileId, file);
    creates.push(email);
    return { id: email };
  };
  drive.deletePermission = async (_meet, fileId, id) => {
    assert.equal(fileId, file);
    revokes.push(id);
  };
  await reconcileDueRecordingAccess(() => ({}));
  assert.deepEqual(creates, emails.slice(0, 2));
  assert.deepEqual(revokes, ['old']);
  assert.deepEqual(granted, [
    ...emails.slice(0, 2).map((email) => [email, email, true, 'granted']),
    [emails[2], 'owner', false, 'granted'],
  ]);
});

test('an existing facilitator permission is reused even when the Google email is eligible through both roles', async (t) => {
  enableDriveEmbed(t);
  const email = 'facilitator@example.test';
  const saves = [];
  pg.query = async (sql, params) => {
    if (sql.includes('WITH due AS')) return { rows: [
      { id: recordingId, class_id: classId, drive_file_id: 'private-file' },
    ] };
    if (sql.includes('SELECT DISTINCT')) return { rows: [{ email }, { email }] };
    if (sql.includes('INSERT INTO class_recording_permissions')) saves.push(params.slice(2));
    return { rows: [] };
  };
  drive.listPermissions = async () => [{
    type: 'user', role: 'reader', id: 'existing', emailAddress: 'Facilitator@example.test',
  }];
  const create = t.mock.fn();
  drive.createReaderPermission = create;
  await reconcileDueRecordingAccess(() => ({}));
  assert.equal(create.mock.callCount(), 0);
  assert.deepEqual(saves, [[email, 'existing', false, 'granted']]);
});

test('Drive reconciliation tolerates known organizer and co-host shares while granting student access', async (t) => {
  enableDriveEmbed(t);
  const student = 'student@example.test';
  const saves = [];
  pg.query = async (sql, params) => {
    if (sql.includes('WITH due AS')) return { rows: [
      { id: recordingId, class_id: classId, drive_file_id: 'private-file' },
    ] };
    if (sql.includes('SELECT DISTINCT')) return { rows: [{ email: student }] };
    if (sql.includes('AS organizer_email')) {
      assert.deepEqual(params, [classId]);
      return { rows: [{ organizer_email: 'Organizer@example.test', cohost_email: 'cohost@example.test' }] };
    }
    assert.doesNotMatch(sql, /drive_access_failed = TRUE/);
    if (sql.includes('INSERT INTO class_recording_permissions')) saves.push(params.slice(2));
    return { rows: [] };
  };
  drive.listPermissions = async () => [
    { id: 'organizer', type: 'user', role: 'writer', emailAddress: 'organizer@example.test' },
    { id: 'cohost', type: 'user', role: 'reader', emailAddress: 'Cohost@example.test' },
  ];
  drive.createReaderPermission = async (_meet, fileId, email) => {
    assert.equal(fileId, 'private-file');
    assert.equal(email, student);
    return { id: 'student-reader' };
  };
  await reconcileDueRecordingAccess(() => ({}));
  assert.deepEqual(saves, [[student, 'student-reader', true, 'granted']]);
});

test('a class outside the Drive rollout keeps facilitator proxy playback', async (t) => {
  enableDriveEmbed(t);
  const params = { id: recordingId, recordingId };
  pg.query = async (sql) => {
    assert.doesNotMatch(sql, /facilitator_google_identities/);
    return { rows: [{ id: params.id, drive_file_id: 'private-file' }] };
  };
  const res = response();
  await playback({ params, user: { id: classId, role: 'facilitator' } }, res);
  assert.match(res.body.data.path, /\/stream\?token=/);
});

test('Drive reconciliation logs external shares and still grants eligible students', async (t) => {
  enableDriveEmbed(t);
  let invalidated = false;
  pg.query = async (sql) => {
    if (sql.includes('WITH due AS')) return { rows: [
      { id: recordingId, class_id: classId, drive_file_id: 'private-file' },
    ] };
    if (sql.includes('SELECT DISTINCT')) return { rows: [{ email: 'student@example.test' }] };
    if (sql.includes('AS organizer_email')) return { rows: [{ organizer_email: 'primary' }] };
    if (sql.includes('drive_access_failed = TRUE')) invalidated = true;
    return { rows: [] };
  };
  const create = t.mock.fn(async () => ({ id: 'new-reader' }));
  drive.createReaderPermission = create;
  const warn = t.mock.method(console, 'warn', () => {});
  for (const permission of [
    { id: 'public', type: 'anyone', role: 'reader' },
    { id: 'domain', type: 'domain', role: 'reader' },
    { id: 'unrelated', type: 'user', role: 'reader', emailAddress: 'unrelated@example.test' },
  ]) {
    invalidated = false;
    drive.listPermissions = async () => [permission];
    await reconcileDueRecordingAccess(() => ({}));
    assert.equal(invalidated, false);
  }
  assert.equal(create.mock.callCount(), 3);
  assert.equal(warn.mock.callCount(), 3);
});

test('a batch settles successful files, preserves access on a 429 and marks a permanent error failed', async (t) => {
  enableDriveEmbed(t);
  t.mock.method(console, 'error', () => {});
  const files = ['ok', 'limited', 'denied'];
  const updates = new Map();
  const invalidated = [];
  pg.query = async (sql, params) => {
    if (sql.includes('WITH due AS')) {
      assert.match(sql, /LIMIT 5 FOR UPDATE SKIP LOCKED/);
      return { rows: files.map((file) => ({ id: file, class_id: classId, drive_file_id: file, lease: 'lease' })) };
    }
    if (sql.includes('SELECT DISTINCT')) return { rows: [{ email: 'student@example.test' }] };
    if (sql.includes('drive_access_failed = TRUE')) invalidated.push(params[0]);
    if (sql.includes('SET drive_access_lease_until = NULL')) updates.set(params[0], params[1]);
    return { rows: [] };
  };
  drive.listPermissions = async (_meet, file) => {
    if (file === 'limited') throw new GoogleMeetError('Rate limited', { status: 429, retryable: true });
    if (file === 'denied') throw new GoogleMeetError('Denied', { status: 403 });
    return [{ type: 'user', role: 'reader', emailAddress: 'student@example.test', id: 'reader' }];
  };
  await reconcileDueRecordingAccess(() => ({}));
  assert.deepEqual(invalidated, ['denied']);
  assert.deepEqual(Object.fromEntries(updates), { ok: null, limited: 60, denied: null });
});

test('worker initialization checks organizer scope before scheduling Drive embed reconciliation', async (t) => {
  enableDriveEmbed(t);
  const query = t.mock.fn(async () => ({ rows: [] }));
  pg.query = query;
  drive.verifyRecordingDriveScope = async () => { throw new Error('Missing write scope'); };
  await assert.rejects(initializeRecordingAccess(() => ({})), /Missing write scope/);
  assert.equal(query.mock.callCount(), 0);
  drive.verifyRecordingDriveScope = async () => {};
  await initializeRecordingAccess(() => ({}));
  assert.equal(query.mock.callCount(), 1);
});

test('playback requires class and clip access and rejects expiry or revoked access', async () => {
  const params = { id: classId, recordingId };
  let classAllowed = false;
  let clipAllowed = false;
  pg.query = async (sql, bindings) => {
    if (sql.includes('FROM classes c')) {
      assert.deepEqual(bindings, [classId, classId, 'student', 2]);
      return { rows: classAllowed ? [{ id: classId }] : [] };
    }
    assert.deepEqual(bindings, [classId, recordingId]);
    return { rows: clipAllowed ? [{ drive_file_id: 'private-file' }] : [] };
  };
  const req = { params, user: { id: classId, role: 'student', token_version: 2 } };
  for (const allowed of [false, true]) {
    classAllowed = allowed;
    const res = response();
    await playback(req, res);
    assert.equal(res.statusCode, 404);
  }
  clipAllowed = true;
  const issued = response();
  await playback(req, issued);
  const { path, expiresInSeconds } = issued.body.data;
  assert.equal(expiresInSeconds, 900);
  const token = new URL(path, 'https://example.test').searchParams.get('token');
  const key = createHmac('sha256', process.env.JWT_SECRET).update('class-recording-playback').digest();
  const payload = jwt.verify(token, key, { audience: 'class-recording' });
  assert.equal(payload.exp - payload.iat, expiresInSeconds);
  const expired = jwt.sign({ ...payload, exp: payload.iat - 1 }, key);
  drive.getFile = () => assert.fail('Drive must not be called');
  const expiredRes = response();
  await stream({ params, query: { token: expired } }, expiredRes);
  assert.equal(expiredRes.statusCode, 401);
  const wrongClip = response();
  await stream({ params: { ...params, recordingId: classId }, query: { token } }, wrongClip);
  assert.equal(wrongClip.statusCode, 404);
  classAllowed = false;
  const revoked = response();
  await stream({ params, query: { token } }, revoked);
  assert.equal(revoked.statusCode, 404);
});

test('authorized playback forwards full and partial video responses and handles unsatisfiable ranges', async () => {
  const params = { id: classId, recordingId };
  pg.query = async (sql) => ({
    rows: sql.includes('FROM classes c') ? [{ id: classId }] : [{ drive_file_id: 'private-file' }],
  });
  const issued = response();
  await playback({ params, user: { id: classId, role: 'facilitator', token_version: 1 } }, issued);
  const token = new URL(issued.body.data.path, 'https://example.test').searchParams.get('token');
  for (const [status, range, contentRange] of [
    [200, undefined, undefined],
    [206, 'bytes=0-2', 'bytes 0-2/9'],
    [416, 'bytes=99-', 'bytes */9'],
  ]) {
    const body = [];
    const headers = {};
    const res = new Writable({ write(chunk, _encoding, done) { body.push(chunk); done(); } });
    res.set = (name, value) => { headers[name.toLowerCase()] = value; return res; };
    res.status = (code) => { res.statusCode = code; return res; };
    drive.getFile = async (_service, fileId, options) => {
      assert.equal(fileId, 'private-file');
      assert.equal(options.range, range);
      assert.equal(options.media, true);
      return {
        status, data: Readable.from(['mp4']),
        headers: { 'content-type': 'video/mp4', 'content-range': contentRange },
      };
    };
    await stream({ params, query: { token }, get: () => range }, res);
    assert.equal(res.statusCode, status);
    assert.equal(headers['content-range'], contentRange);
    assert.equal(Buffer.concat(body).toString(), status === 416 ? '' : 'mp4');
  }
});

test('only facilitators see allowlisted diagnostics, and all playable clips are returned', async () => {
  const clips = [{ id: classId }, { id: recordingId }];
  let summary = 'external response with private data';
  let state = 'retrying';
  pg.query = async (sql) => {
    if (sql.includes('FROM classes c')) return { rows: [{
      id: classId, recording_status: 'processing', actual_end_at: new Date(), meet_space_name: 'spaces/class',
    }] };
    if (sql.includes('FROM meet_jobs')) {
      return { rows: [{ state, error_summary: summary }] };
    }
    return { rows: clips };
  };
  const read = async (role) => {
    const res = response();
    await list({ params: { id: classId }, user: { role, id: classId } }, res);
    return res.body.data;
  };
  const student = await read('student');
  assert.deepEqual(student.clips, clips);
  assert.equal(student.status, 'available');
  assert.equal(student.syncInProgress, true);
  assert.equal(student.diagnostic, undefined);
  assert.equal((await read('facilitator')).diagnostic, null);
  state = 'failed';
  const generic = await read('facilitator');
  assert.equal(generic.syncInProgress, false);
  assert.equal(generic.diagnostic.code, 'CHECK_FAILED');
  assert.doesNotMatch(generic.diagnostic.message, /private data/);
  summary = recordingFailureCode({ message: 'Google Drive could not read the recording', status: 404, retryable: true });
  assert.equal((await read('facilitator')).diagnostic.code, 'DRIVE_FILE_UNAVAILABLE');
});

test('recording sync checks both runs of a restarted class and publishes clips as Drive generates them', async () => {
  const conference = 'conferenceRecords/matching';
  const restarted = 'conferenceRecords/restarted';
  const row = {
    meet_uri: 'https://meet.google.com/abc-defg-hij',
    scheduled_start_at: '2026-03-01T10:00:00Z',
    actual_end_at: '2026-03-01T11:00:00Z',
  };
  const clips = new Map();
  let markedAvailable = false;
  pg.query = async (sql, bindings) => {
    if (sql.startsWith('SELECT * FROM classes')) return { rows: [row] };
    if (sql.includes('SET conference_record_name')) {
      assert.deepEqual(bindings, [classId, conference]);
      row.conference_record_name = bindings[1];
      return { rows: [row] };
    }
    if (sql.includes('INSERT INTO class_recordings')) {
      assert.equal(bindings[0], classId);
      assert.equal(bindings[1], bindings[2] === 'first' ? conference : restarted);
      clips.set(bindings[2], bindings[9]);
    }
    if (sql.includes("recording_status = 'available'")) {
      assert.match(sql, /EXISTS \(SELECT 1 FROM class_recordings WHERE class_id = \$1 AND available\)/);
      markedAvailable ||= [...clips.values()].includes(true);
    }
    return { rows: [] };
  };
  const generated = { state: 'FILE_GENERATED', driveDestination: { file: 'first-file' } };
  let firstRun = [];
  let secondRun = [];
  let restartVisible = false;
  const service = {
    listConferenceRecords: async ({ filter }) => {
      assert.equal(filter, 'space.meeting_code = "abc-defg-hij"');
      return [
        { name: 'conferenceRecords/earlier', startTime: '2026-03-01T08:00:00Z', endTime: '2026-03-01T09:00:00Z' },
        { name: conference, startTime: row.scheduled_start_at, endTime: '2026-03-01T10:25:00Z' },
        ...(restartVisible
          ? [{ name: restarted, startTime: '2026-03-01T10:30:00Z', endTime: row.actual_end_at }]
          : []),
      ];
    },
    listRecordings: async (name) => {
      if (name === conference) return firstRun;
      assert.equal(name, restarted);
      return secondRun;
    },
  };
  drive.getFile = async () => ({
    data: { mimeType: 'video/mp4', capabilities: { canDownload: true } },
  });
  const check = () => syncRecordings({ class_id: classId }, service);
  await assert.rejects(check(), { retryable: true, noRecording: true });
  assert.equal(row.conference_record_name, conference);
  restartVisible = true;
  firstRun = [{ name: 'first', ...generated }];
  await assert.rejects(check(), { retryable: true, message: 'Meet is still generating clips' });
  assert.deepEqual([...clips], [['first', true]]);
  assert.equal(markedAvailable, true);
  secondRun = [{ name: 'second', state: 'ENDED' }];
  await assert.rejects(check(), { retryable: true, message: 'Meet is still generating clips' });
  assert.deepEqual([...clips], [['first', true], ['second', false]]);
  assert.equal(markedAvailable, true);
  secondRun = [{ name: 'second', ...generated, driveDestination: { file: 'second-file' } }];
  const readVideo = drive.getFile;
  drive.getFile = async (service, fileId) => fileId === 'second-file'
    ? { data: { trashed: true } }
    : readVideo(service, fileId);
  await assert.rejects(check(), (error) => recordingFailureCode(error) === 'DRIVE_NOT_PLAYABLE');
  assert.equal(clips.get('second'), false);
  drive.getFile = readVideo;
  await check();
  assert.deepEqual([...clips], [['first', true], ['second', true]]);
  assert.equal(markedAvailable, true);

  clips.clear();
  markedAvailable = false;
  drive.getFile = async (service, fileId) => fileId === 'first-file'
    ? { data: { trashed: true } }
    : readVideo(service, fileId);
  await assert.rejects(check(), (error) => recordingFailureCode(error) === 'DRIVE_NOT_PLAYABLE');
  assert.deepEqual([...clips], [['second', true]]);
  assert.equal(markedAvailable, true);
});

test('Meet recording configuration preserves space defaults and paginates clips', async () => {
  const service = new GoogleMeetService({});
  service.request = async (_method, _path, { data }) => ({ data });
  const artifactConfig = { recordingConfig: { autoRecordingGeneration: 'ON' } };
  const space = await service.createRecordingSpace();
  assert.deepEqual(space.config, { accessType: 'OPEN', moderation: 'ON', artifactConfig });
  service.request = async (_method, _path, { params }) => params.pageToken
    ? { data: { recordings: [{ name: 'clip' }] } }
    : { data: { nextPageToken: 'next' } };
  assert.deepEqual(await service.listRecordings('conferenceRecords/example'), [{ name: 'clip' }]);
});

test('Meet repairs missing automatic recording without changing other space settings', async () => {
  const service = new GoogleMeetService({});
  const name = 'spaces/example';
  const config = { artifactConfig: { recordingConfig: { autoRecordingGeneration: 'ON' } } };
  const calls = [];
  service.request = async (method, path, options) => {
    calls.push([method, path, options]);
    return { data: calls.length === 3 ? { name, config } : { name } };
  };

  await service.ensureAutoRecording({ name, config });
  assert.equal(calls.length, 0);
  await service.ensureAutoRecording({ name });
  assert.deepEqual(calls, [
    ['GET', '/spaces/example', undefined],
    ['PATCH', '/spaces/example', {
      data: { name, config },
      params: { updateMask: 'config.artifactConfig.recordingConfig.autoRecordingGeneration' },
    }],
    ['GET', '/spaces/example', undefined],
  ]);
});

test('Meet rejects recording setup when Google still does not confirm ON', async () => {
  const service = new GoogleMeetService({});
  const space = { name: 'spaces/example', config: {
    artifactConfig: { recordingConfig: { autoRecordingGeneration: 'OFF' } },
  } };
  service.request = async () => ({ data: space });
  await assert.rejects(service.ensureAutoRecording(space), {
    name: 'GoogleMeetError', retryable: true,
  });
});

test('Meet supports creating and updating spaces with automatic recording disabled', async () => {
  const service = new GoogleMeetService({});
  const name = 'spaces/example';
  const offConfig = { artifactConfig: { recordingConfig: { autoRecordingGeneration: 'OFF' } } };
  const onConfig = { artifactConfig: { recordingConfig: { autoRecordingGeneration: 'ON' } } };

  service.request = async (_method, _path, { data }) => ({ data });
  const created = await service.createRecordingSpace(false);
  assert.deepEqual(created.config, { accessType: 'OPEN', moderation: 'ON', ...offConfig });

  const calls = [];
  service.request = async (method, path, options) => {
    calls.push([method, path, options]);
    return { data: { name, config: calls.length === 1 ? onConfig : offConfig } };
  };
  await service.setAutoRecording({ name, config: onConfig }, false);
  assert.deepEqual(calls, [
    ['GET', '/spaces/example', undefined],
    ['PATCH', '/spaces/example', {
      data: { name, config: offConfig },
      params: { updateMask: 'config.artifactConfig.recordingConfig.autoRecordingGeneration' },
    }],
  ]);
});

test('recording sync retries when no matching conference record exists yet', async () => {
  pg.query = async (sql) => {
    if (sql.startsWith('SELECT * FROM classes')) {
      return {
        rows: [{
          meet_uri: 'https://meet.google.com/abc-defg-hij',
          scheduled_start_at: '2026-03-01T10:00:00Z',
          actual_end_at: '2026-03-01T11:00:00Z',
        }],
      };
    }
    return { rows: [] };
  };
  const service = {
    listConferenceRecords: async () => [],
    listRecordings: async () => assert.fail('listRecordings must not be called without a conference'),
  };
  await assert.rejects(
    () => syncRecordings({ class_id: classId }, service),
    { retryable: true, noRecording: true },
  );
});
