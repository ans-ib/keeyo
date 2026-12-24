'use strict';

const { db } = require('../db');
const { timestamp } = require('../lib/validate');

const KEEP_PER_KEY = 200;
const MAX_KIND = 40;
const MAX_DETAIL = 300;

function log(userId, keyId, kind, detail = '') {
  db.prepare('INSERT INTO events (user_id, key_id, kind, detail) VALUES (?, ?, ?, ?)')
    .run(userId, keyId, kind, String(detail).slice(0, MAX_DETAIL));
  db.prepare('DELETE FROM events WHERE key_id = ? AND id NOT IN (SELECT id FROM events WHERE key_id = ? ORDER BY id DESC LIMIT ?)')
    .run(keyId, keyId, KEEP_PER_KEY);
}

function restore(userId, keyId, raw) {
  const kind = typeof raw.kind === 'string' ? raw.kind.slice(0, MAX_KIND) : '';
  const createdAt = timestamp(raw.createdAt);
  if (!kind || !createdAt) return;
  db.prepare('INSERT INTO events (user_id, key_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, keyId, kind, String(raw.detail == null ? '' : raw.detail).slice(0, MAX_DETAIL), createdAt);
}

function listForKey(keyId) {
  return db.prepare('SELECT id, kind, detail, created_at AS createdAt FROM events WHERE key_id = ? ORDER BY id DESC LIMIT ?')
    .all(keyId, KEEP_PER_KEY);
}

function listForUser(userId) {
  return db.prepare('SELECT key_id AS keyId, kind, detail, created_at AS createdAt FROM events WHERE user_id = ? ORDER BY id').all(userId);
}

module.exports = { log, restore, listForKey, listForUser };
