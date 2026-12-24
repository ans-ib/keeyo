'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestServer } = require('./helpers/server');
const { makeAuthenticator } = require('./helpers/authenticator');

const server = createTestServer();
const { call } = server;

const PASSWORD = 'testpass123';
const PAST = '2024-01-02 03:04:05';

const pairedWith = (authr) => ({ id: authr.credentialId, publicKey: authr.spkiB64, alg: -7 });
const withoutIds = (rows) => rows.map(({ id, keyId, serviceId, ...rest }) => rest);

async function fullBackup() {
  const res = await call('/export', { body: { password: PASSWORD }, raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /keeyo-backup-/);
  assert.match(res.headers.get('content-type'), /application\/json/);
  return res.json();
}

async function snapshot() {
  return (await call('/data')).data;
}

test.before(async () => {
  await server.start();
  await server.setupAdmin('admin', PASSWORD);
});
test.after(() => server.stop());

test('export/import round-trips keys, secrets, pairing, catalog and revoked flags', async () => {
  const authr = makeAuthenticator();
  const key = await call('/keys', {
    body: {
      name: 'Backed up', vendor: 'Yubico', model: 'YubiKey 5C', formFactor: 'usb-c',
      credential: pairedWith(authr),
      secret: 'PIN 4711',
    },
  });
  const reg = await call('/registrations', { body: { keyId: key.data.id, service: { name: 'GitHub' }, kind: 'passkey' } });
  await call(`/registrations/${reg.data.id}`, { method: 'PUT', body: { ...reg.data, revoked: true } });
  await call('/catalog', { body: { type: 'vendor', value: 'HyperFIDO' } });

  const payload = await fullBackup();
  assert.equal(payload.app, 'keeyo');
  assert.equal(payload.version, 2);
  assert.equal(payload.keys[0].secret, 'PIN 4711');
  assert.equal(payload.keys[0].credentialId, authr.credentialId);

  const imp = await call('/import', { body: { data: payload } });
  assert.equal(imp.status, 200);
  const d = await snapshot();
  assert.equal(d.keys.length, 1);
  assert.equal(d.keys[0].hasSecret, 1);
  assert.equal(d.keys[0].credentialId, authr.credentialId, 'pairing survives import');
  assert.ok(d.registrations.some((r) => r.revoked === 1), 'revoked flag survives import');
  assert.ok(d.catalog.some((c) => c.value === 'HyperFIDO'), 'catalog survives import');
  assert.notEqual(d.keys[0].id, key.data.id, 'imported rows get fresh ids');
  assert.equal(imp.data.keyIds[key.data.id], d.keys[0].id, 'the answer maps old ids to new ones');
});

test('readable notes need the password; without it the backup says they are missing', async () => {
  const plain = (await call('/export')).data;
  assert.equal(plain.keys[0].secret, undefined);
  assert.equal(plain.keys[0].secretOmitted, true);

  for (const body of [{}, { password: 'wrong-password' }]) {
    const refused = await call('/export', { body });
    assert.equal(refused.status, 400);
    assert.equal(refused.data.keys, undefined);
  }
});

test('a note left out of the backup stays only with the very same pairing', async () => {
  const kept = await call('/import', { body: { data: (await call('/export')).data } });
  assert.equal(kept.data.notesMissing, 0);
  assert.equal((await snapshot()).keys[0].hasSecret, 1, 'the note already here is kept');

  const { spkiToPem } = require('../server/lib/webauthn');
  const swapped = (await call('/export')).data;
  swapped.keys[0].publicKeyPem = spkiToPem(makeAuthenticator().spkiB64);
  const refused = await call('/import', { body: { data: swapped } });
  assert.equal(refused.data.notesMissing, 1);
  assert.equal((await snapshot()).keys[0].hasSecret, 0, 'a swapped public key does not inherit the note');
});

test('a restore brings back numbers, dates, files and the logbook', async () => {
  const { db } = require('../server/db');
  const gone = (await call('/keys', { body: { name: 'Lost years ago', formFactor: 'usb-a' } })).data;
  const key = (await call('/keys', { body: { name: 'Desk', formFactor: 'usb-c', passkeySlots: 100 } })).data;
  const newest = (await call('/keys', { body: { name: 'Newest', formFactor: 'usb-a' } })).data;
  const service = (await call('/services', { body: { name: 'Forgejo' } })).data;
  await call('/registrations', { body: { keyId: key.id, serviceId: service.id, kind: 'passkey', account: 'anas' } });
  await call(`/keys/${key.id}/verify`, { method: 'POST', body: {} });
  const content = Buffer.from([0, 255, 13, 10, 128]);
  await call(`/keys/${key.id}/attachments`, { body: { name: 'إيصال.pdf', mime: 'application/pdf', data: content.toString('base64') } });
  for (const id of [gone.id, newest.id]) await call(`/keys/${id}`, { method: 'DELETE' });
  for (const table of ['keys', 'services', 'registrations', 'attachments', 'events']) db.prepare(`UPDATE ${table} SET created_at = ?`).run(PAST);

  const before = await snapshot();
  const logbook = (await call(`/keys/${key.id}/events`)).data;
  const payload = await fullBackup();
  assert.equal((await call('/import', { body: { data: payload } })).status, 200);

  const after = await snapshot();
  for (const part of ['keys', 'services', 'registrations', 'attachments']) {
    assert.deepEqual(withoutIds(after[part]), withoutIds(before[part]), part);
  }
  assert.ok(after.keys.every((k) => k.createdAt === PAST));

  const restored = after.keys.find((k) => k.name === 'Desk');
  assert.equal(restored.tagNo, key.tagNo);
  assert.equal(restored.passkeySlots, 100);
  const file = after.attachments.find((a) => a.keyId === restored.id);
  const download = await call(`/attachments/${file.id}`, { raw: true });
  assert.ok(Buffer.from(await download.arrayBuffer()).equals(content), 'file content survives');

  const entries = (await call(`/keys/${restored.id}/events`)).data;
  assert.equal(entries[0].kind, 'restored');
  assert.deepEqual(withoutIds(entries.slice(1)), withoutIds(logbook), 'earlier logbook entries survive');

  const next = (await call('/keys', { body: { name: 'Next', formFactor: 'usb-a' } })).data;
  assert.equal(next.tagNo, newest.tagNo + 1, 'numbers of deleted keys stay retired');
});

test('restoring on a fresh account keeps the printed numbers', async () => {
  const payload = await fullBackup();
  await call('/users', { body: { username: 'fresh', password: 'freshpass1' } });
  const adminCookie = server.cookie;
  server.cookie = '';
  await call('/login', { body: { username: 'fresh', password: 'freshpass1' } });
  assert.equal((await call('/import', { body: { data: payload } })).status, 200);
  const numbers = (rows) => rows.map((k) => [k.name, k.tagNo]).sort();
  assert.deepEqual(numbers((await snapshot()).keys), numbers(payload.keys));
  const next = (await call('/keys', { body: { name: 'Next', formFactor: 'usb-a' } })).data;
  assert.equal(next.tagNo, payload.lastTag + 1);
  server.cookie = adminCookie;
});

test('files uploaded as part of a restore keep their date and stay out of the logbook', async () => {
  const key = (await call('/keys', { body: { name: 'Restored in parts', formFactor: 'usb-a' } })).data;
  const file = { name: 'receipt.txt', mime: 'text/plain', data: 'aGk=', createdAt: PAST };
  const restored = await call(`/keys/${key.id}/attachments`, { body: { ...file, restore: true } });
  assert.equal(restored.data.createdAt, PAST);
  const ordinary = await call(`/keys/${key.id}/attachments`, { body: file });
  assert.notEqual(ordinary.data.createdAt, PAST);
  const added = (await call(`/keys/${key.id}/events`)).data.filter((e) => e.kind === 'attachment-added');
  assert.equal(added.length, 1);
});

test('backups from before version 2 still restore, with the numbers they were printed with', async () => {
  const data = {
    app: 'keeyo',
    version: 1,
    exportedAt: '2026-01-01T00:00:00.000Z',
    keys: [
      { id: 40, name: 'Blue', vendor: 'Yubico', model: 'YubiKey 5C', formFactor: 'usb-c', status: 'active', secret: 'PIN 1', createdAt: PAST },
      { id: 42, name: 'Green', formFactor: 'usb-a', status: 'backup', createdAt: 'not a date' },
      null,
    ],
    services: [{ id: 7, name: 'GitHub', createdAt: PAST }],
    registrations: [{ id: 1, keyId: 40, serviceId: 7, kind: 'passkey', createdAt: PAST }, { id: 2, keyId: 99, serviceId: 7 }],
    catalog: [{ type: 'vendor', value: 'Nitrokey' }, { type: 'nonsense' }],
  };
  assert.equal((await call('/import', { body: { data } })).status, 200);
  const d = await snapshot();
  assert.deepEqual(d.keys.map((k) => [k.name, k.tagNo]).sort(), [['Blue', 40], ['Green', 42]]);
  const blue = d.keys.find((k) => k.name === 'Blue');
  assert.equal(blue.createdAt, PAST);
  assert.equal(blue.hasSecret, 1);
  assert.equal(d.registrations.length, 1);
  assert.equal(d.registrations[0].createdAt, PAST);
  assert.equal(d.catalog.length, 1);
  assert.equal((await call('/keys', { body: { name: 'Next', formFactor: 'usb-a' } })).data.tagNo, 43);
});

test('two keys claiming one number both restore', async () => {
  const keys = [{ id: 1, tagNo: 5, name: 'One' }, { id: 2, tagNo: 5, name: 'Two' }, { id: 3, tagNo: -1, name: 'Three' }];
  const r = await call('/import', { body: { data: { app: 'keeyo', version: 2, keys, services: [], registrations: [] } } });
  assert.equal(r.status, 200);
  const numbers = (await snapshot()).keys.map((k) => k.tagNo);
  assert.equal(new Set(numbers).size, 3);
  assert.ok(numbers.includes(5));
  assert.ok(numbers.every((n) => n > 0));
});

test('a backup that cannot be restored changes nothing', async () => {
  const before = await snapshot();
  const other = await call('/import', { body: { data: { app: 'other' } } });
  assert.equal(other.status, 400);
  assert.match(other.data.error, /Keeyo backup/);

  const newer = await call('/import', { body: { data: { app: 'keeyo', version: 3, keys: [], services: [], registrations: [] } } });
  assert.equal(newer.status, 400);
  assert.match(newer.data.error, /newer Keeyo/);

  const broken = await call('/import', {
    body: { data: { app: 'keeyo', version: 2, keys: [{ id: 1, name: 'Fine' }, { id: 2, name: '' }], services: [], registrations: [] } },
  });
  assert.equal(broken.status, 400);
  assert.deepEqual(await snapshot(), before);
});
