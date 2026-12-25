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
      const raw = JSON.parse(line) as RawLine;
      if (raw.type === 'ai-title' && raw.aiTitle) aiTitle = raw.aiTitle; // keep the latest
    } else if (firstPrompt === '') {
      const msg = parseLine(line);
      if (msg?.role === 'user') firstPrompt = msg.text.slice(0, 60);
    }
  });
  return aiTitle || firstPrompt || 'Untitled chat';
}

export async function listChats(projectPath: string): Promise<ChatSession[]> {
  const dir = await findProjectDir(projectPath);
  if (!dir) return [];

  const files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.jsonl'));

  const sessions = await Promise.all(
    files.map(async (file): Promise<ChatSession> => {
      const filePath = path.join(dir, file);
      const stats = await fsp.stat(filePath);
      return {
        id: path.basename(file, '.jsonl'),
        title: await readTitle(filePath),
        filePath,
        updatedAt: stats.mtime,
      };
    }),
  );

  // newest first
  return sessions.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}