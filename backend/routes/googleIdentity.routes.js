const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const verifyToken = require('../middlewares/verfiyToken');
const {
  getIdentity,
  startLink,
  continueLink,
  callback,
} = require('../controllers/googleIdentity.controller');

router.get('/callback', callback);
router.post(
  '/continue',
  express.urlencoded({ extended: false, limit: '2kb', parameterLimit: 1 }),
  continueLink,
);
// Body-parser errors can carry the submitted ticket. Handle them without logging it.
router.use('/continue', (error, req, res, next) => {
  if (res.headersSent) return next(error);
  return res.status(400).send('Invalid Google linking request');
});
router.use(verifyToken);
router.get('/', getIdentity);
router.post('/link', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => String(req.user.id),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many identity-link requests, please try again later.' },
}), startLink);

module.exports = router;
