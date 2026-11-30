const axios = require('axios');
const { GoogleMeetError, isRetryableError } = require('./googleMeet.service');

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

module.exports = { getFile };
