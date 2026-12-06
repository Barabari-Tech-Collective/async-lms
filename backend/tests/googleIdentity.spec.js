const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { createPkceChallenge } = require('../config/googleIdentity');

const frontend = 'https://portal.example';
const route = '/api/v1/me/google-identity';
const callbackUrl = `https://api.example.net${route}/callback`;
const stateSecret = 'test-only-link-signing-secret';
Object.assign(process.env, {
  NODE_ENV: 'production',
  FRONTEND_URL: frontend,
  GOOGLE_IDENTITY_CALLBACK_URL: callbackUrl,
  GOOGLE_IDENTITY_CLIENT_ID: 'test-client',
  GOOGLE_IDENTITY_CLIENT_SECRET: 'test-only-client-secret',
  GOOGLE_IDENTITY_STATE_SECRET: stateSecret,
});

const db = { query: async () => ({ rowCount: 0 }) };
require.cache[require.resolve('../config/pg')] = { exports: db };
require.cache[require.resolve('../middlewares/verfiyToken')] = {
  exports(req, res, next) {
    if (req.get('Authorization') !== 'Bearer test-student') {
      return res.sendStatus(401);
    }
    req.user = { id: 'student-1', role: 'student' };
    return next();
  },
};

test('Meet linking sets the nonce on navigation and validates state before PKCE exchange', async (t) => {
  const app = express();
  app.use(route, require('../routes/googleIdentity.routes'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}${route}`;

  const exchange = t.mock.method(OAuth2Client.prototype, 'getToken', async () => ({
    tokens: { id_token: 'test-id-token' },
  }));
  t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({
    getPayload: () => ({ sub: '123456789', email: 'student@example.net', email_verified: true }),
  }));

  const unauthorized = await fetch(`${base}/link`, { method: 'POST' });
  assert.equal(unauthorized.status, 401);
  const start = await fetch(`${base}/link`, {
    method: 'POST',
    headers: { Authorization: 'Bearer test-student' },
  });
  assert.equal(start.status, 200);
  assert.equal(start.headers.get('set-cookie'), null);
  const { continuationUrl, linkTicket } = await start.json();
  assert.equal(continuationUrl, `https://api.example.net${route}/continue`);

  function continueLink(origin, ticket) {
    return fetch(`${base}/continue`, {
      method: 'POST',
      headers: { Origin: origin },
      body: new URLSearchParams({ linkTicket: ticket }),
      redirect: 'manual',
    });
  }
  const foreignOrigin = await continueLink('https://untrusted.example', linkTicket);
  assert.equal(foreignOrigin.status, 403);
  assert.equal(foreignOrigin.headers.get('set-cookie'), null);
  const expired = await continueLink(frontend, jwt.sign(
    { sub: 'student-1', purpose: 'meet_identity_start' },
    stateSecret,
    { expiresIn: -1 },
  ));
  assert.match(expired.headers.get('location'), /meet_link=state_mismatch$/);
  assert.equal(expired.headers.get('set-cookie'), null);

  const navigation = await continueLink(frontend, linkTicket);
  assert.equal(navigation.status, 303);
  const cookieHeader = navigation.headers.get('set-cookie');
  assert.match(cookieHeader, /Max-Age=600; HttpOnly; Path=\/api\/v1\/me\/google-identity; SameSite=Lax; Secure$/);
  const cookie = cookieHeader.split(';')[0];
  const google = new URL(navigation.headers.get('location'));
  assert.equal(google.searchParams.get('redirect_uri'), callbackUrl);
  assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
  const state = google.searchParams.get('state');

  function callback(returnedState, headers) {
    const query = new URLSearchParams({ state: returnedState, code: 'test-code' });
    return fetch(`${base}/callback?${query}`, { headers, redirect: 'manual' });
  }
  for (const response of [
    await callback(state),
    await callback(state, { Cookie: 'google_identity_state_nonce=wrong' }),
    await callback(linkTicket, { Cookie: cookie }),
  ]) {
    assert.match(response.headers.get('location'), /meet_link=state_mismatch$/);
  }
  assert.equal(exchange.mock.callCount(), 0);

  const result = await callback(state, { Cookie: cookie });
  assert.match(result.headers.get('location'), /meet_link=success$/);
  assert.match(result.headers.get('set-cookie'), /Max-Age=0;.*; Secure$/);
  assert.equal(exchange.mock.callCount(), 1);
  const [{ codeVerifier }] = exchange.mock.calls[0].arguments;
  assert.equal(createPkceChallenge(codeVerifier), google.searchParams.get('code_challenge'));
});
