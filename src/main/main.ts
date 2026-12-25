import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, Menu, Tray } from 'electron';
import path from 'node:path';
import { listChats, readChat } from '../adapters/claude.js';
import { search, type SearchOptions } from '../core/search.js';
import type { ChatMessage } from '../core/types.js';

// Global hotkey. Not Ctrl+Shift+F: VS Code already uses that for "Search in files",
// and a global shortcut would steal it from VS Code. (Part 8 makes this configurable.)
const HOTKEY = 'CommandOrControl+Alt+F';

let win: BrowserWindow | null = null;
let tray: Tray | null = null; // kept in a variable so it isn't garbage-collected (the icon would vanish)
let isQuitting = false;

// ---------- The chat we're searching (Part 6 will pick it smarter) ----------

let messages: ChatMessage[] = [];
let chatTitle = 'No chat found';

async function loadChat(): Promise<void> {
  const chats = await listChats(process.cwd());
  if (chats.length === 0) return;
  chatTitle = chats[0].title;
  messages = await readChat(chats[0].filePath);
}

// ---------- IPC: requests coming from the page ----------

function registerIpc(): void {
  ipcMain.handle('chat:info', (): ChatInfo => ({
    title: chatTitle,
    messageCount: messages.length,
  }));

  ipcMain.handle('search', (_event, query: unknown, options: unknown) => {
    // Never trust data from the page: check it first
    if (typeof query !== 'string' || typeof options !== 'object' || options === null) {
      return { ok: false, error: 'Bad request' };
    }
    return search(messages, query, options as SearchOptions);
  });

  ipcMain.handle('clipboard:write', async (_event, text: unknown) => {
    if (typeof text === 'string') await clipboard.writeText(text); // async in Electron 45
  });

  ipcMain.on('window:hide', () => hideWindow());
}

// ---------- The window: created once, then only shown and hidden ----------

function createWindow(): void {
  win = new BrowserWindow({
    width: 440,
    height: 560,
    minWidth: 320,
    minHeight: 240,
    frame: false,          // no system title bar: we draw our own
    alwaysOnTop: true,     // float above VS Code
    skipTaskbar: true,     // lives in the tray, not the taskbar
    backgroundColor: '#1e1e1e',
    show: false,           // show only when ready, to avoid a white flash
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
    },
  });

  // Started by "Start at login"? Stay hidden until the hotkey is pressed.
  const startHidden = process.argv.includes('--hidden');
  win.once('ready-to-show', () => {
    if (!startHidden) showWindow();
  });

  // Alt+F4 or the system closing the window: hide instead, so it reopens instantly.
  // Only a real quit (tray menu → Quit) lets it close.
  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideWindow();
    }
  });

  win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
}

async function showWindow(): Promise<void> {
  if (!win) return;
  win.show();
  win.focus();
  // Re-read the chat so new messages are searchable (Part 7 replaces this with live updates)
  await loadChat();
  win.webContents.send('window:shown');
}

function hideWindow(): void {
  win?.hide();
}

// Hotkey / tray click: open it, focus it if it's open but behind, or hide it if it's in front
function toggleWindow(): void {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) hideWindow();
  else showWindow();
}

// ---------- Global hotkey ----------

function registerHotkey(): void {
  const ok = globalShortcut.register(HOTKEY, toggleWindow);
  if (!ok) {
    // Another app already owns this key combination
    console.warn(`SearcheR: could not register ${HOTKEY}, it's used by another app.`);
  }
}

// ---------- Tray icon ----------

function createTray(): void {
  // Electron picks tray@2x.png automatically on high-DPI screens
  tray = new Tray(path.join(import.meta.dirname, '../../assets/tray.png'));
  tray.setToolTip(`SearcheR (${HOTKEY.replace('CommandOrControl', 'Ctrl')})`);
  tray.on('click', toggleWindow);
  updateTrayMenu();
}

function updateTrayMenu(): void {
  if (!tray) return;

  const menu = Menu.buildFromTemplate([
    { label: 'Open SearcheR', accelerator: HOTKEY, click: () => showWindow() },
    { type: 'separator' },
    {
      // Only works for the installed app: in development, Windows would start
      // a bare Electron instead of SearcheR. (Part 9 builds the installer.)
      label: app.isPackaged ? 'Start at login' : 'Start at login (after install)',
      type: 'checkbox',
      enabled: app.isPackaged,
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] });
      },
    },
    { type: 'separator' },
    { label: 'Quit SearcheR', click: () => app.quit() },
  ]);

  tray.setContextMenu(menu);
}

// ---------- Start ----------

// Only one SearcheR at a time. A second launch just shows the first one's window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(async () => {
    registerIpc();
    await loadChat();
    createWindow();
    createTray();
    registerHotkey();
  });

  app.on('before-quit', () => {
    isQuitting = true; // lets the window's close handler allow the real close
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll(); // give the hotkey back to the system
  });

  // Keep running in the tray when the window is gone (the default would quit)
  app.on('window-all-closed', () => {});
}
