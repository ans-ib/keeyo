'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createTestServer } = require('./helpers/server');

const server = createTestServer();
const { call } = server;

const CLIENT_ID = 'keeyo test';
const CLIENT_SECRET = 's3cret/+&%é';

const idp = { base: '', http: null, nonce: '', profile: {}, accepts: ['post', 'basic'], calls: [] };

const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const formDecode = (value) => new URLSearchParams(`v=${value}`).get('v');

function clientAuthOf(req, body) {
  const basic = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (basic) {
    const [id, secret] = Buffer.from(basic[1], 'base64').toString().split(':').map(formDecode);
    return { method: 'basic', ok: id === CLIENT_ID && secret === CLIENT_SECRET && !body.has('client_secret') };
  }
  return { method: 'post', ok: body.get('client_id') === CLIENT_ID && body.get('client_secret') === CLIENT_SECRET };
}

function startIdp() {
  idp.http = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const auth = clientAuthOf(req, new URLSearchParams(raw));
      idp.calls.push(auth.method);
      res.setHeader('Content-Type', 'application/json');
      if (!auth.ok || !idp.accepts.includes(auth.method)) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: 'invalid_client' }));
        return;
      }
      const claims = { iss: idp.base, aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, nonce: idp.nonce, ...idp.profile };
      res.end(JSON.stringify({ id_token: `${encode({ alg: 'RS256' })}.${encode(claims)}.sig` }));
    });
  });
  return new Promise((resolve) => idp.http.listen(0, server.hostname, () => {
    idp.base = `http://${server.hostname}:${idp.http.address().port}`;
    resolve();
  }));
}

async function signInAs(profile) {
  idp.profile = profile;
  idp.calls = [];
  const start = await fetch(server.base + '/api/oidc/login', { redirect: 'manual' });
  const location = new URL(start.headers.get('location'));
  idp.nonce = location.searchParams.get('nonce');
  const done = await fetch(`${server.base}/api/oidc/callback?state=${location.searchParams.get('state')}&code=x`, { redirect: 'manual' });
  const target = decodeURIComponent(done.headers.get('location') || '');
  const cookie = (done.headers.get('set-cookie') || '').split(';')[0];
  if (!cookie) return { error: target };
  return { me: await (await fetch(server.base + '/api/me', { headers: { cookie } })).json() };
}

test.before(async () => {
  await server.start();
  await startIdp();
  await server.setupAdmin('anas');
  const put = await call('/admin/sso', {
    method: 'PUT',
    body: {
      enabled: true, issuer: idp.base, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
      authUrl: `${idp.base}/authorize`, tokenUrl: `${idp.base}/token`, autoCreate: true,
    },
  });
  assert.equal(put.status, 200);
});
test.after(async () => {
  await server.stop();
  await new Promise((resolve) => idp.http.close(resolve));
});

test('an address that merely starts with a username does not open that account', async () => {
  const unverified = await signInAs({ sub: 'stranger', email: 'anas@elsewhere.example' });
  assert.match(unverified.error, /already exists here/);
  const verified = await signInAs({ sub: 'stranger', email: 'anas@elsewhere.example', email_verified: true });
  assert.match(verified.error, /set its email to anas@elsewhere\.example/);
});

test('the owner gets in once the account carries the same verified address', async () => {
  const set = await call('/me/email', { method: 'PUT', body: { email: 'anas@home.example', password: 'testpass123' } });
  assert.equal(set.status, 200);
  const unverified = await signInAs({ sub: 'owner', email: 'anas@home.example' });
  assert.match(unverified.error, /already exists here/);

  const owner = await signInAs({ sub: 'owner', email: 'Anas@Home.example', email_verified: true });
  assert.equal(owner.me.username, 'anas');
  const later = await signInAs({ sub: 'owner', email: 'anas@new-address.example' });
  assert.equal(later.me.username, 'anas', 'the account stays linked to that identity');
});

test('accounts created from an address belong to the identity that created them', async () => {
  const first = await signInAs({ sub: 'sam-1', email: 'sam@one.example' });
  assert.equal(first.me.username, 'sam');
  assert.equal(first.me.isAdmin, false);
  const again = await signInAs({ sub: 'sam-1', email: 'sam@one.example' });
  assert.equal(again.me.id, first.me.id);
  const namesake = await signInAs({ sub: 'sam-2', email: 'sam@two.example', email_verified: true });
  assert.match(namesake.error, /already exists here/, 'another person with the same first part is kept out');
});

test('accounts made before identities were stored are linked at the next sign-in', async () => {
  const users = require('../server/auth/users');
  const id = users.create({ username: 'veteran', passwordHash: users.SSO_PASSWORD });
  const first = await signInAs({ sub: 'vet-1', email: 'veteran@one.example' });
  assert.equal(first.me.id, id);
  const other = await signInAs({ sub: 'vet-2', email: 'veteran@two.example' });
  assert.match(other.error, /already exists here/);
});

test('a username from the identity provider still matches by name', async () => {
  const r = await signInAs({ sub: 'anything', preferred_username: 'Anas' });
  assert.equal(r.me.username, 'anas');
});

test('providers that only accept HTTP Basic client authentication work', async () => {
  idp.accepts = ['basic'];
  const first = await signInAs({ sub: 'b', preferred_username: 'basic.user' });
  assert.equal(first.me.username, 'basic.user');
  assert.deepEqual(idp.calls, ['post', 'basic']);
  await signInAs({ sub: 'b', preferred_username: 'basic.user' });
  assert.deepEqual(idp.calls, ['basic'], 'the working method is remembered');

  idp.accepts = ['post'];
  const back = await signInAs({ sub: 'b', preferred_username: 'basic.user' });
  assert.equal(back.me.username, 'basic.user', 'a provider that switches back works too');

  idp.accepts = [];
  const refused = await signInAs({ sub: 'b', preferred_username: 'basic.user' });
  assert.match(refused.error, /HTTP 401, invalid_client/);
});

test('members signing in through SSO confirm nothing they do not have', async () => {
  idp.accepts = ['post'];
  idp.profile = { sub: 'sam-1', email: 'sam@one.example' };
  const start = await fetch(server.base + '/api/oidc/login', { redirect: 'manual' });
  const location = new URL(start.headers.get('location'));
  idp.nonce = location.searchParams.get('nonce');
  const done = await fetch(`${server.base}/api/oidc/callback?state=${location.searchParams.get('state')}&code=x`, { redirect: 'manual' });
  const headers = { cookie: (done.headers.get('set-cookie') || '').split(';')[0], 'Content-Type': 'application/json' };

  const email = await fetch(server.base + '/api/me/email', { method: 'PUT', headers, body: JSON.stringify({ email: 'sam@one.example' }) });
  assert.equal(email.status, 200, 'there is no password to ask for');
  const notes = await fetch(server.base + '/api/export', { method: 'POST', headers, body: '{}' });
  assert.equal(notes.status, 400);
  assert.match((await notes.json()).error, /Single sign-on/);
  assert.equal((await fetch(server.base + '/api/export', { headers })).status, 200);
});
