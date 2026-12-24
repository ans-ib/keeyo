'use strict';

const COLUMNS = [
  ['keys', 'image', "image TEXT NOT NULL DEFAULT ''"],
  ['keys', 'credential_id', "credential_id TEXT NOT NULL DEFAULT ''"],
  ['keys', 'public_key', "public_key TEXT NOT NULL DEFAULT ''"],
  ['keys', 'credential_alg', 'credential_alg INTEGER NOT NULL DEFAULT -7'],
  ['keys', 'secret', "secret TEXT NOT NULL DEFAULT ''"],
  ['registrations', 'revoked', 'revoked INTEGER NOT NULL DEFAULT 0'],
  ['keys', 'verified_at', "verified_at TEXT NOT NULL DEFAULT ''"],
  ['keys', 'prf_enabled', 'prf_enabled INTEGER NOT NULL DEFAULT 0'],
  ['users', 'totp_secret', "totp_secret TEXT NOT NULL DEFAULT ''"],
  ['users', 'totp_counter', 'totp_counter INTEGER NOT NULL DEFAULT 0'],
  ['sessions', 'via', "via TEXT NOT NULL DEFAULT 'password'"],
  ['users', 'email', "email TEXT NOT NULL DEFAULT ''"],
  ['keys', 'tag_no', 'tag_no INTEGER NOT NULL DEFAULT 0'],
  ['users', 'last_tag', 'last_tag INTEGER NOT NULL DEFAULT 0'],
  ['keys', 'passkey_slots', 'passkey_slots INTEGER NOT NULL DEFAULT 0'],
  ['users', 'oidc_subject', "oidc_subject TEXT NOT NULL DEFAULT ''"],
];

function ensureColumn(db, table, column, ddl) {
  const existing = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (existing.includes(column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  return true;
}

function numberTags(db, firstRun) {
  if (firstRun) {
    db.exec("UPDATE users SET last_tag = COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'keys'), 0)");
  }
  db.exec(`
    UPDATE keys SET tag_no = id WHERE tag_no = 0
      AND NOT EXISTS (SELECT 1 FROM keys other WHERE other.user_id = keys.user_id AND other.tag_no = keys.id);
    UPDATE users SET last_tag = MAX(last_tag, COALESCE((SELECT MAX(tag_no) FROM keys WHERE user_id = users.id), 0));
  `);
  const bump = db.prepare('UPDATE users SET last_tag = last_tag + 1 WHERE id = ? RETURNING last_tag AS tag');
  const assign = db.prepare('UPDATE keys SET tag_no = ? WHERE id = ?');
  for (const key of db.prepare('SELECT id, user_id AS userId FROM keys WHERE tag_no = 0 ORDER BY id').all()) {
    assign.run(bump.get(key.userId).tag, key.id);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_keys_tag ON keys(user_id, tag_no) WHERE tag_no > 0');
}

function migrate(db) {
  const added = new Set();
  db.exec('BEGIN');
  try {
    for (const [table, column, ddl] of COLUMNS) {
      if (ensureColumn(db, table, column, ddl)) added.add(`${table}.${column}`);
    }
    numberTags(db, added.has('users.last_tag'));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { migrate };
