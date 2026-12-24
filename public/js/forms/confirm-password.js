import { state } from '../state.js';
import { openModal } from '../ui/modal.js';

const FIELD = `
  <div class="field"><label>Your password</label>
    <input type="password" name="password" autocomplete="current-password" required></div>`;

export function confirmWithPassword({ title, message, confirmLabel, danger = true, run }) {
  openModal({
    title,
    submitLabel: confirmLabel,
    danger,
    bodyHTML: `<p class="confirm-text">${message}</p>${state.me.sso ? '' : FIELD}`,
    onSubmit: (form) => run(form.password ? form.password.value : undefined),
  });
}
