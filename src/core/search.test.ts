import { test } from 'node:test';
import assert from 'node:assert/strict';
import { search } from './search.js';
import type { ChatMessage } from './types.js';

const messages: ChatMessage[] = [
  { id: '1', role: 'user', text: 'How does JSON schema work?', time: '' },
  { id: '2', role: 'assistant', text: 'A json schema describes data. JSON is text.', time: '' },
  { id: '3', role: 'user', text: 'What about jsonl files?', time: '' },
];

function count(query: string, options = {}): number {
  const result = search(messages, query, options);
  assert.ok(result.ok);
  return result.totalMatches;
}

test('ignores case by default', () => {
  assert.equal(count('json'), 4); // JSON, json, JSON, jsonl
});

test('match case', () => {
  assert.equal(count('JSON', { matchCase: true }), 2);
});

test('whole word skips "jsonl"', () => {
  assert.equal(count('json', { wholeWord: true }), 3);
});

test('special characters are literal without regex mode', () => {
  assert.equal(count('work?'), 1);
});

test('regex mode', () => {
  assert.equal(count('json\\w+', { useRegex: true }), 1); // only "jsonl"
});

test('broken regex returns an error instead of crashing', () => {
  const result = search(messages, '(', { useRegex: true });
  assert.equal(result.ok, false);
});

test('filter by role', () => {
  assert.equal(count('json', { role: 'user' }), 2);
});

test('empty query finds nothing', () => {
  assert.equal(count('   '), 0);
});

test('snippet highlight points at the match', () => {
  const result = search(messages, 'schema');
  assert.ok(result.ok);
  const { text, highlights } = result.hits[0].snippet;
  assert.equal(text.slice(highlights[0].start, highlights[0].end), 'schema');
});