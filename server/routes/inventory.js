'use strict';

const express = require('express');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { ApiError } = require('../lib/errors');
const { asyncRoute } = require('../lib/async-route');
const users = require('../auth/users');
const inventory = require('../inventory');
const backup = require('../inventory/backup');

const router = express.Router();

async function sendBackup(req, res, options) {
  const chunks = backup.exportChunks(req.user.id, options);
  res.attachment(`keeyo-backup-${new Date().toISOString().slice(0, 10)}.json`);
  try {
    await pipeline(Readable.from(chunks), res);
  } catch (err) {
    if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw err;
  }
}

router.get('/data', (req, res) => res.json(inventory.snapshot(req.user.id)));

router.get('/export', asyncRoute((req, res) => sendBackup(req, res)));

router.post('/export', asyncRoute(async (req, res) => {
  if (users.isSso(req.user.id)) {
    throw new ApiError(400, 'Single sign-on accounts have no password to confirm with, so their backups leave readable notes out');
  }
  users.confirmPassword(req.user.id, (req.body || {}).password);
  await sendBackup(req, res, { includeNotes: true });
}));

router.post('/import', (req, res) => {
  res.json({ ok: true, ...backup.importFor(req.user.id, (req.body || {}).data) });
});

module.exports = router;
