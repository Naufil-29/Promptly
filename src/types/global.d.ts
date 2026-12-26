import type { MatchRange, SearchOptions, Snippet } from '../core/search.js';

declare global {
  interface ChatSummary {
    id: string;
    title: string;
    updatedAt: string; // ISO date
  }

  // One Claude Code project, for the project dropdown
  interface ProjectSummary {
    dir: string;          // its folder in ~/.claude/projects (the id we send back)
    name: string;         // e.g. "my-app"
    fullPath: string;     // e.g. "C:\Users\me\code\my-app" ("" if unknown)
    lastActive: string;   // ISO date of its newest chat
  }

  interface ChatInfo {
    projectName: string;
    projectDir: string;     // the project's folder in ~/.claude/projects ("" if none)
    chats: ChatSummary[];   // every chat in the project, newest first
    selectedId: string;     // a chat id, or "all"
    // why this chat was picked: the hook, the focused window, just the newest, or by hand
    reason: 'hook' | 'window' | 'newest' | 'manual';
    messageCount: number;
    hookInstalled: boolean;
    hotkeyLabel: string;    // e.g. "Ctrl+Alt+F"
  }

  // ----- Search results, as the page receives them (Part 8: small summaries) -----

  interface HitSummary {
    id: string;
    role: 'user' | 'assistant';
    time: string;
    chatTitle?: string;
    snippet: Snippet;
    matchCount: number;
    similar?: { matched: number; total: number }; // set = a "similar" result, e.g. 3 of 4 words
  }

  type SearchSummary =
    | { ok: true; searchId: number; hits: HitSummary[]; totalMatches: number }
    | { ok: false; searchId: number; error: string };

  // The full message of one hit, fetched when it's selected
  interface HitDetail {
    text: string;
    ranges: MatchRange[];
  }

  // ----- Settings (Part 8) -----

  interface SettingsView {
    hotkey: string;               // Electron accelerator, e.g. "CommandOrControl+Alt+F"
    hotkeyLabel: string;          // e.g. "Ctrl+Alt+F"
    hotkeyError: string | null;   // why the hotkey isn't working, if it isn't
    theme: 'system' | 'dark' | 'light';
    startAtLogin: boolean;
    startAtLoginAvailable: boolean; // only once installed (Part 9)
    hookInstalled: boolean;
  }

  interface SettingsPatch {
    hotkey?: string;
    theme?: SettingsView['theme'];
    startAtLogin?: boolean;
    hookInstalled?: boolean;
  }

  interface SettingsResult {
    error: string | null;
    settings: SettingsView;
  }

    // ----- Updates (Part 9) -----
  type UpdateStatus =
    | { state: 'available'; version: string }
    | { state: 'downloading'; percent: number }
    | { state: 'ready'; version: string }
    | { state: 'error' };

  // Everything the preload hands to the page
  interface PromptlyAPI {
    getChatInfo(): Promise<ChatInfo>;
    selectChat(id: string): Promise<void>;
    listProjects(): Promise<ProjectSummary[]>;
    selectProject(dir: string): Promise<void>;
    search(query: string, options: SearchOptions): Promise<SearchSummary>;
    getHitDetail(searchId: number, index: number): Promise<HitDetail | null>;
    copyText(text: string): Promise<void>;
    installHook(): Promise<string | null>; // null = success, otherwise the error message
    getSettings(): Promise<SettingsView>;
    updateSettings(patch: SettingsPatch): Promise<SettingsResult>;
    setRecordingHotkey(recording: boolean): void;
    hideWindow(): void;
    onLoading(callback: () => void): void;      // main started loading a chat
    onWindowShown(callback: () => void): void;
    onChatUpdated(callback: () => void): void;
    onOpenSettings(callback: () => void): void;
    getUpdateStatus(): Promise<UpdateStatus | null>;
    downloadUpdate(): Promise<void>;
    installUpdate(): void;
    onUpdateStatus(callback: (status: UpdateStatus) => void): void;
  }

  interface Window {
    promptly: PromptlyAPI;
  }
}
