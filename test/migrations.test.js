'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeyo-test-'));
process.env.DATA_DIR = dataDir;

let db;

const tagOf = (id) => db.prepare('SELECT tag_no AS tag FROM keys WHERE id = ?').get(id).tag;
const lastTagOf = (id) => db.prepare('SELECT last_tag AS tag FROM users WHERE id = ?').get(id).tag;

test.before(() => {
  const old = new DatabaseSync(path.join(dataDir, 'keeyo.db'));
  old.exec(fs.readFileSync(path.join(__dirname, '..', 'server', 'db', 'schema.sql'), 'utf8'));
  old.exec(`
    INSERT INTO users (id, username, password_hash, is_admin) VALUES (1, 'admin', 'x', 1), (2, 'member', 'x', 0), (3, 'empty', 'x', 0);
    INSERT INTO keys (id, user_id, name) VALUES (1, 1, 'a'), (2, 1, 'b'), (3, 2, 'c'), (4, 1, 'd'), (5, 1, 'e');
    DELETE FROM keys WHERE id IN (2, 5);
  `);
  old.close();
  ({ db } = require('../server/db'));
});
test.after(() => db.close());

test('keys from an older database keep the number they were shown with', () => {
  assert.deepEqual([1, 3, 4].map(tagOf), [1, 3, 4]);
});

test('numbers of keys deleted before the upgrade are not handed out again', () => {
  const keys = require('../server/inventory/keys');
  assert.deepEqual([1, 2, 3].map(lastTagOf), [5, 5, 5]);
  assert.equal(keys.create(2, { name: 'new' }).tagNo, 6);
  assert.equal(keys.create(1, { name: 'new' }).tagNo, 6, 'each member counts separately');
});

test('starting again changes nothing', () => {
  const { migrate } = require('../server/db/migrations');
  const before = db.prepare('SELECT id, tag_no FROM keys ORDER BY id').all();
  migrate(db);
  assert.deepEqual(db.prepare('SELECT id, tag_no FROM keys ORDER BY id').all(), before);
  assert.deepEqual([1, 2, 3].map(lastTagOf), [6, 6, 5]);
});

test('keys added while an older version ran get a free number', () => {
  const { migrate } = require('../server/db/migrations');
  db.exec("INSERT INTO keys (id, user_id, name) VALUES (20, 1, 'x'), (21, 1, 'y')");
  db.exec("UPDATE keys SET tag_no = 21 WHERE id = 1");
  migrate(db);
  assert.equal(tagOf(20), 20);
  assert.equal(tagOf(21), 22, 'its own id was taken');
  assert.equal(lastTagOf(1), 22);
});
