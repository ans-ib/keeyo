'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers/server');
const { webauthnFor } = require('./helpers/authenticator');

const server = createTestServer();
const { call } = server;
const { makeAuthenticator, signAssertion } = webauthnFor(server);

const KEY_BODY = { name: 'Test key', vendor: 'Yubico', model: 'YubiKey 5C NFC', formFactor: 'usb-c', color: '#60a5fa' };
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let authr;
let keyId;

test.before(async () => {
  await server.start();
  await server.setupAdmin();
});
test.after(() => server.stop());

test('a key can be created with pairing, secret note and photo', async () => {
  authr = makeAuthenticator();
  const r = await call('/keys', {
    body: {
      ...KEY_BODY,
      image: TINY_PNG,
      credential: { id: authr.credentialId, publicKey: authr.spkiB64, alg: -7 },
      secret: 'PIN 4711',
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.hasSecret, 1);
  assert.equal(r.data.image, TINY_PNG);
  assert.equal(r.data.secret, undefined, 'secret must never appear in key rows');
  keyId = r.data.id;
});

test('invalid input is rejected with a clear message', async () => {
  const noName = await call('/keys', { body: { ...KEY_BODY, name: '' } });
  assert.equal(noName.status, 400);
  assert.match(noName.data.error, /Key name/);
  const badId = await call('/keys/abc', { method: 'PUT', body: KEY_BODY });
  assert.equal(badId.status, 400);
  const missing = await call('/keys/999999', { method: 'PUT', body: KEY_BODY });
  assert.equal(missing.status, 404);
});

test('reveal requires a valid signed assertion', async () => {
  const ch = await call(`/keys/${keyId}/reveal-challenge`, { method: 'POST', body: {} });
  assert.equal(ch.status, 200);
  const ok = await call(`/keys/${keyId}/reveal`, {
    method: 'POST',
    body: { token: ch.data.token, ...signAssertion(authr, ch.data.challenge) },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.secret, 'PIN 4711');
});

test('reveal refuses a forged signature, missing user presence, wrong origin and a reused token', async () => {
  for (const opts of [{ wrongKey: true }, { up: false }, { origin: 'https://evil.example' }]) {
    const ch = await call(`/keys/${keyId}/reveal-challenge`, { method: 'POST', body: {} });
    const r = await call(`/keys/${keyId}/reveal`, {
      method: 'POST',
      body: { token: ch.data.token, ...signAssertion(authr, ch.data.challenge, opts) },
    });
    assert.equal(r.status, 403, `should refuse ${JSON.stringify(opts)}`);
  }
  const ch = await call(`/keys/${keyId}/reveal-challenge`, { method: 'POST', body: {} });
  const body = { token: ch.data.token, ...signAssertion(authr, ch.data.challenge) };
  await call(`/keys/${keyId}/reveal`, { method: 'POST', body });
  const reuse = await call(`/keys/${keyId}/reveal`, { method: 'POST', body });
  assert.equal(reuse.status, 400, 'challenge tokens are single-use');
});

test('re-pairing is blocked while a secret exists and allowed once it is cleared', async () => {
  const attacker = makeAuthenticator();
  const blocked = await call(`/keys/${keyId}`, {
    method: 'PUT',
    body: { ...KEY_BODY, credential: { id: attacker.credentialId, publicKey: attacker.spkiB64, alg: -7 } },
  });
  assert.equal(blocked.status, 403, 'credential swap with a live secret must be refused');
  const untouched = await call('/data');
  assert.equal(untouched.data.keys[0].credentialId, authr.credentialId, 'a refused update changes nothing');

  const allowed = await call(`/keys/${keyId}`, {
    method: 'PUT',
    body: { ...KEY_BODY, clearSecret: true, credential: { id: attacker.credentialId, publicKey: attacker.spkiB64, alg: -7 } },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.data.hasSecret, 0, 'old secret destroyed, never exposed');

  const restore = await call(`/keys/${keyId}`, {
    method: 'PUT',
    body: { ...KEY_BODY, secret: 'PIN 4711', credential: { id: authr.credentialId, publicKey: authr.spkiB64, alg: -7 } },
  });
  assert.equal(restore.status, 200);
});

test('a known credential id with another public key does not unlock the note', async () => {
  const attacker = makeAuthenticator();
  const swap = await call(`/keys/${keyId}`, {
    method: 'PUT',
    body: { ...KEY_BODY, credential: { id: authr.credentialId, publicKey: attacker.spkiB64, alg: -7 } },
  });
  assert.equal(swap.status, 403);

  const unpaired = await call('/keys', { body: { ...KEY_BODY, name: 'Unpaired', secret: 'PIN 9' } });
  const pair = await call(`/keys/${unpaired.data.id}`, {
    method: 'PUT',
    body: { ...KEY_BODY, name: 'Unpaired', credential: { id: attacker.credentialId, publicKey: attacker.spkiB64, alg: -7 } },
  });
  assert.equal(pair.status, 403, 'a note on an unpaired key cannot be claimed by pairing one');

  const same = await call(`/keys/${keyId}`, {
    method: 'PUT',
    body: { ...KEY_BODY, credential: { id: authr.credentialId, publicKey: authr.spkiB64, alg: -7 } },
  });
  assert.equal(same.status, 200, 'the same pairing may be sent again');
  assert.equal(same.data.hasSecret, 1);
});

test('key numbers are permanent and never handed out twice', async () => {
  const first = (await call('/keys', { body: { ...KEY_BODY, name: 'First' } })).data;
  const second = (await call('/keys', { body: { ...KEY_BODY, name: 'Second' } })).data;
  assert.equal(second.tagNo, first.tagNo + 1);
  await call(`/keys/${second.id}`, { method: 'DELETE' });
  const third = (await call('/keys', { body: { ...KEY_BODY, name: 'Third' } })).data;
  assert.equal(third.tagNo, second.tagNo + 1, 'the number of a deleted key stays retired');
  const edited = (await call(`/keys/${first.id}`, { method: 'PUT', body: { ...KEY_BODY, name: 'Renamed', tagNo: 1 } })).data;
  assert.equal(edited.tagNo, first.tagNo);
});

test('every member starts at number one', async () => {
  await call('/users', { body: { username: 'member', password: 'memberpass1' } });
  const adminCookie = server.cookie;
  server.cookie = '';
  await call('/login', { body: { username: 'member', password: 'memberpass1' } });
  assert.equal((await call('/keys', { body: KEY_BODY })).data.tagNo, 1);
  server.cookie = adminCookie;
});

test('the scanned passkey capacity is stored and survives edits that leave it out', async () => {
  const key = (await call('/keys', { body: { ...KEY_BODY, passkeySlots: 100 } })).data;
  assert.equal(key.passkeySlots, 100);
  const edited = (await call(`/keys/${key.id}`, { method: 'PUT', body: KEY_BODY })).data;
  assert.equal(edited.passkeySlots, 100);
  const odd = (await call('/keys', { body: { ...KEY_BODY, passkeySlots: 'lots' } })).data;
  assert.equal(odd.passkeySlots, 0);
});

test('verify stamps the key and the logbook records everything', async () => {
  const v = await call(`/keys/${keyId}/verify`, { method: 'POST', body: {} });
  assert.equal(v.status, 200);
  assert.ok(v.data.verifiedAt, 'verifiedAt is set');
  const status = await call(`/keys/${keyId}`, { method: 'PUT', body: { ...KEY_BODY, status: 'lost' } });
  assert.equal(status.data.status, 'lost');

  const ev = await call(`/keys/${keyId}/events`);
  assert.equal(ev.status, 200);
  const kinds = ev.data.map((e) => e.kind);
  for (const kind of ['created', 'verified', 'status', 'paired', 'secret-set', 'secret-cleared']) {
    assert.ok(kinds.includes(kind), `${kind} event logged`);
  }
});

test('attachments round-trip and are size-capped', async () => {
  const content = Buffer.from('receipt data');
  const up = await call(`/keys/${keyId}/attachments`, {
    body: { name: 'receipt.txt', mime: 'text/plain', data: content.toString('base64') },
  });
  assert.equal(up.status, 200);
  const dl = await call(`/attachments/${up.data.id}`, { raw: true });
  assert.equal(dl.status, 200);
  assert.ok(Buffer.from(await dl.arrayBuffer()).equals(content));
  assert.match(dl.headers.get('content-disposition'), /attachment/);

  const empty = await call(`/keys/${keyId}/attachments`, { body: { name: 'empty.txt', data: '' } });
  assert.equal(empty.status, 400);

  const del = await call(`/attachments/${up.data.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await call(`/attachments/${up.data.id}`, { raw: true })).status, 404);
});

test('attachments keep their names in any language and never break the download', async () => {
  for (const name of ['إيصال.pdf', '領収書 2025.pdf', 'key 🔑 "photo".jpg', 'plain.txt']) {
    const up = await call(`/keys/${keyId}/attachments`, {
      body: { name, mime: 'text/plain', data: Buffer.from(name).toString('base64') },
    });
    assert.equal(up.status, 200);
    const res = await call(`/attachments/${up.data.id}`, { raw: true });
    assert.equal(res.status, 200, name);
    assert.equal(await res.text(), name);
    const header = res.headers.get('content-disposition');
    const encoded = /filename\*=UTF-8''([^;]+)/.exec(header);
    const sent = encoded ? decodeURIComponent(encoded[1]) : /filename="?([^"]+)"?/.exec(header)[1];
    assert.equal(sent, name);
    await call(`/attachments/${up.data.id}`, { method: 'DELETE' });
  }
});

test('a file type that is not one is replaced by a safe default', async () => {
  const up = await call(`/keys/${keyId}/attachments`, {
    body: { name: 'notes.txt', mime: 'text/plain\r\nX-Injected: 1', data: 'aGk=' },
  });
  assert.equal(up.status, 200);
  assert.equal(up.data.mime, 'application/octet-stream');
  const { db } = require('../server/db');
  db.prepare('UPDATE attachments SET mime = ? WHERE id = ?').run('مستند', up.data.id);
  const res = await call(`/attachments/${up.data.id}`, { raw: true });
  assert.equal(res.status, 200, 'rows stored before the check still download');
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
});

test('deleting a key removes it', async () => {
  const k = await call('/keys', { body: { name: 'Throwaway', formFactor: 'usb-a' } });
  const del = await call(`/keys/${k.data.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await call(`/keys/${k.data.id}/events`)).status, 404);
});
