import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ChatMessage, ChatSession } from '../core/types.js';

// ---------- 1. Where Claude Code keeps its data ----------

// Normally ~/.claude, but Claude Code lets people move it with the CLAUDE_CONFIG_DIR variable
export function claudeDir(): string {
  const custom = process.env.CLAUDE_CONFIG_DIR?.trim();
  return custom ? path.resolve(custom) : path.join(os.homedir(), '.claude');
}

// ~/.claude/projects: one folder per project, one .jsonl file per chat
export function projectsDir(): string {
  return path.join(claudeDir(), 'projects');
}

// "c:\Users\NAUFIL\Desktop\code\SearcheR" → "c--Users-NAUFIL-Desktop-code-SearcheR"
export function toFolderName(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-');
}

// Compare in lowercase because "C:" and "c:" can both appear
export async function findProjectDir(projectPath: string): Promise<string | null> {
  const wanted = toFolderName(projectPath).toLowerCase();
  try {
    const entries = await fsp.readdir(projectsDir(), { withFileTypes: true });
    const match = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === wanted);
    return match ? path.join(projectsDir(), match.name) : null;
  } catch {
    return null; // Claude Code never ran on this computer
  }
}

// ---------- 2. Reading one line of a chat file ----------
//
// Every line is JSON written by another program, so nothing about its shape is trusted:
// anything unexpected means "skip this line", never a crash.

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

// Text the IDE/system adds that the user didn't type
function isInjected(text: string): boolean {
  return text.startsWith('<ide_') || text.startsWith('<system-reminder>');
}

function parseJson(line: string): Json | null {
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? value : null; // "null", numbers, arrays… are not chat lines
  } catch {
    return null; // broken or half-written line
  }
}

export function parseLine(line: string): ChatMessage | null {
  const raw = parseJson(line);
  if (!raw) return null;

  const type = raw.type;
  if (type !== 'user' && type !== 'assistant') return null;
  if (raw.isSidechain === true) return null;                                          // sub-agent chatter
  if (type === 'user' && !(isObject(raw.origin) && raw.origin.kind === 'human')) return null; // tool results
  if (typeof raw.uuid !== 'string' || typeof raw.timestamp !== 'string' || !isObject(raw.message)) return null;

  const content = raw.message.content;
  let parts: string[];
  if (typeof content === 'string') {
    parts = [content];
  } else if (Array.isArray(content)) {
    // Only text blocks: skip thinking, tool calls, images and anything malformed
    parts = content
      .filter((b): b is Json => isObject(b) && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string);
  } else {
    return null;
  }

  const text = parts.filter((t) => !isInjected(t)).join('\n').trim();
  if (text === '') return null; // e.g. only a tool call, nothing readable

  return { id: raw.uuid, role: type, text, time: raw.timestamp };
}

function readCwd(line: string): string {
  const raw = line.includes('"cwd"') ? parseJson(line) : null;
  return typeof raw?.cwd === 'string' ? raw.cwd : '';
}

// ---------- 3. Reading a file line by line, a few MB at a time ----------

const CHUNK_SIZE = 4 * 1024 * 1024;   // read 4 MB at a time, so even huge files never need one giant buffer
const MAX_LINE = 64 * 1024 * 1024;    // a single line bigger than this (never seen in practice) is skipped

// Calls onLine for every COMPLETE line from byte `start` to the end of the file.
// Returns `end`: the position just after the last complete line, where to continue next time
// (a last line without "\n" may still be being written, so it's left for later).
export async function readLines(
  filePath: string,
  start: number,
  onLine: (line: string) => void,
  chunkSize = CHUNK_SIZE,
): Promise<{ end: number; size: number }> {
  const handle = await fsp.open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    let pos = start;
    let end = start;
    let carry = Buffer.alloc(0); // the unfinished line from the previous chunk
    let skipping = false;        // inside a too-long line: drop bytes until its "\n"

    while (pos < size) {
      const buffer = Buffer.alloc(Math.min(chunkSize, size - pos));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, pos);
      if (bytesRead === 0) break; // the file got shorter while we read
      pos += bytesRead;

      const data = carry.length > 0 ? Buffer.concat([carry, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead);
      const lastNewline = data.lastIndexOf(0x0a); // 0x0a = "\n"
      if (lastNewline === -1) {
        if (data.length > MAX_LINE) {
          skipping = true;
          carry = Buffer.alloc(0);
          end = pos;
        } else {
          carry = data;
        }
        continue;
      }

      let from = 0;
      if (skipping) {
        from = data.indexOf(0x0a) + 1; // the rest of the too-long line ends here
        skipping = false;
      }
      if (from <= lastNewline) {
        // Splitting at "\n" bytes is safe for UTF-8: "\n" never appears inside another character
        for (const line of data.subarray(from, lastNewline).toString('utf8').split('\n')) {
          if (line.trim() !== '') onLine(line);
        }
      }
      end = pos - data.length + lastNewline + 1;
      carry = data.subarray(lastNewline + 1);
    }
    return { end, size };
  } finally {
    await handle.close();
  }
}

export async function readChat(filePath: string): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  await readLines(filePath, 0, (line) => {
    const msg = parseLine(line);
    if (msg) messages.push(msg);
  });
  return messages;
}

// ---------- 4. Chat titles ----------
//
// The title is the newest "ai-title" line, or else the first thing the user typed.
// Finding it needs the whole file, so the result is kept together with how far the file was read:
// when the file grows, only the NEW part is read (the chat being written to changes all the time).

interface TitleState {
  end: number;        // read up to here
  aiTitle: string;
  firstPrompt: string;
}

const titleCache = new Map<string, TitleState>();

const titleOf = (s: TitleState): string => s.aiTitle || s.firstPrompt || 'Untitled chat';

async function cachedTitle(filePath: string, size: number): Promise<string> {
  let state = titleCache.get(filePath);
  if (state && state.end === size) return titleOf(state);   // nothing new
  if (!state || size < state.end) state = { end: 0, aiTitle: '', firstPrompt: '' }; // new, or rewritten

  const s = state;
  const { end } = await readLines(filePath, s.end, (line) => {
    if (line.includes('"ai-title"')) {
      const raw = parseJson(line);
      if (raw?.type === 'ai-title' && typeof raw.aiTitle === 'string' && raw.aiTitle) s.aiTitle = raw.aiTitle; // keep the latest
    } else if (s.firstPrompt === '') {
      const msg = parseLine(line);
      if (msg?.role === 'user') s.firstPrompt = msg.text.slice(0, 60);
    }
  });
  s.end = end;
  titleCache.set(filePath, s);
  return titleOf(s);
}

// ---------- 5. The chats of one project ----------

// All chats in one ~/.claude/projects/<folder>, newest first.
// A chat that vanishes or is locked while we look (Claude Code deletes old chats,
// antivirus scanners lock files for a moment) is skipped, never failing the whole list.
export async function listChatsInDir(dir: string): Promise<ChatSession[]> {
  let files: string[];
  try {
    files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return []; // folder was deleted or can't be read
  }

  const sessions = await Promise.all(
    files.map(async (file): Promise<ChatSession | null> => {
      const filePath = path.join(dir, file);
      let stats: fs.Stats;
      try {
        stats = await fsp.stat(filePath);
      } catch {
        return null; // deleted between readdir and stat
      }
      if (!stats.isFile()) return null; // e.g. a folder that happens to end in ".jsonl"
      let title: string;
      try {
        title = await cachedTitle(filePath, stats.size);
      } catch {
        // can't read it right now: keep the chat, with the title we knew (if any)
        const known = titleCache.get(filePath);
        title = known ? titleOf(known) : 'Untitled chat';
      }
      return { id: path.basename(file, '.jsonl'), title, filePath, updatedAt: stats.mtime };
    }),
  );

  return sessions
    .filter((s): s is ChatSession => s !== null)
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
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
  const root = projectsDir();
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch {
    return []; // Claude Code never ran on this computer
  }

  return Promise.all(
    entries
      .filter((e) => e.isDirectory())
      .map(async (e): Promise<ProjectDir> => {
        const dir = path.join(root, e.name);
        let lastActive = 0;
        let files: string[] = [];
        try {
          files = await fsp.readdir(dir);
        } catch {
          // unreadable folder: treat as inactive
        }
        for (const file of files) {
          if (!file.endsWith('.jsonl')) continue;
          try {
            const stats = await fsp.stat(path.join(dir, file));
            if (stats.isFile()) lastActive = Math.max(lastActive, stats.mtimeMs);
          } catch {
            // the file vanished: ignore it
          }
        }
        return { dir, name: e.name, lastActive };
      }),
  );
}

// The real project folder of a ~/.claude/projects folder, e.g. "c:\Users\NAUFIL\Desktop\code\SearcheR".
// Folder names like "c--Users-NAUFIL-Desktop-code-SearcheR" can't be turned back reliably
// (every symbol became "-"), so read the "cwd" that Claude Code writes on the chat lines.
// Only the first 64 KB of a chat is read, and the answer is remembered.
const projectPathCache = new Map<string, string>();

export async function projectPathOf(dir: string): Promise<string> {
  const cached = projectPathCache.get(dir);
  if (cached) return cached;

  // The chat files, newest first (no titles: those need the whole file)
  const files: { filePath: string; mtimeMs: number }[] = [];
  try {
    for (const f of await fsp.readdir(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      try {
        const filePath = path.join(dir, f);
        const stats = await fsp.stat(filePath);
        if (stats.isFile()) files.push({ filePath, mtimeMs: stats.mtimeMs });
      } catch {
        // vanished: skip
      }
    }
  } catch {
    return '';
  }
  files.sort((x, y) => y.mtimeMs - x.mtimeMs);

  for (const { filePath } of files.slice(0, 5)) { // a few tries are enough
    let handle: fsp.FileHandle | undefined;
    try {
      handle = await fsp.open(filePath, 'r');
      const buffer = Buffer.alloc(64 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
        const cwd = readCwd(line);
        if (cwd) {
          projectPathCache.set(dir, cwd);
          return cwd;
        }
      }
    } catch {
      // unreadable chat: try the next one
    } finally {
      await handle?.close().catch(() => {});
    }
  }
  return ''; // no cwd found: the caller falls back to the folder name
}

// ---------- 7. Reading a chat file bit by bit, as it grows ----------

// Keeps a chat's messages in memory and reads only the NEW part of the file each time
export class ChatFile {
  readonly messages: ChatMessage[] = [];
  cwd = '';                 // the project folder the chat ran in
  private offset = 0;       // read up to here (always the end of a complete line)

  constructor(readonly filePath: string) {}

  // Reads whatever was added since last time. Returns how many new messages it found.
  // If reading fails half-way, nothing is kept, so the next try starts from the same place
  // (no lost and no doubled messages).
  async readNew(): Promise<number> {
    const found: ChatMessage[] = [];
    let cwd = this.cwd;
    const collect = (line: string): void => {
      if (cwd === '') cwd = readCwd(line);
      const msg = parseLine(line);
      if (msg) found.push(msg);
    };

    let result = await readLines(this.filePath, this.offset, collect);
    if (result.size < this.offset) {
      // The file got smaller: it was rewritten, so start over
      found.length = 0;
      cwd = '';
      result = await readLines(this.filePath, 0, collect);
      this.messages.length = 0;
    }

    this.offset = result.end;
    this.cwd = cwd;
    for (const msg of found) this.messages.push(msg); // (push(...found) fails past ~100k items)
    return found.length;
  }
}
