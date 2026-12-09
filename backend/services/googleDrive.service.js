const axios = require('axios');
const { GoogleMeetError, isRetryableError } = require('./googleMeet.service');
const DRIVE_WRITE_SCOPE = 'https://www.googleapis.com/auth/drive';

async function verifyRecordingDriveScope(meet) {
  const token = await meet.getAccessToken();
  const { scopes } = await meet.oauthClient.getTokenInfo(token);
  if (!scopes.includes(DRIVE_WRITE_SCOPE)) {
    throw new Error('Drive embed requires the organizer OAuth grant to include ' + DRIVE_WRITE_SCOPE);
  }
}

async function getFile(meet, fileId, { media = false, range, signal } = {}) {
  const token = await meet.getAccessToken();
  try {
    return await axios.get(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
      params: media ? { alt: 'media' } : { fields: 'mimeType,size,trashed,capabilities(canDownload)' },
      headers: { Authorization: `Bearer ${token}`, ...(range && { Range: range }) },
      responseType: media ? 'stream' : 'json',
      signal,
      timeout: 30000,
      validateStatus: (status) => status === 200 || (media && [206, 416].includes(status)),
    });
  } catch (error) {
    error.response?.data?.destroy?.();
    const status = error.response?.status;
    throw new GoogleMeetError('Google Drive could not read the recording', {
      status,
      retryable: isRetryableError(error) || status === 404 ||
        (status === 403 && /rateLimitExceeded|userRateLimitExceeded/i.test(
          JSON.stringify(error.response?.data?.error || {}),
        )),
    });
  }
}

async function permissionRequest(meet, fileId, method, { id, params, data } = {}) {
  const token = await meet.getAccessToken();
  const path = id ? '/' + encodeURIComponent(id) : '';
  try {
    const response = await axios({
      url: 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '/permissions' + path,
      method,
      params: { supportsAllDrives: true, ...params },
      data,
      timeout: 10000,
      headers: { Authorization: 'Bearer ' + token },
    });
    return response.data;
  } catch (error) {
    throw driveWriteError('Google Drive permission request failed', error);
  }
}

function driveWriteError(message, error) {
  const reasons = error.response?.data?.error?.errors;
  return new GoogleMeetError(message, {
    status: error.response?.status,
    retryable: !error.response || isRetryableError(error) || (Array.isArray(reasons) &&
      reasons.some(({ reason }) => ['rateLimitExceeded', 'userRateLimitExceeded'].includes(reason))),
  });
}

async function restrictRecordingDownloads(meet, fileId) {
  const token = await meet.getAccessToken();
  try {
    await axios.patch(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId),
      { downloadRestrictions: { itemDownloadRestriction: { restrictedForReaders: true } } },
      { params: { supportsAllDrives: true, fields: 'id' }, timeout: 10000,
        headers: { Authorization: 'Bearer ' + token } },
    );
  } catch (error) {
    throw driveWriteError('Google Drive could not restrict recording downloads', error);
  }
}

async function listPermissions(meet, fileId) {
  const permissions = [];
  let pageToken;
  do {
    const page = await permissionRequest(meet, fileId, 'GET', {
      params: { pageToken, pageSize: 100, fields: 'nextPageToken,permissions(id,type,role,emailAddress,deleted)' },
    });
    permissions.push(...(page.permissions || []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return permissions.filter((permission) => !permission.deleted);
}

function createReaderPermission(meet, fileId, emailAddress) {
  return permissionRequest(meet, fileId, 'POST', {
    params: { sendNotificationEmail: false, fields: 'id' },
    data: { type: 'user', role: 'reader', emailAddress },
  });
}

async function deletePermission(meet, fileId, id) {
  try {
    await permissionRequest(meet, fileId, 'DELETE', { id });
  } catch (error) {
    if (error.status !== 404) throw error;
    // Drive can also hide a file from a caller that has lost access to it.
    if ((await listPermissions(meet, fileId)).some((permission) => permission.id === id)) throw error;
  }
}

module.exports = {
  getFile, listPermissions, createReaderPermission, deletePermission,
  restrictRecordingDownloads, verifyRecordingDriveScope,
};
