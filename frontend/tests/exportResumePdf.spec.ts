import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractFilenameFromDisposition,
  extractPdfErrorMessage,
  downloadServerResumePdf,
} from '../src/pages/dashboard/student/resume/exportResumePdf.ts';

test('extractFilenameFromDisposition parses header filename and falls back cleanly', () => {
  assert.equal(
    extractFilenameFromDisposition('attachment; filename="Rohith_Kumar.pdf"', 'Fallback.pdf'),
    'Rohith_Kumar.pdf'
  );
  assert.equal(
    extractFilenameFromDisposition("attachment; filename*=UTF-8''John%20Doe.pdf", 'Fallback.pdf'),
    'John Doe.pdf'
  );
  assert.equal(
    extractFilenameFromDisposition(undefined, 'Fallback_Resume.pdf'),
    'Fallback_Resume.pdf'
  );
  assert.equal(
    extractFilenameFromDisposition('attachment; filename="../bad/name.pdf"', 'Fallback.pdf'),
    '.._bad_name.pdf'
  );
});

test('extractPdfErrorMessage decodes Blob JSON errors and HTTP status fallbacks', async () => {
  const blobErr = {
    response: {
      status: 503,
      data: new Blob([JSON.stringify({ message: 'Queue full right now' })], {
        type: 'application/json',
      }),
    },
  };
  assert.equal(await extractPdfErrorMessage(blobErr), 'Queue full right now');

  const status504Err = { response: { status: 504, data: new Blob(['not-json']) } };
  assert.equal(
    await extractPdfErrorMessage(status504Err),
    'PDF generation timed out. Please try again.'
  );

  const status429Err = { response: { status: 429 } };
  assert.equal(
    await extractPdfErrorMessage(status429Err),
    'Too many PDF export requests. Please wait a minute and try again.'
  );
});

test('downloadServerResumePdf posts with blob responseType, triggers anchor click, and returns server filename', async () => {
  const originalDocument = globalThis.document;
  const originalUrl = globalThis.URL;

  const calls: string[] = [];
  const fakeLink = {
    style: { display: '' },
    href: '',
    download: '',
    click() {
      calls.push(`click:${this.download}:${this.href}`);
    },
    remove() {
      calls.push('remove');
    },
  };

  (globalThis as unknown as { document: unknown }).document = {
    createElement(tag: string) {
      assert.equal(tag, 'a');
      return fakeLink;
    },
    body: {
      appendChild() {
        calls.push('append');
      },
    },
  };
  (globalThis as unknown as { URL: unknown }).URL = {
    createObjectURL() {
      return 'blob:http://localhost/pdf-1';
    },
    revokeObjectURL() {
      calls.push('revoke');
    },
  };

  try {
    let requestInfo: unknown = null;
    const requester = {
      async post(url: string, data?: unknown, config?: { responseType?: 'blob'; timeout?: number }) {
        requestInfo = { url, data, config };
        return {
          data: new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' }),
          headers: { 'content-disposition': 'attachment; filename="Server_Name.pdf"' },
        };
      },
    };

    const downloaded = await downloadServerResumePdf(requester, {
      endpoint: '/assistant/resume/abc/export/pdf',
      fallbackFilename: 'Fallback.pdf',
    });

    assert.equal(downloaded, 'Server_Name.pdf');
    assert.deepEqual(requestInfo, {
      url: '/assistant/resume/abc/export/pdf',
      data: null,
      config: { responseType: 'blob', timeout: 30000 },
    });
    assert.ok(calls.includes('append'));
    assert.ok(calls.includes('click:Server_Name.pdf:blob:http://localhost/pdf-1'));
  } finally {
    (globalThis as unknown as { document: unknown }).document = originalDocument;
    (globalThis as unknown as { URL: unknown }).URL = originalUrl;
  }
});
