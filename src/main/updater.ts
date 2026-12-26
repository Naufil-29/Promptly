// Checks GitHub Releases for a newer version. Nothing is downloaded or installed
// without the user clicking: the page shows a banner with "Update" and "Later".

import { app, ipcMain, type BrowserWindow } from 'electron';
import electronUpdater from 'electron-updater';
import { log } from './log.js';

const { autoUpdater } = electronUpdater; // the package is CommonJS, so it's imported this way

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000; // every 6 hours

// beforeInstall: called just before restarting, so the window is allowed to really close
export function setupUpdater(getWindow: () => BrowserWindow | null, beforeInstall: () => void): void {
  let last: UpdateStatus | null = null; // kept so the page can ask for it after a reload

  const send = (status: UpdateStatus): void => {
    last = status;
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('update:status', status);
  };

  autoUpdater.autoDownload = false;        // ask first
  autoUpdater.autoInstallOnAppQuit = true; // a downloaded update installs when the app quits
  autoUpdater.logger = null;               // we log problems ourselves, below

  autoUpdater.on('update-available', (info) => send({ state: 'available', version: info.version }));
  autoUpdater.on('download-progress', (p) => send({ state: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => send({ state: 'ready', version: info.version }));
  autoUpdater.on('error', (error) => {
    log.warn('Update problem', error);
    if (last?.state === 'downloading') send({ state: 'error' }); // only bother the user if they asked for it
  });

  ipcMain.handle('update:get', () => last);
  ipcMain.handle('update:download', async () => {
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      log.warn('Update download failed', error);
      send({ state: 'error' });
    }
  });
  ipcMain.on('update:install', () => {
    beforeInstall();
    autoUpdater.quitAndInstall();
  });

  // Updates only exist for the installed app, not for "npm start"
  if (!app.isPackaged) return;
  const check = (): void => {
    autoUpdater.checkForUpdates().catch((error: unknown) => log.warn('Update check failed', error));
  };
  check();
  setInterval(check, CHECK_EVERY_MS).unref();
}