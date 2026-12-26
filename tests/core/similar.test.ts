import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findSimilar, keyWords, stem } from '../../src/core/similar.js';
import { search } from '../../src/core/search.js';
import type { ChatMessage } from '../../src/core/types.js';

const msg = (id: string, text: string, role: 'user' | 'assistant' = 'assistant'): ChatMessage => ({ id, role, text, time: '' });

const QUERY = 'i have an idea to build an MCP tool';

test('important words skip tiny common words', () => {
  assert.deepEqual(keyWords(QUERY), ['idea', 'build', 'mcp', 'tool']);
});

test('fewer than 3 typed words, or no important words: no similar search', () => {
  assert.equal(keyWords('mcp tool'), null);
  assert.equal(keyWords('i have an'), null);
});

test('word forms count as the same word', () => {
  assert.equal(stem('building'), stem('build'));
  assert.equal(stem('tools'), stem('tool'));
  assert.equal(stem('ideas'), stem('idea'));
  assert.equal(stem('studies'), stem('study'));
  assert.equal(stem('imaging'), stem('image'));
});

test('60%: 3 of 4 important words in one sentence is similar, 2 of 4 is not', () => {
  const messages = [
    msg('three', 'We could build a tool for MCP later.'),
    msg('two', 'That tool idea is fine.'),
    msg('four', 'Building MCP tools was my idea all along'),
  ];
  const found = findSimilar(messages, QUERY, new Set());
  assert.deepEqual(found.map((f) => [f.message.id, f.matched, f.total]), [['four', 4, 4], ['three', 3, 4]]); // best first
});

test('words spread over different sentences do not count together', () => {
  const messages = [msg('spread', 'I had an idea.\nLater we will build things.\nMCP is a protocol.\nThe tool is ready.')];
  assert.equal(findSimilar(messages, QUERY, new Set()).length, 0);
});

test('highlights point at the matched words', () => {
  const text = 'Intro line.\nWe could build a tool for MCP.';
  const [hit] = findSimilar([msg('m', text)], QUERY, new Set());
  assert.deepEqual(hit.ranges.map((r) => text.slice(r.start, r.end)), ['build', 'tool', 'MCP']);
});

test('search(): exact matches are not repeated as similar, role filter applies, regex mode has none', () => {
  const messages = [
    msg('exact', 'so I have an idea to build an MCP tool for chats', 'user'),
    msg('sim-ai', 'build the MCP tool step by step'),
    msg('sim-user', 'an MCP tool idea', 'user'),
  ];
  const result = search(messages, QUERY);
  assert.ok(result.ok);
  assert.deepEqual(result.hits.map((h) => h.message.id), ['exact']);
  assert.deepEqual(result.similar.map((s) => s.message.id).sort(), ['sim-ai', 'sim-user']);

  const onlyYou = search(messages, QUERY, { role: 'user' });
  assert.ok(onlyYou.ok);
  assert.deepEqual(onlyYou.similar.map((s) => s.message.id), ['sim-user']);

  const regex = search(messages, QUERY, { useRegex: true });
  assert.ok(regex.ok);
  assert.equal(regex.similar.length, 0);
});
