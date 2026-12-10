const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Client } = require('pg');
const { getOverview, getTrends } = require('../services/attendanceDashboard.service');
const { snapshotRecordingAudience, queueRecordingAccessChanges } = require('../config/recordingAccessSchema');

const uuid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const admin = { id: uuid(1), role: 'admin' };
const facilitator = { id: uuid(2), role: 'facilitator' };
const collegeA = uuid(11);
const collegeB = uuid(12);
const emptyCollege = uuid(13);
const web = uuid(21);
const dataScience = uuid(22);
const noClasses = uuid(23);
const deletedCourse = uuid(24);
const revokedCourse = uuid(25);
const asSqlValues = (ids) => ids.map((id) => `('${id}')`).join(', ');

test('dashboard filters reject invalid dates, ranges, course IDs and batch IDs', async () => {
  const db = { query: () => assert.fail('Invalid filters should be rejected before any query') };
  for (const query of [
    { date: '31-02-2026' },
    { date: '2026-02-29' },
    { date: '2026-13-01' },
    { date: '0000-01-01' },
    { date: ['2026-11-19', '2026-11-20'] },
    { timeRange: '15d' },
    { subjectId: 'invalid' },
    { collegeId: 'invalid' },
    { batchId: '2026' },
  ]) {
    await assert.rejects(getTrends(db, admin, query), { status: 400 });
  }
});

test('single-day filters bind both date formats to the same half-open IST window', async () => {
  const db = {
    query: async (_sql, params) => {
      assert.deepEqual(params.slice(5).map((bound) => bound.toISOString()), [
        '2028-02-28T18:30:00.000Z',
        '2028-02-29T18:30:00.000Z',
      ]);
      return { rows: [{ courseAllowed: true, data: [] }] };
    },
  };
  for (const date of ['29-02-2028', '2028-02-29']) {
    assert.deepEqual(await getTrends(db, admin, { date }), { mode: 'day', selectedDate: date, data: [] });
  }
});

test('course authorization preserves HTTP 403 for an out-of-scope course', async () => {
  const db = { query: async () => ({ rows: [{ courseAllowed: false, data: [] }] }) };
  await assert.rejects(getTrends(db, facilitator, { subjectId: dataScience }), { status: 403 });
});

const testDatabaseUrl = process.env.ATTENDANCE_TEST_DATABASE_URL;

test('PostgreSQL dashboard results respect assignments, college batches, and midnight IST', {
  skip: !testDatabaseUrl && 'Set ATTENDANCE_TEST_DATABASE_URL to run against a PostgreSQL test database',
}, async (t) => {
  const db = new Client({ connectionString: testDatabaseUrl });
  await db.connect();
  t.after(() => db.end());
  await db.query(`
    SET TIME ZONE 'UTC';
    CREATE TEMP TABLE subjects (id uuid, name text, order_index int, is_deleted bool DEFAULT false);
    CREATE TEMP TABLE facilitator_subjects (facilitator_id uuid, subject_id uuid, is_deleted bool DEFAULT false);
    CREATE TEMP TABLE colleges (id uuid, name text, created_at timestamptz DEFAULT now(), is_deleted bool DEFAULT false, deleted_at timestamptz);
    CREATE TEMP TABLE facilitator_colleges (facilitator_id uuid, college_id uuid, is_deleted bool DEFAULT false);
    CREATE TEMP TABLE roles (id int, role_key text);
    CREATE TEMP TABLE users (id uuid, full_name text, email text, role_id int, created_at timestamptz DEFAULT now(), deleted_at timestamptz);
    CREATE TEMP TABLE student_profiles (user_id uuid, college_id uuid, expected_graduation_year text, year int, created_at timestamptz DEFAULT now());
    CREATE TEMP TABLE user_subjects (user_id uuid, subject_id uuid);
    CREATE TEMP TABLE classes (id uuid, subject_id uuid, title text, scheduled_start_at timestamptz);
    CREATE TEMP TABLE attendance (class_id uuid, student_id uuid, attendance_percentage numeric);
    CREATE TEMP TABLE class_students (class_id uuid, student_id uuid, roster_status text DEFAULT 'eligible');

    INSERT INTO colleges (id, name) VALUES
      ('${collegeA}', 'College A'), ('${collegeB}', 'College B'), ('${emptyCollege}', 'Empty College');
    INSERT INTO facilitator_colleges (facilitator_id, college_id) VALUES
      ('${facilitator.id}', '${collegeA}'), ('${facilitator.id}', '${emptyCollege}');
    INSERT INTO subjects VALUES
      ('${web}', 'Web Development', 1, false),
      ('${dataScience}', 'Data Science', 2, false),
      ('${noClasses}', 'Course without classes', 3, false),
      ('${deletedCourse}', 'Deleted', 4, true),
      ('${revokedCourse}', 'Revoked', 5, false);
    INSERT INTO facilitator_subjects VALUES
      ('${facilitator.id}', '${web}', false),
      ('${facilitator.id}', '${noClasses}', false),
      ('${facilitator.id}', '${deletedCourse}', false),
      ('${facilitator.id}', '${revokedCourse}', true);

    INSERT INTO roles VALUES (1, 'STUDENT');
    INSERT INTO users (id) VALUES ${asSqlValues([uuid(31), uuid(32), uuid(33), uuid(34)])};
    UPDATE users SET role_id = 1, full_name = id::text, email = id::text || '@example.test';
    INSERT INTO student_profiles (user_id, college_id, expected_graduation_year, year) VALUES
      ('${uuid(31)}', '${collegeA}', '2026', 2025),
      ('${uuid(32)}', '${collegeB}', NULL, 2026),
      ('${uuid(33)}', '${collegeA}', NULL, 2026),
      ('${uuid(34)}', '${collegeA}', NULL, 2026);
    UPDATE student_profiles SET created_at = NOW() - INTERVAL '60 days' WHERE user_id = '${uuid(31)}';
    INSERT INTO user_subjects VALUES
      ('${uuid(31)}', '${web}'), ('${uuid(31)}', '${noClasses}'),
      ('${uuid(32)}', '${web}'), ('${uuid(33)}', '${dataScience}');

    CREATE TEMP TABLE test_dates AS SELECT
      ((NOW() AT TIME ZONE 'Asia/Kolkata')::date - 1) AS day,
      (((NOW() AT TIME ZONE 'Asia/Kolkata')::date - 1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS midnight;
    INSERT INTO classes
      SELECT '${uuid(41)}'::uuid, '${web}'::uuid, 'Before midnight', midnight - INTERVAL '15 minutes' FROM test_dates
      UNION ALL SELECT '${uuid(42)}', '${web}', 'After midnight', midnight + INTERVAL '30 minutes' FROM test_dates
      UNION ALL SELECT '${uuid(43)}', '${dataScience}', 'Unassigned course', midnight + INTERVAL '1 hour' FROM test_dates
      UNION ALL SELECT '${uuid(44)}', '${web}', 'Next midnight', midnight + INTERVAL '1 day' FROM test_dates;
    INSERT INTO attendance VALUES
      ('${uuid(41)}', '${uuid(31)}', 80),
      ('${uuid(42)}', '${uuid(31)}', 90),
      ('${uuid(42)}', '${uuid(32)}', 50),
      ('${uuid(43)}', '${uuid(33)}', 100),
      ('${uuid(44)}', '${uuid(31)}', NULL);
    INSERT INTO class_students (class_id, student_id) SELECT class_id, student_id FROM attendance;
  `);

  const { rows: [dates] } = await db.query(`
    SELECT TO_CHAR(day - 1, 'DD-MM-YYYY') AS previous,
           TO_CHAR(day, 'DD-MM-YYYY') AS selected FROM test_dates
  `);
  const overview = await getOverview(db, admin);
  assert.equal(overview.stats.totalStudents, 4);
  assert.equal(overview.stats.totalColleges, 3);
  assert.deepEqual(overview.subjects.map(({ id }) => id), [web, dataScience, noClasses, revokedCourse]);
  assert.equal(overview.stats.totalCohorts, 2);
  assert.equal(overview.stats.cohortsDeltaMonth, 1);
  assert.deepEqual(overview.batches.map(({ id }) => id), [`${collegeA}:2026`, `${collegeB}:2026`]);
  assert.equal(overview.stats.lowestAttendingBatch.averageAttendance, 50);

  const scopedOverview = await getOverview(db, facilitator);
  assert.equal(scopedOverview.stats.totalStudents, 1);
  assert.equal(scopedOverview.stats.studentsDeltaMonth, 1);
  assert.equal(scopedOverview.stats.totalColleges, 1);
  assert.equal(scopedOverview.stats.collegesDeltaMonth, 1);
  assert.deepEqual(scopedOverview.colleges.map(({ id }) => id), [collegeA, emptyCollege]);
  assert.equal(scopedOverview.recentStudents.length, 3);
  assert.deepEqual(scopedOverview.subjects.map(({ id }) => id), [web, noClasses]);
  assert.deepEqual(scopedOverview.topStudents.map(({ id }) => id), [uuid(31)]);
  assert.equal(scopedOverview.stats.highestAttendingBatch.averageAttendance, 85);

  const range = await getTrends(db, facilitator, { timeRange: '7d', subjectId: web });
  assert.deepEqual(range.data.map(({ date }) => date), [dates.previous, dates.selected]);
  assert.deepEqual(range.data.map(({ onlineAttendancePercent }) => onlineAttendancePercent), [80, 90]);
  await db.query('UPDATE attendance SET attendance_percentage = 75 WHERE class_id = $1', [uuid(44)]);
  const day = await getTrends(db, facilitator, { date: dates.selected });
  assert.deepEqual(day.data.map(({ day: title }) => title), ['After midnight']);
  assert.equal(day.data[0].onlineAttendancePercent, 90);
  assert.equal(day.data[0].totalClasses, 1);

  const otherBatch = await getTrends(db, admin, { date: dates.selected, batchId: `${collegeB}:2026` });
  assert.deepEqual(otherBatch.data.map(({ onlineAttendancePercent }) => onlineAttendancePercent), [50]);
  const adminCourse = await getTrends(db, admin, { date: dates.selected, subjectId: dataScience });
  assert.equal(adminCourse.data[0].onlineAttendancePercent, 100);
  await assert.rejects(getTrends(db, facilitator, { subjectId: dataScience }), { status: 403 });
  await assert.rejects(getTrends(db, facilitator, { date: dates.selected, subjectId: revokedCourse }), { status: 403 });

  await db.query(`
    INSERT INTO class_students (class_id, student_id)
    VALUES ('${uuid(41)}', '${uuid(34)}'), ('${uuid(43)}', '${uuid(31)}');
    INSERT INTO attendance VALUES ('${uuid(41)}', '${uuid(34)}', 0), ('${uuid(43)}', '${uuid(31)}', 0);
  `);
  const rankedStudents = (await getOverview(db, admin)).topStudents;
  assert.ok(!rankedStudents.some(({ id }) => id === uuid(34)));
  assert.equal(rankedStudents.find(({ id }) => id === uuid(31)).attendancePercent, 61.3);

  await t.test('class routes enforce staff access and return scoped data and filter errors', async (routeTest) => {
    const express = require('express');
    const users = {
      admin, facilitator, student: { id: uuid(31), role: 'student' },
      otherStudent: { id: uuid(32), role: 'student' },
      newStudent: { id: uuid(34), role: 'student' },
      otherFacilitator: { id: uuid(3), role: 'facilitator' },
    };
    const driveGrants = new Map();
    let onCreateReader;
    const testModules = {
      '../config/pg': db,
      '../services/meetQueue.service': {},
      '../services/googleDrive.service': {
        getFile: async () => {},
        verifyRecordingDriveScope: async () => {},
        listPermissions: async () => [...driveGrants.values()],
        restrictRecordingDownloads: async () => {},
        createReaderPermission: async (_meet, _file, emailAddress) => {
          await onCreateReader?.();
          const grant = { id: 'reader-' + emailAddress, type: 'user', role: 'reader', emailAddress };
          driveGrants.set(grant.id, grant);
          return grant;
        },
        deletePermission: async (_meet, _file, id) => driveGrants.delete(id),
      },
      '../middlewares/verfiyToken': (req, res, next) => {
        req.user = users[req.get('x-test-role')];
        if (!req.user) return res.status(401).json({ message: 'Authentication required' });
        next();
      },
    };
    // Use the production routes and role middleware, with fixture authentication and database.
    for (const [path, exports] of Object.entries(testModules)) {
      const id = require.resolve(path);
      require.cache[id] = { id, loaded: true, exports };
    }
    const app = express();
    app.use('/api/v1/classes', require('../routes/class.routes'));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    routeTest.after(() => new Promise((resolve) => server.close(resolve)));
    const request = (path, role) => fetch(
      `http://127.0.0.1:${server.address().port}/api/v1/classes${path}`,
      { headers: { 'x-test-role': role ?? '' } },
    );

    assert.equal((await request('/dashboard/overview')).status, 401);
    assert.equal((await request('/dashboard/trends', 'student')).status, 403);
    const response = await request('/dashboard/overview', 'facilitator');
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data.subjects.map(({ id }) => id), [web, noClasses]);
    assert.equal((await request(`/dashboard/trends?subjectId=${dataScience}`, 'facilitator')).status, 403);
    assert.equal((await request('/dashboard/trends?date=31-02-2026', 'admin')).status, 400);
    const accessible = await request(`/dashboard/trends?date=${dates.selected}&subjectId=${dataScience}`, 'admin');
    assert.equal(accessible.status, 200);
    assert.equal((await accessible.json()).data[0].onlineAttendancePercent, 50);

    await db.query(`
      ALTER TABLE classes ADD COLUMN facilitator_id uuid, ADD COLUMN status text,
        ADD COLUMN planned_end_at timestamptz, ADD COLUMN grace_period_minutes int DEFAULT 30,
        ADD COLUMN actual_end_at timestamptz, ADD COLUMN target_college_id uuid;
      INSERT INTO classes (id, subject_id, title, scheduled_start_at, planned_end_at, status, facilitator_id)
      VALUES ('${uuid(45)}', '${web}', 'Stale scheduled class', NOW() - INTERVAL '1 day',
              NOW() - INTERVAL '23 hours', 'scheduled', '${facilitator.id}'),
             ('${uuid(46)}', '${web}', 'Active class', NOW() - INTERVAL '5 minutes',
              NOW() + INTERVAL '1 hour', 'active', '${facilitator.id}'),
             ('${uuid(47)}', '${web}', 'Tomorrow', NOW() + INTERVAL '1 day',
              NOW() + INTERVAL '25 hours', 'scheduled', '${facilitator.id}');
    `);
    const upcoming = await request('/?status=upcoming&limit=2', 'facilitator');
    assert.equal(upcoming.status, 200);
    assert.deepEqual((await upcoming.json()).data.map(({ title }) => title), ['Tomorrow', 'Active class']);

    await db.query(`
      ALTER TABLE users ADD COLUMN token_version int DEFAULT 0;
      INSERT INTO users (id) VALUES ('${facilitator.id}'), ('${uuid(3)}');
      ALTER TABLE classes ADD COLUMN meet_space_name text, ADD COLUMN recording_checked_at timestamptz,
        ADD COLUMN recording_status text, ADD COLUMN recording_auto_enabled bool DEFAULT true,
        ADD COLUMN target_batch text, ADD COLUMN target_all_colleges bool NOT NULL DEFAULT false;
      CREATE TEMP TABLE student_google_identities (
        student_id uuid, status text, google_email text, verified_at timestamptz, meet_user_id text
      );
      CREATE TEMP TABLE facilitator_google_identities (facilitator_id uuid, google_email text);
      CREATE TEMP TABLE class_recordings (
        id uuid, class_id uuid, available bool, started_at timestamptz, ended_at timestamptz,
        drive_file_id text, drive_access_file_id text, drive_access_failed bool DEFAULT false,
        drive_access_check_at timestamptz DEFAULT 'infinity', drive_access_lease_until timestamptz
      );
      CREATE TEMP TABLE class_recording_permissions (
        recording_id uuid, drive_file_id text, google_email text, status text,
        permission_id text, app_managed bool, retry_at timestamptz,
        PRIMARY KEY (recording_id, drive_file_id, google_email)
      );
      CREATE TEMP TABLE meet_jobs (idempotency_key text, state text, error_summary text);
      UPDATE classes SET facilitator_id = '${facilitator.id}', status = 'ended',
        actual_end_at = NOW(), meet_space_name = 'spaces/test',
        recording_status = CASE id
          WHEN '${uuid(41)}' THEN 'failed'
          WHEN '${uuid(42)}' THEN 'available'
          WHEN '${uuid(43)}' THEN 'not_found'
          WHEN '${uuid(44)}' THEN 'processing'
          WHEN '${uuid(45)}' THEN 'not_enabled'
        END
        WHERE id IN ('${uuid(41)}', '${uuid(42)}', '${uuid(43)}', '${uuid(44)}', '${uuid(45)}');
      INSERT INTO class_students (class_id, student_id) VALUES ('${uuid(45)}', '${uuid(31)}');
      INSERT INTO class_recordings (id, class_id, available, drive_file_id)
        VALUES ('${uuid(80)}', '${uuid(42)}', true, 'test-file');
      INSERT INTO meet_jobs VALUES ('class:${uuid(41)}:sync-recordings', 'failed', 'GOOGLE_AUTHORIZATION');
    `);
    await db.query(snapshotRecordingAudience.replaceAll('snapshot_recording_colleges()', 'pg_temp.snapshot_recording_colleges()'));
    await db.query(`
      CREATE FUNCTION pg_temp.queue_recording_access_change() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END; $$;
      CREATE TRIGGER queue_recording_access AFTER INSERT OR DELETE ON user_subjects
        FOR EACH ROW EXECUTE FUNCTION pg_temp.queue_recording_access_change();
      CREATE TRIGGER queue_recording_access AFTER INSERT OR UPDATE OR DELETE ON class_students
        FOR EACH ROW EXECUTE FUNCTION pg_temp.queue_recording_access_change();
    `);
    const triggerSql = queueRecordingAccessChanges.replace(
      /\b(queue_recording_access_(?:change|class_students|user_subjects))\(\)/g, 'pg_temp.$1()',
    );
    const rosterTriggers = async () => (await db.query(`
      SELECT tgrelid::regclass::text AS relation, tgname, oid, tgtype
        FROM pg_trigger
       WHERE tgrelid IN ('user_subjects'::regclass, 'class_students'::regclass) AND NOT tgisinternal
       ORDER BY relation, tgname
    `)).rows;
    await db.query(triggerSql);
    const installed = await rosterTriggers();
    assert.deepEqual(installed.map(({ tgtype }) => tgtype), [8, 4, 16, 8, 4]);
    await db.query(triggerSql);
    assert.deepEqual(await rosterTriggers(), installed);
    const asFacilitator = await request('/?recordings=true&limit=1&page=2', 'facilitator');
    assert.equal(asFacilitator.status, 200);
    const facilitatorPage = await asFacilitator.json();
    assert.equal(facilitatorPage.pagination.totalCount, 2);
    assert.deepEqual(facilitatorPage.data.map(({ id }) => id), [uuid(42)]);
    const asStudent = await request('/student?recordings=true', 'student');
    assert.equal(asStudent.status, 200);
    assert.deepEqual((await asStudent.json()).data.map(({ id }) => id), [uuid(44), uuid(42)]);

    const failedDetails = await request(`/${uuid(41)}/recordings`, 'facilitator');
    assert.equal(failedDetails.status, 200);
    assert.equal((await failedDetails.json()).data.diagnostic.code, 'GOOGLE_AUTHORIZATION');
    const studentDetails = await request(`/${uuid(41)}/recordings`, 'student');
    assert.equal(studentDetails.status, 200);
    assert.equal((await studentDetails.json()).data.diagnostic, undefined);
    assert.equal((await request(`/${uuid(41)}/recordings`, 'otherStudent')).status, 404);
    assert.equal((await request(`/${uuid(41)}/recordings`, 'otherFacilitator')).status, 404);

    const pastClass = uuid(42);
    const details = `/${pastClass}/recordings`;
    const clipId = uuid(80);
    const isRecordingDue = async () =>
      (await db.query('SELECT drive_access_check_at <= NOW() AS due FROM class_recordings')).rows[0].due;
    const tempRoster = [uuid(91), uuid(92)];
    for (const change of [
      `INSERT INTO class_students (class_id, student_id) SELECT $1, unnest($2::uuid[])`,
      `UPDATE class_students SET roster_status = 'removed' WHERE class_id = $1 AND student_id = ANY($2::uuid[])`,
      `DELETE FROM class_students WHERE class_id = $1 AND student_id = ANY($2::uuid[])`,
    ]) {
      await db.query("UPDATE class_recordings SET drive_access_check_at = 'infinity'");
      await db.query(change, [pastClass, tempRoster]);
      assert.equal(await isRecordingDue(), true);
    }
    const rollout = process.env.RECORDING_PLAYBACK_DELIVERY;
    process.env.RECORDING_PLAYBACK_DELIVERY = 'drive_embed';
    routeTest.after(() => {
      if (rollout === undefined) delete process.env.RECORDING_PLAYBACK_DELIVERY;
      else process.env.RECORDING_PLAYBACK_DELIVERY = rollout;
    });
    const originalClasses = (await (await request('/student', 'newStudent')).json()).data.map(({ id }) => id);
    await db.query(
      `UPDATE classes SET target_college_id = $1, target_batch = '2026' WHERE id = $2`,
      [collegeA, pastClass],
    );
    assert.equal((await request(details, 'newStudent')).status, 404);
    assert.equal((await request(details, 'otherStudent')).status, 404);
    const { getRecordingAccess, reconcileDueRecordingAccess } = require('../services/recordingAccess.service');
    await reconcileDueRecordingAccess(() => ({}));
    await db.query('INSERT INTO user_subjects VALUES ($1, $2)', [users.newStudent.id, web]);
    assert.equal((await db.query('SELECT drive_access_check_at <= NOW() AS due FROM class_recordings')).rows[0].due, true);
    const pastRecordings = await request('/student?recordings=true', 'newStudent');
    assert.equal(pastRecordings.status, 200);
    assert.deepEqual((await pastRecordings.json()).data.map(({ id }) => id), [uuid(44), pastClass]);
    assert.equal((await request(details, 'newStudent')).status, 200);
    const regularClasses = await request('/student', 'newStudent');
    assert.equal(regularClasses.status, 200);
    assert.deepEqual((await regularClasses.json()).data.map(({ id }) => id), originalClasses);

    assert.equal((await getRecordingAccess(clipId, pastClass, users.newStudent)).google_email, null);
    await db.query(
      `INSERT INTO student_google_identities VALUES ($1, 'verified', 'new@example.test', NOW(), 'meet-user')`,
      [users.newStudent.id],
    );
    assert.equal((await getRecordingAccess(clipId, pastClass, users.newStudent)).permission_status, null);
    await reconcileDueRecordingAccess(() => ({}));
    assert.equal((await getRecordingAccess(clipId, pastClass, users.newStudent)).permission_status, 'granted');
    assert.equal(driveGrants.size, 1);
    assert.equal((await db.query('SELECT drive_access_check_at FROM class_recordings')).rows[0].drive_access_check_at, Infinity);
    assert.equal(await getRecordingAccess(clipId, pastClass, users.otherStudent), undefined);

    await db.query(
      `UPDATE student_profiles SET expected_graduation_year = '2027' WHERE user_id = $1`,
      [users.newStudent.id],
    );
    assert.equal((await request(details, 'newStudent')).status, 404);
    await db.query(
      `UPDATE classes SET target_college_id = NULL, target_all_colleges = true, target_batch = 'all',
          recording_college_ids = ARRAY[$2::uuid] WHERE id = $1`,
      [pastClass, collegeA],
    );
    assert.equal((await request(details, 'newStudent')).status, 200);
    assert.equal((await request(details, 'otherStudent')).status, 404);
    await db.query(
      'UPDATE facilitator_colleges SET is_deleted = true WHERE facilitator_id = $1 AND college_id = $2',
      [facilitator.id, collegeA],
    );
    assert.equal((await request(details, 'newStudent')).status, 200);
    await db.query(
      'UPDATE facilitator_colleges SET is_deleted = false WHERE facilitator_id = $1 AND college_id = $2',
      [facilitator.id, collegeA],
    );
    await reconcileDueRecordingAccess(() => ({}));
    await db.query('DELETE FROM user_subjects WHERE user_id = $1 AND subject_id = $2', [users.newStudent.id, web]);
    assert.equal((await request(details, 'newStudent')).status, 404);
    assert.equal(await getRecordingAccess(clipId, pastClass, users.newStudent), undefined);
    await reconcileDueRecordingAccess(() => ({}));
    assert.equal(driveGrants.size, 0);

    // An enrollment removed during a Drive write must stay queued for another sweep.
    await db.query('INSERT INTO user_subjects VALUES ($1, $2)', [users.newStudent.id, web]);
    onCreateReader = () => db.query('DELETE FROM user_subjects WHERE user_id = $1 AND subject_id = $2',
      [users.newStudent.id, web]);
    await reconcileDueRecordingAccess(() => ({}));
    assert.equal(driveGrants.size, 1);
    assert.equal(await isRecordingDue(), true);
    onCreateReader = undefined;
    await reconcileDueRecordingAccess(() => ({}));
    assert.equal(driveGrants.size, 0);
  });

  await db.query('DELETE FROM facilitator_colleges');
  const emptyOverview = await getOverview(db, facilitator);
  assert.deepEqual(emptyOverview.subjects.map(({ id }) => id), [web, noClasses]);
  assert.deepEqual(emptyOverview.topStudents, []);
  assert.deepEqual(await getTrends(db, facilitator, { date: dates.selected }), {
    mode: 'day', selectedDate: dates.selected, data: [],
  });
});
