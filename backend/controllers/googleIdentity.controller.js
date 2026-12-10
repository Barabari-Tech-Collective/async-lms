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

function redirectToSettings(res, result, role = 'student') {
  return res.redirect(
    303,
    `${FRONTEND_URL}/dashboard/${role}/settings?meet_link=${encodeURIComponent(result)}`,
  );
}

function createState(userId, role, verifier, nonce) {
  const config = createGoogleIdentityConfig();
  return jwt.sign(
    { sub: userId, role, purpose: 'meet_identity_link', nonce, verifier },
    config.stateSecret,
    { expiresIn: STATE_TTL_SECONDS },
  );
}

function canLinkIdentity(role) {
  return role === 'student' || role === 'facilitator';
}

function getAuthenticatedViewer(req, res) {
  if (!canLinkIdentity(req.user?.role)) {
    res.status(403).json({ message: 'Student or facilitator access required' });
    return null;
  }
  return req.user;
}

exports.getIdentity = async (req, res) => {
  const user = getAuthenticatedViewer(req, res);
  if (!user) return;

  try {
    const result = await pool.query(
      user.role === 'facilitator'
        ? `SELECT google_email, 'verified' AS status, 'google_identity_mapping' AS verification_method,
                   verified_at, NULL AS review_reason
             FROM facilitator_google_identities WHERE facilitator_id = $1`
        : `SELECT google_email, status, verification_method, verified_at, review_reason
         FROM student_google_identities
        WHERE student_id = $1
          AND status <> 'revoked'
        ORDER BY created_at DESC
        LIMIT 1`,
      [user.id],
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
  const user = getAuthenticatedViewer(req, res);
  if (!user) return;

  try {
    const config = createGoogleIdentityConfig();
    const linkTicket = jwt.sign(
      { sub: user.id, role: user.role, purpose: 'meet_identity_start' },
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

  let role = 'student';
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
      !ticket.sub ||
      !canLinkIdentity(ticket.role ?? 'student')
    ) {
      return redirectToSettings(res, 'state_mismatch');
    }

    role = ticket.role ?? 'student';
    const client = createGoogleIdentityClient(config);
    const verifier = createPkceVerifier();
    const nonce = crypto.randomBytes(24).toString('hex');
    const state = createState(ticket.sub, role, verifier, nonce);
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
    return redirectToSettings(res, 'failed', role);
  }
};

exports.callback = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  let role = 'student';
  const finish = (reason) => {
    clearStateNonceCookie(res);
    return redirectToSettings(res, reason, role);
  };

  if (typeof req.query.state !== 'string') {
    return finish('failed');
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
      !canLinkIdentity(statePayload.role ?? 'student') ||
      getStateNonceCookie(req) !== statePayload.nonce
    ) {
      return finish('state_mismatch');
    }
    role = statePayload.role ?? 'student';
    if (req.query.error === 'access_denied') return finish('cancelled');
    if (typeof req.query.code !== 'string') return finish('failed');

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
      return finish('invalid_identity');
    }

    const result = await saveGoogleIdentity(role, statePayload.sub, meetUserId, email);
    if (result !== 'failed') {
      logAction({
        req,
        path: req.baseUrl + req.path,
        action: result === 'conflict' ? 'GOOGLE_IDENTITY_CONFLICT' : 'GOOGLE_IDENTITY_LINKED',
        entityType: `${role}_google_identity`,
        entityId: statePayload.sub,
        details: result === 'conflict'
          ? { reason: 'meet_user_id_already_linked', google_email: email }
          : role === 'student'
            ? { google_email: email, verification_method: 'google_identity_mapping' }
            : undefined,
      });
    }
    return finish(result);
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      return finish('state_mismatch');
    }
    console.error('[google-identity] Callback failed');
    return finish('failed');
  }
};

async function saveGoogleIdentity(role, userId, meetUserId, email) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    // Serialize claims for the same account across both identity tables.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `google-identity:${meetUserId}`,
    ]);
    const conflict = await db.query(
      `SELECT 1 FROM student_google_identities
        WHERE meet_user_id = $2 AND status <> 'revoked'
          AND ($3 <> 'student' OR student_id <> $1)
       UNION ALL
       SELECT 1 FROM facilitator_google_identities
        WHERE meet_user_id = $2
          AND ($3 <> 'facilitator' OR facilitator_id <> $1)
       LIMIT 1`,
      [userId, meetUserId, role],
    );
    if (conflict.rowCount) {
      await db.query('COMMIT');
      return 'conflict';
    }

    const saved = await db.query(
      role === 'facilitator'
        ? `INSERT INTO facilitator_google_identities (facilitator_id, meet_user_id, google_email)
           SELECT u.id, $2, $3 FROM users u
           JOIN roles r ON r.id = u.role_id AND r.role_key = 'FACILITATOR'
           WHERE u.id = $1 AND u.deleted_at IS NULL
           ON CONFLICT (facilitator_id) DO UPDATE SET meet_user_id = EXCLUDED.meet_user_id,
             google_email = EXCLUDED.google_email, verified_at = NOW()`
        : `INSERT INTO student_google_identities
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
      [userId, meetUserId, email],
    );

    await db.query('COMMIT');
    return saved.rowCount ? 'success' : 'failed';
  } catch (error) {
    await db.query('ROLLBACK');
    if (error.code === '23505') return 'conflict';
    throw error;
  } finally {
    db.release();
  }
}
