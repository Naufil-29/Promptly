import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { ChatMessage, ChatSession } from '../core/types.js';

// ---------- Types for the RAW lines in Claude Code's .jsonl files ----------

interface RawTextBlock {
  type: 'text';
  text: string;
}

interface RawOtherBlock {
  type: 'thinking' | 'tool_use' | 'tool_result' | 'image';
}

type RawBlock = RawTextBlock | RawOtherBlock;

interface RawLine {
  type: string; // "user", "assistant", "ai-title", and many others we ignore
  uuid?: string;
  timestamp?: string;
  isSidechain?: boolean;
  origin?: { kind: string };
  aiTitle?: string;
  message?: {
    content: string | RawBlock[];
  };
}


export const CLAUDE_PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

// "c:\Users\NAUFIL\Desktop\code\SearcheR" → "c--Users-NAUFIL-Desktop-code-SearcheR"
export function toFolderName(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-');
}

// Compare in lowercase because "C:" and "c:" can both appear
export async function findProjectDir(projectPath: string): Promise<string | null> {
  const wanted = toFolderName(projectPath).toLowerCase();
  const entries = await fsp.readdir(CLAUDE_PROJECTS_DIR, { withFileTypes: true });
  const match = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === wanted);
  return match ? path.join(CLAUDE_PROJECTS_DIR, match.name) : null;
}

// A "type guard": if it returns true, TypeScript knows `block` is a RawTextBlock
function isTextBlock(block: RawBlock): block is RawTextBlock {
  return block.type === 'text';
}

// Text the IDE/system adds that the user didn't type
function isInjected(text: string): boolean {
  return text.startsWith('<ide_') || text.startsWith('<system-reminder>');
}

export function parseLine(line: string): ChatMessage | null {
  let raw: RawLine;
  try {
    raw = JSON.parse(line) as RawLine;
  } catch {
    return null; // broken line: skip it, don't crash
  }

  if (raw.type !== 'user' && raw.type !== 'assistant') return null;
  if (raw.isSidechain) return null;                                     // sub-agent chatter
  if (raw.type === 'user' && raw.origin?.kind !== 'human') return null; // tool results, notifications
  if (!raw.message || !raw.uuid || !raw.timestamp) return null;

  const content = raw.message.content;
  const parts =
    typeof content === 'string'
      ? [content]
      : content.filter(isTextBlock).map((b) => b.text);

  const text = parts.filter((t) => !isInjected(t)).join('\n').trim();
  if (text === '') return null; // e.g. only a tool call, nothing readable

  return { id: raw.uuid, role: raw.type, text, time: raw.timestamp };
}

// Calls onLine for every line, without loading the whole file into memory at once
async function eachLine(filePath: string, onLine: (line: string) => void): Promise<void> {
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (line.trim() !== '') onLine(line);
  }
}

export async function readChat(filePath: string): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  await eachLine(filePath, (line) => {
    const msg = parseLine(line);
    if (msg) messages.push(msg);
  });
  return messages;
}

async function readTitle(filePath: string): Promise<string> {
  let aiTitle = '';
  let firstPrompt = '';
  await eachLine(filePath, (line) => {
    if (line.includes('"ai-title"')) {
      try {
        const raw = JSON.parse(line) as RawLine;
        if (raw.type === 'ai-title' && raw.aiTitle) aiTitle = raw.aiTitle; // keep the latest
      } catch {
        // half-written line (the file is being written right now): skip it
      }
    } else if (firstPrompt === '') {
      const msg = parseLine(line);
      if (msg?.role === 'user') firstPrompt = msg.text.slice(0, 60);
    }
  });
  return aiTitle || firstPrompt || 'Untitled chat';
}

// Reading a title means reading the whole file, so remember it until the file changes
const titleCache = new Map<string, { mtimeMs: number; title: string }>();

async function cachedTitle(filePath: string, mtimeMs: number): Promise<string> {
  const cached = titleCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) return cached.title;
  const title = await readTitle(filePath);
  titleCache.set(filePath, { mtimeMs, title });
  return title;
}

// All chats in one ~/.claude/projects/<folder>, newest first
export async function listChatsInDir(dir: string): Promise<ChatSession[]> {
  let files: string[];
  try {
    files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return []; // folder was deleted or can't be read
  }

  const sessions = await Promise.all(
    files.map(async (file): Promise<ChatSession> => {
      const filePath = path.join(dir, file);
      const stats = await fsp.stat(filePath);
      return {
        id: path.basename(file, '.jsonl'),
        title: await cachedTitle(filePath, stats.mtimeMs),
        filePath,
        updatedAt: stats.mtime,
      };
    }),
  );

  return sessions.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

export async function listChats(projectPath: string): Promise<ChatSession[]> {
  const dir = await findProjectDir(projectPath);
  return dir ? listChatsInDir(dir) : [];
}

// ---------- 6. All project folders, with when each was last active ----------

export interface ProjectDir {
  dir: string;      // full path of the folder in ~/.claude/projects
  name: string;     // folder name, e.g. "c--Users-NAUFIL-Desktop-code-SearcheR"
  lastActive: number; // newest chat file's modified time (ms), 0 if no chats
}

export async function listProjectDirs(): Promise<ProjectDir[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(CLAUDE_PROJECTS_DIR, { withFileTypes: true });
  } catch {
    return []; // Claude Code never ran on this computer
  }

  return Promise.all(
    entries
      .filter((e) => e.isDirectory())
      .map(async (e): Promise<ProjectDir> => {
        const dir = path.join(CLAUDE_PROJECTS_DIR, e.name);
        let lastActive = 0;
        try {
          for (const file of await fsp.readdir(dir)) {
            if (!file.endsWith('.jsonl')) continue;
            const { mtimeMs } = await fsp.stat(path.join(dir, file));
            lastActive = Math.max(lastActive, mtimeMs);
          }
        } catch {
          // unreadable folder: treat as inactive
        }
        return { dir, name: e.name, lastActive };
      }),
  );
}

// The real project folder of a ~/.claude/projects folder, e.g. "c:\Users\NAUFIL\Desktop\code\SearcheR".
// Folder names like "c--Users-NAUFIL-Desktop-code-SearcheR" can't be turned back reliably
// (every symbol became "-"), so read the "cwd" that Claude Code writes on the chat lines.
// Only the first 64 KB of one chat is read, and the answer is remembered.
const projectPathCache = new Map<string, string>();

export async function projectPathOf(dir: string): Promise<string> {
  const cached = projectPathCache.get(dir);
  if (cached) return cached;

  // The chat files, newest first (no titles: those need the whole file)
  let files: string[];
  try {
    const names = (await fsp.readdir(dir)).filter((f) => f.endsWith('.jsonl'));
    const withTimes = await Promise.all(names.map(async (f) => {
      const filePath = path.join(dir, f);
      return { filePath, mtimeMs: (await fsp.stat(filePath)).mtimeMs };
    }));
    files = withTimes.sort((x, y) => y.mtimeMs - x.mtimeMs).map((x) => x.filePath);
  } catch {
    return '';
  }

  for (const filePath of files.slice(0, 5)) { // a few tries are enough
    let handle: fsp.FileHandle | undefined;
    try {
      handle = await fsp.open(filePath, 'r');
      const buffer = Buffer.alloc(64 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
        const cwd = line.includes('"cwd"') ? readCwd(line) : '';
        if (cwd) {
          projectPathCache.set(dir, cwd);
          return cwd;
        }
      }
    } catch {
      // unreadable chat: try the next one
    } finally {
      await handle?.close();
    }
  }
  return ''; // no cwd found: the caller falls back to the folder name
}

// ---------- 7. Reading a chat file bit by bit, as it grows ----------

// Keeps a chat's messages in memory and reads only the NEW part of the file each time
export class ChatFile {
  readonly messages: ChatMessage[] = [];
  cwd = '';                         // the project folder the chat ran in
  private offset = 0;               // how many bytes we've read so far
  private leftover = Buffer.alloc(0); // an unfinished last line, kept for next time

  constructor(readonly filePath: string) {}

  // Reads whatever was added since last time. Returns how many new messages it found.
  async readNew(): Promise<number> {
    const handle = await fsp.open(this.filePath, 'r');
    try {
      const { size } = await handle.stat();

      // File got smaller: it was rewritten, so start over
      if (size < this.offset) {
        this.messages.length = 0;
        this.offset = 0;
        this.leftover = Buffer.alloc(0);
      }
      if (size === this.offset) return 0;

      const chunk = Buffer.alloc(size - this.offset);
      await handle.read(chunk, 0, chunk.length, this.offset);
      this.offset = size;

      // Only use complete lines. The part after the last "\n" may still be being written.
      const data = Buffer.concat([this.leftover, chunk]);
      const lastNewline = data.lastIndexOf(0x0a); // 0x0a = "\n"
      if (lastNewline === -1) {
        this.leftover = data;
        return 0;
      }
      this.leftover = data.subarray(lastNewline + 1);

      const before = this.messages.length;
      for (const line of data.subarray(0, lastNewline).toString('utf8').split('\n')) {
        if (this.cwd === '') this.cwd = readCwd(line);
        const msg = parseLine(line);
        if (msg) this.messages.push(msg);
      }
      return this.messages.length - before;
    } finally {
      await handle.close();
    }
  }
}

function readCwd(line: string): string {
  try {
    const raw = JSON.parse(line) as { cwd?: unknown };
    return typeof raw.cwd === 'string' ? raw.cwd : '';
  } catch {
    return '';
  }
}