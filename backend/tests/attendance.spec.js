const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calculateAttendanceMetrics,
  createConferenceNotReadyError,
  nextAttendanceCheckDelay,
} = require('../services/attendance.service');

test('attendance checks every 10 seconds in the first minute and every 30 seconds thereafter', () => {
  const endedAt = new Date('2026-01-01T10:00:00.000Z');
  const end = endedAt.getTime();
  assert.equal(nextAttendanceCheckDelay(endedAt, end), 10_000);
  assert.equal(nextAttendanceCheckDelay(endedAt, end + 32_000), 8_000);
  assert.equal(nextAttendanceCheckDelay(endedAt, end + 59_000), 1_000);
  assert.equal(nextAttendanceCheckDelay(endedAt, end + 60_000), 30_000);
  assert.equal(nextAttendanceCheckDelay(endedAt, end + 570_000), 30_000);
  assert.equal(nextAttendanceCheckDelay(endedAt, end + 600_000), null);
});

function classRow(overrides = {}) {
  return {
    id: 'class-1',
    scheduled_start_at: '2026-01-01T10:00:00.000Z',
    planned_end_at: '2026-01-01T11:00:00.000Z',
    actual_end_at: '2026-01-01T11:45:00.000Z',
    grace_period_minutes: 30,
    attendance_threshold_percent: 70,
    ...overrides,
  };
}

test('calculateAttendanceMetrics merges overlapping sessions', () => {
  const result = calculateAttendanceMetrics(
    classRow(),
    [{ student_id: 'student-1' }],
    [
      {
        matched_student_id: 'student-1',
        joined_at: '2026-01-01T10:00:00.000Z',
        left_at: '2026-01-01T10:40:00.000Z',
      },
      {
        matched_student_id: 'student-1',
        joined_at: '2026-01-01T10:30:00.000Z',
        left_at: '2026-01-01T11:10:00.000Z',
      },
    ],
  );

  assert.deepEqual(result[0], {
    studentId: 'student-1',
    attendedMinutes: 60,
    attendancePercentage: 100,
    attendanceStatus: 'present',
  });
});

test('calculateAttendanceMetrics clips sessions to the scheduled window despite stored grace', () => {
  const result = calculateAttendanceMetrics(
    classRow(),
    [{ student_id: 'student-1' }],
    [{
      matched_student_id: 'student-1',
      joined_at: '2026-01-01T09:45:00.000Z',
      left_at: '2026-01-01T12:00:00.000Z',
    }],
  );

  assert.equal(result[0].attendedMinutes, 60);
  assert.equal(result[0].attendancePercentage, 100);
});

test('calculateAttendanceMetrics applies the configured attendance threshold', () => {
  const result = calculateAttendanceMetrics(
    classRow({ actual_end_at: '2026-01-01T11:00:00.000Z' }),
    [{ student_id: 'student-1' }],
    [{
      matched_student_id: 'student-1',
      joined_at: '2026-01-01T10:00:00.000Z',
      left_at: '2026-01-01T10:42:00.000Z',
    }],
  );

  assert.equal(result[0].attendedMinutes, 42);
  assert.equal(result[0].attendancePercentage, 70);
  assert.equal(result[0].attendanceStatus, 'present');
});

test('attendance gives full credit for the scheduled hour when a class ends beyond grace', () => {
  const [result] = calculateAttendanceMetrics(classRow(), [{ student_id: 'student-1' }], [{
    matched_student_id: 'student-1',
    joined_at: '2026-01-01T10:00:00Z',
    left_at: '2026-01-01T11:00:00Z',
  }]);
  assert.equal(result.attendancePercentage, 100);
  assert.equal(result.attendanceStatus, 'present');
});

test('one minute attended in a class that ends two minutes after its start is 50%', () => {
  const [result] = calculateAttendanceMetrics(
    classRow({ actual_end_at: '2026-01-01T10:02:00.000Z', attendance_threshold_percent: 50 }),
    [{ student_id: 'student-1' }],
    [{
      matched_student_id: 'student-1',
      joined_at: '2026-01-01T10:01:00.000Z',
      left_at: '2026-01-01T10:02:00.000Z',
    }],
  );
  assert.equal(result.attendedMinutes, 1);
  assert.equal(result.attendancePercentage, 50);
  assert.equal(result.attendanceStatus, 'present');
});

test('attendance uses the earlier scheduled or confirmed end for early and late participation', () => {
  const time = (offset) => new Date(Date.parse('2026-01-01T10:00:00Z') + offset * 60_000);
  for (const [actual, joined, left, minutes, percentage] of [
    [30, 0, 40, 30, 100],
    [50, 0, 50, 50, 100],
    [50, 5, 50, 45, 90],
    [50, 10, 50, 40, 80],
    [50, 0, 40, 40, 80],
    [60, 0, 60, 60, 100],
    [70, 0, 60, 60, 100],
    [70, 0, 70, 60, 100],
    [70, 10, 70, 50, 83.33],
    [70, 0, 50, 50, 83.33],
    [90, 0, 90, 60, 100],
  ]) {
    const [result] = calculateAttendanceMetrics(
      classRow({ actual_end_at: time(actual), attendance_threshold_percent: 90 }),
      [{ student_id: 'student-1' }],
      [{ matched_student_id: 'student-1', joined_at: time(joined), left_at: time(left) }],
    );
    assert.equal(result.attendedMinutes, minutes);
    assert.equal(result.attendancePercentage, percentage);
    assert.equal(result.attendanceStatus, percentage >= 90 ? 'present' : 'absent');
  }
});

test('a missing confirmed end uses the schedule and invalid sessions do not increase attendance', () => {
  const [result] = calculateAttendanceMetrics(classRow({ actual_end_at: null }), [{ student_id: 's' }], [
    { matched_student_id: 's', joined_at: 'invalid', left_at: '2026-01-01T11:00:00Z' },
    { matched_student_id: 's', joined_at: '2026-01-01T10:00:00Z', left_at: 'invalid' },
    { matched_student_id: 's', joined_at: '2026-01-01T10:30:00Z', left_at: null },
    { matched_student_id: 's', joined_at: '2026-01-01T10:10:00Z', left_at: '2026-01-01T10:40:00Z' },
  ]);
  assert.equal(result.attendedMinutes, 30);
  assert.equal(result.attendancePercentage, 50);
  assert.throws(() => calculateAttendanceMetrics(classRow({ planned_end_at: null }), [], []),
    /invalid attendance window/);
  assert.throws(() => calculateAttendanceMetrics(classRow({ actual_end_at: 'invalid' }), [], []),
    /invalid attendance window/);
});

test('a class ending at its start has zero attendance even with session data', () => {
  const [result] = calculateAttendanceMetrics(
    classRow({ actual_end_at: '2026-01-01T10:00:00Z' }),
    [{ student_id: 's' }],
    [{ matched_student_id: 's', joined_at: '2026-01-01T09:55:00Z', left_at: '2026-01-01T10:05:00Z' }],
  );
  assert.equal(result.attendancePercentage, 0);
  assert.equal(result.attendedMinutes, 0);
});

test('missing conference data produces a retryable error', () => {
  const error = createConferenceNotReadyError('class-1');

  assert.equal(error.retryable, true);
  assert.equal(error.noConferenceRecord, true);
  assert.match(error.message, /Google Meet data may not be ready/);
});

test('calculateAttendanceMetrics marks all students absent when nobody joined before planned end', () => {
  const result = calculateAttendanceMetrics(
    classRow({
      scheduled_start_at: '2026-01-01T10:00:00.000Z',
      actual_end_at: '2026-01-01T09:55:00.000Z',
    }),
    [{ student_id: 'student-1' }],
    [],
  );

  assert.deepEqual(result[0], {
    studentId: 'student-1',
    attendedMinutes: 0,
    attendancePercentage: 0,
    attendanceStatus: 'absent',
  });
});
