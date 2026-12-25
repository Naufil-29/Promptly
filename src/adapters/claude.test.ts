import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatFile, parseLine } from './claude.js';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'searcher-test-'));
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
