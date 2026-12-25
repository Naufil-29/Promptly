import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  Tray,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { listChatsInDir, listProjectDirs, projectPathOf } from '../adapters/claude.js';
import { makeSnippet, search, type SearchHit, type SearchOptions } from '../core/search.js';
import { ALL_CHATS, ChatState } from './chat-state.js';
import { getFocusedWindowTitle } from './focused-window.js';
import { installHook, isHookInstalled, SEARCHER_DIR, uninstallHook } from './hook-installer.js';
import { isTheme, loadSettings, saveSettings, type Settings, type Theme, type WindowBounds } from './settings.js';
import { pickChat } from './tracker.js';

const HOOK_SOURCE = path.join(import.meta.dirname, '../hooks/claude-hook.cjs');

let settings: Settings; // loaded at startup (Part 8)
let win: BrowserWindow | null = null;
let tray: Tray | null = null; // kept in a variable so it isn't garbage-collected (the icon would vanish)
let isQuitting = false;

// "CommandOrControl+Alt+F" → "Ctrl+Alt+F"
function hotkeyLabel(accelerator = settings.hotkey): string {
  return accelerator.replace('CommandOrControl', 'Ctrl').replace('Super', 'Win');
}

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
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    fs.mkdirSync(SEARCHER_DIR, { recursive: true });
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
    projectDir: chat.projectDir ?? '',
    chats: chat.chats.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt.toISOString() })),
    selectedId: chat.selectedId,
    reason: chat.reason,
    messageCount: chat.messages.length,
    hookInstalled,
    hotkeyLabel: hotkeyLabel(),
  };
}

// Every project that has chats, newest first, for the project dropdown
async function listProjects(): Promise<ProjectSummary[]> {
  const dirs = (await listProjectDirs())
    .filter((p) => p.lastActive > 0)
    .sort((a, b) => b.lastActive - a.lastActive);
  const found = await Promise.all(dirs.map(async (p) => ({ p, fullPath: await projectPathOf(p.dir) })));

  // "SearcheR", or the raw folder name if no chat says where it ran
  const shortName = (x: (typeof found)[number]): string => (x.fullPath ? path.basename(x.fullPath) : x.p.name);
  const seen = new Map<string, number>();
  for (const x of found) seen.set(shortName(x), (seen.get(shortName(x)) ?? 0) + 1);

  return found.map((x) => {
    let name = shortName(x);
    // Two projects with the same name in different places: add the parent folder, e.g. "app (work)"
    if ((seen.get(name) ?? 0) > 1 && x.fullPath) name += ` (${path.basename(path.dirname(x.fullPath))})`;
    return { dir: x.p.dir, name, fullPath: x.fullPath, lastActive: new Date(x.p.lastActive).toISOString() };
  });
}

// ---------- Search (Part 8: send summaries, full text only on request) ----------

// The page only needs a short summary of each hit. Sending every full message
// (and every match position) for a common word like "the" in a huge chat
// meant tens of MB per key press, and froze the page.
// Exact hits first, then similar ones (with their score)
type ListedHit = SearchHit & { similar?: { matched: number; total: number } };
let lastHits: ListedHit[] = [];
let lastSearchId = 0;

function runSearch(query: string, options: SearchOptions): SearchSummary {
  const id = ++lastSearchId;
  const result = search(chat.messages, query, options);
  if (!result.ok) {
    lastHits = [];
    return { ok: false, error: result.error, searchId: id };
  }
  lastHits = [
    ...result.hits,
    ...result.similar.map((s) => ({
      message: s.message,
      ranges: s.ranges,
      snippet: makeSnippet(s.message.text, s.ranges),
      similar: { matched: s.matched, total: s.total },
    })),
  ];
  return {
    ok: true,
    searchId: id,
    totalMatches: result.totalMatches,
    hits: lastHits.map((hit) => ({
      id: hit.message.id,
      role: hit.message.role,
      time: hit.message.time,
      chatTitle: hit.message.chatTitle,
      snippet: hit.snippet,
      matchCount: hit.ranges.length,
      similar: hit.similar,
    })),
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

// ---------- Settings (Part 8) ----------

let hotkeyError: string | null = null; // shown in the settings panel when the hotkey isn't working

function settingsView(): SettingsView {
  return {
    hotkey: settings.hotkey,
    hotkeyLabel: hotkeyLabel(),
    hotkeyError,
    theme: settings.theme,
    startAtLogin: app.getLoginItemSettings().openAtLogin,
    startAtLoginAvailable: app.isPackaged,
    hookInstalled,
  };
}

function setTheme(theme: Theme): void {
  settings.theme = theme;
  // The page's CSS follows this through `prefers-color-scheme`
  nativeTheme.themeSource = theme;
  win?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#ffffff');
}

function setStartAtLogin(enabled: boolean): void {
  // Only works for the installed app: in development, Windows would start
  // a bare Electron instead of SearcheR. (Part 9 builds the installer.)
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
}

function registerSettingsIpc(): void {
  ipcMain.handle('settings:get', () => settingsView());

  ipcMain.handle('settings:set', async (_event, patch: unknown): Promise<SettingsResult> => {
    if (typeof patch !== 'object' || patch === null) {
      return { error: 'Bad request', settings: settingsView() };
    }
    const p = patch as Record<string, unknown>;
    let error: string | null = null;

    if (typeof p.hotkey === 'string') error = changeHotkey(p.hotkey);
    if (isTheme(p.theme)) setTheme(p.theme);
    if (typeof p.startAtLogin === 'boolean') setStartAtLogin(p.startAtLogin);
    if (typeof p.hookInstalled === 'boolean') error = (await setHook(p.hookInstalled)) ?? error;

    saveSettings(settings);
    updateTrayMenu();
    return { error, settings: settingsView() };
  });

  // While the user records a new shortcut, the current one must not fire (it would hide the window)
  ipcMain.on('hotkey:recording', (_event, recording: unknown) => {
    if (recording === true) globalShortcut.unregisterAll();
    else registerHotkey();
  });
}

// ---------- IPC: requests coming from the page ----------

function registerIpc(): void {
  ipcMain.handle('chat:info', () => chatInfo());

  ipcMain.handle('chat:select', async (_event, id: unknown) => {
    if (typeof id !== 'string' || !chat.projectDir) return;
    if (id !== ALL_CHATS && !chat.chats.some((c) => c.id === id)) return;
    await chat.open(chat.projectDir, id, 'manual');
  });

  // Another project, picked from the dropdown: open its newest chat.
  // It counts as picked by hand, so the hook won't switch away from it while you're looking.
  ipcMain.handle('projects:list', () => listProjects());

  ipcMain.handle('project:select', async (_event, dir: unknown) => {
    if (typeof dir !== 'string') return;
    if (!(await listProjectDirs()).some((p) => p.dir === dir)) return; // only real project folders
    const chats = await listChatsInDir(dir);
    await chat.open(dir, chats[0]?.id ?? ALL_CHATS, 'manual');
  });

  ipcMain.handle('search', (_event, query: unknown, options: unknown): SearchSummary => {
    // Never trust data from the page: check it first
    if (typeof query !== 'string' || typeof options !== 'object' || options === null) {
      return { ok: false, error: 'Bad request', searchId: 0 };
    }
    return runSearch(query, options as SearchOptions);
  });

  // The full text of one hit, when the user selects it
  ipcMain.handle('search:detail', (_event, searchId: unknown, index: unknown): HitDetail | null => {
    if (searchId !== lastSearchId || typeof index !== 'number') return null; // an old search
    const hit = lastHits[index];
    return hit ? { text: hit.message.text, ranges: hit.ranges } : null;
  });

  ipcMain.handle('clipboard:write', async (_event, text: unknown) => {
    if (typeof text === 'string') await clipboard.writeText(text); // async in Electron 45
  });

  ipcMain.handle('hook:install', () => setHook(true));

  ipcMain.on('window:hide', () => hideWindow());

  registerSettingsIpc();
}

// ---------- The window: created once, then only shown and hidden ----------

// A saved position is only used if it's still on a connected screen
// (the user may have unplugged the monitor it was on)
function isOnScreen(bounds: WindowBounds): boolean {
  return screen.getAllDisplays().some(({ workArea: a }) =>
    bounds.x < a.x + a.width && bounds.x + bounds.width > a.x &&
    bounds.y < a.y + a.height && bounds.y + 40 > a.y, // the title bar must be reachable
  );
}

function createWindow(): void {
  const saved = settings.bounds && isOnScreen(settings.bounds) ? settings.bounds : null;

  win = new BrowserWindow({
    width: 900,            // wide: results on the left, the message on the right
    height: 580,
    minWidth: 320,
    minHeight: 240,
    frame: false,          // no system title bar: we draw our own
    alwaysOnTop: true,     // float above VS Code
    skipTaskbar: true,     // lives in the tray, not the taskbar
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#ffffff',
    show: false,           // show only when ready, to avoid a white flash
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
    },
  });

  // Put it back where it was
  if (saved) win.setContentBounds(saved);

  // Started by "Start at login"? Stay hidden until the hotkey is pressed.
  const startHidden = process.argv.includes('--hidden');
  win.once('ready-to-show', () => {
    if (!startHidden) showWindow(lastFocusedTitle);
  });

  // Remember where the window is, a moment after the user stops moving/resizing it.
  // Changes of 1–2 px are ignored: on scaled displays (e.g. 125%) Windows rounds the size
  // a little differently each time, and saving that made the window grow on every start.
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const near = (a: WindowBounds, b: WindowBounds): boolean =>
    (['x', 'y', 'width', 'height'] as const).every((k) => Math.abs(a[k] - b[k]) <= 2);
  const rememberBounds = (): void => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win) return;
      const now = win.getContentBounds();
      if (settings.bounds && near(now, settings.bounds)) return; // only rounding, not a real move
      settings.bounds = now;
      saveSettings(settings);
    }, 400);
  };
  win.on('moved', rememberBounds);
  win.on('resized', rememberBounds);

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
  // Picking the chat can take a moment with big chats: the page shows its loading screen meanwhile
  win.webContents.send('chat:loading');
  try {
    await autoSelect(focusedTitle);
  } finally {
    win.webContents.send('window:shown');
  }
}

function hideWindow(): void {
  win?.hide();
}

async function openSettings(): Promise<void> {
  await showWindow(null);
  win?.webContents.send('settings:open');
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

function tryRegister(accelerator: string): boolean {
  try {
    return globalShortcut.register(accelerator, toggleWindow);
  } catch {
    return false; // not a valid shortcut
  }
}

// (Re-)register the saved hotkey
function registerHotkey(): void {
  globalShortcut.unregisterAll();
  hotkeyError = tryRegister(settings.hotkey)
    ? null
    : `${hotkeyLabel()} is already used by another app. Pick a different shortcut.`;
}

// Switch to a new hotkey. If it can't be registered, keep the old one.
function changeHotkey(accelerator: string): string | null {
  globalShortcut.unregisterAll();
  if (tryRegister(accelerator)) {
    settings.hotkey = accelerator;
    hotkeyError = null;
    tray?.setToolTip(`SearcheR (${hotkeyLabel()})`);
    return null;
  }
  registerHotkey(); // put the old one back
  return `${hotkeyLabel(accelerator)} couldn't be used: another app already has it.`;
}

// ---------- Tray icon ----------

function createTray(): void {
  // Electron picks tray@2x.png automatically on high-DPI screens
  tray = new Tray(path.join(import.meta.dirname, '../../assets/tray.png'));
  tray.setToolTip(`SearcheR (${hotkeyLabel()})`);
  tray.on('click', toggleWindow);
  updateTrayMenu();
}

function updateTrayMenu(): void {
  if (!tray) return;

  const menu = Menu.buildFromTemplate([
    { label: 'Open SearcheR', accelerator: settings.hotkey, click: () => showWindow(null) },
    { label: 'Settings…', click: () => openSettings() },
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
      label: app.isPackaged ? 'Start at login' : 'Start at login (after install)',
      type: 'checkbox',
      enabled: app.isPackaged,
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => setStartAtLogin(item.checked),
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

    settings = loadSettings();
    nativeTheme.themeSource = settings.theme;
    hookInstalled = await isHookInstalled();

    registerIpc();
    await autoSelect(lastFocusedTitle);
    watchActiveFile();
    createWindow();
    createTray();
    registerHotkey();
    if (hotkeyError) console.warn(`SearcheR: ${hotkeyError}`);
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
