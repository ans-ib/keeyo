import { refresh, render } from '../router.js';
import { pendingDeletes, state, syncData } from '../state.js';
import { toast } from './toast.js';

const UNDO_WINDOW_MS = 5000;

function send(entry, opts) {
  if (entry.sent) return Promise.resolve();
  entry.sent = true;
  return entry.commit(opts);
}

export async function finishPendingDeletes(opts) {
  await Promise.allSettled([...pendingDeletes].map((entry) => send(entry, opts)));
  pendingDeletes.clear();
}

window.addEventListener('pagehide', () => { finishPendingDeletes({ keepalive: true }); });

window.addEventListener('pageshow', (e) => {
  if (e.persisted && state.me) refresh();
});

export function deleteWithUndo({ label, apply, revert, commit, rerender = render }) {
  const entry = { apply, commit, sent: false };
  pendingDeletes.add(entry);
  apply();
  rerender();

  const timer = setTimeout(async () => {
    if (entry.sent) return;
    let failed = false;
    try {
      await send(entry);
    } catch (err) {
      failed = true;
      toast(err.message, 'error');
    }
    pendingDeletes.delete(entry);
    try {
      await syncData();
    } catch {
      if (failed) revert();
    }
    rerender();
  }, UNDO_WINDOW_MS);

  toast(label, 'success', {
    actionLabel: 'Undo',
    duration: UNDO_WINDOW_MS,
    onAction: () => {
      if (entry.sent) return;
      clearTimeout(timer);
      pendingDeletes.delete(entry);
      revert();
      rerender();
    },
  });
}
