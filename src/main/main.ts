import { app, BrowserWindow, clipboard, ipcMain } from 'electron';
import path from 'node:path';
import { listChats, readChat } from '../adapters/claude.js';
import { search, type SearchOptions } from '../core/search.js';
import type { ChatMessage } from '../core/types.js';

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

  ipcMain.on('window:close', (event) => {
    // Part 5 changes this to hide() so the app stays in the background
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
}

// ---------- The window ----------

function createWindow(): void {
  const win = new BrowserWindow({
    width: 440,
    height: 560,
    minWidth: 320,
    minHeight: 240,
    frame: false,          // no system title bar: we draw our own
    alwaysOnTop: true,     // float above VS Code
    backgroundColor: '#1e1e1e',
    show: false,           // show only when ready, to avoid a white flash
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
    },
  });

  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
}

// ---------- Start ----------

app.whenReady().then(async () => {
  registerIpc();
  await loadChat();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
