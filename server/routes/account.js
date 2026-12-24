'use strict';

const express = require('express');
const { ApiError } = require('../lib/errors');
const { intId } = require('../lib/validate');
const { hashPassword } = require('../lib/password');
const challenges = require('../lib/challenges');
const webauthn = require('../lib/webauthn');
const users = require('../auth/users');
const sessions = require('../auth/sessions');
const mfa = require('../auth/mfa');

const router = express.Router();

router.get('/me', (req, res) => res.json(req.user));

router.put('/me/profile', (req, res) => {
  res.json({ ok: true, ...users.updateProfile(req.user, req.body || {}) });
});

router.put('/me/email', (req, res) => {
  res.json({ ok: true, email: users.setEmail(req.user, req.body || {}) });
});

router.put('/me/password', (req, res) => {
  const body = req.body || {};
  const next = typeof body.next === 'string' ? body.next : '';
  if (next.length < 8) throw new ApiError(400, 'New password must be at least 8 characters');
  users.confirmPassword(req.user.id, body.current, 'Current password is wrong');
  users.setPasswordHash(req.user.id, hashPassword(next));
  sessions.revokeOthers(req.user.id, sessions.currentToken(req));
  res.json({ ok: true });
});

router.delete('/me', (req, res) => {
  const body = req.body || {};
  if (users.isSso(req.user.id)) {
    if (String(body.confirm || '').trim().toLowerCase() !== req.user.username) {
      throw new ApiError(400, 'Type your username to confirm');
    }
  } else {
    users.confirmPassword(req.user.id, body.password);
  }
  const result = users.removeAccount(req.user.id, { deleteMembers: body.deleteMembers === true });
  sessions.destroy(req, res);
  res.json({ ok: true, ...result });
});

router.get('/login-keys', (req, res) => res.json(mfa.listLoginKeys(req.user.id)));

router.post('/login-keys/challenge', (req, res) => {
  res.json(challenges.issue('enroll', { userId: req.user.id }));
});

router.post('/login-keys', (req, res) => {
  const body = req.body || {};
  const entry = challenges.consume(body.token, 'enroll');
  if (entry.userId !== req.user.id) throw new ApiError(403, 'Challenge belongs to another session');
  const fields = mfa.parseLoginKey(body);
  webauthn.verifyClientData(Buffer.from(String(body.clientDataJSON || ''), 'base64url'), {
    type: 'webauthn.create',
    challenge: entry.challenge,
    hostname: req.hostname,
  });
  res.json(mfa.enrollLoginKey(req.user.id, fields));
});

router.delete('/login-keys/:id', (req, res) => {
  const id = intId(req.params.id);
  users.confirmOwner(req.user.id, (req.body || {}).password);
  mfa.removeLoginKey(req.user.id, id);
  res.json({ ok: true });
});

router.get('/account/mfa', (req, res) => res.json(mfa.status(req.user.id)));

router.post('/account/totp/setup', (req, res) => res.json(mfa.beginTotpSetup(req.user)));

router.post('/account/totp/confirm', (req, res) => {
  mfa.confirmTotpSetup(req.user.id, (req.body || {}).code);
  res.json({ ok: true });
});

router.delete('/account/totp', (req, res) => {
  users.confirmOwner(req.user.id, (req.body || {}).password);
  mfa.disableTotp(req.user.id);
  res.json({ ok: true });
});

router.post('/account/recovery-codes', (req, res) => {
  users.confirmOwner(req.user.id, (req.body || {}).password);
  res.json({ codes: mfa.generateRecoveryCodes(req.user.id) });
});

module.exports = router;
