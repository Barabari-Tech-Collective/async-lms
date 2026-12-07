// Phase 5: End-to-End ATS compatibility, independent PDF engine check,
// ATS analyzer integration, and 10-job burst load/memory benchmark.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const express = require('express');
const jwt = require('jsonwebtoken');
const pdfParse = require('pdf-parse');

const { renderResumeHtml } = require('../templates/resume/renderResumeHtml');
const { TEMPLATE_CONFIGS } = require('../templates/resume/templateConfigs');
const { createResumePdfService, PdfServiceBusyError } = require('../services/resumePdfService');

const ATS_TEST_RESUME = {
  category: 'tech',
  targetRole: 'Full Stack Developer',
  templateId: 'ivy-standard',
  sectionOrder: ['summary', 'skills', 'projects', 'experience', 'education', 'events', 'certifications'],
  personalInfo: {
    fullName: 'Rohith Kumar',
    headline: 'Full Stack Developer',
    email: 'rohith.kumar@example.com',
    phone: '+91 98765 43210',
    location: 'Hyderabad, India',
    avatarUrl: '',
    links: [
      { label: 'GitHub', url: 'https://github.com/rohithkumar' },
      { label: 'LinkedIn', url: 'https://linkedin.com/in/rohithkumar' },
      { label: 'Portfolio', url: 'https://rohith.dev' },
    ],
  },
  summary: 'Built microservices, evaluation sandboxes, and ATS resume pipelines at scale.',
  skills: {
    languages: ['TypeScript', 'Python', 'SQL'],
    frameworks: ['System Design', 'Agile Collaboration'],
    databases: ['PostgreSQL'],
    tools: ['Docker', 'AWS EC2'],
  },
  projects: [
    {
      id: 'proj-1',
      title: 'CodeGuru LMS',
      techStack: ['Node.js', 'React', 'PostgreSQL'],
      repositoryUrl: 'https://github.com/rohithkumar/codeguru',
      liveDemoUrl: 'https://demo.codeguru.dev',
      bullets: ['Evaluated 10k student coding submissions daily inside isolated sandboxes.'],
    },
  ],
  experience: [
    {
      id: 'exp-1',
      role: 'Software Engineer',
      organization: 'Barabari Collective',
      company: 'Barabari Collective',
      startDate: 'Jan 2024',
      endDate: 'Present',
      current: true,
      bullets: ['Reduced resume PDF generation latency by 45% with singleton Chromium reuse.'],
    },
  ],
  education: [
    {
      id: 'edu-1',
      degree: 'B.Tech in Computer Science',
      fieldOfStudy: 'Computer Science',
      institution: 'Osmania University',
      startYear: '2020',
      endYear: '2024',
      score: '8.9',
      gradingSystem: 'CGPA_10',
    },
  ],
  events: [
    {
      id: 'evt-1',
      title: 'Smart India Hackathon',
      organizer: 'Ministry of Education',
      date: '2023',
      learnings: 'Built a real-time collaborative compiler workspace.',
    },
  ],
  certifications: [
    {
      id: 'cert-1',
      title: 'AWS Certified Cloud Practitioner',
      issuer: 'Amazon Web Services',
      issueDate: '2024',
    },
  ],
};

test('Phase 5 ATS Compatibility, Hyperlink Preservation, Multi-Engine Extraction & Load Benchmark', async (t) => {
  const pdfService = createResumePdfService({
    maxQueueDepth: 10,
    idleTimeoutMs: 60000,
    renderTimeoutMs: 15000,
  });

  t.after(async () => {
    await pdfService.closeBrowser();
  });

  const sampleBuffers = {};

  await t.test('validates reading order, sections, entities, and clickable URIs across all 10 templates via pdf-parse', async () => {
    const templateIds = Object.keys(TEMPLATE_CONFIGS);
    assert.equal(templateIds.length, 10);

    for (const templateId of templateIds) {
      const html = renderResumeHtml({ ...ATS_TEST_RESUME, templateId });
      const pdfBuffer = await pdfService.renderHtmlToPdf(html);
      sampleBuffers[templateId] = pdfBuffer;

      const parsed = await pdfParse(pdfBuffer);
      const text = parsed.text;
      const lower = text.toLowerCase();

      assert.ok(text.trim().length > 500, `${templateId}: extracted text too short`);
      assert.match(text, /Rohith Kumar/i, `${templateId}: missing full name`);
      assert.match(text, /rohith\.kumar@example\.com/, `${templateId}: missing email`);
      assert.match(text, /\+91 98765 43210/, `${templateId}: missing phone`);

      // Section identification & entities (matching each template's configured headings)
      const cfg = TEMPLATE_CONFIGS[templateId];
      if (cfg.summaryBoxed) {
        assert.match(lower, /microservices/, `${templateId}: missing boxed summary text`);
      } else {
        assert.ok(lower.includes(cfg.sectionTitles.summary.toLowerCase()), `${templateId}: missing summary heading`);
      }
      assert.ok(lower.includes(cfg.sectionTitles.skills.toLowerCase()), `${templateId}: missing skills heading`);
      assert.ok(lower.includes(cfg.sectionTitles.projects.toLowerCase()), `${templateId}: missing projects heading`);
      assert.ok(lower.includes(cfg.sectionTitles.experience.toLowerCase()), `${templateId}: missing experience heading`);
      assert.ok(lower.includes(cfg.sectionTitles.education.toLowerCase()), `${templateId}: missing education heading`);
      assert.ok(lower.includes(cfg.sectionTitles.certifications.toLowerCase()), `${templateId}: missing certifications heading`);

      assert.match(text, /TypeScript/, `${templateId}: missing language skill`);
      assert.match(text, /PostgreSQL/, `${templateId}: missing folded database skill`);
      assert.match(text, /Docker/, `${templateId}: missing tool skill`);
      assert.match(text, /CodeGuru LMS/, `${templateId}: missing project title`);
      assert.match(text, /Barabari Collective/, `${templateId}: missing company`);
      assert.match(text, /Osmania University/, `${templateId}: missing university`);
      assert.match(text, /8\.9/, `${templateId}: missing GPA`);
      assert.match(text, /AWS Certified Cloud Practitioner/, `${templateId}: missing certification`);

      // Reading order on single-column templates (sidebar layout renders aside before main)
      if (TEMPLATE_CONFIGS[templateId].layout !== 'sidebar') {
        const idxName = lower.indexOf('rohith kumar');
        const idxSummary = lower.indexOf('microservices');
        const idxProject = lower.indexOf('codeguru lms');
        const idxExp = lower.indexOf('barabari collective');
        const idxEdu = lower.indexOf('osmania university');
        assert.ok(idxName >= 0 && idxName < idxSummary, `${templateId}: header should precede summary`);
        assert.ok(idxSummary < idxProject, `${templateId}: summary should precede projects`);
        assert.ok(idxProject < idxExp, `${templateId}: projects should precede experience`);
        assert.ok(idxExp < idxEdu, `${templateId}: experience should precede education`);
      }

      // Clickable URI annotations preserved in PDF structure
      const rawLatin = pdfBuffer.toString('latin1');
      assert.ok(rawLatin.includes('mailto:rohith.kumar@example.com'), `${templateId}: missing mailto URI`);
      assert.ok(rawLatin.includes('https://github.com/rohithkumar'), `${templateId}: missing GitHub URI`);
      assert.ok(rawLatin.includes('https://linkedin.com/in/rohithkumar'), `${templateId}: missing LinkedIn URI`);
      assert.ok(rawLatin.includes('https://github.com/rohithkumar/codeguru'), `${templateId}: missing repo URI`);
      assert.ok(rawLatin.includes('https://demo.codeguru.dev'), `${templateId}: missing demo URI`);
    }
  });

  await t.test('cross-checks vector text, zero rasterization, and link boxes using PyMuPDF & pdfplumber', async (subT) => {
    try {
      execFileSync('python', ['-c', 'import fitz, pdfplumber'], { stdio: 'ignore', timeout: 5000 });
    } catch {
      subT.skip('Python with PyMuPDF (fitz) and pdfplumber is not installed in this environment');
      return;
    }

    const ivyPdfBase64 = sampleBuffers['ivy-standard'].toString('base64');
    const sidebarPdfBase64 = sampleBuffers['atlantic-sidebar'].toString('base64');

    const pyScript = `
import base64, io, json, sys
import fitz
import pdfplumber

payload = json.loads(sys.stdin.read())
results = {}
for name, b64 in payload.items():
    raw = base64.b64decode(b64)
    doc = fitz.open(stream=raw, filetype="pdf")
    fitz_text = "\\n".join(page.get_text("text") for page in doc)
    links = []
    img_count = 0
    for page in doc:
        links.extend([l.get("uri") for l in page.get_links() if l.get("uri")])
        img_count += len(page.get_images(full=True))
    with pdfplumber.open(io.BytesIO(raw)) as pdf:
        plumber_text = "\\n".join((p.extract_text() or "") for p in pdf.pages)
    results[name] = {
        "pages": len(doc),
        "img_count": img_count,
        "links": sorted(set(links)),
        "fitz_len": len(fitz_text.strip()),
        "plumber_len": len(plumber_text.strip()),
        "has_name": "rohith kumar" in plumber_text.lower(),
        "has_proj": "codeguru lms" in plumber_text.lower(),
        "has_edu": "osmania university" in plumber_text.lower(),
    }
print(json.dumps(results))
`;

    const stdout = execFileSync('python', ['-c', pyScript], {
      input: JSON.stringify({
        'ivy-standard': ivyPdfBase64,
        'atlantic-sidebar': sidebarPdfBase64,
      }),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 15000,
    });

    const parsed = JSON.parse(stdout);
    assert.equal(parsed['ivy-standard'].img_count, 0, 'ivy-standard should have zero rasterized images');
    assert.ok(parsed['ivy-standard'].fitz_len > 500);
    assert.ok(parsed['ivy-standard'].plumber_len > 500);
    assert.equal(parsed['ivy-standard'].has_name, true);
    assert.equal(parsed['ivy-standard'].has_proj, true);
    assert.equal(parsed['ivy-standard'].has_edu, true);
    assert.ok(parsed['ivy-standard'].links.includes('https://github.com/rohithkumar'));
    assert.ok(parsed['ivy-standard'].links.includes('mailto:rohith.kumar@example.com'));

    assert.equal(parsed['atlantic-sidebar'].has_name, true);
    assert.equal(parsed['atlantic-sidebar'].has_proj, true);
    assert.equal(parsed['atlantic-sidebar'].has_edu, true);
    assert.ok(parsed['atlantic-sidebar'].links.includes('https://demo.codeguru.dev/'));
  });

  await t.test('feeds extracted PDF text through ATS JD Match Analyzer (optimizeWithJD) end-to-end', async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase5-jwt-secret';
    process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'phase5-openai-key';

    const pgPath = require.resolve(path.join(__dirname, '../config/pg.js'));
    const verifyTokenPath = require.resolve(path.join(__dirname, '../middlewares/verfiyToken.js'));
    const presencePath = require.resolve(path.join(__dirname, '../services/presenceService.js'));
    const openaiPath = require.resolve('openai');
    const controllerPath = require.resolve(path.join(__dirname, '../controllers/assistant.controller.js'));
    const routesPath = require.resolve(path.join(__dirname, '../routes/assistant.routes.js'));

    const origPg = require.cache[pgPath];
    const origOpenAi = require.cache[openaiPath];
    const origPresence = require.cache[presencePath];

    let capturedPromptContent = '';

    class MockOpenAI {
      constructor() {
        this.chat = {
          completions: {
            create: async (args) => {
              capturedPromptContent = args.messages.map((m) => m.content).join('\n');
              return {
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        matchPercentage: 88,
                        matchedKeywords: ['TypeScript', 'PostgreSQL', 'Docker'],
                        missingKeywords: ['Kubernetes'],
                        readabilityTips: ['Keep action verbs upfront'],
                        actionableSuggestions: ['Quantify API throughput'],
                        suggestedSummary: 'Full Stack Developer experienced with TypeScript, PostgreSQL, and Docker.',
                      }),
                    },
                  },
                ],
              };
            },
          },
        };
      }
    }

    const RESUME_ID = '22222222-3333-4444-8555-666666666666';
    delete require.cache[verifyTokenPath];
    delete require.cache[controllerPath];
    delete require.cache[routesPath];

    require.cache[openaiPath] = { id: openaiPath, filename: openaiPath, loaded: true, exports: MockOpenAI };
    require.cache[presencePath] = { id: presencePath, filename: presencePath, loaded: true, exports: { markUserActive: () => {} } };
    require.cache[pgPath] = {
      id: pgPath,
      filename: pgPath,
      loaded: true,
      exports: {
        async query(sql, params = []) {
          if (sql.includes('FROM users WHERE id = $1')) {
            return { rowCount: 1, rows: [{ deleted_at: null, token_version: 0, email: 'r@example.com', full_name: 'Rohith Kumar' }] };
          }
          if (params[0] === RESUME_ID) {
            return { rowCount: 1, rows: [{ id: RESUME_ID, user_id: 'stu-1', title: 'ATS Resume', author_name: 'Rohith Kumar', document: ATS_TEST_RESUME }] };
          }
          return { rowCount: 0, rows: [] };
        },
      },
    };

    const router = require(routesPath);
    const app = express();
    app.use(express.json());
    app.use('/api/v1/assistant', router);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const token = jwt.sign({ id: 'stu-1', role: 'student' }, process.env.JWT_SECRET, { expiresIn: '5m' });

    try {
      // 1. Export real PDF via backend route
      const exportRes = await fetch(`${baseUrl}/api/v1/assistant/resume/${RESUME_ID}/export/pdf`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(exportRes.status, 200);
      const pdfBuf = Buffer.from(await exportRes.arrayBuffer());

      // 2. Extract real selectable text via pdf-parse
      const { text: pdfText } = await pdfParse(pdfBuf);
      assert.match(pdfText, /TypeScript/);
      assert.match(pdfText, /PostgreSQL/);
      assert.match(pdfText, /CodeGuru LMS/);

      // 3. Verify extracted text can drive ATS JD analyzer endpoint
      const optimizeRes = await fetch(`${baseUrl}/api/v1/assistant/resume/optimize`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          targetRole: 'Full Stack Developer',
          jobDescription: 'Looking for TypeScript, PostgreSQL, Docker, and Kubernetes skills.',
          resumeData: {
            targetRole: 'Full Stack Developer',
            summary: pdfText.includes('microservices') ? 'Built microservices and ATS pipelines at scale.' : '',
            skills: {
              languages: ['TypeScript', 'Python'].filter((k) => pdfText.includes(k)),
              tools: ['PostgreSQL', 'Docker'].filter((k) => pdfText.includes(k)),
            },
            projects: [{ title: 'CodeGuru LMS', techStack: ['Node.js'], bullets: ['Evaluated 10k submissions'] }],
            experience: [{ role: 'Software Engineer', company: 'Barabari Collective', bullets: ['Reduced latency by 45%'] }],
          },
        }),
      });
      assert.equal(optimizeRes.status, 200);
      const optJson = await optimizeRes.json();
      assert.equal(optJson.success, true);
      assert.equal(optJson.data.matchPercentage, 88);
      assert.match(capturedPromptContent, /TypeScript/);
      assert.match(capturedPromptContent, /PostgreSQL/);
      assert.match(capturedPromptContent, /CodeGuru LMS/);
    } finally {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
      await require('../services/resumePdfService').closeBrowser();
      delete require.cache[verifyTokenPath];
      delete require.cache[controllerPath];
      delete require.cache[routesPath];
      if (origOpenAi) require.cache[openaiPath] = origOpenAi; else delete require.cache[openaiPath];
      if (origPresence) require.cache[presencePath] = origPresence; else delete require.cache[presencePath];
      if (origPg) require.cache[pgPath] = origPg; else delete require.cache[pgPath];
    }
  });

  await t.test('sustains 10 queued concurrent PDF exports on 1 Chromium PID with backpressure and safe RSS', async () => {
    const html = renderResumeHtml({ ...ATS_TEST_RESUME, templateId: 'modern-mercury' });
    const renderDurations = [];

    // Warm up single Chromium so queue saturation test hits active + 10 queued cleanly
    await pdfService.renderHtmlToPdf(html);
    const initialPid = pdfService.getStatus().browserPid;
    assert.ok(initialPid, 'Expected active Chromium PID');

    const jobs = Array.from({ length: 10 }, () => {
      const start = Date.now();
      return pdfService.renderHtmlToPdf(html).then((buf) => {
        renderDurations.push(Date.now() - start);
        return buf;
      });
    });

    // 11th request while 1 active + 9 queued -> wait: active is job #1, jobs 2..10 fill 9 queue slots; push 2 more so > maxQueueDepth (10)
    const burst = [...jobs, pdfService.renderHtmlToPdf(html), pdfService.renderHtmlToPdf(html)];
    const settled = await Promise.allSettled(burst);

    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 11, '1 active + 10 queued jobs must succeed');
    assert.equal(rejected.length, 1, '12th job overflowing maxQueueDepth=10 must reject');
    assert.ok(rejected[0].reason instanceof PdfServiceBusyError);
    assert.equal(rejected[0].reason.statusCode, 503);

    const health = await pdfService.getHealth();
    assert.equal(health.browserPid, initialPid, 'Single Chromium PID must be reused across burst');
    assert.equal(health.metrics.crashCount, 0);
    assert.equal(health.metrics.rejectedBusy, 1);
    assert.ok(health.browserRssMb === null || health.browserRssMb < 900, `Unexpected high Chromium RSS: ${health.browserRssMb} MB`);

    const minMs = Math.min(...renderDurations);
    const avgMs = Math.round(renderDurations.reduce((a, b) => a + b, 0) / renderDurations.length);
    const maxMs = Math.max(...renderDurations);
    console.log('[Phase5 Load Benchmark]', JSON.stringify({
      fulfilled: fulfilled.length,
      rejected503: rejected.length,
      browserVersion: health.browserVersion,
      browserPid: health.browserPid,
      browserRssMb: health.browserRssMb,
      nodeRssMb: health.nodeRssMb,
      peakNodeRssMb: health.metrics.peakNodeRssMb,
      queueTurnaroundMinMs: minMs,
      queueTurnaroundAvgMs: avgMs,
      queueTurnaroundMaxMs: maxMs,
    }));
  });
});
