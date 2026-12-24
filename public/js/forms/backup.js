import { api, download } from '../lib/api.js';
import { $, esc, saveFile } from '../lib/dom.js';
import { refresh } from '../router.js';
import { state } from '../state.js';
import { confirmDialog, openModal } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { finishPendingDeletes } from '../ui/undo.js';

const EXPORT_URL = '/api/export';

const counted = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const listOf = (value) => (Array.isArray(value) ? value : []);

export async function exportBackup() {
  const notes = state.keys.filter((k) => k.hasSecret && !k.secretEncrypted).length;
  if (!notes) {
    location.href = EXPORT_URL;
    return;
  }
  const what = notes === 1 ? 'One secret note is' : `${notes} secret notes are`;
  const them = notes === 1 ? 'it' : 'them';

  if (state.me.sso) {
    const ok = await confirmDialog({
      title: 'Export without notes?',
      message: `${what} stored readable. Single sign-on accounts have no password to confirm with, so the file leaves ${them} out.`,
      confirmLabel: 'Export',
      danger: false,
    });
    if (ok) location.href = EXPORT_URL;
    return;
  }

  openModal({
    title: 'Export backup',
    submitLabel: 'Export with notes',
    bodyHTML: `
      <p class="confirm-text">${what} stored readable, not encrypted by the key. Enter your password to include ${them}. Anyone who opens the file can then read ${them}.</p>
      <div class="field"><label>Your password</label>
        <input type="password" name="password" autocomplete="current-password" required></div>`,
    extraFootHTML: `<a class="btn btn-ghost left" href="${EXPORT_URL}" data-close>Leave ${them} out</a>`,
    onSubmit: async (form) => {
      const { blob, name } = await download('/export', { method: 'POST', body: { password: form.password.value } });
      saveFile(blob, name);
    },
  });
}

function summaryHTML(name, data, files) {
  const contents = [
    counted(data.keys.length, 'key'),
    counted(listOf(data.services).length, 'service'),
    counted(listOf(data.registrations).length, 'registration'),
    counted(files.length, 'file'),
  ].join(', ');
  const notes = [`<b>${esc(name)}</b> holds ${contents}. Importing it <b>replaces everything in your register</b>.`];
  if (!Array.isArray(data.attachments)) {
    notes.push('It comes from an older Keeyo that left out files and logbook entries, so <b>your current ones will be deleted</b>.');
  }
  const omitted = data.keys.filter((k) => k && k.secretOmitted).length;
  if (omitted) {
    notes.push(`${omitted === 1 ? 'One secret note was' : `${omitted} secret notes were`} left out when it was exported. A note survives only if the same paired key is in your register now.`);
  }
  return notes.map((text) => `<p class="confirm-text">${text}</p>`).join('');
}

async function restoreFiles(files, keyIds, onProgress) {
  const failed = [];
  for (const [i, file] of files.entries()) {
    onProgress(i + 1);
    try {
      await api(`/keys/${keyIds[file.keyId]}/attachments`, {
        body: { name: file.name, mime: file.mime, data: file.data, createdAt: file.createdAt, restore: true },
      });
    } catch {
      failed.push(file.name);
    }
  }
  return failed;
}

function gapsModal(notesMissing, failed) {
  openModal({
    title: 'Imported, with gaps',
    submitLabel: 'Close',
    bodyHTML: `
      ${notesMissing ? `<p class="confirm-text">${counted(notesMissing, 'secret note')} could not be restored. Open the key and set it again.</p>` : ''}
      ${failed.length ? `<p class="confirm-text">These files could not be restored:</p><p class="small">${failed.map(esc).join('<br>')}</p>` : ''}`,
    onSubmit: async () => {},
  });
}

export async function importBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast('That file is not valid JSON', 'error');
    return;
  }
  if (!data || data.app !== 'keeyo' || !Array.isArray(data.keys)) {
    toast('That does not look like a Keeyo backup file', 'error');
    return;
  }
  const files = listOf(data.attachments);

  openModal({
    title: 'Import backup?',
    submitLabel: 'Replace my data',
    danger: true,
    bodyHTML: summaryHTML(file.name, data, files),
    onSubmit: async (form) => {
      const button = $('button[type=submit]', form);
      form.busyHint = 'Still importing — keep this page open';
      try {
        await finishPendingDeletes();
        const { keyIds, notesMissing } = await api('/import', { body: { data: { ...data, attachments: [] } } });
        const failed = await restoreFiles(files, keyIds, (n) => {
          button.textContent = `Restoring file ${n} of ${files.length}…`;
        });
        refresh();
        if (notesMissing || failed.length) gapsModal(notesMissing, failed);
        else toast('Backup imported');
      } finally {
        form.busyHint = '';
      }
    },
  });
}
