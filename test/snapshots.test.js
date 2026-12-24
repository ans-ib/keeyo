'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createTestServer } = require('./helpers/server');

const server = createTestServer();
process.env.KEEYO_SNAPSHOTS = '2';
const { call } = server;

const day = (n) => new Date(2026, 0, n, 12);
let snapshots;

function keyNames(file) {
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    return copy.prepare('SELECT name FROM keys ORDER BY id').all().map((row) => row.name);
  } finally {
    copy.close();
  }
}

test.before(async () => {
  await server.start();
  snapshots = require('../server/db/snapshots');
});
test.after(() => server.stop());

test('an empty instance is not worth a snapshot', () => {
  assert.equal(snapshots.take(day(1)), null);
  assert.deepEqual(snapshots.list(), []);
});

test('a snapshot is one complete database per day, and old ones are cleared', async () => {
  await server.setupAdmin();
  await call('/keys', { body: { name: 'One', formFactor: 'usb-a' } });
  const first = snapshots.take(day(1));
  assert.equal(path.basename(first), 'keeyo-2026-01-01.db');
  assert.deepEqual(keyNames(first), ['One']);
  assert.equal(snapshots.take(day(1)), null, 'one a day is enough');

  await call('/keys', { body: { name: 'Two', formFactor: 'usb-a' } });
  assert.deepEqual(keyNames(snapshots.take(day(2))), ['One', 'Two']);
  snapshots.take(day(3));
  assert.deepEqual(snapshots.list(), ['keeyo-2026-01-02.db', 'keeyo-2026-01-03.db']);
  assert.deepEqual(fs.readdirSync(snapshots.DIR).sort(), snapshots.list(), 'nothing half-written is left behind');
});

test('other files in the folder are left alone', () => {
  const mine = path.join(snapshots.DIR, 'before-the-move.db');
  fs.writeFileSync(mine, 'x');
  snapshots.take(day(4));
  assert.ok(fs.existsSync(mine));
  assert.deepEqual(snapshots.list(), ['keeyo-2026-01-03.db', 'keeyo-2026-01-04.db']);
});

test('the live database file is complete on its own right after a snapshot', () => {
  const copy = path.join(snapshots.DIR, 'copied-alone.db');
  fs.copyFileSync(path.join(process.env.DATA_DIR, 'keeyo.db'), copy);
  assert.deepEqual(keyNames(copy), ['One', 'Two']);
});
