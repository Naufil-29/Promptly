// A tiny log file for problems, so they can be found on other people's computers:
// %APPDATA%\searcher\logs\searcher.log (Help → open it from the tray menu).
// When it passes 1 MB it's renamed to searcher.old.log and a new one starts, so it never grows big.
// Logging itself must never crash the app, so every step is wrapped in try/catch.

import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const MAX_SIZE = 1024 * 1024;

export function logFile(): string {
  return path.join(app.getPath('userData'), 'logs', 'searcher.log');
}

function describe(value: unknown): string {
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  try {
    return typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function write(level: 'ERROR' | 'WARN' | 'INFO', message: string, detail?: unknown): void {
  const line = `${new Date().toISOString()} ${level} ${message}${detail === undefined ? '' : `\n  ${describe(detail)}`}\n`;
  if (level === 'ERROR') console.error(line.trimEnd());
  else console.warn(line.trimEnd());
  try {
    const file = logFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > MAX_SIZE) fs.renameSync(file, file.replace(/\.log$/, '.old.log'));
    } catch {
      // no log file yet
    }
    fs.appendFileSync(file, line);
  } catch {
    // can't write the log (disk full, no permission…): the console message is all we can do
  }
}

export const log = {
  error: (message: string, detail?: unknown): void => write('ERROR', message, detail),
  warn: (message: string, detail?: unknown): void => write('WARN', message, detail),
  info: (message: string, detail?: unknown): void => write('INFO', message, detail),
};
