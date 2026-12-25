// Decides WHICH chat the user wants to search, using the signals from strongest to weakest:
//   1. The focused window tells us the PROJECT (e.g. "... - SearcheR - Visual Studio Code")
//   2. The hook tells us the chat you last typed in (per project, and overall)
//   3. Otherwise: the most recently changed chat

import fsp from 'node:fs/promises';
import path from 'node:path';
import { listChatsInDir, listProjectDirs, toFolderName, type ProjectDir } from '../adapters/claude.js';
import { SEARCHER_DIR } from './hook-installer.js';

export const ACTIVE_FILE = path.join(SEARCHER_DIR, 'active.json');

export type PickReason = 'hook' | 'window' | 'newest';

export interface ChatPick {
  projectDir: string;
  filePath: string;
  reason: PickReason;
}

interface ActiveEntry {
  transcriptPath: string;
}

interface ActiveData {
  last: ActiveEntry | null;
  projects: Record<string, ActiveEntry>;
}

// What the hook wrote (null if the hook isn't installed or hasn't run yet)
async function readActiveData(): Promise<ActiveData | null> {
  try {
    const data = JSON.parse(await fsp.readFile(ACTIVE_FILE, 'utf8')) as ActiveData;
    return data.projects ? data : null;
  } catch {
    return null;
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.access(file);
    return true;
  } catch {
    return false;
  }
}

// Same form the hook uses for its keys
function key(dir: string): string {
  return path.resolve(dir).toLowerCase();
}

// "main.ts - SearcheR - Visual Studio Code" → the ~/.claude/projects folder of "SearcheR"
export function projectFromTitle(title: string, projects: ProjectDir[]): ProjectDir | null {
  const parts = title
    .replace(/^[●•*]\s*/, '') // "● " = unsaved changes marker
    .split(/\s+[-–—]\s+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  parts.push(title.trim()); // the whole title may itself be a path (terminals)

  const matches = projects.filter((project) => {
    const name = project.name.toLowerCase();
    return parts.some((part) => {
      const folder = toFolderName(part).toLowerCase();
      return name === folder || name.endsWith(`-${folder}`);
    });
  });

  // Two projects with the same name in different places: take the most recently active
  matches.sort((a, b) => b.lastActive - a.lastActive);
  return matches[0] ?? null;
}

export async function pickChat(focusedTitle: string | null): Promise<ChatPick | null> {
  const [active, projects] = await Promise.all([readActiveData(), listProjectDirs()]);

  // 1. We know the project from the focused window
  const project = focusedTitle ? projectFromTitle(focusedTitle, projects) : null;
  if (project) {
    const entry = active?.projects[key(project.dir)];
    if (entry && (await exists(entry.transcriptPath))) {
      return { projectDir: project.dir, filePath: entry.transcriptPath, reason: 'hook' };
    }
    const chats = await listChatsInDir(project.dir);
    if (chats.length > 0) {
      return { projectDir: project.dir, filePath: chats[0].filePath, reason: 'window' };
    }
  }

  // 2. Unknown project (e.g. the browser was focused): the chat you last typed in
  if (active?.last && (await exists(active.last.transcriptPath))) {
    return {
      projectDir: path.dirname(active.last.transcriptPath),
      filePath: active.last.transcriptPath,
      reason: 'hook',
    };
  }

  // 3. No hook data: the most recently changed chat of all
  const newestProject = projects.filter((p) => p.lastActive > 0).sort((a, b) => b.lastActive - a.lastActive)[0];
  if (!newestProject) return null;
  const chats = await listChatsInDir(newestProject.dir);
  return chats.length > 0 ? { projectDir: newestProject.dir, filePath: chats[0].filePath, reason: 'newest' } : null;
}
