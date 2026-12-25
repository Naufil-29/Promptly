import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { search, type SearchOptions } from '../core/search.js';
import { ALL_CHATS, ChatState } from './chat-state.js';
import { getFocusedWindowTitle } from './focused-window.js';
import { installHook, isHookInstalled, SEARCHER_DIR, uninstallHook } from './hook-installer.js';
import { pickChat } from './tracker.js';

// Global hotkey. Not Ctrl+Shift+F: VS Code already uses that for "Search in files",
// and a global shortcut would steal it from VS Code. (Part 8 makes this configurable.)
const HOTKEY = 'CommandOrControl+Alt+F';
const HOOK_SOURCE = path.join(import.meta.dirname, '../hooks/claude-hook.cjs');

let win: BrowserWindow | null = null;
let tray: Tray | null = null; // kept in a variable so it isn't garbage-collected (the icon would vanish)
let isQuitting = false;

// ---------- Which chat we're searching (Part 6) ----------

const chat = new ChatState(() => notifyChatUpdated()); // called when the chat file grows (Part 7)

let lastAutoPick: string | null = null;     // the chat file the signals picked last time
let lastFocusedTitle: string | null = null; // the window the user came from

// Ask the tracker which chat the user means, and switch to it.
// If the user picked a chat by hand, keep it, unless the signals now point somewhere new.
async function autoSelect(focusedTitle: string | null): Promise<boolean> {
  const pick = await pickChat(focusedTitle);
  if (!pick) return false;
  if (chat.reason === 'manual' && pick.filePath === lastAutoPick) return false;
  if (pick.filePath === chat.selectedFilePath && chat.reason !== 'manual') {
    chat.reason = pick.reason; // same chat, maybe now confirmed by the hook
    return false;
  }

  lastAutoPick = pick.filePath;
  await chat.open(pick.projectDir, path.basename(pick.filePath, '.jsonl'), pick.reason);
  return true;
}

function notifyChatUpdated(): void {
  win?.webContents.send('chat:updated');
}

// The hook rewrote ~/.searcher/active.json: you typed in (or opened) a chat.
// While the window is open, follow it, unless you picked a chat by hand.
function watchActiveFile(): void {
  fs.mkdirSync(SEARCHER_DIR, { recursive: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    fs.watch(SEARCHER_DIR, (_event, filename) => {
      if (filename?.toString() !== 'active.json') return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!win?.isVisible() || chat.reason === 'manual') return;
        if (await autoSelect(lastFocusedTitle)) notifyChatUpdated();
      }, 200);
    });
  } catch {
    // can't watch: the active chat is still checked every time the window opens
  }
}

function chatInfo(): ChatInfo {
  return {
    projectName: chat.projectName,
    chats: chat.chats.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt.toISOString() })),
    selectedId: chat.selectedId,
    reason: chat.reason,
    messageCount: chat.messages.length,
    hookInstalled: hookInstalled,
  };
}

// ---------- Claude Code hook ----------

let hookInstalled = false;

async function setHook(enabled: boolean): Promise<string | null> {
  try {
    if (enabled) await installHook(HOOK_SOURCE);
    else await uninstallHook();
    hookInstalled = await isHookInstalled();
    updateTrayMenu();
    notifyChatUpdated();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

// ---------- IPC: requests coming from the page ----------

function registerIpc(): void {
  ipcMain.handle('chat:info', () => chatInfo());

  ipcMain.handle('chat:select', async (_event, id: unknown) => {
    if (typeof id !== 'string' || !chat.projectDir) return;
    if (id !== ALL_CHATS && !chat.chats.some((c) => c.id === id)) return;
    await chat.open(chat.projectDir, id, 'manual');
  });

  ipcMain.handle('search', (_event, query: unknown, options: unknown) => {
    // Never trust data from the page: check it first
    if (typeof query !== 'string' || typeof options !== 'object' || options === null) {
      return { ok: false, error: 'Bad request' };
    }
    return search(chat.messages, query, options as SearchOptions);
  });

  ipcMain.handle('clipboard:write', async (_event, text: unknown) => {
    if (typeof text === 'string') await clipboard.writeText(text); // async in Electron 45
  });

  ipcMain.handle('hook:install', () => setHook(true));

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
    if (!startHidden) showWindow(lastFocusedTitle);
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

// focusedTitle = the window the user was in before SearcheR opened (null if unknown)
async function showWindow(focusedTitle: string | null): Promise<void> {
  if (!win) return;
  lastFocusedTitle = focusedTitle;
  win.show();
  win.focus();
  await autoSelect(focusedTitle);
  win.webContents.send('window:shown');
}

function hideWindow(): void {
  win?.hide();
}

// The window the user is in, ignoring SearcheR's own window
function userWindowTitle(): string | null {
  const title = getFocusedWindowTitle();
  return title && title !== win?.getTitle() ? title : null;
}

// Hotkey / tray click: open it, focus it if it's open but behind, or hide it if it's in front
function toggleWindow(): void {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) {
    hideWindow();
    return;
  }
  // Read the focused window BEFORE showing ours, or we'd just read our own title
  showWindow(userWindowTitle());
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
    { label: 'Open SearcheR', accelerator: HOTKEY, click: () => showWindow(null) },
    { type: 'separator' },
    {
      label: 'Track active Claude Code chat',
      type: 'checkbox',
      checked: hookInstalled,
      click: async (item) => {
        const error = await setHook(item.checked);
        await dialog.showMessageBox({
          type: error ? 'error' : 'info',
          title: 'SearcheR',
          message: error
            ? `Couldn't update Claude Code's settings:\n${error}`
            : item.checked
              ? 'Connected to Claude Code.\n\nRestart your open Claude Code chats so they start telling SearcheR which chat you are in.'
              : 'Disconnected from Claude Code.',
        });
      },
    },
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
  app.on('second-instance', () => showWindow(null));

  app.whenReady().then(async () => {
    // Whatever was focused when SearcheR started (usually the editor you ran it from)
    lastFocusedTitle = userWindowTitle();
    hookInstalled = await isHookInstalled();

    registerIpc();
    await autoSelect(lastFocusedTitle);
    watchActiveFile();
    createWindow();
    createTray();
    registerHotkey();
  });

  app.on('before-quit', () => {
    isQuitting = true; // lets the window's close handler allow the real close
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll(); // give the hotkey back to the system
    chat.dispose();
  });

  // Keep running in the tray when the window is gone (the default would quit)
  app.on('window-all-closed', () => {});
}
