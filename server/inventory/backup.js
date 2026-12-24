'use strict';

const { db, tx } = require('../db');
const { ApiError } = require('../lib/errors');
const { timestamp } = require('../lib/validate');
const webauthn = require('../lib/webauthn');
const keys = require('./keys');
const services = require('./services');
const registrations = require('./registrations');
const catalog = require('./catalog');
const attachments = require('./attachments');
const secretNotes = require('./secret-notes');
const events = require('./events');

const FORMAT_VERSION = 2;
const LIMITS = { keys: 5000, services: 20000, registrations: 50000, catalog: 2000, events: 200000 };
const MAX_TAG = 999999999;

function exportedKey(row, includeNotes) {
  if (!row.hasSecret || row.secretEncrypted || includeNotes) return row;
  const { secret, ...rest } = row;
  return { ...rest, secretOmitted: true };
}

function inventoryOf(userId, includeNotes) {
  return {
    app: 'keeyo',
    version: FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    lastTag: db.prepare('SELECT last_tag AS tag FROM users WHERE id = ?').get(userId).tag,
    keys: db.prepare(`SELECT ${keys.COLUMNS}, secret, public_key AS publicKeyPem, credential_alg AS credentialAlg FROM keys WHERE user_id = ?`)
      .all(userId).map((row) => exportedKey(row, includeNotes)),
    services: db.prepare(`SELECT ${services.COLUMNS} FROM services WHERE user_id = ?`).all(userId),
    registrations: db.prepare(`SELECT ${registrations.COLUMNS} FROM registrations WHERE user_id = ?`).all(userId),
    catalog: db.prepare(`SELECT ${catalog.COLUMNS} FROM catalog_items WHERE user_id = ?`).all(userId).map(catalog.mapRow),
    events: events.listForUser(userId),
  };
}

function* withFiles(userId, inventory, files) {
  yield `${JSON.stringify(inventory).slice(0, -1)},"attachments":[`;
  let separator = '';
  for (const { id, keyId, createdAt } of files) {
    const file = attachments.find(userId, id);
    if (!file) continue;
    yield separator + JSON.stringify({
      keyId, name: file.name, mime: file.mime, createdAt, data: Buffer.from(file.data).toString('base64'),
    });
    separator = ',';
  }
  yield ']}';
}

function exportChunks(userId, { includeNotes = false } = {}) {
  return withFiles(userId, inventoryOf(userId, includeNotes), attachments.list(userId));
}

function importedCredential(raw) {
  const id = typeof raw.credentialId === 'string' && /^[A-Za-z0-9_-]{0,1024}$/.test(raw.credentialId) ? raw.credentialId : '';
  const pem = typeof raw.publicKeyPem === 'string'
    && raw.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')
    && raw.publicKeyPem.length < 4200 ? raw.publicKeyPem : '';
  return {
    id,
    publicKeyPem: id ? pem : '',
    alg: webauthn.isSupportedAlgorithm(raw.credentialAlg) ? Number(raw.credentialAlg) : -7,
    prfEnabled: raw.prfEnabled ? 1 : 0,
  };
}

function pairingId(credentialId, publicKeyPem) {
  return `${credentialId}\n${publicKeyPem}`;
}

function currentNotes(userId) {
  const rows = db.prepare(`
    SELECT credential_id AS credentialId, public_key AS publicKeyPem, secret FROM keys
    WHERE user_id = ? AND secret != '' AND credential_id != '' AND public_key != ''
  `).all(userId);
  return new Map(rows.map((row) => [pairingId(row.credentialId, row.publicKeyPem), row.secret]));
}

function tagIn(raw, version) {
  const tag = version >= 2 ? raw.tagNo : raw.id;
  return Number.isInteger(tag) && tag > 0 && tag <= MAX_TAG ? tag : 0;
}

function raiseLastTag(userId, tag) {
  db.prepare('UPDATE users SET last_tag = MAX(last_tag, ?) WHERE id = ?').run(tag, userId);
}

function assertBackup(data) {
  if (!data || data.app !== 'keeyo' || !Array.isArray(data.keys) || !Array.isArray(data.services) || !Array.isArray(data.registrations)) {
    throw new ApiError(400, 'That does not look like a Keeyo backup file');
  }
  if (Number(data.version) > FORMAT_VERSION) {
    throw new ApiError(400, 'This backup was made by a newer Keeyo — update this one first');
  }
  if (data.keys.length > LIMITS.keys || data.services.length > LIMITS.services || data.registrations.length > LIMITS.registrations) {
    throw new ApiError(400, 'Backup file is too large');
  }
}

function rowsOf(value, limit) {
  return (Array.isArray(value) ? value : []).filter((row) => row && typeof row === 'object').slice(0, limit);
}

function importFor(userId, data) {
  assertBackup(data);
  const version = Number(data.version) || 1;
  const notes = currentNotes(userId);
  const keyIds = new Map();
  let notesMissing = 0;

  tx(() => {
    for (const table of ['registrations', 'services', 'keys', 'catalog_items']) {
      db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
    }

    for (const raw of rowsOf(data.catalog, LIMITS.catalog)) {
      let item;
      try { item = catalog.sanitize(raw); } catch { continue; }
      catalog.insert(userId, item);
    }

    const rawKeys = rowsOf(data.keys, LIMITS.keys);
    const tags = rawKeys.map((raw) => tagIn(raw, version));
    raiseLastTag(userId, Math.max(0, tagIn({ tagNo: data.lastTag }, FORMAT_VERSION), ...tags));

    const used = new Set();
    rawKeys.forEach((raw, i) => {
      const credential = importedCredential(raw);
      let secret = secretNotes.fromBackup(raw.secret);
      if (raw.secretOmitted === true && !secret) {
        secret = notes.get(pairingId(credential.id, credential.publicKeyPem)) || '';
        if (!secret) notesMissing += 1;
      }
      const id = keys.insert(userId, keys.sanitize(raw), {
        credential,
        secret,
        verifiedAt: typeof raw.verifiedAt === 'string' ? raw.verifiedAt.slice(0, 40) : '',
        slots: keys.passkeySlots(raw),
        tagNo: used.has(tags[i]) ? 0 : tags[i],
        createdAt: timestamp(raw.createdAt),
      });
      used.add(tags[i]);
      keyIds.set(raw.id, id);
    });

    const serviceIds = new Map();
    for (const raw of rowsOf(data.services, LIMITS.services)) {
      serviceIds.set(raw.id, services.insert(userId, services.sanitize(raw), timestamp(raw.createdAt)));
    }

    for (const raw of rowsOf(data.registrations, LIMITS.registrations)) {
      const keyId = keyIds.get(raw.keyId);
      const serviceId = serviceIds.get(raw.serviceId);
      if (!keyId || !serviceId) continue;
      registrations.insert(userId, keyId, serviceId, registrations.sanitize(raw), timestamp(raw.createdAt));
    }

    for (const raw of rowsOf(data.events, LIMITS.events)) {
      const keyId = keyIds.get(raw.keyId);
      if (keyId) events.restore(userId, keyId, raw);
    }
    for (const id of keyIds.values()) events.log(userId, id, 'restored', 'Restored from a backup');

    for (const raw of rowsOf(data.attachments)) {
      const keyId = keyIds.get(raw.keyId);
      if (keyId) attachments.insert(userId, keyId, { ...raw, restore: true });
    }
  });

  return { keyIds: Object.fromEntries(keyIds), notesMissing };
}

module.exports = { exportChunks, importFor };
