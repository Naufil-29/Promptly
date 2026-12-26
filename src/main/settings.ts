// The user's settings, saved as JSON in Electron's per-user data folder
// (on Windows: %APPDATA%\Promptly\settings.json). A missing or broken file
// just means "use the defaults": settings must never stop the app from starting.

import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export type Theme = 'system' | 'dark' | 'light';

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Settings {
  hotkey: string;              // an Electron accelerator, e.g. "CommandOrControl+Alt+F"
  theme: Theme;
  bounds: WindowBounds | null; // where the window was last; null = let the system place it
}

export const DEFAULT_SETTINGS: Settings = {
  hotkey: 'CommandOrControl+Alt+F',
  theme: 'system',
  bounds: null,
};

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

export function isTheme(value: unknown): value is Theme {
  return value === 'system' || value === 'dark' || value === 'light';
}

function isBounds(value: unknown): value is WindowBounds {
  if (typeof value !== 'object' || value === null) return false;
  const b = value as Record<string, unknown>;
  return ['x', 'y', 'width', 'height'].every((k) => typeof b[k] === 'number' && Number.isFinite(b[k]));
}

// The app used to be called "SearcheR": its settings were in %APPDATA%\searcher.
// They are read once from there if there are no settings under the new name yet.
function readSettingsText(): string {
  try {
    return fs.readFileSync(settingsFile(), 'utf8');
  } catch {
    return fs.readFileSync(path.join(app.getPath('appData'), 'searcher', 'settings.json'), 'utf8');
  }
}

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(readSettingsText()) as Record<string, unknown>;
    // Check every field: the file could have been edited by hand
    return {
      hotkey: typeof raw.hotkey === 'string' && raw.hotkey !== '' ? raw.hotkey : DEFAULT_SETTINGS.hotkey,
      theme: isTheme(raw.theme) ? raw.theme : DEFAULT_SETTINGS.theme,
      bounds: isBounds(raw.bounds) ? raw.bounds : null,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings): void {
  try {
    const file = settingsFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
    fs.renameSync(tmp, file);
  } catch (error) {
    console.warn('Promptly: could not save settings:', error);
  }
}
