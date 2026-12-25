// Adds / removes SearcheR's hook in Claude Code's settings (~/.claude/settings.json).
// Careful rules: keep every other setting, back the file up first,
// and never overwrite a settings file we can't read.

import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const SEARCHER_DIR = path.join(os.homedir(), '.searcher');
const HOOK_FILE = path.join(SEARCHER_DIR, 'claude-hook.cjs');
const CLAUDE_SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');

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

function isOurs(cmd: HookCommand): boolean {
  return typeof cmd.command === 'string' && cmd.command.includes('.searcher/claude-hook.cjs');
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

export async function isHookInstalled(settingsPath = CLAUDE_SETTINGS): Promise<boolean> {
  try {
    const { settings } = await readSettings(settingsPath);
    return EVENTS.every((event) =>
      (settings.hooks?.[event] ?? []).some((group) => (group.hooks ?? []).some(isOurs)),
    );
  } catch {
    return false;
  }
}

// hookSource = the compiled hook script (dist/hooks/claude-hook.cjs)
export async function installHook(hookSource: string, settingsPath = CLAUDE_SETTINGS): Promise<void> {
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
  settings.hooks ??= {};
  for (const event of EVENTS) {
    const groups = (settings.hooks[event] ??= []);
    const already = groups.some((group) => (group.hooks ?? []).some(isOurs));
    if (!already) groups.push({ hooks: [{ type: 'command', command: HOOK_COMMAND }] });
  }

  await writeSettings(settingsPath, settings);
}

export async function uninstallHook(settingsPath = CLAUDE_SETTINGS): Promise<void> {
  const { settings, existed } = await readSettings(settingsPath);
  if (!existed || !settings.hooks) return;

  for (const event of Object.keys(settings.hooks)) {
    const groups = settings.hooks[event]
      .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((cmd) => !isOurs(cmd)) }))
      .filter((group) => group.hooks.length > 0); // drop groups that only had our command
    if (groups.length > 0) settings.hooks[event] = groups;
    else delete settings.hooks[event];
  }
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;

  await writeSettings(settingsPath, settings);
}
