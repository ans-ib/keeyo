const PRIVATE = ['/api/data', '/api/me', '/api/status'];

export async function forgetOfflineCopy() {
  if (!('caches' in window)) return;
  try {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      await Promise.all(PRIVATE.map((path) => cache.delete(path)));
    }
  } catch {}
}
