'use strict';

const { db } = require('../db');
const { ApiError } = require('../lib/errors');
const { str, timestamp, MIME_RE } = require('../lib/validate');
const keys = require('./keys');
const events = require('./events');

const COLUMNS = 'id, key_id AS keyId, name, mime, size, created_at AS createdAt';
const MAX_PER_KEY = 10;
const MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MIME = 'application/octet-stream';

function safeMime(mime) {
  return MIME_RE.test(mime) ? mime : DEFAULT_MIME;
}

function list(userId) {
  return db.prepare(`SELECT ${COLUMNS} FROM attachments WHERE user_id = ? ORDER BY created_at, id`).all(userId);
}

function insert(userId, keyId, body) {
  const name = str(body.name, { required: true, label: 'File name', max: 200 });
  const mime = safeMime(str(body.mime, { label: 'file type', max: 100 }));
  const count = db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE key_id = ?').get(keyId).n;
  if (count >= MAX_PER_KEY) throw new ApiError(400, `A key can hold at most ${MAX_PER_KEY} files`);
  if (typeof body.data !== 'string' || !body.data) throw new ApiError(400, 'File content is missing');
  const buf = Buffer.from(body.data, 'base64');
  if (buf.length === 0) throw new ApiError(400, 'File is empty');
  if (buf.length > MAX_BYTES) throw new ApiError(400, 'Files can be at most 5 MB');
  const info = db.prepare(`
    INSERT INTO attachments (user_id, key_id, name, mime, size, data, created_at)
    VALUES (?, ?, ?, ?, ?, ?, COALESCE(NULLIF(?, ''), datetime('now')))
  `).run(userId, keyId, name, mime, buf.length, buf, body.restore === true ? timestamp(body.createdAt) : '');
  return db.prepare(`SELECT ${COLUMNS} FROM attachments WHERE id = ?`).get(Number(info.lastInsertRowid));
}

function add(userId, keyId, body) {
  keys.get(userId, keyId);
  const row = insert(userId, keyId, body);
  if (body.restore !== true) events.log(userId, keyId, 'attachment-added', row.name);
  return row;
}

function find(userId, id) {
  const row = db.prepare('SELECT name, mime, data FROM attachments WHERE user_id = ? AND id = ?').get(userId, id);
  return row ? { ...row, mime: safeMime(row.mime) } : null;
}

function read(userId, id) {
  const row = find(userId, id);
  if (!row) throw new ApiError(404, 'File not found');
  return row;
}

function remove(userId, id) {
  const row = db.prepare('SELECT id, key_id AS keyId, name FROM attachments WHERE user_id = ? AND id = ?').get(userId, id);
  if (!row) throw new ApiError(404, 'File not found');
  db.prepare('DELETE FROM attachments WHERE user_id = ? AND id = ?').run(userId, id);
  events.log(userId, row.keyId, 'attachment-removed', row.name);
}

module.exports = { list, insert, add, find, read, remove };
