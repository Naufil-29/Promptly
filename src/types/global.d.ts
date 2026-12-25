import type { SearchOptions, SearchResult } from '../core/search.js';

declare global {
  interface ChatInfo {
    title: string;
    messageCount: number;
  }

  // Everything the preload hands to the page
  interface SearcherAPI {
    getChatInfo(): Promise<ChatInfo>;
    search(query: string, options: SearchOptions): Promise<SearchResult>;
    copyText(text: string): Promise<void>;
    hideWindow(): void;
    onWindowShown(callback: () => void): void;
  }

  interface Window {
    searcher: SearcherAPI;
  }
}
