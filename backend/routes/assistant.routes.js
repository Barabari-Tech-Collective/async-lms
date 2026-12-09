const express = require('express');
const router = express.Router();
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const verifyToken = require('../middlewares/verfiyToken');

// Public rate limiter for recruiter-facing resume links
const publicResumeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { success: false, message: 'Too many requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

function createPdfExportLimiter(keyGenerator) {
  return rateLimit({
    windowMs: 60 * 1000,
    max: parseInt(process.env.PDF_EXPORT_RATE_LIMIT || '15', 10),
    message: { success: false, message: 'Too many PDF export requests. Please wait a minute and try again.' },
    standardHeaders: true,
    legacyHeaders: false,
    ...(keyGenerator ? { keyGenerator } : {}),
  });
}

// Public route throttles by IP; authenticated route throttles per student so campus NAT rooms don't collide
const publicPdfExportLimiter = createPdfExportLimiter();
const authPdfExportLimiter = createPdfExportLimiter((req) =>
  req.user?.id ? `user:${req.user.id}` : ipKeyGenerator(req.ip)
);

// Route-specific 10MB body parser for rich multi-section resume JSON trees
const resumeBodyParser = express.json({ limit: '10mb' });
const {
  chat,
  getResume,
  saveResume,
  deleteResume,
  getAllResumes,
  getResumeById,
  getPublicResumeById,
  exportResumePdf,
  exportPublicResumePdf,
  createResume,
  updateResumeById,
  renameResume,
  duplicateResume,
  setPrimaryResume,
  deleteResumeById,
  getRecycleBinResumes,
  restoreResumeById,
  destroyResumeById,
  emptyRecycleBin,
  getAchievements,
  getCourseCapstones,
  generateResume,
  rewriteContent,
  optimizeWithJD,
} = require('../controllers/assistant.controller');

// ── Public Unauthenticated Resume Access for Recruiters ───────────────────────
router.get('/public/resume/:id', publicResumeLimiter, getPublicResumeById);
router.post('/public/resume/:id/export/pdf', publicResumeLimiter, publicPdfExportLimiter, exportPublicResumePdf);

router.post('/chat', verifyToken, chat);

// ── Multi-Resume Management Endpoints ─────────────────────────────────────────
router.get('/resumes', verifyToken, getAllResumes);
router.get('/resumes/bin', verifyToken, getRecycleBinResumes);
router.delete('/resumes/bin/empty', verifyToken, emptyRecycleBin);
router.post('/resume/new', verifyToken, resumeBodyParser, createResume);
router.get('/resume/achievements', verifyToken, getAchievements);
router.get('/resume/course-capstones', verifyToken, getCourseCapstones);
router.post('/resume/generate', verifyToken, generateResume);
router.post('/resume/rewrite', verifyToken, rewriteContent);
router.post('/resume/optimize', verifyToken, optimizeWithJD);

// Specific resume operations (by UUID)
router.get('/resume/:id', verifyToken, getResumeById);
router.put('/resume/:id', verifyToken, resumeBodyParser, updateResumeById);
router.patch('/resume/:id/rename', verifyToken, renameResume);
router.post('/resume/:id/duplicate', verifyToken, duplicateResume);
router.post('/resume/:id/export/pdf', verifyToken, authPdfExportLimiter, exportResumePdf);
router.patch('/resume/:id/primary', verifyToken, setPrimaryResume);
router.patch('/resume/:id/restore', verifyToken, restoreResumeById);
router.delete('/resume/:id/destroy', verifyToken, destroyResumeById);
router.delete('/resume/:id', verifyToken, deleteResumeById);

// Legacy Single-Resume Endpoints (Backward-Compatibility)
router.get('/resume', verifyToken, getResume);
router.put('/resume', verifyToken, resumeBodyParser, saveResume);
router.delete('/resume', verifyToken, deleteResume);
router.post('/resume', verifyToken, generateResume); // backward-compatible alias

module.exports = router;
