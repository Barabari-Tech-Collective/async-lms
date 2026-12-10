const crypto = require('crypto');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const LOCAL_UPLOAD_TTL_SECONDS = 3600;

function getLocalSigningSecret() {
  return process.env.JWT_SECRET || process.env.SESSION_SECRET || '';
}

function computeLocalUploadHmac(uploadPath, exp) {
  const secret = getLocalSigningSecret();
  if (!secret) return null;
  return crypto
    .createHmac('sha256', secret)
    .update(`${uploadPath}:${exp}`)
    .digest('hex');
}

function verifyLocalUploadSignature(uploadPath, exp, sig) {
  if (!uploadPath || !exp || !sig) return false;
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Math.floor(Date.now() / 1000)) return false;

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(String(uploadPath));
  } catch {
    decodedPath = String(uploadPath);
  }
  const expected = computeLocalUploadHmac(decodedPath, String(exp));
  if (!expected) return false;

  const sigBuf = Buffer.from(String(sig), 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  return sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);
}

const s3 = new S3Client({
  region: process.env.AWS_REGION,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

const s3Configured = () =>
  !!(
    process.env.AWS_S3_BUCKET &&
    process.env.AWS_REGION &&
    process.env.AWS_ACCESS_KEY_ID &&
    process.env.AWS_SECRET_ACCESS_KEY
  );

const S3_KEY_PREFIX = (process.env.AWS_S3_KEY_PREFIX || '').replace(
  /^\/+|\/+$/g,
  '',
);

function withS3Prefix(key) {
  return S3_KEY_PREFIX ? `${S3_KEY_PREFIX}/${key}` : key;
}

async function presignS3Url(url) {
  if (!url || typeof url !== 'string') return url;
  const trimmed = url.trim();
  if (trimmed.includes('X-Amz-Signature') || trimmed.includes('AWSAccessKeyId')) return trimmed;

  if (!trimmed.includes('.amazonaws.com/')) {
    try {
      const parsed = trimmed.startsWith('/') ? new URL(trimmed, 'http://localhost') : new URL(trimmed);
      if (parsed.pathname.startsWith('/uploads/') && !parsed.searchParams.has('sig')) {
        const exp = String(Math.floor(Date.now() / 1000) + LOCAL_UPLOAD_TTL_SECONDS);
        const sig = computeLocalUploadHmac(decodeURIComponent(parsed.pathname), exp);
        if (sig) {
          parsed.searchParams.set('exp', exp);
          parsed.searchParams.set('sig', sig);
          return trimmed.startsWith('/') ? `${parsed.pathname}${parsed.search}` : parsed.toString();
        }
      }
    } catch {
      return trimmed;
    }
    return trimmed;
  }
  try {
    const { hostname, pathname } = new URL(trimmed);
    let bucket = '';
    let key = '';
    if (hostname.startsWith('s3.') || hostname.startsWith('s3-')) {
      const parts = pathname.slice(1).split('/');
      bucket = parts[0];
      key = decodeURIComponent(parts.slice(1).join('/'));
    } else {
      bucket = hostname.split('.')[0];
      key = decodeURIComponent(pathname.slice(1));
    }
    const cmd = new GetObjectCommand({ Bucket: bucket, Key: key });
    return await getSignedUrl(s3, cmd, { expiresIn: 3600 });
  } catch {
    return url;
  }
}

module.exports = {
  s3,
  s3Configured,
  presignS3Url,
  verifyLocalUploadSignature,
  withS3Prefix,
};
