'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers/server');

const server = createTestServer();
process.env.TRUST_PROXY = '1';
process.env.KEEYO_BASE_URL = 'https://keys.example.org/ignored/path';
process.env.KEEYO_SMTP_HOST = '127.0.0.1';
process.env.KEEYO_SMTP_FROM = 'keeyo@example.test';
const { call } = server;

test.before(async () => {
  await server.start();
  await server.setupAdmin();
});
test.after(async () => {
  for (const name of ['TRUST_PROXY', 'KEEYO_BASE_URL', 'KEEYO_SMTP_HOST', 'KEEYO_SMTP_FROM']) delete process.env[name];
  await server.stop();
});

test('reset links use KEEYO_BASE_URL', async () => {
  const email = require('../server/auth/email');
  const sent = [];
  email.send = async (to, subject, text) => { sent.push({ to, text }); };
  await call('/me/email', { method: 'PUT', body: { email: 'admin@example.test', password: 'testpass123' } });
  assert.equal((await call('/status', { noCookie: true })).data.resetAvailable, true);

  await call('/reset/request', { body: { identifier: 'admin' }, noCookie: true });
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /\nhttps:\/\/keys\.example\.org\/#\/reset\/[A-Za-z0-9_-]+\n/);
});

test('the identity provider is told to return to KEEYO_BASE_URL', async () => {
  await call('/admin/sso', {
    method: 'PUT',
    body: {
      enabled: true, issuer: 'https://id.example.org', clientId: 'keeyo',
      authUrl: 'https://id.example.org/authorize', tokenUrl: 'https://id.example.org/token',
    },
  });
  const r = await fetch(server.base + '/api/oidc/login', { redirect: 'manual' });
  const location = new URL(r.headers.get('location'));
  assert.equal(location.searchParams.get('redirect_uri'), 'https://keys.example.org/api/oidc/callback');
});

test('behind one proxy, made-up addresses in front of the real one do not dodge the limiter', async () => {
  const guess = (forwarded) => call('/login', {
    body: { username: 'admin', password: 'wrong-password' },
    headers: { 'X-Forwarded-For': forwarded },
    noCookie: true,
  });
  let status = 0;
  for (let i = 0; i < 11; i++) status = (await guess(`10.0.0.${i}, 203.0.113.7`)).status;
  assert.equal(status, 429);
  assert.equal((await guess('203.0.113.8')).status, 401, 'another visitor is not affected');
});
