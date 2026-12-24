'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createTestServer } = require('./helpers/server');

const server = createTestServer();
const { call } = server;

const YUBIKEY = 'fa2b99dc-9e39-4257-8f92-4a30d23c4118';
const TITAN = '42b4fb4a-2866-43b2-9bf7-6c6669c2e5d3';
const COMMUNITY_ONLY = 'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4';
const CACHE = path.join(process.env.DATA_DIR, 'registry-cache.json');

const sources = http.createServer((req, res) => {
  if (req.url === '/community') {
    res.end(JSON.stringify({ [COMMUNITY_ONLY]: { name: 'Google Password Manager' }, [YUBIKEY]: { name: 'YubiKey' } }));
    return;
  }
  const entries = [
    { aaguid: YUBIKEY, metadataStatement: { description: 'YubiKey 5 Series with NFC', authenticatorGetInfo: { remainingDiscoverableCredentials: 100 } } },
    { aaguid: TITAN, metadataStatement: { description: 'Titan Security Key', authenticatorGetInfo: { remainingDiscoverableCredentials: 'many' } } },
  ];
  res.end(`e30.${Buffer.from(JSON.stringify({ entries })).toString('base64url')}.sig`);
});

test.before(async () => {
  await new Promise((resolve) => sources.listen(0, server.hostname, resolve));
  const base = `http://${server.hostname}:${sources.address().port}`;
  delete process.env.KEEYO_OFFLINE;
  process.env.MDS_URL = `${base}/mds`;
  process.env.AAGUID_COMMUNITY_URL = `${base}/community`;
  fs.writeFileSync(CACHE, JSON.stringify({
    fetchedAt: new Date().toISOString(), entries: { [TITAN]: { name: 'Titan (cached)', icon: '' } }, sources: ['community'],
  }));
  await server.start();
  await server.setupAdmin();
});
test.after(async () => {
  for (const name of ['MDS_URL', 'AAGUID_COMMUNITY_URL']) delete process.env[name];
  process.env.KEEYO_OFFLINE = '1';
  await server.stop();
  await new Promise((resolve) => sources.close(resolve));
});

test('a cache written by an older version is used, and refreshed soon', async () => {
  const registry = require('../server/registry');
  const refreshed = registry.refresh;
  registry.init();
  assert.equal(registry.lookup(TITAN).name, 'Titan (cached)');
  assert.equal(registry.status().stale, true);
  await refreshed();
  assert.equal(registry.status().stale, false);
  assert.equal(registry.lookup(TITAN).name, 'Titan Security Key');
});

test('lookups report how many passkeys a model holds, when the vendor publishes it', async () => {
  const yubikey = (await call(`/aaguid/${YUBIKEY}`)).data;
  assert.equal(yubikey.name, 'YubiKey 5 Series with NFC');
  assert.equal(yubikey.passkeySlots, 100);
  assert.equal((await call(`/aaguid/${TITAN}`)).data.passkeySlots, 0);
  assert.equal((await call(`/aaguid/${COMMUNITY_ONLY}`)).data.passkeySlots, 0);
  const unknown = (await call('/aaguid/00000000-0000-0000-0000-000000000000')).data;
  assert.equal(unknown.found, false);
  assert.equal(unknown.passkeySlots, 0);
});

test('the refreshed registry survives a restart', () => {
  const cached = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
  assert.equal(cached.entries[YUBIKEY].passkeySlots, 100);
  assert.deepEqual(cached.sources, ['community', 'fido-mds']);
});
