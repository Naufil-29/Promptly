// Adds / removes SearcheR's hook in Claude Code's settings (~/.claude/settings.json).
// Careful rules: keep every other setting, back the file up first,
// and never overwrite a settings file we can't read.

import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { claudeDir } from '../adapters/claude.js';

export const SEARCHER_DIR = path.join(os.homedir(), '.searcher');
const HOOK_FILE = path.join(SEARCHER_DIR, 'claude-hook.cjs');
// Claude Code's settings file (in ~/.claude, or wherever CLAUDE_CONFIG_DIR points)
const claudeSettings = (): string => path.join(claudeDir(), 'settings.json');

// The events that tell us which chat is active
const EVENTS = ['UserPromptSubmit', 'SessionStart'];

// Forward slashes work in both cmd.exe and Git Bash (which Claude Code uses on Windows)
const HOOK_COMMAND = `node "${HOOK_FILE.replace(/\\/g, '/')}"`;

interface HookCommand {
  type?: string;
  command?: string;
  [key: string]: unknown;
}

interface HookGroup {
  matcher?: string;
  hooks?: HookCommand[];
  [key: string]: unknown;
}

interface ClaudeSettings {
  hooks?: Record<string, HookGroup[]>;
  [key: string]: unknown; // every other setting: we keep it untouched
}

function isOurs(cmd: unknown): boolean {
  const command = (cmd as HookCommand | null)?.command;
  return typeof command === 'string' && command.includes('.searcher/claude-hook.cjs');
}

// Does this group (one entry of an event's list) contain our command? Safe for any shape.
function hasOurs(group: unknown): boolean {
  const hooks = (group as HookGroup | null)?.hooks;
  return Array.isArray(hooks) && hooks.some(isOurs);
}

async function readSettings(settingsPath: string): Promise<{ settings: ClaudeSettings; existed: boolean }> {
  let text: string;
  try {
    text = await fsp.readFile(settingsPath, 'utf8');
  } catch {
    return { settings: {}, existed: false }; // no settings file yet
  }
  try {
    return { settings: JSON.parse(text) as ClaudeSettings, existed: true };
  } catch {
    throw new Error(`${settingsPath} is not valid JSON, so SearcheR won't touch it.`);
  }
}

async function writeSettings(settingsPath: string, settings: ClaudeSettings): Promise<void> {
  await fsp.mkdir(path.dirname(settingsPath), { recursive: true });
  const tmp = `${settingsPath}.searcher-tmp`;
  await fsp.writeFile(tmp, JSON.stringify(settings, null, 2) + '\n');
  await fsp.rename(tmp, settingsPath);
}

export async function isHookInstalled(settingsPath = claudeSettings()): Promise<boolean> {
  try {
    const { settings } = await readSettings(settingsPath);
    return EVENTS.every((event) =>
      Array.isArray(settings.hooks?.[event]) && settings.hooks[event].some(hasOurs),
    );
  } catch {
    return false;
  }
}

// The hook is a small Node.js script, so Node.js must be installed. Claude Code installed
// with its standalone installer doesn't need Node.js, so it may be missing: then the hook
// would fail on every message. Checking first means we can say so instead.
export function hasNode(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('node', ['--version'], { timeout: 5000, windowsHide: true }, (error, stdout) => {
      resolve(!error && /^v\d+/.test(stdout.trim()));
    });
  });
}

export const NODE_MISSING =
  'Node.js was not found on this computer. Claude Code tracking needs it: install it from nodejs.org, then try again.';

// hookSource = the compiled hook script (dist/hooks/claude-hook.cjs)
// checkNode = false only in tests
export async function installHook(hookSource: string, settingsPath = claudeSettings(), checkNode = true): Promise<void> {
  // 0. Without Node.js the hook can't run: stop before changing anything
  if (checkNode && !(await hasNode())) throw new Error(NODE_MISSING);

  // 1. Put the hook script in a fixed place that doesn't move when SearcheR is moved/updated
  await fsp.mkdir(SEARCHER_DIR, { recursive: true });
  await fsp.copyFile(hookSource, HOOK_FILE);

  // 2. Read the settings (throws, without changing anything, if they're broken)
  const { settings, existed } = await readSettings(settingsPath);

  // 3. One-time backup of the user's original settings
  if (existed) {
    const backup = `${settingsPath}.searcher-backup`;
    try {
      await fsp.access(backup); // a backup already exists: keep the oldest one
    } catch {
      await fsp.copyFile(settingsPath, backup);
    }
  }

  // 4. Add our command to each event, unless it's already there
  // Never rewrite settings we don't understand: refuse instead, without changing anything
  if (settings.hooks !== undefined && (typeof settings.hooks !== 'object' || settings.hooks === null || Array.isArray(settings.hooks))) {
    throw new Error(`"hooks" in ${settingsPath} has an unexpected format, so SearcheR won't touch it.`);
  }
  for (const event of EVENTS) {
    const list = settings.hooks?.[event];
    if (list !== undefined && !Array.isArray(list)) {
      throw new Error(`"hooks.${event}" in ${settingsPath} has an unexpected format, so SearcheR won't touch it.`);
    }
  }
  settings.hooks ??= {};
  for (const event of EVENTS) {
    const groups = (settings.hooks[event] ??= []);
    const already = groups.some(hasOurs);
    if (!already) groups.push({ hooks: [{ type: 'command', command: HOOK_COMMAND }] });
  }

  await writeSettings(settingsPath, settings);
}

export async function uninstallHook(settingsPath = claudeSettings()): Promise<void> {
  const { settings, existed } = await readSettings(settingsPath);
  if (!existed || typeof settings.hooks !== 'object' || settings.hooks === null || Array.isArray(settings.hooks)) return;

  for (const event of Object.keys(settings.hooks)) {
    if (!Array.isArray(settings.hooks[event])) continue; // not ours to touch
    const groups = settings.hooks[event]
      .map((group) => (hasOurs(group) ? { ...group, hooks: (group.hooks ?? []).filter((cmd) => !isOurs(cmd)) } : group))
      .filter((group) => !Array.isArray(group?.hooks) || group.hooks.length > 0); // drop groups that only had our command
    if (groups.length > 0) settings.hooks[event] = groups;
    else delete settings.hooks[event];
  }
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;

  await writeSettings(settingsPath, settings);
}
