# Architecture

Keeyo is one Node.js process: a JSON API under `/api` and a static single-page app served from `public/`. There is no build step. Express is the only npm dependency; SQLite comes from Node's built-in `node:sqlite`.

## Layout

```
server/
  index.js          process entry: starts the registry and snapshot loops, listens,
                    closes the database on SIGTERM
  app.js            createApp(): Express wiring and middleware order
  config.js         every environment variable, read once at startup
  db/               connection, schema.sql, additive column migrations,
                    daily snapshots
  lib/              framework-free helpers: validation, errors, scrypt,
                    WebAuthn verification, TOTP, single-use challenges
  middleware/       security headers, cross-site check, session guard, error handler
  auth/             sessions, users, sign-in throttling, second factors,
                    personal access tokens, SSO configuration, OIDC client,
                    addresses trusted for links
  inventory/        keys, services, registrations, catalog, attachments,
                    per-key event log, backup export/import, secret-note reveal
  registry/         FIDO device registry (community list + FIDO MDS), cached on disk
  routes/           one router per resource; parse the request, call the
                    domain module, send the response

public/
  index.html        loads css/ in cascade order and js/main.js as an ES module
  css/              one file per section; order is fixed by index.html
  js/main.js        entry: document-level listeners, service worker, boot
  js/router.js      hash routes, render, refresh
  js/state.js       in-memory state, selectors, sync with the server
  js/lib/           dom helpers, api client, WebAuthn, secret-note crypto,
                    offline copy
  js/ui/            shell, modal, toast, undo, key artwork, service icons
  js/views/         one file per page
  js/forms/         modals that create or edit records, password prompts,
                    backup export and import
  js/data/          built-in device catalog and AAGUID seed
  js/vendor/        qrcode.js (classic script, global `qrcode`)
  sw.js             precache list; VERSION is bumped on every release

test/
  helpers/          test server on a temp database, simulated WebAuthn
                    authenticator, independent TOTP implementation
  *.test.js         one file per area; each file starts its own server
```

## Request path

1. `securityHeaders` runs on every response.
2. Requests under `/api` pass `rejectCrossSite`, then `routes/index.js`.
3. `status`, `sign-in`, `sso` and `email` routers are mounted before `requireAuth`; every router after it can rely on `req.user`. A request may authenticate with the session cookie or an `Authorization: Bearer` access token; token requests carry `req.user.token`, are limited to their scope, and are refused on the session-only paths listed in `routes/index.js` and on the admin routes of the public routers.
4. Routers stay thin. Modules in `auth/` and `inventory/` validate input, run SQL, and write to the event log. Client-facing failures are thrown as `ApiError(status, message)` and turned into JSON by `middleware/error-handler.js`; anything else becomes a 500 with the stack on stderr.

Whatever would weaken an account asks for the password again, even in an open session: turning off a second factor, new recovery codes, a new email address, readable notes in an export, deleting the account. `users.confirmPassword` does the check and throttles it; SSO accounts have no password to ask for.

## Data

- Schema lives in `server/db/schema.sql` and is applied with `IF NOT EXISTS` on every start.
- Columns added after a table first shipped are appended to `server/db/migrations.js`; entries are never edited or reordered.
- Every table that holds user data carries `user_id` with `ON DELETE CASCADE`; every query scopes by it.
- Secret notes are stored either as plain text or as an `enc:v1:` envelope the browser produced with the WebAuthn PRF extension. The server never decrypts an envelope.
- `keys.tag_no` is the printed number (KY-007): unique per user, never reused, kept through export and import. Links and QR codes use it; the API addresses keys by `id`.
- An export is JSON `version: 2` with tag numbers, timestamps, files and logbook. The browser imports the inventory first and then uploads files one at a time, so no request exceeds the 16 MB body limit. Version 1 files still import.
- `db/snapshots.js` writes one `VACUUM INTO` copy a day to `<data>/backups` and then truncates the write-ahead log. `keeyo.db` copied on its own from a running instance can miss everything still in `keeyo.db-wal`.
- Password-reset links use `KEEYO_BASE_URL` or an origin an administrator has opened Keeyo on (`auth/origins.js`). The `Host` header of a request can only pick one of those.

## Front end

- Strict Content-Security-Policy: no inline scripts, no inline handlers. All behaviour is attached with `addEventListener`.
- Modules import each other directly. The cycle between `router.js` and the views is intentional; only function declarations cross it, so evaluation order does not matter.
- `lib/api.js` signals a lost session with a `keeyo:signed-out` event instead of importing the router.
- Deletes with an undo sit in `state.pendingDeletes` until their toast expires. Every server response has them applied again, so a removed row never flashes back.
- `catalog.js` `capacityOf(key)` combines the model's documented limits with the number in the key's FIDO metadata entry, saved as `passkey_slots` when the key is scanned.
- `sw.js` keeps the last `/api/data`, `/api/me` and `/api/status` for offline reading. The first two go on any 401 or when nobody is signed in; `lib/offline-cache.js` clears all three on sign-out.
- Layout is a fixed icon rail (`ui/shell.js`) beside the page; on narrow screens the rail becomes a bottom bar. Settings is a two-column page: grouped nav on the left, stacked sections on the right.
- Theme is light, dark or system, chosen from the rail's account menu and stored as `keeyo-theme`. `css/tokens.css` holds both palettes; `js/theme-init.js` applies the stored choice before first paint.
- Stylesheet order in `index.html`: fonts, tokens, layout, components, overlays, then one file per page area, then print and motion.
- Adding a static file means adding it to `SHELL` in `public/sw.js` and, for modules, a `modulepreload` link in `index.html`.
