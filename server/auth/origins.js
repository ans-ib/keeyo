'use strict';

const config = require('../config');
const { db } = require('../db');

const SETTING = 'known_origins';
const MAX_KNOWN = 10;

function parse(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function hostOf(origin) {
  return new URL(origin).host;
}

function known() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTING);
  try {
    const list = JSON.parse(row ? row.value : '[]');
    return Array.isArray(list) ? list.filter(parse) : [];
  } catch {
    return [];
  }
}

function requested(req) {
  const host = req.get('host');
  const url = host && parse(`${req.protocol}://${host}`);
  if (!url) return null;
  const declared = parse(req.get('origin') || '');
  if (declared && declared.host === hostOf(`${declared.protocol}//${host}`)) {
    return { origin: declared.origin, host: declared.host, declared: true };
  }
  return { origin: url.origin, host: url.host, declared: false };
}

function learn(req) {
  if (config.baseUrl) return;
  const seen = requested(req);
  if (!seen) return;
  const list = known();
  const existing = list.find((origin) => hostOf(origin) === seen.host);
  if (existing && (!seen.declared || existing === seen.origin)) return;
  const next = [...list.filter((origin) => origin !== existing), seen.origin].slice(-MAX_KNOWN);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(SETTING, JSON.stringify(next));
}

function available() {
  return !!config.baseUrl || known().length > 0;
}

function forMail(req) {
  if (config.baseUrl) return config.baseUrl;
  const list = known();
  const seen = requested(req);
  return (seen && list.find((origin) => hostOf(origin) === seen.host)) || list[list.length - 1] || '';
}

function forRedirect(req) {
  return config.baseUrl || `${req.protocol}://${req.get('host')}`;
}

module.exports = { learn, available, forMail, forRedirect };
