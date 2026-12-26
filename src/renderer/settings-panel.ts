// The settings view (Part 8): shortcut, theme, Claude Code tracking, start at login.
// Every change is sent to the main process right away; there's no "Save" button.

import { acceleratorLabel, toAccelerator } from './accelerator.js';

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing from index.html`);
  return el as T;
}

const searchView = byId('search-view');
const settingsView = byId('settings-view');
const hotkeyBtn = byId<HTMLButtonElement>('hotkey-btn');
const hotkeyError = byId('hotkey-error');
const themeSelect = byId<HTMLSelectElement>('theme-select');
const hookToggle = byId<HTMLInputElement>('hook-toggle');
const loginToggle = byId<HTMLInputElement>('login-toggle');
const loginHint = byId('login-hint');
const settingsError = byId('settings-error');
const doneBtn = byId<HTMLButtonElement>('settings-done');

let current: SettingsView | null = null;
let recording = false;
let onClose: () => void = () => {};

// ---------- Showing the current values ----------

function show(view: SettingsView): void {
  current = view;
  if (!recording) hotkeyBtn.textContent = view.hotkeyLabel;
  hotkeyError.textContent = view.hotkeyError ?? '';
  hotkeyError.hidden = view.hotkeyError === null;
  themeSelect.value = view.theme;
  hookToggle.checked = view.hookInstalled;
  loginToggle.checked = view.startAtLogin;
  loginToggle.disabled = !view.startAtLoginAvailable;
  loginHint.textContent = view.startAtLoginAvailable
    ? 'It starts hidden in the tray. Press your shortcut to open it.'
    : 'Available once Promptly is installed.';
}

function showError(message: string | null): void {
  settingsError.textContent = message ?? '';
  settingsError.hidden = message === null;
}

async function update(patch: SettingsPatch): Promise<void> {
  const result = await window.promptly.updateSettings(patch);
  show(result.settings);
  showError(result.error);
}

// ---------- Recording a new shortcut ----------

function startRecording(): void {
  recording = true;
  showError(null);
  hotkeyBtn.classList.add('recording');
  hotkeyBtn.textContent = 'Press keys…';
  window.promptly.setRecordingHotkey(true); // pause the current shortcut while recording
}

function stopRecording(): void {
  if (!recording) return;
  recording = false;
  hotkeyBtn.classList.remove('recording');
  window.promptly.setRecordingHotkey(false); // the saved shortcut works again
  if (current) hotkeyBtn.textContent = current.hotkeyLabel;
}

// While only modifiers are held, show them: "Ctrl+Alt+…"
function partialLabel(e: KeyboardEvent): string {
  const held = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Win'].filter(Boolean);
  return held.length > 0 ? `${held.join('+')}+…` : 'Press keys…';
}

function onHotkeyKeydown(e: KeyboardEvent): void {
  if (!recording) return;
  e.preventDefault();
  e.stopPropagation(); // don't let the window's own shortcuts (Esc, Enter) react

  if (e.key === 'Escape') {
    stopRecording();
    return;
  }

  const accelerator = toAccelerator(e);
  if (!accelerator) {
    hotkeyBtn.textContent = partialLabel(e);
    return;
  }

  stopRecording();
  hotkeyBtn.textContent = acceleratorLabel(accelerator);
  void update({ hotkey: accelerator }); // main checks it; if another app has it, the old one stays
}

// ---------- Opening / closing ----------

export function isSettingsOpen(): boolean {
  return !settingsView.hidden;
}

export async function openSettings(): Promise<void> {
  show(await window.promptly.getSettings());
  showError(null);
  searchView.hidden = true;
  settingsView.hidden = false;
  hotkeyBtn.focus();
}

export function closeSettings(): void {
  stopRecording();
  settingsView.hidden = true;
  searchView.hidden = false;
  onClose();
}

export function initSettings(closeCallback: () => void): void {
  onClose = closeCallback;

  hotkeyBtn.addEventListener('click', () => (recording ? stopRecording() : startRecording()));
  hotkeyBtn.addEventListener('keydown', onHotkeyKeydown);
  hotkeyBtn.addEventListener('blur', stopRecording);

  themeSelect.addEventListener('change', () => {
    void update({ theme: themeSelect.value as SettingsView['theme'] });
  });
  hookToggle.addEventListener('change', () => void update({ hookInstalled: hookToggle.checked }));
  loginToggle.addEventListener('change', () => void update({ startAtLogin: loginToggle.checked }));
  doneBtn.addEventListener('click', closeSettings);

  window.promptly.onOpenSettings(() => void openSettings());
}
