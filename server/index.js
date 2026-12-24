'use strict';

const config = require('./config');
const { createApp } = require('./app');
const email = require('./auth/email');
const origins = require('./auth/origins');
const { db } = require('./db');
const snapshots = require('./db/snapshots');
const registry = require('./registry');

const DRAIN_MS = 3000;

registry.init();
snapshots.init();

const server = createApp().listen(config.port, config.host, () => {
  console.log(`Keeyo is running on http://${config.host}:${server.address().port} (data dir: ${config.dataDir})`);
  if (email.current() && !origins.available()) {
    console.warn('Password-reset links are off until an administrator opens Keeyo once or KEEYO_BASE_URL is set');
  }
});

let stopping = false;

function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => server.closeAllConnections(), DRAIN_MS).unref();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
