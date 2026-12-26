import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatFile, listChatsInDir, parseLine, projectsDir, readLines } from '../../src/adapters/claude.js';

function userLine(id: string, text: string): string {
  return JSON.stringify({
    type: 'user',
    uuid: id,
    timestamp: '2026-12-25T10:00:00.000Z',
    origin: { kind: 'human' },
    cwd: 'C:\\code\\demo',
    message: { role: 'user', content: text },
  });
}

test('parseLine skips tool results and broken lines', () => {
  assert.equal(parseLine('{ not json'), null);
  const toolResult = JSON.stringify({
    type: 'user',
    uuid: 'x',
    timestamp: 't',
    message: { content: [{ type: 'tool_result' }] },
  });
  assert.equal(parseLine(toolResult), null);
});

test('ChatFile reads only new lines, and waits for half-written ones', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptly-test-'));
  const file = path.join(dir, 'chat.jsonl');
  const chat = new ChatFile(file);

  fs.writeFileSync(file, userLine('1', 'first') + '\n');
  assert.equal(await chat.readNew(), 1);
  assert.equal(chat.cwd, 'C:\\code\\demo');

  // Nothing new → nothing read
  assert.equal(await chat.readNew(), 0);

  // A line written in two pieces: the first piece alone must not be read
  const second = userLine('2', 'second, with emoji 🔍');
  fs.appendFileSync(file, second.slice(0, 40));
  assert.equal(await chat.readNew(), 0);
  fs.appendFileSync(file, second.slice(40) + '\n');
  assert.equal(await chat.readNew(), 1);

  assert.deepEqual(chat.messages.map((m) => m.text), ['first', 'second, with emoji 🔍']);

  // File rewritten smaller → start over
  fs.writeFileSync(file, userLine('3', 'fresh') + '\n');
  await chat.readNew();
  assert.deepEqual(chat.messages.map((m) => m.text), ['fresh']);

  fs.rmSync(dir, { recursive: true });
});

// ---------- Hardening: files written by another program must never crash Promptly ----------

const tempDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'promptly-test-'));

test('parseLine skips lines with an unexpected shape instead of throwing', () => {
  const odd = [
    'null', '42', '"text"', '[]',
    JSON.stringify({ type: 'assistant', uuid: 'a', timestamp: 't', message: { content: null } }),
    JSON.stringify({ type: 'assistant', uuid: 'a', timestamp: 't', message: { content: [{ type: 'text' }] } }),
    JSON.stringify({ type: 'assistant', uuid: 'a', timestamp: 't', message: { content: [null, 5, { type: 'text', text: 7 }] } }),
    JSON.stringify({ type: 'assistant', uuid: 5, timestamp: 't', message: { content: 'hi' } }),
    JSON.stringify({ type: 'user', uuid: 'u', timestamp: 't', origin: 'human', message: { content: 'hi' } }),
    JSON.stringify({ type: 'assistant', uuid: 'a', timestamp: 't', message: 'hi' }),
  ];
  for (const line of odd) assert.equal(parseLine(line), null, line);
});

test('one odd line does not break the chat list or the rest of the file', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'a.jsonl'), 'null\n' + userLine('1', 'still found') + '\n');
  const chats = await listChatsInDir(dir);
  assert.equal(chats.length, 1);
  assert.equal(chats[0].title, 'still found');
  const chat = new ChatFile(path.join(dir, 'a.jsonl'));
  await chat.readNew();
  assert.deepEqual(chat.messages.map((m) => m.text), ['still found']);
  fs.rmSync(dir, { recursive: true });
});

test('a chat that is not a readable file is skipped, the others still listed', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'good.jsonl'), userLine('1', 'good chat') + '\n');
  fs.mkdirSync(path.join(dir, 'weird.jsonl')); // a FOLDER named like a chat: reading it fails
  const chats = await listChatsInDir(dir);
  assert.deepEqual(chats.map((c) => c.title), ['good chat']); // the folder is not a chat
  fs.rmSync(dir, { recursive: true });
});

test('readLines reads in small pieces: lines and emoji split across pieces stay whole', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'c.jsonl');
  const lines = ['first 🔍 line', 'second line with ünïcödé', 'third'];
  fs.writeFileSync(file, lines.join('\n') + '\nunfinished');
  for (const chunk of [1, 3, 7, 1000]) {
    const seen: string[] = [];
    const { end, size } = await readLines(file, 0, (l) => seen.push(l), chunk);
    assert.deepEqual(seen, lines, `chunk ${chunk}`);
    assert.equal(size - end, 'unfinished'.length); // the half-written line is left for later
  }
  fs.rmSync(dir, { recursive: true });
});

test('ChatFile in a big file read in pieces gives every message once', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'big.jsonl');
  const count = 3000;
  fs.writeFileSync(file, Array.from({ length: count }, (_, i) => userLine(String(i), `message ${i} 🔍`)).join('\n') + '\n');
  const chat = new ChatFile(file);
  assert.equal(await chat.readNew(), count);
  assert.equal(new Set(chat.messages.map((m) => m.id)).size, count);
  fs.rmSync(dir, { recursive: true });
});

test('the title of a growing chat is updated from only the new lines', async () => {
  const dir = tempDir();
  const file = path.join(dir, 't.jsonl');
  fs.writeFileSync(file, userLine('1', 'first prompt') + '\n');
  assert.equal((await listChatsInDir(dir))[0].title, 'first prompt');
  fs.appendFileSync(file, JSON.stringify({ type: 'ai-title', aiTitle: 'Better title' }) + '\n');
  assert.equal((await listChatsInDir(dir))[0].title, 'Better title');
  fs.appendFileSync(file, userLine('2', 'more') + '\n');
  assert.equal((await listChatsInDir(dir))[0].title, 'Better title');
  fs.rmSync(dir, { recursive: true });
});

test('CLAUDE_CONFIG_DIR moves where chats are looked for', () => {
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(os.tmpdir(), 'my-claude');
  assert.equal(projectsDir(), path.join(os.tmpdir(), 'my-claude', 'projects'));
  if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = before;
  assert.equal(projectsDir(), before ? path.join(path.resolve(before), 'projects') : path.join(os.homedir(), '.claude', 'projects'));
});
