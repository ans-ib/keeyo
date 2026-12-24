'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const root = path.join(__dirname, '..');

function startServer(dataDir) {
  const script = "process.on('message', (signal) => process.emit(signal)); require('./server/index.js');";
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', script], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dataDir, HOST: '127.0.0.1', PORT: '0', KEEYO_OFFLINE: '1' },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`server exited early with ${code}`)));
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = /running on (http:\/\/\S+)/.exec(output);
      if (match) resolve({ child, base: match[1] });
    });
  });
}

test('stopping the server finishes cleanly and leaves one complete database file', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeyo-test-'));
  const { child, base } = await startServer(dataDir);
  const setup = await fetch(`${base}/api/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'testpass123' }),
  });
  assert.equal(setup.status, 200);
  assert.ok(fs.existsSync(path.join(dataDir, 'keeyo.db-wal')), 'recent writes start out in the write-ahead log');

  child.removeAllListeners('exit');
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const giveUp = setTimeout(() => child.kill('SIGKILL'), 10000);
  child.send('SIGTERM');
  assert.equal(await exited, 0);
  clearTimeout(giveUp);

  assert.deepEqual(fs.readdirSync(dataDir), ['keeyo.db']);
  const db = new DatabaseSync(path.join(dataDir, 'keeyo.db'), { readOnly: true });
  assert.equal(db.prepare('SELECT username FROM users').get().username, 'admin');
  db.close();
});
