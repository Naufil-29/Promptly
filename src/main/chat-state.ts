// Holds the chat being searched, and keeps it up to date while Claude Code writes to it.
//  • select one chat, or "all" chats of the project
//  • watch the project folder: new lines are read as soon as they're written (Part 7)

import fs from 'node:fs';
import path from 'node:path';
import { ChatFile, listChatsInDir } from '../adapters/claude.js';
import type { ChatMessage, ChatSession } from '../core/types.js';
import type { PickReason } from './tracker.js';

export const ALL_CHATS = 'all';

export type SelectionReason = PickReason | 'manual';

export class ChatState {
  projectDir: string | null = null;
  selectedId: string = ALL_CHATS;       // a chat id, or ALL_CHATS
  reason: SelectionReason = 'newest';
  chats: ChatSession[] = [];
  messages: ChatMessage[] = [];

  private files = new Map<string, ChatFile>(); // filePath → its reader (keeps read position)
  private watcher: fs.FSWatcher | null = null;
  private pending = new Set<string>();         // files changed but not read yet
  private timer: ReturnType<typeof setTimeout> | undefined;
  // Every open() gets a new ticket. When two switches overlap (the hook switches chat while
  // you pick one by hand), only the newest one may change what's shown, so the older one stops.
  private ticket = 0;

  // `onChange` is called whenever the messages change because the file grew.
  // `onError` gets problems from the background updates (they have nobody else to tell).
  constructor(
    private onChange: () => void,
    private onError: (error: unknown) => void = () => {},
  ) {}

  // Switch to a project + chat (chatId = ALL_CHATS for every chat in the project)
  async open(projectDir: string, chatId: string, reason: SelectionReason): Promise<void> {
    const ticket = ++this.ticket;
    const chats = await listChatsInDir(projectDir);
    if (ticket !== this.ticket) return; // a newer switch started meanwhile: it wins

    if (projectDir !== this.projectDir) {
      this.projectDir = projectDir;
      this.files.clear();
      this.watch(projectDir);
    }
    this.chats = chats;
    this.selectedId = chatId;
    this.reason = reason;
    await this.refreshMessages(ticket);
  }

  // Reload only what's needed and rebuild `messages` for the current selection
  private async refreshMessages(ticket = this.ticket): Promise<void> {
    if (this.selectedId === ALL_CHATS) {
      const all: ChatMessage[] = [];
      for (const chat of this.chats) {
        const file = await this.read(chat.filePath);
        for (const m of file.messages) all.push({ ...m, chatTitle: chat.title });
      }
      if (ticket !== this.ticket) return;
      // ISO dates sort correctly as plain text
      this.messages = all.sort((a, b) => a.time.localeCompare(b.time));
    } else {
      const chat = this.chats.find((c) => c.id === this.selectedId);
      const messages = chat ? (await this.read(chat.filePath)).messages : [];
      if (ticket !== this.ticket) return;
      this.messages = messages;
    }
  }

  // Get the reader for a file (creating it the first time) and read anything new
  private async read(filePath: string): Promise<ChatFile> {
    let file = this.files.get(filePath);
    if (!file) {
      file = new ChatFile(filePath);
      this.files.set(filePath, file);
    }
    try {
      await file.readNew();
    } catch {
      // file vanished or is locked for a moment: keep what we have
    }
    return file;
  }

  get selectedFilePath(): string | null {
    return this.chats.find((c) => c.id === this.selectedId)?.filePath ?? null;
  }

  get projectName(): string {
    // The real folder name, read from the chat itself (e.g. "SearcheR")
    for (const file of this.files.values()) {
      if (file.cwd) return path.basename(file.cwd);
    }
    return this.projectDir ? path.basename(this.projectDir) : '';
  }

  // ---------- Part 7: live updates ----------

  private watch(dir: string): void {
    this.watcher?.close();
    try {
      this.watcher = fs.watch(dir, (_event, filename) => {
        if (!filename || !filename.toString().endsWith('.jsonl')) return;
        this.pending.add(path.join(dir, filename.toString()));
        // Claude Code writes several lines at once: wait until it pauses, then read once
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.applyChanges().catch((error: unknown) => this.onError(error)); // retried on the next change
        }, 150);
      });
      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = null;
      });
    } catch {
      this.watcher = null; // folder can't be watched: updates arrive when the window is reopened
    }
  }

  private async applyChanges(): Promise<void> {
    const changed = [...this.pending];
    this.pending.clear();

    const isNewChat = changed.some((file) => !this.chats.some((c) => c.filePath === file));
    const affectsSelection =
      this.selectedId === ALL_CHATS || changed.includes(this.selectedFilePath ?? '');

    if (isNewChat || affectsSelection) {
      if (!this.projectDir) return;
      const ticket = this.ticket;
      const chats = await listChatsInDir(this.projectDir); // new chats + fresh titles
      if (ticket !== this.ticket) return; // you switched chats meanwhile
      this.chats = chats;
      const before = this.messages.length;
      await this.refreshMessages(ticket);
      if (ticket !== this.ticket) return;
      if (isNewChat || this.messages.length !== before) this.onChange();
    }
  }

  dispose(): void {
    this.ticket++; // anything still running stops changing state
    this.watcher?.close();
    this.watcher = null;
    clearTimeout(this.timer);
  }
}
