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
  shell,
  Tray,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { listChatsInDir, listProjectDirs, projectPathOf } from '../adapters/claude.js';
import { buildRegex, makeSnippet, search, type SearchHit, type SearchOptions } from '../core/search.js';
import { ALL_CHATS, ChatState } from './chat-state.js';
import { getFocusedWindowTitle } from './focused-window.js';
import { hasLegacyHook, installHook, isHookInstalled, LEGACY_DIR, PROMPTLY_DIR, uninstallHook } from './hook-installer.js';
import { log, logFile } from './log.js';
import { RegexSearcher } from './search/regex-search.js';
import { isTheme, loadSettings, saveSettings, type Settings, type Theme, type WindowBounds } from './settings.js';
import { pickChat } from './tracker.js';
import { setupUpdater } from './updater.js';

const HOOK_SOURCE = path.join(import.meta.dirname, '../hooks/claude-hook.cjs');

// ---------- Safety net ----------
// Any error nobody caught ends up here: it's written to the log file instead of crashing the app
// or showing Electron's "A JavaScript error occurred" box. The app keeps running.
process.on('uncaughtException', (error) => log.error('Uncaught error', error));
process.on('unhandledRejection', (reason) => log.error('Unhandled promise rejection', reason));

let settings: Settings; // loaded at startup (Part 8)
let win: BrowserWindow | null = null;
let tray: Tray | null = null; // kept in a variable so it isn't garbage-collected (the icon would vanish)
let isQuitting = false;

// Send a message to the page, but only if the window still exists
// (during Quit it's already gone, and sending to it would throw)
function send(channel: string): void {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel);
}

// Chat switches (hook, hotkey, dropdowns) run one at a time, so two can never mix
let chatLock: Promise<unknown> = Promise.resolve();
function withChatLock<T>(work: () => Promise<T>): Promise<T> {
  const run = chatLock.then(work, work);
  chatLock = run.catch(() => {});
  return run;
}

// "CommandOrControl+Alt+F" → "Ctrl+Alt+F"
function hotkeyLabel(accelerator = settings.hotkey): string {
  return accelerator.replace('CommandOrControl', 'Ctrl').replace('Super', 'Win');
}

// ---------- Which chat we're searching (Part 6) ----------

// notifyChatUpdated: called when the chat file grows (Part 7)
const chat = new ChatState(() => notifyChatUpdated(), (error) => log.warn('Live update failed (retried on the next change)', error));

let lastAutoPick: string | null = null;     // the chat file the signals picked last time
let lastFocusedTitle: string | null = null; // the window the user came from

// Ask the tracker which chat the user means, and switch to it.
// If the user picked a chat by hand, keep it, unless the signals now point somewhere new.
function autoSelect(focusedTitle: string | null): Promise<boolean> {
  return withChatLock(() => autoSelectNow(focusedTitle));
}

async function autoSelectNow(focusedTitle: string | null): Promise<boolean> {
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
  send('chat:updated');
}

// The hook rewrote ~/.promptly/active.json: you typed in (or opened) a chat.
// While the window is open, follow it, unless you picked a chat by hand.
let activeWatcher: fs.FSWatcher | null = null;

function watchActiveFile(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    fs.mkdirSync(PROMPTLY_DIR, { recursive: true });
    activeWatcher = fs.watch(PROMPTLY_DIR, (_event, filename) => {
      if (filename?.toString() !== 'active.json') return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!win || win.isDestroyed() || !win.isVisible() || chat.reason === 'manual') return;
        try {
          if (await autoSelect(lastFocusedTitle)) notifyChatUpdated();
        } catch (error) {
          log.warn('Following the active chat failed', error);
        }
      }, 200);
    });
    activeWatcher.on('error', (error) => {
      log.warn('Stopped watching ~/.promptly', error);
      activeWatcher?.close();
      activeWatcher = null;
    });
  } catch (error) {
    // can't watch: the active chat is still checked every time the window opens
    log.warn('Could not watch ~/.promptly', error);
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

  // "my-app", or the raw folder name if no chat says where it ran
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

// Regex searches run in a background thread that is stopped if it takes too long (Part: hardening)
const regexSearcher = new RegexSearcher();

async function runSearch(query: string, options: SearchOptions): Promise<SearchSummary> {
  const id = ++lastSearchId;
  let result: ReturnType<typeof search>;
  if (options.useRegex && query.trim() !== '') {
    try {
      buildRegex(query, options); // a broken regex is reported right away (compiling it is always fast)
      const regex = await regexSearcher.search(chat.messages, query, options);
      result = regex.ok ? { ...regex, similar: [] } : regex;
    } catch {
      result = { ok: false, error: 'Invalid regular expression' };
    }
  } else {
    // Plain text can't be "catastrophic": search right here (fast, ~0.15 s for 20,000 messages)
    result = search(chat.messages, query, options);
  }
  if (id !== lastSearchId) return { ok: false, error: 'Cancelled', searchId: id }; // a newer search started

  if (!result.ok) {
    lastHits = [];
    return { ok: false, error: result.error, searchId: id };
  }
  lastHits = [
    ...result.hits,
    ...result.similar.map((s) => ({
      message: s.message,
      ranges: s.ranges,
      count: s.ranges.length,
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
      matchCount: hit.count,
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
    startAtLogin: app.getLoginItemSettings({ args: LOGIN_ARGS }).openAtLogin,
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

// Windows only reports "on" when it is asked with the same arguments that were saved
const LOGIN_ARGS = ['--hidden'];

function setStartAtLogin(enabled: boolean): void {
  // Only works for the installed app: in development, Windows would start
  // a bare Electron instead of Promptly. (Part 9 builds the installer.)
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: enabled, args: LOGIN_ARGS });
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

  ipcMain.handle('chat:select', (_event, id: unknown) =>
    withChatLock(async () => {
      if (typeof id !== 'string' || !chat.projectDir) return;
      if (id !== ALL_CHATS && !chat.chats.some((c) => c.id === id)) return;
      await chat.open(chat.projectDir, id, 'manual');
    }),
  );

  // Another project, picked from the dropdown: open its newest chat.
  // It counts as picked by hand, so the hook won't switch away from it while you're looking.
  ipcMain.handle('projects:list', () => listProjects());

  ipcMain.handle('project:select', (_event, dir: unknown) =>
    withChatLock(async () => {
      if (typeof dir !== 'string') return;
      if (!(await listProjectDirs()).some((p) => p.dir === dir)) return; // only real project folders
      const chats = await listChatsInDir(dir);
      await chat.open(dir, chats[0]?.id ?? ALL_CHATS, 'manual');
    }),
  );

  ipcMain.handle('search', async (_event, query: unknown, options: unknown): Promise<SearchSummary> => {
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

// The size on first start: just wide enough for results on the left and the message on the right
const DEFAULT_WIDTH = 640;
const DEFAULT_HEIGHT = 460;

function createWindow(): void {
  const saved = settings.bounds && isOnScreen(settings.bounds) ? settings.bounds : null;

  win = new BrowserWindow({
    // The saved place and size go in here, not in a later call: moving a window to a
    // monitor with a different scaling (e.g. 125% → 100%) after it is created makes
    // Windows resize it, so it got smaller on every start.
    ...(saved ?? { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }),
    useContentSize: true,
    minWidth: 420,
    minHeight: 240,
    frame: false,          // no system title bar: we draw our own
    alwaysOnTop: true,     // float above VS Code
    skipTaskbar: true,     // lives in the tray, not the taskbar
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#ffffff',
    show: false,           // show only when ready, to avoid a white flash
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/preload.cjs'),
    },
  });

  // Safety net: if Windows still gave it another size, ask once more (now it is on the right monitor)
  if (saved) {
    const got = win.getContentBounds();
    if (Math.abs(got.width - saved.width) > 2 || Math.abs(got.height - saved.height) > 2) win.setContentBounds(saved);
  }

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

  // The page must stay Promptly's page: a file dropped on the window, or any link, would
  // otherwise replace it. New windows are refused too.
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Ctrl + mouse wheel would zoom the page and break the layout: keep it at 100%
  win.webContents.on('zoom-changed', () => win?.webContents.setZoomLevel(0));
  // (pinch zoom too; this only works once the page has loaded, and again after every reload)
  win.webContents.on('did-finish-load', () => {
    win?.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  });

  // If the page crashes (out of memory, GPU driver problem…), load it again instead of
  // leaving an empty window
  win.webContents.on('render-process-gone', (_event, details) => {
    log.error('The window crashed', details);
    if (!isQuitting && details.reason !== 'clean-exit') win?.reload();
  });
  win.webContents.on('unresponsive', () => log.warn('The window stopped responding'));

  win.on('closed', () => {
    win = null;
  });

  void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
}

// focusedTitle = the window the user was in before Promptly opened (null if unknown)
async function showWindow(focusedTitle: string | null): Promise<void> {
  if (!win) return;
  lastFocusedTitle = focusedTitle;
  win.show();
  win.focus();
  // Picking the chat can take a moment with big chats: the page shows its loading screen meanwhile
  send('chat:loading');
  try {
    await autoSelect(focusedTitle);
  } catch (error) {
    log.warn('Picking the active chat failed', error); // the window still opens, on the last chat
  } finally {
    send('window:shown');
  }
}

function hideWindow(): void {
  win?.hide();
}

async function openSettings(): Promise<void> {
  await showWindow(null);
  send('settings:open');
}

// The window the user is in, ignoring Promptly's own window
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
    tray?.setToolTip(`Promptly (${hotkeyLabel()})`);
    return null;
  }
  registerHotkey(); // put the old one back
  return `${hotkeyLabel(accelerator)} couldn't be used: another app already has it.`;
}

// ---------- Tray icon ----------

function createTray(): void {
  // Electron picks tray@2x.png automatically on high-DPI screens
  tray = new Tray(path.join(import.meta.dirname, '../../../assets/tray.png'));
  tray.setToolTip(`Promptly (${hotkeyLabel()})`);
  tray.on('click', toggleWindow);
  updateTrayMenu();
}

function updateTrayMenu(): void {
  if (!tray) return;

  const menu = Menu.buildFromTemplate([
    { label: 'Open Promptly', accelerator: settings.hotkey, click: () => showWindow(null) },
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
          title: 'Promptly',
          message: error
            ? `Couldn't update Claude Code's settings:\n${error}`
            : item.checked
              ? 'Connected to Claude Code.\n\nRestart your open Claude Code chats so they start telling Promptly which chat you are in.'
              : 'Disconnected from Claude Code.',
        });
      },
    },
    {
      label: app.isPackaged ? 'Start at login' : 'Start at login (after install)',
      type: 'checkbox',
      enabled: app.isPackaged,
      checked: app.getLoginItemSettings({ args: LOGIN_ARGS }).openAtLogin,
      click: (item) => setStartAtLogin(item.checked),
    },
    { type: 'separator' },
    { label: 'Open log file', click: () => void shell.openPath(logFile()) },
    { label: 'Quit Promptly', click: () => app.quit() },
  ]);

  tray.setContextMenu(menu);
}

// ---------- Start ----------

// Only one Promptly at a time. A second launch just shows the first one's window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow(null));

  // Each start-up step is protected on its own: if one fails (a locked chat file, a missing
  // library…), it's logged and the rest still runs. Above all, the window and the tray icon must
  // always appear, or Promptly would run invisibly and block every new launch.
  const step = async (name: string, work: () => unknown): Promise<void> => {
    try {
      await work();
    } catch (error) {
      log.error(`Start-up step "${name}" failed`, error);
    }
  };

  app.whenReady().then(async () => {
    settings = loadSettings(); // never throws: a broken file means defaults
    Menu.setApplicationMenu(null); // no hidden menu shortcuts (Ctrl+R reload, Ctrl+Shift+I developer tools…)
    app.setAppUserModelId('com.naufil.promptly');

    // Whatever was focused when Promptly started (usually the editor you ran it from)
    await step('read the focused window', () => { lastFocusedTitle = userWindowTitle(); });
    await step('apply the theme', () => { nativeTheme.themeSource = settings.theme; });
    await step('check the Claude Code hook', async () => {
      // Connected under the old name "SearcheR"? Move the hook to the new name, once.
      if (await hasLegacyHook()) {
        await installHook(HOOK_SOURCE);
        await fs.promises.rm(LEGACY_DIR, { recursive: true, force: true });
        log.info('Moved the Claude Code hook from the old name (SearcheR) to Promptly');
      }
      hookInstalled = await isHookInstalled();
    });
    await step('listen to the window', () => registerIpc());
    await step('pick the active chat', () => autoSelect(lastFocusedTitle));
    await step('watch for chat switches', () => watchActiveFile());
    await step('create the window', () => createWindow());
    await step('create the tray icon', () => createTray());
    await step('register the hotkey', () => registerHotkey());
    await step('set up updates', () => setupUpdater(() => win, ()=> { isQuitting = true }));
    if (hotkeyError) log.warn(hotkeyError);
  });

  app.on('before-quit', () => {
    isQuitting = true; // lets the window's close handler allow the real close
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll(); // give the hotkey back to the system
    chat.dispose();
    activeWatcher?.close();
    regexSearcher.dispose();
  });

  // Keep running in the tray when the window is gone (the default would quit)
  app.on('window-all-closed', () => {});
}
