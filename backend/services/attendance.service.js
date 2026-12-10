const ATTENDANCE_INITIAL_CHECK_INTERVAL_MS = 10_000;
const ATTENDANCE_FAST_CHECK_WINDOW_MS = 60_000;
const ATTENDANCE_CHECK_INTERVAL_MS = 30_000;
const ATTENDANCE_CHECK_WINDOW_MS = 10 * 60_000;

function nextAttendanceCheckDelay(actualEndAt, now = Date.now()) {
  if (!actualEndAt) return null;
  const elapsed = now - new Date(actualEndAt).getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= ATTENDANCE_CHECK_WINDOW_MS) return null;
  const interval = elapsed < ATTENDANCE_FAST_CHECK_WINDOW_MS
    ? ATTENDANCE_INITIAL_CHECK_INTERVAL_MS
    : ATTENDANCE_CHECK_INTERVAL_MS;
  const nextSlot = (Math.floor(elapsed / interval) + 1) * interval;
  return nextSlot - elapsed;
}

function calculateAttendanceMetrics(classRow, rosterRows, sessionRows) {
  const windowStart = new Date(classRow.scheduled_start_at ?? NaN).getTime();
  const plannedEnd = new Date(classRow.planned_end_at ?? NaN).getTime();
  const actualEnd = classRow.actual_end_at == null
    ? null
    : new Date(classRow.actual_end_at).getTime();
  if (!Number.isFinite(windowStart) || !Number.isFinite(plannedEnd) ||
      plannedEnd <= windowStart || (actualEnd !== null && !Number.isFinite(actualEnd))) {
    throw new Error(`Class ${classRow.id || 'unknown'} has an invalid attendance window`);
  }
  const windowEnd = Math.min(plannedEnd, actualEnd ?? plannedEnd);
  const durationMs = windowEnd - windowStart;

  const grouped = new Map();
  for (const session of sessionRows) {
    const start = Math.max(new Date(session.joined_at ?? NaN).getTime(), windowStart);
    const end = Math.min(
      session.left_at == null ? (actualEnd ?? NaN) : new Date(session.left_at).getTime(),
      windowEnd,
    );
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const intervals = grouped.get(session.matched_student_id) || [];
    intervals.push([start, end]);
    grouped.set(session.matched_student_id, intervals);
  }

  return rosterRows.map((student) => {
    const intervals = (grouped.get(student.student_id) || []).sort((a, b) => a[0] - b[0]);
    let totalMs = 0;
    let current = null;
    for (const interval of intervals) {
      if (!current) {
        current = interval.slice();
      } else if (interval[0] <= current[1]) {
        current[1] = Math.max(current[1], interval[1]);
      } else {
        totalMs += current[1] - current[0];
        current = interval.slice();
      }
    }
    if (current) totalMs += current[1] - current[0];

    const minutes = Number((totalMs / 60000).toFixed(2));
    const percentage = durationMs > 0
      ? Number(Math.min((totalMs / durationMs) * 100, 100).toFixed(2))
      : 0;
    return {
      studentId: student.student_id,
      attendedMinutes: minutes,
      attendancePercentage: percentage,
      attendanceStatus: percentage >= Number(classRow.attendance_threshold_percent)
        ? 'present'
        : 'absent',
    };
  });
}

function createConferenceNotReadyError(classId) {
  const error = new Error(
    `No conference record matched class ${classId}; Google Meet data may not be ready`,
  );
  error.retryable = true;
  error.noConferenceRecord = true;
  return error;
}

module.exports = {
  ATTENDANCE_INITIAL_CHECK_INTERVAL_MS,
  nextAttendanceCheckDelay,
  calculateAttendanceMetrics,
  createConferenceNotReadyError,
};
