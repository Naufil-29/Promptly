// Claude Code runs this script every time you send a message (UserPromptSubmit)
// or open / resume a chat (SessionStart). It records WHICH chat that was in
// ~/.searcher/active.json, so SearcheR knows the chat you're working in.
//
// Rules for this file:
//  • It is copied alone to ~/.searcher/, so it must not import anything from the project.
//  • It must PRINT NOTHING: for these events, Claude Code adds anything printed to the chat.
//  • It must never fail loudly: any error is swallowed so Claude Code is never disturbed.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// What Claude Code sends on stdin (we only use these fields)
interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
}

interface ActiveEntry {
  sessionId: string;
  transcriptPath: string;
  cwd: string;
  event: string;
  time: string;
}

interface ActiveData {
  version: 1;
  last: ActiveEntry | null;                 // the most recent chat overall
  projects: Record<string, ActiveEntry>;    // the most recent chat per project folder
}

function run(): void {
  const input = JSON.parse(fs.readFileSync(0, 'utf8')) as HookInput; // 0 = stdin
  if (!input.session_id || !input.transcript_path) return;

  const dir = path.join(os.homedir(), '.searcher');
  const file = path.join(dir, 'active.json');
  fs.mkdirSync(dir, { recursive: true });

  let data: ActiveData = { version: 1, last: null, projects: {} };
  try {
    const old = JSON.parse(fs.readFileSync(file, 'utf8')) as ActiveData;
    if (old.version === 1 && old.projects) data = old;
  } catch {
    // first run, or a broken file: start fresh
  }

  const transcriptPath = path.resolve(input.transcript_path);
  const entry: ActiveEntry = {
    sessionId: input.session_id,
    transcriptPath,
    cwd: input.cwd ?? '',
    event: input.hook_event_name ?? '',
    time: new Date().toISOString(),
  };

  data.last = entry;
  data.projects[path.dirname(transcriptPath).toLowerCase()] = entry;

  // Write to a temp file, then rename: SearcheR never sees a half-written file
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

try {
  run();
} catch {
  // never disturb Claude Code
}
