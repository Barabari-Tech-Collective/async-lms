// resumePdfService.js — Singleton headless Chromium PDF renderer with FIFO queue.
// Designed for memory-constrained EC2 t3.small (2 GB RAM) and Render Linux:
// reuses one Chromium process, enforces concurrency=1, caps queue depth (503),
// closes Chromium after 2 minutes idle, and auto-recovers from crashes.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const puppeteer = require('puppeteer-core');

const DEFAULT_MAX_QUEUE_DEPTH = parseInt(process.env.PDF_MAX_QUEUE_DEPTH || '10', 10);
const DEFAULT_IDLE_TIMEOUT_MS = parseInt(process.env.PDF_IDLE_TIMEOUT_MS || String(2 * 60 * 1000), 10);
const DEFAULT_RENDER_TIMEOUT_MS = parseInt(process.env.PDF_RENDER_TIMEOUT_MS || '15000', 10);
const DEFAULT_MAX_HTML_BYTES = parseInt(process.env.PDF_MAX_HTML_BYTES || String(2 * 1024 * 1024), 10);

const ALLOWED_FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);

const WINDOWS_BROWSER_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

const LINUX_BROWSER_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

class PdfServiceBusyError extends Error {
  constructor(message = 'PDF export queue is full. Please try again shortly.') {
    super(message);
    this.name = 'PdfServiceBusyError';
    this.statusCode = 503;
  }
}

class PdfRenderTimeoutError extends Error {
  constructor(message = 'PDF generation timed out.') {
    super(message);
    this.name = 'PdfRenderTimeoutError';
    this.statusCode = 504;
  }
}

class PdfInputError extends Error {
  constructor(message = 'Invalid HTML input for PDF generation.', statusCode = 400) {
    super(message);
    this.name = 'PdfInputError';
    this.statusCode = statusCode;
  }
}

function isProcessAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function bytesToMb(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

const SAFE_DATA_URI_REGEX = /^data:(image\/(png|jpe?g|webp|gif)|font\/(woff2?|ttf|otf)|application\/font-woff);base64,/i;

function isAllowedRequestUrl(rawUrl, allowExternalFonts = true) {
  if (!rawUrl) return false;
  if (rawUrl === 'about:blank') return true;
  if (rawUrl.startsWith('data:')) return SAFE_DATA_URI_REGEX.test(rawUrl);
  if (!allowExternalFonts) return false;

  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && ALLOWED_FONT_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

const BASE_CHROMIUM_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-default-apps',
  '--disable-sync',
  '--no-first-run',
  '--renderer-process-limit=1',
];

async function resolveBrowserLaunchConfig() {
  const customPath = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if (customPath && fs.existsSync(customPath)) {
    return {
      executablePath: customPath,
      args: BASE_CHROMIUM_ARGS,
      headless: true,
    };
  }

  if (process.platform === 'win32') {
    const winExe = WINDOWS_BROWSER_CANDIDATES.find((p) => fs.existsSync(p));
    if (!winExe) {
      throw new Error(
        'No local Chrome/Edge executable found on Windows. Set PUPPETEER_EXECUTABLE_PATH.'
      );
    }
    return {
      executablePath: winExe,
      args: BASE_CHROMIUM_ARGS,
      headless: true,
    };
  }

  // Linux (AWS EC2 / Render): prefer @sparticuz/chromium, fall back to system Chrome if needed
  try {
    const chromium = require('@sparticuz/chromium');
    chromium.setGraphicsMode = false;
    const executablePath = await chromium.executablePath();
    if (executablePath && fs.existsSync(executablePath)) {
      // @sparticuz/chromium only sets FONTCONFIG_PATH inside AWS Lambda/Vercel;
      // EC2 & Render servers also need FONTCONFIG_PATH pointed at the bundled /tmp/fonts dir
      // so minimal Linux AMIs never render blank-glyph PDFs when web fonts fall back.
      const bundledFontsDir = path.join(os.tmpdir(), 'fonts');
      if (!process.env.FONTCONFIG_PATH && fs.existsSync(path.join(bundledFontsDir, 'fonts.conf'))) {
        process.env.FONTCONFIG_PATH = bundledFontsDir;
      }
      if (!process.env.HOME) {
        process.env.HOME = os.tmpdir();
      }
      return {
        executablePath,
        args: puppeteer.defaultArgs({ args: chromium.args, headless: 'shell' }),
        headless: 'shell',
        env: { ...process.env },
      };
    }
  } catch (err) {
    console.warn('[resumePdfService] @sparticuz/chromium unavailable, checking system binary:', err.message);
  }

  const linuxExe = LINUX_BROWSER_CANDIDATES.find((p) => fs.existsSync(p));
  if (!linuxExe) {
    throw new Error('No Chromium executable available on Linux.');
  }
  return {
    executablePath: linuxExe,
    args: BASE_CHROMIUM_ARGS,
    headless: true,
  };
}

function getProcessTreeRssMb(pid) {
  if (!pid) return Promise.resolve(null);
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) return Promise.resolve(null);

  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const psCmd = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${numericPid} OR ParentProcessId=${numericPid}" -ErrorAction SilentlyContinue; ($p | Measure-Object WorkingSetSize -Sum).Sum`;
      execFile(
        'powershell.exe',
        ['-NoProfile', '-Command', psCmd],
        { timeout: 5000 },
        (err, stdout) => {
          if (err || !stdout) return resolve(null);
          const bytes = Number(stdout.trim());
          resolve(Number.isFinite(bytes) && bytes > 0 ? bytesToMb(bytes) : null);
        }
      );
      return;
    }

    execFile('ps', ['-o', 'rss=', '--ppid', String(numericPid), '-p', String(numericPid)], { timeout: 2000 }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      const totalKb = stdout
        .trim()
        .split(/\s+/)
        .reduce((acc, v) => acc + (parseInt(v, 10) || 0), 0);
      resolve(totalKb > 0 ? Math.round((totalKb / 1024) * 100) / 100 : null);
    });
  });
}

function isDisconnectError(err) {
  if (!err) return false;
  const msg = String(err.message || err);
  return (
    msg.includes('Target closed') ||
    msg.includes('Session closed') ||
    msg.includes('Connection closed') ||
    msg.includes('Browser has been closed') ||
    msg.includes('Protocol error') ||
    msg.includes('Execution context was destroyed')
  );
}

function createResumePdfService(overrides = {}) {
  const maxQueueDepth = overrides.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH;
  const idleTimeoutMs = overrides.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const renderTimeoutMs = overrides.renderTimeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;
  const maxHtmlBytes = overrides.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES;
  const disableJavaScript = overrides.disableJavaScript ?? true;
  const allowExternalFonts = overrides.allowExternalFonts ?? true;

  let browser = null;
  let launchPromise = null;
  const closingInstances = new WeakSet();
  const countedCrashInstances = new WeakSet();
  let idleTimer = null;

  let active = false;
  const queue = [];

  const metrics = {
    totalJobs: 0,
    completedJobs: 0,
    failedJobs: 0,
    rejectedBusy: 0,
    crashCount: 0,
    recoveryCount: 0,
    idleShutdowns: 0,
    blockedRequests: 0,
    lastRenderMs: null,
    peakNodeRssMb: bytesToMb(process.memoryUsage().rss),
    lastNodeRssMb: bytesToMb(process.memoryUsage().rss),
    lastCpuUserMs: 0,
    lastCpuSystemMs: 0,
  };

  function sampleNodeStats(cpuDelta) {
    const rssMb = bytesToMb(process.memoryUsage().rss);
    metrics.lastNodeRssMb = rssMb;
    if (rssMb > metrics.peakNodeRssMb) {
      metrics.peakNodeRssMb = rssMb;
    }
    if (cpuDelta) {
      metrics.lastCpuUserMs = Math.round((cpuDelta.user / 1000) * 100) / 100;
      metrics.lastCpuSystemMs = Math.round((cpuDelta.system / 1000) * 100) / 100;
    }
  }

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function scheduleIdleShutdown() {
    clearIdleTimer();
    if (!browser || !browser.connected || active || queue.length > 0 || idleTimeoutMs <= 0) {
      return;
    }
    idleTimer = setTimeout(async () => {
      idleTimer = null;
      if (active || queue.length > 0 || !browser) return;
      metrics.idleShutdowns++;
      console.log(`[resumePdfService] Closing idle Chromium after ${idleTimeoutMs}ms inactivity.`);
      await closeBrowser();
    }, idleTimeoutMs);
    if (typeof idleTimer.unref === 'function') {
      idleTimer.unref();
    }
  }

  function handleInstanceDead(instance) {
    if (!instance) return;
    if (browser === instance) {
      browser = null;
    }
    clearIdleTimer();
    if (!closingInstances.has(instance) && !countedCrashInstances.has(instance)) {
      countedCrashInstances.add(instance);
      metrics.crashCount++;
      console.warn('[resumePdfService] Chromium disconnected unexpectedly; will relaunch on next job.');
    }
  }

  function syncBrowserLiveness() {
    if (!browser) return false;
    const pid = browser.process?.()?.pid;
    if (!browser.connected || (pid && !isProcessAlive(pid))) {
      handleInstanceDead(browser);
      return false;
    }
    return true;
  }

  async function closeBrowser() {
    clearIdleTimer();
    const current = browser;
    browser = null;
    launchPromise = null;
    if (!current) return;

    closingInstances.add(current);
    try {
      await Promise.race([
        current.close(),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    } catch {
      // fall through to process kill
    }
    try {
      const proc = current.process?.();
      if (proc && !proc.killed) {
        proc.kill('SIGKILL');
      }
    } catch {}
  }

  async function getOrLaunchBrowser() {
    if (syncBrowserLiveness()) {
      return browser;
    }

    if (launchPromise) {
      return launchPromise;
    }

    launchPromise = (async () => {
      const launchConfig = await resolveBrowserLaunchConfig();
      const instance = await puppeteer.launch(launchConfig);

      const onUnexpectedExit = () => handleInstanceDead(instance);

      instance.on('disconnected', onUnexpectedExit);
      instance.process()?.once('exit', onUnexpectedExit);

      browser = instance;
      return instance;
    })();

    try {
      return await launchPromise;
    } finally {
      launchPromise = null;
    }
  }

  async function renderOnce(html, pdfOptions = {}) {
    const b = await getOrLaunchBrowser();
    const page = await b.newPage();
    let timedOut = false;

    const timeoutPromise = new Promise((_, reject) => {
      const timer = setTimeout(() => {
        timedOut = true;
        reject(new PdfRenderTimeoutError(`PDF generation exceeded ${renderTimeoutMs}ms limit.`));
      }, renderTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      page.once('close', () => clearTimeout(timer));
    });

    const workPromise = (async () => {
      await page.setViewport({ width: 800, height: 1130, deviceScaleFactor: 1 });
      if (disableJavaScript) {
        await page.setJavaScriptEnabled(false);
      }

      await page.setRequestInterception(true);
      page.on('request', (req) => {
        if (isAllowedRequestUrl(req.url(), allowExternalFonts)) {
          req.continue().catch(() => {});
        } else {
          metrics.blockedRequests++;
          req.abort('blockedbyclient').catch(() => {});
        }
      });

      await page.setContent(html, { waitUntil: 'load', timeout: renderTimeoutMs });
      // Wait briefly for web fonts (Inter) without stalling export if font CDN is slow
      await page
        .evaluate(() =>
          document.fonts
            ? Promise.race([
                document.fonts.ready,
                new Promise((resolve) => setTimeout(resolve, 3500)),
              ])
            : Promise.resolve()
        )
        .catch(() => {});

      // Bounded 1-page A4 auto-fit: gently expand sparse 1-page resumes to fill A4 height
      // and tighten slight overflows (101%-110%) onto 1 page, while leaving <48% drafts and >110% 2-page resumes untouched.
      await page
        .evaluate(() => {
          const isSidebar = Boolean(document.querySelector('.atlantic-wrap'));
          const targetEl = document.querySelector('.atlantic-main') || document.querySelector('.resume-sheet');
          if (!targetEl) return;

          const pxPerMm = 96 / 25.4;
          let pageHeightPx = (isSidebar ? 297 : 277) * pxPerMm;
          const root = document.documentElement;
          const computed = getComputedStyle(document.body);
          let fontSize = parseFloat(computed.fontSize) || 11.5;
          let lineHeight = (parseFloat(computed.lineHeight) || fontSize * 1.5) / fontSize;
          let secGap = 13;
          let itemGap = 8;

          const apply = (fs, lh, sg, ig) => {
            root.style.setProperty('--resume-font-size', `${fs.toFixed(2)}px`);
            root.style.setProperty('--resume-line-height', lh.toFixed(2));
            root.style.setProperty('--resume-sec-gap', `${sg.toFixed(1)}px`);
            root.style.setProperty('--resume-item-gap', `${ig.toFixed(1)}px`);
          };

          const initialHeight = targetEl.scrollHeight;
          if (initialHeight < pageHeightPx * 0.38 || initialHeight > pageHeightPx * 1.10) {
            return;
          }

          if (initialHeight < pageHeightPx * 0.92) {
            const maxFs = Math.min(13.5, fontSize + 2.5);
            const maxLh = Math.min(1.75, lineHeight + 0.25);
            for (let step = 0; step < 16; step++) {
              const prev = [fontSize, lineHeight, secGap, itemGap];
              const nextFs = Math.min(maxFs, fontSize + 0.25);
              const nextLh = Math.min(maxLh, lineHeight + 0.03);
              const nextSg = Math.min(32, secGap + 2.0);
              const nextIg = Math.min(15, itemGap + 0.7);
              if (nextFs === fontSize && nextLh === lineHeight && nextSg === secGap && nextIg === itemGap) break;
              apply(nextFs, nextLh, nextSg, nextIg);
              if (targetEl.scrollHeight > pageHeightPx * 0.985) {
                apply(prev[0], prev[1], prev[2], prev[3]);
                break;
              }
              fontSize = nextFs;
              lineHeight = nextLh;
              secGap = nextSg;
              itemGap = nextIg;
              if (targetEl.scrollHeight >= pageHeightPx * 0.92) break;
            }
            // If typography + spacing caps still leave room on a >=62% resume, gently balance section vertical rhythm
            if (targetEl.scrollHeight >= pageHeightPx * 0.62 && targetEl.scrollHeight < pageHeightPx * 0.90) {
              targetEl.style.display = 'flex';
              targetEl.style.flexDirection = 'column';
              targetEl.style.justifyContent = 'space-between';
              targetEl.style.minHeight = `${Math.round(pageHeightPx * 0.92)}px`;
            }
            return;
          }

          if (initialHeight > pageHeightPx * 1.005) {
            const minFs = Math.max(9.8, fontSize - 1.5);
            const minLh = Math.max(1.32, lineHeight - 0.18);
            for (let step = 0; step < 12; step++) {
              const nextSg = Math.max(7, secGap - 1);
              const nextIg = Math.max(5, itemGap - 0.5);
              const nextLh = Math.max(minLh, lineHeight - 0.025);
              const nextFs = Math.max(minFs, fontSize - 0.2);
              if (nextFs === fontSize && nextLh === lineHeight && nextSg === secGap && nextIg === itemGap) break;
              fontSize = nextFs;
              lineHeight = nextLh;
              secGap = nextSg;
              itemGap = nextIg;
              apply(fontSize, lineHeight, secGap, itemGap);
              if (targetEl.scrollHeight <= pageHeightPx * 0.99) return;
            }

            if (!isSidebar && targetEl.scrollHeight > pageHeightPx * 0.99) {
              const style = document.createElement('style');
              style.textContent = '@page { size: A4; margin: 7mm 11mm; }';
              document.head.appendChild(style);
            }
          }
        })
        .catch(() => {});

      const buffer = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        margin: { top: '0mm', right: '0mm', bottom: '0mm', left: '0mm' },
        ...pdfOptions,
      });

      return Buffer.from(buffer);
    })();

    try {
      return await Promise.race([workPromise, timeoutPromise]);
    } finally {
      // Suppress late unhandled rejections if timeout won the race
      workPromise.catch(() => {});
      if (timedOut) {
        // Force-close hung page/browser so concurrency=1 queue does not wedge
        try {
          await Promise.race([
            page.close(),
            new Promise((r) => setTimeout(r, 1500)),
          ]);
        } catch {}
        if (!page.isClosed()) {
          await closeBrowser();
        }
      } else {
        await page.close().catch(() => {});
      }
    }
  }

  async function runJobWithRecovery(job) {
    const startMs = Date.now();
    const cpuStart = process.cpuUsage();

    try {
      return await renderOnce(job.html, job.pdfOptions);
    } catch (err) {
      if (isDisconnectError(err) || (browser && !browser.connected)) {
        metrics.recoveryCount++;
        console.warn('[resumePdfService] Recovering from Chromium crash/disconnect and retrying job once.');
        await closeBrowser();
        return await renderOnce(job.html, job.pdfOptions);
      }
      throw err;
    } finally {
      metrics.lastRenderMs = Date.now() - startMs;
      sampleNodeStats(process.cpuUsage(cpuStart));
    }
  }

  async function drainQueue() {
    if (active) return;
    const next = queue.shift();
    if (!next) {
      scheduleIdleShutdown();
      return;
    }

    active = true;
    clearIdleTimer();

    try {
      const pdfBuffer = await runJobWithRecovery(next);
      metrics.completedJobs++;
      next.resolve(pdfBuffer);
    } catch (err) {
      metrics.failedJobs++;
      next.reject(err);
    } finally {
      active = false;
      if (queue.length > 0) {
        setImmediate(drainQueue);
      } else {
        scheduleIdleShutdown();
      }
    }
  }

  function renderHtmlToPdf(html, pdfOptions = {}) {
    if (typeof html !== 'string' || html.trim().length === 0) {
      return Promise.reject(new PdfInputError('HTML content is required.', 400));
    }
    const byteLen = Buffer.byteLength(html, 'utf8');
    if (byteLen > maxHtmlBytes) {
      return Promise.reject(
        new PdfInputError(`HTML payload (${byteLen} bytes) exceeds ${maxHtmlBytes} byte limit.`, 413)
      );
    }

    if (active && queue.length >= maxQueueDepth) {
      metrics.rejectedBusy++;
      return Promise.reject(new PdfServiceBusyError());
    }

    metrics.totalJobs++;

    return new Promise((resolve, reject) => {
      queue.push({ html, pdfOptions, resolve, reject });
      drainQueue();
    });
  }

  function getStatus() {
    const alive = syncBrowserLiveness();
    return {
      browserConnected: alive,
      browserPid: alive ? (browser?.process?.()?.pid ?? null) : null,
      active,
      queueLength: queue.length,
      maxQueueDepth,
      idleTimeoutMs,
      renderTimeoutMs,
      metrics: { ...metrics },
    };
  }

  async function getHealth() {
    const status = getStatus();
    let browserVersion = null;
    let healthy = true;

    if (browser) {
      try {
        browserVersion = await Promise.race([
          browser.version(),
          new Promise((_, rej) => setTimeout(() => rej(new Error('health timeout')), 2000)),
        ]);
      } catch {
        healthy = false;
      }
    }

    const browserRssMb = await getProcessTreeRssMb(status.browserPid);
    return {
      healthy,
      browserVersion,
      browserRssMb,
      nodeRssMb: bytesToMb(process.memoryUsage().rss),
      ...status,
    };
  }

  return {
    renderHtmlToPdf,
    getStatus,
    getHealth,
    closeBrowser,
  };
}

const defaultService = createResumePdfService();

module.exports = {
  ...defaultService,
  createResumePdfService,
  isAllowedRequestUrl,
  resolveBrowserLaunchConfig,
  PdfServiceBusyError,
  PdfRenderTimeoutError,
  PdfInputError,
};
