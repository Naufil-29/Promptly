import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RegexSearcher, TOO_SLOW } from '../../src/main/search/regex-search.js';
import type { ChatMessage } from '../../src/core/types.js';

const msgs: ChatMessage[] = [
  { id: '1', role: 'user', text: 'find the option here', time: '' },
  { id: '2', role: 'assistant', text: 'a'.repeat(40) + '!', time: '' }, // poison for (a+)+$
];

test('regex search runs in the background and returns hits', async () => {
  const searcher = new RegexSearcher(undefined, 3000);
  const r = await searcher.search(msgs, 'opt\\w+', {});
  assert.ok(r.ok);
  assert.equal(r.totalMatches, 1);
  assert.equal(r.hits[0].message.id, '1');
  searcher.dispose();
});

test('a catastrophic regex is stopped after the time limit, and the next search still works', async () => {
  const searcher = new RegexSearcher(undefined, 500);
  const started = Date.now();
  const slow = await searcher.search(msgs, '(a+)+$', {});
  assert.deepEqual(slow, { ok: false, error: TOO_SLOW });
  assert.ok(Date.now() - started < 3000, 'stopped quickly');

  const next = await searcher.search(msgs, 'option', {});
  assert.ok(next.ok);
  assert.equal(next.totalMatches, 1);
  searcher.dispose();
});

test('a newer search cancels the running one', async () => {
  const searcher = new RegexSearcher(undefined, 5000);
  const slow = searcher.search(msgs, '(a+)+$', {});
  const fast = searcher.search(msgs, 'here', {});
  assert.deepEqual(await slow, { ok: false, error: 'Cancelled' });
  const r = await fast;
  assert.ok(r.ok);
  assert.equal(r.totalMatches, 1);
  searcher.dispose();
});
