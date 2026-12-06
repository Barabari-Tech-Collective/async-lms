const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../config/pg');
const {
  createGoogleIdentityClient,
  createGoogleIdentityConfig,
  createPkceChallenge,
  createPkceVerifier,
} = require('../config/googleIdentity');
const { logAction } = require('../utils/auditLogger');
const { normalizeMeetUserId } = require('../utils/meetIdentity');

const STATE_TTL_SECONDS = 10 * 60;
const LINK_TICKET_TTL_SECONDS = 60;
const STATE_NONCE_COOKIE = 'google_identity_state_nonce';
const FRONTEND_URL = (
  process.env.FRONTEND_URL || 'http://localhost:5173'
).replace(/\/+$/, '');

function getStateNonceCookie(req) {
  const cookies = req.headers.cookie
    ? req.headers.cookie.split(';').map((cookie) => cookie.trim())
    : [];
  const nonceCookie = cookies.find((cookie) =>
    cookie.startsWith(`${STATE_NONCE_COOKIE}=`),
  );
  if (!nonceCookie) return null;

  try {
    return decodeURIComponent(
      nonceCookie.slice(`${STATE_NONCE_COOKIE}=`.length),
    );
  } catch {
    return null;
  }
}

function writeStateNonceCookie(res, nonce, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${STATE_NONCE_COOKIE}=${encodeURIComponent(nonce)}; Max-Age=${maxAge}; HttpOnly; Path=/api/v1/me/google-identity; SameSite=Lax${secure}`,
  );
}

function clearStateNonceCookie(res) {
  writeStateNonceCookie(res, '', 0);
}

function redirectToSettings(res, result) {
  return res.redirect(
    303,
    `${FRONTEND_URL}/dashboard/student/settings?meet_link=${encodeURIComponent(result)}`,
  );
}

function createState(userId, verifier, nonce) {
  const config = createGoogleIdentityConfig();
  return jwt.sign(
    { sub: userId, purpose: 'meet_identity_link', nonce, verifier },
    config.stateSecret,
    { expiresIn: STATE_TTL_SECONDS },
  );
}

function getAuthenticatedStudent(req, res) {
  if (req.user?.role !== 'student') {
    res.status(403).json({ message: 'Only students can link a Meet account' });
    return null;
  }
  return req.user;
}

exports.getIdentity = async (req, res) => {
  const student = getAuthenticatedStudent(req, res);
  if (!student) return;

  try {
    const result = await pool.query(
      `SELECT google_email, status, verification_method, verified_at, review_reason
         FROM student_google_identities
        WHERE student_id = $1
          AND status <> 'revoked'
        ORDER BY created_at DESC
        LIMIT 1`,
      [student.id],
    );
    const identity = result.rows[0] || null;
    return res.json({
      success: true,
      data: identity
        ? {
            linked: true,
            email: identity.google_email,
            status: identity.status,
            verificationMethod: identity.verification_method,
            verifiedAt: identity.verified_at,
            reviewReason: identity.review_reason,
          }
        : { linked: false, email: null, status: null },
    });
  } catch (error) {
    console.error('[google-identity] Failed to load identity:', error);
    return res.status(500).json({ message: 'Unable to load Meet account status' });
  }
};

exports.startLink = async (req, res) => {
  const student = getAuthenticatedStudent(req, res);
  if (!student) return;

  try {
    const config = createGoogleIdentityConfig();
    const linkTicket = jwt.sign(
      { sub: student.id, purpose: 'meet_identity_start' },
      config.stateSecret,
      { expiresIn: LINK_TICKET_TTL_SECONDS },
    );
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      success: true,
      continuationUrl: new URL('continue', config.callbackUrl).href,
      linkTicket,
    });
  } catch {
    console.error('[google-identity] Failed to start linking');
    return res.status(503).json({ message: 'Google account linking is not configured' });
  }
};

exports.continueLink = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  try {
    // Accept the form only from the app, even if another origin has a valid ticket.
    if (req.get('Origin') !== new URL(FRONTEND_URL).origin) {
      return res.status(403).send('Invalid Google linking origin');
    }
    if (typeof req.body?.linkTicket !== 'string') {
      return redirectToSettings(res, 'failed');
    }

    const config = createGoogleIdentityConfig();
    const ticket = jwt.verify(req.body.linkTicket, config.stateSecret, {
      algorithms: ['HS256'],
    });
    if (
      ticket.purpose !== 'meet_identity_start' ||
      typeof ticket.sub !== 'string' ||
      !ticket.sub
    ) {
      return redirectToSettings(res, 'state_mismatch');
    }

    const client = createGoogleIdentityClient(config);
    const verifier = createPkceVerifier();
    const nonce = crypto.randomBytes(24).toString('hex');
    const state = createState(ticket.sub, verifier, nonce);
    const authorizationUrl = client.generateAuthUrl({
      access_type: 'online',
      prompt: 'select_account',
      scope: ['openid', 'email', 'profile'],
      state,
      code_challenge: createPkceChallenge(verifier),
      code_challenge_method: 'S256',
    });

    writeStateNonceCookie(res, nonce, STATE_TTL_SECONDS);
    return res.redirect(303, authorizationUrl);
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      return redirectToSettings(res, 'state_mismatch');
    }
    console.error('[google-identity] Failed to continue linking');
    return redirectToSettings(res, 'failed');
  }
};

exports.callback = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const finishWithError = (reason) => {
    clearStateNonceCookie(res);
    return redirectToSettings(res, reason);
  };

  if (req.query.error === 'access_denied') {
    return finishWithError('cancelled');
  }
  if (
    typeof req.query.code !== 'string' ||
    typeof req.query.state !== 'string'
  ) {
    return finishWithError('failed');
  }

  try {
    const config = createGoogleIdentityConfig();
    const client = createGoogleIdentityClient(config);
    const statePayload = jwt.verify(req.query.state, config.stateSecret);
    if (
      typeof statePayload !== 'object' ||
      statePayload.purpose !== 'meet_identity_link' ||
      typeof statePayload.sub !== 'string' ||
      !statePayload.sub ||
      typeof statePayload.nonce !== 'string' ||
      !statePayload.nonce ||
      typeof statePayload.verifier !== 'string' ||
      !statePayload.verifier ||
      getStateNonceCookie(req) !== statePayload.nonce
    ) {
      return finishWithError('state_mismatch');
    }

    const { tokens } = await client.getToken({
      code: req.query.code,
      codeVerifier: statePayload.verifier,
    });
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: config.clientId,
    });
    const payload = ticket.getPayload();
    const meetUserId = normalizeMeetUserId(payload?.sub);
    const email = payload?.email?.trim().toLowerCase();
    if (
      !meetUserId ||
      !email ||
      payload.email_verified !== true
    ) {
      return finishWithError('invalid_identity');
    }

    const conflict = await pool.query(
      `SELECT student_id
         FROM student_google_identities
        WHERE meet_user_id = $1
          AND status <> 'revoked'
        LIMIT 1`,
      [meetUserId],
    );
    if (conflict.rowCount && conflict.rows[0].student_id !== statePayload.sub) {
      logAction({
        req,
        path: req.baseUrl + req.path,
        action: 'GOOGLE_IDENTITY_CONFLICT',
        entityType: 'student_google_identity',
        entityId: statePayload.sub,
        details: { reason: 'meet_user_id_already_linked', google_email: email },
      });
      return finishWithError('conflict');
    }

    await pool.query(
      `INSERT INTO student_google_identities
         (student_id, meet_user_id, google_email, status,
          verification_method, verified_at, updated_at)
       VALUES ($1, $2, $3, 'verified', 'google_identity_mapping', NOW(), NOW())
       ON CONFLICT (student_id) WHERE status <> 'revoked'
       DO UPDATE SET
         meet_user_id = EXCLUDED.meet_user_id,
         google_email = EXCLUDED.google_email,
         status = 'verified',
         verification_method = EXCLUDED.verification_method,
         verified_at = NOW(),
         review_reason = NULL,
         updated_at = NOW()`,
      [statePayload.sub, meetUserId, email],
    );

    logAction({
      req,
      path: req.baseUrl + req.path,
      action: 'GOOGLE_IDENTITY_LINKED',
      entityType: 'student_google_identity',
      entityId: statePayload.sub,
      details: { google_email: email, verification_method: 'google_identity_mapping' },
    });
    clearStateNonceCookie(res);
    return redirectToSettings(res, 'success');
  } catch (error) {
    clearStateNonceCookie(res);
    if (error instanceof jwt.JsonWebTokenError) {
      return redirectToSettings(res, 'state_mismatch');
    }
    console.error('[google-identity] Callback failed');
    return redirectToSettings(res, 'failed');
  }
};
