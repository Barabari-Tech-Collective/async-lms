// Phase 1 tests for resumePdfService.js:
// Chromium lifecycle, FIFO ordering, concurrency=1, 503 backpressure,
// 2-minute idle shutdown (tested via short override), crash recovery,
// JS blocking + request interception, and real memory telemetry.
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert');
const pdfParse = require('pdf-parse');

const {
  createResumePdfService,
  isAllowedRequestUrl,
  PdfServiceBusyError,
  PdfInputError,
} = require('../services/resumePdfService');

function buildSampleHtml(label, extraBody = '') {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap" rel="stylesheet" />
  <style>
    @page { size: A4; margin: 0; }
    body { font-family: 'Inter', Arial, sans-serif; padding: 32px; color: #111827; }
    h1 { font-size: 22px; margin: 0 0 8px; }
    a { color: #1d4ed8; }
  </style>
</head>
<body>
  <h1 id="title">${label}</h1>
  <p>Full Stack Developer | Node.js, React, PostgreSQL</p>
  <a href="https://github.com/example">GitHub Profile</a>
  ${extraBody}
</body>
</html>`;
}

async function waitForCondition(predicate, timeoutMs = 3000, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return predicate();
}

describe('resumePdfService', { concurrency: 1 }, () => {

it('URL allowlist permits only safe font hosts, data URIs, and about:blank', () => {
  assert.strictEqual(isAllowedRequestUrl('about:blank'), true);
  assert.strictEqual(isAllowedRequestUrl('data:image/png;base64,AAAA'), true);
  assert.strictEqual(isAllowedRequestUrl('data:font/woff2;base64,AAAA'), true);
  assert.strictEqual(isAllowedRequestUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.strictEqual(isAllowedRequestUrl('data:image/svg+xml;base64,AAAA'), false);
  assert.strictEqual(isAllowedRequestUrl('https://fonts.googleapis.com/css2?family=Inter'), true);
  assert.strictEqual(isAllowedRequestUrl('https://fonts.gstatic.com/s/inter/v1/font.woff2'), true);

  assert.strictEqual(isAllowedRequestUrl('http://127.0.0.1:3001/secret'), false);
  assert.strictEqual(isAllowedRequestUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.strictEqual(isAllowedRequestUrl('file:///etc/passwd'), false);
  assert.strictEqual(isAllowedRequestUrl('https://evil.example.com/payload.js'), false);
  assert.strictEqual(isAllowedRequestUrl('http://fonts.googleapis.com/css2'), false);
});

it('Input validation rejects empty and oversized HTML cleanly', async () => {
  const svc = createResumePdfService({ maxHtmlBytes: 256 });
  await assert.rejects(() => svc.renderHtmlToPdf('   '), (err) => {
    assert.ok(err instanceof PdfInputError);
    assert.strictEqual(err.statusCode, 400);
    return true;
  });

  const bigHtml = buildSampleHtml('Big', 'x'.repeat(500));
  await assert.rejects(() => svc.renderHtmlToPdf(bigHtml), (err) => {
    assert.ok(err instanceof PdfInputError);
    assert.strictEqual(err.statusCode, 413);
    return true;
  });
});

it('Renders genuine selectable text PDF, preserves links, disables page JS, and blocks SSRF requests', async () => {
  const svc = createResumePdfService({ idleTimeoutMs: 60000 });
  try {
    const html = buildSampleHtml(
      'PHASE1_TEXT_VERIFICATION',
      `<script>document.getElementById('title').textContent = 'XSS_EXECUTED';</script>
       <img src="http://127.0.0.1:1/blocked-local.png" />
       <img src="http://169.254.169.254/latest/meta-data/" />`
    );

    const pdfBuf = await svc.renderHtmlToPdf(html);
    assert.ok(Buffer.isBuffer(pdfBuf));
    assert.strictEqual(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');

    const parsed = await pdfParse(pdfBuf);
    assert.ok(parsed.text.includes('PHASE1_TEXT_VERIFICATION'), `Expected real text in PDF, got: ${parsed.text}`);
    assert.ok(parsed.text.includes('Full Stack Developer | Node.js, React, PostgreSQL'));
    assert.ok(!parsed.text.includes('XSS_EXECUTED'), 'Inline script should not execute inside Chromium');
    assert.ok(pdfBuf.toString('latin1').includes('https://github.com/example'), 'Hyperlink annotation should exist in PDF');

    const health = await svc.getHealth();
    console.log('[Phase1 Telemetry - Single Render]', JSON.stringify(health));
    assert.strictEqual(health.healthy, true);
    assert.strictEqual(health.browserConnected, true);
    assert.ok(health.metrics.blockedRequests >= 2, `Expected >=2 blocked requests, got ${health.metrics.blockedRequests}`);
  } finally {
    await svc.closeBrowser();
  }
});

it('Renders genuine selectable text even when external Google Fonts are blocked (offline fallback)', async () => {
  const svc = createResumePdfService({ allowExternalFonts: false, idleTimeoutMs: 60000 });
  try {
    const html = buildSampleHtml('OFFLINE_FONT_FALLBACK');
    const pdfBuf = await svc.renderHtmlToPdf(html);
    const parsed = await pdfParse(pdfBuf);
    assert.ok(parsed.text.includes('OFFLINE_FONT_FALLBACK'), 'Expected fallback font text when Google Fonts blocked');
    assert.ok(parsed.text.includes('Full Stack Developer | Node.js, React, PostgreSQL'));
  } finally {
    await svc.closeBrowser();
  }
});

it('FIFO queue runs jobs sequentially with concurrency=1, reuses one Chromium PID, and rejects overflow with 503', async () => {
  const svc = createResumePdfService({ maxQueueDepth: 2, idleTimeoutMs: 60000 });
  try {
    const completionOrder = [];
    const seenPids = new Set();

    // Launch 1st job and verify queue state while active
    const p1 = svc.renderHtmlToPdf(buildSampleHtml('JOB_1')).then(async (buf) => {
      completionOrder.push(1);
      seenPids.add(svc.getStatus().browserPid);
      return buf;
    });
    const p2 = svc.renderHtmlToPdf(buildSampleHtml('JOB_2')).then((buf) => {
      completionOrder.push(2);
      seenPids.add(svc.getStatus().browserPid);
      return buf;
    });
    const p3 = svc.renderHtmlToPdf(buildSampleHtml('JOB_3')).then((buf) => {
      completionOrder.push(3);
      seenPids.add(svc.getStatus().browserPid);
      return buf;
    });

    // 4th job exceeds maxQueueDepth=2 while job 1 is active -> immediate 503
    await assert.rejects(
      () => svc.renderHtmlToPdf(buildSampleHtml('JOB_4_OVERFLOW')),
      (err) => err instanceof PdfServiceBusyError && err.statusCode === 503
    );

    const [b1, b2, b3] = await Promise.all([p1, p2, p3]);
    assert.deepStrictEqual(completionOrder, [1, 2, 3], 'Jobs must complete in strict FIFO order');
    assert.strictEqual(seenPids.size, 1, 'All queued jobs must reuse the same Chromium PID');

    const parsed1 = await pdfParse(b1);
    const parsed2 = await pdfParse(b2);
    const parsed3 = await pdfParse(b3);
    assert.ok(parsed1.text.includes('JOB_1'));
    assert.ok(parsed2.text.includes('JOB_2'));
    assert.ok(parsed3.text.includes('JOB_3'));

    const health = await svc.getHealth();
    console.log('[Phase1 Telemetry - Queued Batch]', JSON.stringify(health));
    assert.strictEqual(health.metrics.completedJobs, 3);
    assert.strictEqual(health.metrics.rejectedBusy, 1);
  } finally {
    await svc.closeBrowser();
  }
});

it('Idle shutdown closes Chromium after inactivity and relaunches cleanly on next job', async () => {
  const svc = createResumePdfService({ idleTimeoutMs: 300 });
  try {
    await svc.renderHtmlToPdf(buildSampleHtml('BEFORE_IDLE'));
    const firstPid = svc.getStatus().browserPid;
    assert.strictEqual(svc.getStatus().browserConnected, true);
    assert.ok(firstPid);

    await new Promise((r) => setTimeout(r, 600));
    const idleStatus = svc.getStatus();
    assert.strictEqual(idleStatus.browserConnected, false, 'Browser should shut down after idle timeout');
    assert.strictEqual(idleStatus.browserPid, null);
    assert.strictEqual(idleStatus.metrics.idleShutdowns, 1);

    const bufAfter = await svc.renderHtmlToPdf(buildSampleHtml('AFTER_IDLE'));
    const secondPid = svc.getStatus().browserPid;
    assert.strictEqual(svc.getStatus().browserConnected, true);
    assert.ok(secondPid && secondPid !== firstPid, 'Next job should relaunch Chromium cleanly');
    const parsed = await pdfParse(bufAfter);
    assert.ok(parsed.text.includes('AFTER_IDLE'));
  } finally {
    await svc.closeBrowser();
  }
});

it('Crash detection & automatic recovery relaunches Chromium after unexpected process kill', async () => {
  const svc = createResumePdfService({ idleTimeoutMs: 60000 });
  try {
    await svc.renderHtmlToPdf(buildSampleHtml('PRE_CRASH'));
    const crashedPid = svc.getStatus().browserPid;
    assert.ok(crashedPid);

    // Simulate Chromium crash by killing the browser process
    process.kill(crashedPid, 'SIGKILL');
    const disconnected = await waitForCondition(() => !svc.getStatus().browserConnected, 5000);
    assert.strictEqual(disconnected, true, 'Browser should transition to disconnected after SIGKILL');

    const crashedStatus = svc.getStatus();
    assert.strictEqual(crashedStatus.browserConnected, false);
    assert.ok(crashedStatus.metrics.crashCount >= 1, 'Unexpected kill must increment crashCount');

    const recoveredBuf = await svc.renderHtmlToPdf(buildSampleHtml('POST_CRASH_RECOVERED'));
    const recoveredPid = svc.getStatus().browserPid;
    assert.strictEqual(svc.getStatus().browserConnected, true);
    assert.ok(recoveredPid && recoveredPid !== crashedPid);

    const parsed = await pdfParse(recoveredBuf);
    assert.ok(parsed.text.includes('POST_CRASH_RECOVERED'));
  } finally {
    await svc.closeBrowser();
  }
});

});
