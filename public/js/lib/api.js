import { state } from '../state.js';

async function request(path, opts) {
  const init = { method: opts.method || (opts.body ? 'POST' : 'GET') };
  if (opts.body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(opts.body);
  }
  if (opts.keepalive) init.keepalive = true;
  const res = await fetch('/api' + path, init);
  if (res.ok) return res;

  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401 && state.me) {
    state.me = null;
    document.dispatchEvent(new Event('keeyo:signed-out'));
  }
  const err = new Error(data.error || 'Request failed');
  err.status = res.status;
  throw err;
}

export async function api(path, opts = {}) {
  const res = await request(path, opts);
  try {
    return await res.json();
  } catch {
    return {};
  }
}

export async function download(path, opts = {}) {
  const res = await request(path, opts);
  const named = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
  return { blob: await res.blob(), name: named ? named[1] : 'keeyo-download' };
}
