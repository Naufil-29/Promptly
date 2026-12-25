import type { SearchOptions, SearchResult } from '../core/search.js';

declare global {
  interface ChatSummary {
    id: string;
    title: string;
    updatedAt: string; // ISO date
  }

  interface ChatInfo {
    projectName: string;
    chats: ChatSummary[];   // every chat in the project, newest first
    selectedId: string;     // a chat id, or "all"
    // why this chat was picked: the hook, the focused window, just the newest, or by hand
    reason: 'hook' | 'window' | 'newest' | 'manual';
    messageCount: number;
    hookInstalled: boolean;
  }

  // Everything the preload hands to the page
  interface SearcherAPI {
    getChatInfo(): Promise<ChatInfo>;
    selectChat(id: string): Promise<void>;
    search(query: string, options: SearchOptions): Promise<SearchResult>;
    copyText(text: string): Promise<void>;
    installHook(): Promise<string | null>; // null = success, otherwise the error message
    hideWindow(): void;
    onWindowShown(callback: () => void): void;
    onChatUpdated(callback: () => void): void;
  }

  interface Window {
    searcher: SearcherAPI;
  }
}
