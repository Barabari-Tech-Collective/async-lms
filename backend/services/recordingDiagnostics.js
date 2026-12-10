const messages = {
  NO_RECORDING: 'Meet did not report a recording. Confirm that the meeting was recorded, then retry.',
  CLIPS_PENDING: 'Meet was still generating recording files when the checks ended. Wait and retry.',
  INVALID_MEET_CODE: 'The saved Meet link could not be used to look up this conference. Contact support.',
  DRIVE_NOT_PLAYABLE: 'Drive reported that a file is trashed, is not a video, or cannot be downloaded. Ask the organizer to check it.',
  DRIVE_FILE_UNAVAILABLE: 'Drive could not find the recording file. Ask the organizer to confirm it still exists and is accessible.',
  GOOGLE_AUTHORIZATION: 'Google denied access. Ask an administrator to check the organizer account, API permissions, and OAuth grant.',
  GOOGLE_TEMPORARY: 'Google or the recording service was temporarily unavailable. Retry in a few minutes.',
  CHECK_FAILED: 'The recording check failed. Retry, or contact support if it keeps failing.',
};

function recordingFailureCode(error) {
  switch (error.message) {
    case 'No Meet recording found yet': return 'NO_RECORDING';
    case 'Meet is still generating clips': return 'CLIPS_PENDING';
    case 'Invalid Meet code': return 'INVALID_MEET_CODE';
    case 'The Drive recording cannot be played': return 'DRIVE_NOT_PLAYABLE';
    case 'Google Meet refresh token is invalid or revoked; operator action is required':
      return 'GOOGLE_AUTHORIZATION';
    case 'Google Drive could not read the recording':
      if (error.status === 404) return 'DRIVE_FILE_UNAVAILABLE';
      break;
  }
  if (error.retryable) return 'GOOGLE_TEMPORARY';
  if ([401, 403].includes(error.status)) return 'GOOGLE_AUTHORIZATION';
  return 'CHECK_FAILED';
}

function recordingDiagnostic(summary, status) {
  const code = Object.hasOwn(messages, summary)
    ? summary
    : recordingFailureCode({ message: summary });
  const resolvedCode = !summary && status === 'not_found' ? 'NO_RECORDING' : code;
  return { code: resolvedCode, message: messages[resolvedCode] };
}

module.exports = { recordingDiagnostic, recordingFailureCode };
