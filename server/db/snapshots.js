'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { db } = require('./index');

const DIR = path.join(config.dataDir, 'backups');
const NAME_RE = /^keeyo-\d{4}-\d{2}-\d{2}\.db$/;
const FIRST_CHECK_MS = 60 * 1000;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;

function dayOf(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function list() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter((name) => NAME_RE.test(name)).sort();
}

function take(now = new Date()) {
  if (!config.snapshots) return null;
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0) return null;
  const target = path.join(DIR, `keeyo-${dayOf(now)}.db`);
  if (fs.existsSync(target)) return null;

  const partial = `${target}.partial`;
  fs.mkdirSync(DIR, { recursive: true });
  fs.rmSync(partial, { force: true });
  try {
    db.prepare('VACUUM INTO ?').run(partial);
    fs.renameSync(partial, target);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    throw err;
  }
  for (const name of list().slice(0, -config.snapshots)) fs.rmSync(path.join(DIR, name), { force: true });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  return target;
}

function check() {
  try {
    const file = take();
    if (file) console.log(`Snapshot: ${file}`);
  } catch (err) {
    console.warn('Snapshot failed:', err.message);
  }
}

function init() {
  if (!config.snapshots) return;
  setTimeout(check, FIRST_CHECK_MS).unref();
  setInterval(check, CHECK_INTERVAL_MS).unref();
}

module.exports = { DIR, init, take, list };
