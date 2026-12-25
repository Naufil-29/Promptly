// Holds the chat being searched.
//  • select one chat, or "all" chats of the project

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

  // Switch to a project + chat (chatId = ALL_CHATS for every chat in the project)
  async open(projectDir: string, chatId: string, reason: SelectionReason): Promise<void> {
    if (projectDir !== this.projectDir) {
      this.projectDir = projectDir;
      this.files.clear();
    }
    this.chats = await listChatsInDir(projectDir);
    this.selectedId = chatId;
    this.reason = reason;
    await this.refreshMessages();
  }

  // Reload only what's needed and rebuild `messages` for the current selection
  private async refreshMessages(): Promise<void> {
    if (this.selectedId === ALL_CHATS) {
      const all: ChatMessage[] = [];
      for (const chat of this.chats) {
        const file = await this.read(chat.filePath);
        for (const m of file.messages) all.push({ ...m, chatTitle: chat.title });
      }
      // ISO dates sort correctly as plain text
      this.messages = all.sort((a, b) => a.time.localeCompare(b.time));
    } else {
      const chat = this.chats.find((c) => c.id === this.selectedId);
      this.messages = chat ? (await this.read(chat.filePath)).messages : [];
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
}
