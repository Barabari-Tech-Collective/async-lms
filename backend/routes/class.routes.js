const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const verifyToken = require('../middlewares/verfiyToken');
const isAdminOrFacilitator = require('../middlewares/isAdminOrFacilitator');
const controller = require('../controllers/class.controller');
const recordings = require('../controllers/classRecording.controller');

const meetActionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => String(req.user.id),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many Meet actions, please try again later.' },
});

router.post('/', verifyToken, isAdminOrFacilitator, controller.create);
router.get('/audience', verifyToken, isAdminOrFacilitator, controller.audience);
router.get('/student', verifyToken, controller.listStudentClasses);
router.get('/students', verifyToken, isAdminOrFacilitator, controller.listClassStudents);
router.get('/dashboard/overview', verifyToken, isAdminOrFacilitator, controller.dashboardOverview);
router.get('/dashboard/trends', verifyToken, isAdminOrFacilitator, controller.dashboardTrends);
router.get('/', verifyToken, isAdminOrFacilitator, controller.listClasses);
router.get('/:id', verifyToken, controller.getOne);
router.patch('/:id', verifyToken, isAdminOrFacilitator, controller.update);
router.post('/:id/join', verifyToken, meetActionLimiter, controller.join);
router.get('/:id/facilitator-access', verifyToken, isAdminOrFacilitator, controller.facilitatorAccess);
router.get('/:id/access/:ticket', controller.access);
router.post('/:id/access/:ticket', controller.consumeAccess);
router.post('/:id/end', verifyToken, isAdminOrFacilitator, controller.end);
router.post('/:id/sync', verifyToken, isAdminOrFacilitator, meetActionLimiter, controller.sync);
router.get('/:id/attendance/students/:studentId', verifyToken, controller.studentAttendance);
router.get('/:id/attendance', verifyToken, isAdminOrFacilitator, controller.attendance);
router.get('/:id/recordings', verifyToken, recordings.list);
router.post('/:id/recordings/refetch', verifyToken, meetActionLimiter, recordings.refetch);
router.post('/:id/recordings/:recordingId/playback', verifyToken, recordings.playback);
router.get('/:id/recordings/:recordingId/stream', recordings.stream);

module.exports = router;
