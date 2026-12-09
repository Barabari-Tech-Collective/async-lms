'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET ||= 'test-local-upload-secret';

const { presignS3Url, verifyLocalUploadSignature } = require('../utils/s3');

test('presignS3Url signs local /uploads URLs and verifyLocalUploadSignature accepts valid signature', async () => {
  const raw = 'http://localhost:3001/uploads/submissions/1796813936685-Rohith-21.pdf';
  const signed = await presignS3Url(raw);
  const parsed = new URL(signed);

  assert.equal(parsed.pathname, '/uploads/submissions/1796813936685-Rohith-21.pdf');
  const exp = parsed.searchParams.get('exp');
  const sig = parsed.searchParams.get('sig');
  assert.ok(exp && sig, 'Expected exp and sig query params');

  assert.equal(verifyLocalUploadSignature(parsed.pathname, exp, sig), true);
  assert.equal(verifyLocalUploadSignature('/uploads/submissions/other.pdf', exp, sig), false);
  assert.equal(verifyLocalUploadSignature(parsed.pathname, String(Number(exp) + 1), sig), false);
  assert.equal(verifyLocalUploadSignature(parsed.pathname, '1000', sig), false);
  assert.equal(verifyLocalUploadSignature(parsed.pathname, null, null), false);
});

test('presignS3Url leaves external GitHub URLs untouched', async () => {
  const gh = 'https://github.com/student/repo';
  assert.equal(await presignS3Url(gh), gh);
});
