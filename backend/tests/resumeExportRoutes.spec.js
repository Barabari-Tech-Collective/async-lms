'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const pdfParse = require('pdf-parse');

// Ensure env vars exist before loading assistant.controller (OpenAI constructor & JWT verify)
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase3-test-jwt-secret';
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'phase3-test-openai-key';

const pgPath = require.resolve(path.join(__dirname, '../config/pg.js'));
const verifyTokenPath = require.resolve(path.join(__dirname, '../middlewares/verfiyToken.js'));
const presenceServicePath = require.resolve(path.join(__dirname, '../services/presenceService.js'));
const pdfServicePath = require.resolve(path.join(__dirname, '../services/resumePdfService.js'));
const controllerPath = require.resolve(path.join(__dirname, '../controllers/assistant.controller.js'));
const routesPath = require.resolve(path.join(__dirname, '../routes/assistant.routes.js'));

require.cache[presenceServicePath] = {
  id: presenceServicePath,
  filename: presenceServicePath,
  loaded: true,
  exports: { markUserActive: () => {} },
};

const RESUME_UUID = '11111111-2222-4333-8444-555555555555';
const PRIVATE_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const MISSING_UUID = '99999999-9999-4999-8999-999999999999';

const SAMPLE_MODERN_DOC = {
  category: 'tech',
  targetRole: 'Full Stack Engineer',
  templateId: 'modern-mercury',
  personalInfo: {
    fullName: 'Rohith Kumar',
    headline: 'Full Stack Developer',
    email: 'rohith@example.com',
    phone: '+91 9876543210',
    location: 'Hyderabad, India',
    avatarUrl: 'javascript:alert(1)',
    links: [
      { label: 'GitHub', url: 'https://github.com/rohith' },
      { label: 'XSS', url: 'javascript:alert(2)' },
    ],
  },
  summary: 'Built scalable TypeScript and PostgreSQL applications.',
  skills: {
    languages: ['TypeScript', 'JavaScript', 'SQL'],
    frameworks: ['React', 'Node.js'],
    databases: ['PostgreSQL'],
    tools: ['Docker', 'Git'],
  },
  projects: [
    {
      title: 'CodeGuru LMS',
      description: 'Built ATS-friendly resume export pipeline.',
      techStack: ['Node.js', 'PostgreSQL'],
      liveDemoUrl: 'javascript:alert(3)',
    },
  ],
  experience: [
    {
      role: 'Software Engineer',
      company: 'Barabari Tech',
      duration: '2024 - Present',
      description: 'Developed APIs and evaluation workers.',
    },
  ],
  education: [
    {
      degree: 'B.Tech in Computer Science',
      institution: 'Osmania University',
      year: '2024',
      gpa: '8.7',
    },
  ],
  events: [
    {
      title: 'Smart India Hackathon',
      organizer: 'Govt of India',
      date: '2023',
      learnings: 'Built real-time collaboration backend.',
    },
  ],
  certifications: [
    {
      name: 'AWS Cloud Practitioner',
      issuer: 'Amazon Web Services',
      year: '2024',
    },
  ],
  _internalDebugToken: 'MUST_NOT_LEAK',
};

const RESUME_ROWS = new Map([
  [
    RESUME_UUID,
    {
      id: RESUME_UUID,
      user_id: 'user-owner-1',
      title: 'Rohith Main Resume',
      schema_version: 2,
      version: 3,
      updated_at: '2026-12-07T00:00:00.000Z',
      author_name: 'Rohith Fallback',
      document: { ...SAMPLE_MODERN_DOC, is_public: true },
    },
  ],
  [
    PRIVATE_UUID,
    {
      id: PRIVATE_UUID,
      user_id: 'user-owner-1',
      title: 'Private Draft',
      schema_version: 2,
      version: 1,
      updated_at: '2026-12-07T00:00:00.000Z',
      author_name: 'Rohith Fallback',
      document: { ...SAMPLE_MODERN_DOC, is_public: false },
    },
  ],
]);

let queryLog = [];

function createMockPool() {
  return {
    async query(sql, params = []) {
      if (sql.includes('FROM users WHERE id = $1')) {
        return {
          rowCount: 1,
          rows: [
            {
              deleted_at: null,
              token_version: 0,
              email: `${params[0]}@example.com`,
              full_name: 'Mock User',
            },
          ],
        };
      }

      queryLog.push({ sql, params });
      const id = params[0];
      const row = RESUME_ROWS.get(id);
      if (!row) return { rows: [], rowCount: 0 };

      if (sql.includes('sr.user_id = $2')) {
        const userId = params[1];
        if (String(row.user_id) !== String(userId)) {
          return { rows: [], rowCount: 0 };
        }
      }
      return { rows: [row], rowCount: 1 };
    },
  };
}

function loadAppWithRealPdfService({ rateLimitMax } = {}) {
  delete require.cache[verifyTokenPath];
  delete require.cache[controllerPath];
  delete require.cache[routesPath];
  require.cache[pgPath] = {
    id: pgPath,
    filename: pgPath,
    loaded: true,
    exports: createMockPool(),
  };

  if (rateLimitMax !== undefined) {
    process.env.PDF_EXPORT_RATE_LIMIT = String(rateLimitMax);
  } else {
    delete process.env.PDF_EXPORT_RATE_LIMIT;
  }

  const router = require(routesPath);
  const app = express();
  app.use('/api/v1/assistant', router);
  return app;
}

async function startServer(app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
        server.close(resolve);
      }),
  };
}

function signToken(userId) {
  return jwt.sign({ id: userId, role: 'student' }, process.env.JWT_SECRET, { expiresIn: '5m' });
}

test('Phase 3 PDF Export & Public Schema Normalization Integration Tests', async (t) => {
  const pdfService = require(pdfServicePath);
  const app = loadAppWithRealPdfService({ rateLimitMax: 50 });
  const srv = await startServer(app);

  t.after(async () => {
    await srv.close();
    await pdfService.closeBrowser();
  });

  await t.test('rejects unauthenticated requests to POST /resume/:id/export/pdf with 401', async () => {
    const res = await fetch(`${srv.baseUrl}/api/v1/assistant/resume/${RESUME_UUID}/export/pdf`, {
      method: 'POST',
    });
    assert.equal(res.status, 401);
  });

  await t.test('returns 404 for invalid UUID or non-owner on authenticated export', async () => {
    const ownerToken = signToken('user-owner-1');
    const otherToken = signToken('user-other-999');

    const invalidRes = await fetch(`${srv.baseUrl}/api/v1/assistant/resume/not-a-uuid/export/pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(invalidRes.status, 404);

    const otherUserRes = await fetch(`${srv.baseUrl}/api/v1/assistant/resume/${RESUME_UUID}/export/pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    assert.equal(otherUserRes.status, 404);

    const missingRes = await fetch(`${srv.baseUrl}/api/v1/assistant/resume/${MISSING_UUID}/export/pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(missingRes.status, 404);
  });

  await t.test('exports real vector text PDF for authenticated owner via POST /resume/:id/export/pdf', async () => {
    queryLog = [];
    const ownerToken = signToken('user-owner-1');

    const res = await fetch(`${srv.baseUrl}/api/v1/assistant/resume/${RESUME_UUID}/export/pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/pdf/i);
    assert.match(res.headers.get('content-disposition') || '', /attachment; filename="Rohith_Kumar\.pdf"/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    assert.equal(queryLog.length, 1);
    assert.deepEqual(queryLog[0].params, [RESUME_UUID, 'user-owner-1']);

    const buffer = Buffer.from(await res.arrayBuffer());
    assert.equal(buffer.subarray(0, 4).toString('utf8'), '%PDF');

    const parsed = await pdfParse(buffer);
    assert.match(parsed.text, /Rohith Kumar/i);
    assert.match(parsed.text, /CodeGuru LMS/);
    assert.match(parsed.text, /PostgreSQL/);
    assert.doesNotMatch(parsed.text, /MUST_NOT_LEAK/);
  });

  await t.test('GET /public/resume/:id enforces privacy and returns normalized modern schema without metadata leaks', async () => {
    const anonPrivate = await fetch(`${srv.baseUrl}/api/v1/assistant/public/resume/${PRIVATE_UUID}`);
    assert.equal(anonPrivate.status, 404);

    const otherPrivate = await fetch(`${srv.baseUrl}/api/v1/assistant/public/resume/${PRIVATE_UUID}`, {
      headers: { Authorization: `Bearer ${signToken('user-other-999')}` },
    });
    assert.equal(otherPrivate.status, 404);

    const ownerPreview = await fetch(`${srv.baseUrl}/api/v1/assistant/public/resume/${PRIVATE_UUID}`, {
      headers: { Authorization: `Bearer ${signToken('user-owner-1')}` },
    });
    assert.equal(ownerPreview.status, 200);
    const previewJson = await ownerPreview.json();
    assert.equal(previewJson.data.is_author_preview, true);
    assert.equal(previewJson.data.document.is_public, false);

    const publicRes = await fetch(`${srv.baseUrl}/api/v1/assistant/public/resume/${RESUME_UUID}`);
    assert.equal(publicRes.status, 200);
    assert.match(publicRes.headers.get('x-robots-tag') || '', /noindex/);
    const json = await publicRes.json();

    assert.equal(json.success, true);
    assert.equal(json.data.is_author_preview, false);
    assert.equal(json.data.document.templateId, 'modern-mercury');
    assert.equal(json.data.document.category, 'tech');
    assert.equal(json.data.document.targetRole, 'Full Stack Engineer');
    assert.equal(json.data.document.personalInfo.fullName, 'Rohith Kumar');
    assert.equal(json.data.document.personalInfo.email, 'rohith@example.com');
    assert.deepEqual(json.data.document.skills.languages, ['TypeScript', 'JavaScript', 'SQL']);
    assert.equal(json.data.document.events.length, 1);
    assert.equal(json.data.document.is_public, true);
    assert.equal(json.data.document._internalDebugToken, undefined);
    assert.equal(json.data.document.personalInfo.avatarUrl, '');
    assert.deepEqual(json.data.document.personalInfo.links, [
      { label: 'GitHub', url: 'https://github.com/rohith' },
    ]);
    assert.equal(json.data.document.projects[0].liveDemoUrl, undefined);
  });

  await t.test('POST /public/resume/:id/export/pdf enforces privacy and renders real vector PDF', async () => {
    const privateAnon = await fetch(`${srv.baseUrl}/api/v1/assistant/public/resume/${PRIVATE_UUID}/export/pdf`, {
      method: 'POST',
    });
    assert.equal(privateAnon.status, 404);

    const privateOwner = await fetch(`${srv.baseUrl}/api/v1/assistant/public/resume/${PRIVATE_UUID}/export/pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${signToken('user-owner-1')}` },
    });
    assert.equal(privateOwner.status, 200);

    const publicPdf = await fetch(`${srv.baseUrl}/api/v1/assistant/public/resume/${RESUME_UUID}/export/pdf`, {
      method: 'POST',
    });
    assert.equal(publicPdf.status, 200);
    assert.match(publicPdf.headers.get('x-robots-tag') || '', /noindex/);
    assert.match(publicPdf.headers.get('content-type') || '', /application\/pdf/i);

    const buffer = Buffer.from(await publicPdf.arrayBuffer());
    const parsed = await pdfParse(buffer);
    assert.match(parsed.text, /Rohith Kumar/i);
    assert.match(parsed.text, /Smart India Hackathon/);
  });
});

test('Phase 3 Error Mapping (503/504) & Rate Limiting (429)', async (t) => {
  const realPdfService = require(pdfServicePath);
  let mode = 'ok';

  delete require.cache[verifyTokenPath];
  delete require.cache[controllerPath];
  delete require.cache[routesPath];
  require.cache[pgPath] = {
    id: pgPath,
    filename: pgPath,
    loaded: true,
    exports: createMockPool(),
  };
  require.cache[pdfServicePath] = {
    id: pdfServicePath,
    filename: pdfServicePath,
    loaded: true,
    exports: {
      ...realPdfService,
      renderHtmlToPdf: async () => {
        if (mode === 'busy') throw new realPdfService.PdfServiceBusyError('Queue full');
        if (mode === 'timeout') throw new realPdfService.PdfRenderTimeoutError('Timed out');
        return Buffer.from('%PDF-1.4\n%%EOF');
      },
    },
  };

  process.env.PDF_EXPORT_RATE_LIMIT = '2';
  const router = require(routesPath);
  const app = express();
  app.use('/api/v1/assistant', router);
  const srv = await startServer(app);

  t.after(async () => {
    delete process.env.PDF_EXPORT_RATE_LIMIT;
    delete require.cache[verifyTokenPath];
    delete require.cache[controllerPath];
    delete require.cache[routesPath];
    require.cache[pdfServicePath] = {
      id: pdfServicePath,
      filename: pdfServicePath,
      loaded: true,
      exports: realPdfService,
    };
    await srv.close();
  });

  await t.test('maps 503 busy with Retry-After and 504 timeout cleanly, then triggers 429 rate limit', async () => {
    const token = signToken('user-owner-1');

    mode = 'busy';
    const busyRes = await fetch(`${srv.baseUrl}/api/v1/assistant/resume/${RESUME_UUID}/export/pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(busyRes.status, 503);
    assert.equal(busyRes.headers.get('retry-after'), '5');

    mode = 'timeout';
    const timeoutRes = await fetch(`${srv.baseUrl}/api/v1/assistant/resume/${RESUME_UUID}/export/pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(timeoutRes.status, 504);

    // 3rd request for same student hits PDF_EXPORT_RATE_LIMIT=2
    mode = 'ok';
    const limitedRes = await fetch(`${srv.baseUrl}/api/v1/assistant/resume/${RESUME_UUID}/export/pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(limitedRes.status, 429);

    // Different authenticated student on same IP retains their independent quota (not 429)
    const otherStudentToken = signToken('user-other-999');
    const otherStudentRes = await fetch(`${srv.baseUrl}/api/v1/assistant/resume/${RESUME_UUID}/export/pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${otherStudentToken}` },
    });
    assert.equal(otherStudentRes.status, 404);
  });
});
