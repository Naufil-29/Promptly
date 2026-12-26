import { test } from 'node:test';
import assert from 'node:assert/strict';
import { search } from '../../src/core/search.js';
import type { ChatMessage } from '../../src/core/types.js';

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
// ---------- Hardening ----------

test('whole word works for every language, not only English', () => {
  const msgs: ChatMessage[] = [{ id: '1', role: 'user', text: 'کتاب اچھی ہے, café is open, cafés too, jsonl', time: '' }];
  const total = (q: string): number => {
    const r = search(msgs, q, { wholeWord: true });
    assert.ok(r.ok);
    return r.totalMatches;
  };
  assert.equal(total('کتاب'), 1);
  assert.equal(total('café'), 1);   // not "cafés"
  assert.equal(total('json'), 0);   // not "jsonl"
});

test('whole word still works with regexes that only work without the "u" flag', () => {
  const msgs: ChatMessage[] = [{ id: '1', role: 'user', text: 'a-b and ab', time: '' }];
  const r = search(msgs, 'a\\-b', { wholeWord: true, useRegex: true }); // "\-" is invalid with "u"
  assert.ok(r.ok);
  assert.equal(r.totalMatches, 1);
});

test('a search matching almost everything is counted fully but stores a limited number of positions', async () => {
  const { MAX_STORED_MATCHES } = await import('../../src/core/search.js');
  const text = 'e'.repeat(1000);
  const msgs: ChatMessage[] = Array.from({ length: 400 }, (_, i) => ({ id: String(i), role: 'user', text, time: '' }));
  const r = search(msgs, 'e');
  assert.ok(r.ok);
  assert.equal(r.totalMatches, 400_000);                  // every match counted
  const stored = r.hits.reduce((n, h) => n + h.ranges.length, 0);
  assert.ok(stored <= MAX_STORED_MATCHES + r.hits.length); // but not every position kept
  assert.ok(r.hits.every((h) => h.ranges.length >= 1));   // every message still has its snippet
});
