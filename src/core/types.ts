// One message, in the same shape for every AI tool
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  time: string; // ISO date, e.g. "2026-12-24T12:55:17.418Z"
  chatTitle?: string; // only set when searching all chats at once
}

// One conversation (one file)
export interface ChatSession {
  id: string;
  title: string;
  filePath: string;
  updatedAt: Date;
}