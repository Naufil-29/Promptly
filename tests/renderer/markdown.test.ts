import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBlocks, parseInline, plainSnippet, type Span } from '../../src/renderer/markdown.js';

const slice = (text: string, s: Span): string => text.slice(s.start, s.end);

test('code fence keeps its language and exact body', () => {
  const text = 'Run this:\n```powershell\nnpm install\nnpm test\n```\nDone.';
  const blocks = parseBlocks(text);
  assert.deepEqual(blocks.map((b) => b.kind), ['paragraph', 'code', 'paragraph']);
  const code = blocks[1];
  assert.ok(code.kind === 'code');
  assert.equal(code.lang, 'powershell');
  assert.equal(slice(text, code.body), 'npm install\nnpm test');
});

test('an unclosed fence runs to the end, and Windows line endings are handled', () => {
  const text = '```\r\nline one\r\nline two';
  const [code] = parseBlocks(text);
  assert.ok(code.kind === 'code');
  assert.equal(slice(text, code.body), 'line one\r\nline two');
});

test('table: header, alignment, rows, and a | inside `code`', () => {
  const text = '| Name | Size |\n|:-----|-----:|\n| `a|b` | 10 |\n| c | 20 |\n\nafter';
  const [table, after] = parseBlocks(text);
  assert.ok(table.kind === 'table');
  assert.deepEqual(table.header.map((s) => slice(text, s)), ['Name', 'Size']);
  assert.deepEqual(table.align, ['left', 'right']);
  assert.deepEqual(table.rows.map((r) => r.map((s) => slice(text, s))), [['`a|b`', '10'], ['c', '20']]);
  assert.equal(after.kind, 'paragraph');
});

test('headings, lists, quotes and rules', () => {
  const text = '## Steps\n- first\n  more of first\n2. second\n> quoted\n---\nend';
  const blocks = parseBlocks(text);
  assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'list', 'list', 'quote', 'rule', 'paragraph']);
  const [h, li1, li2] = blocks;
  assert.ok(h.kind === 'heading' && li1.kind === 'list' && li2.kind === 'list');
  assert.equal(slice(text, h.text), 'Steps');
  assert.equal(slice(text, li1.text), 'first\n  more of first');
  assert.equal(li2.marker, '2.');
});

test('a dashed line under text is a rule, not a table, when there is no |', () => {
  assert.deepEqual(parseBlocks('hello\n---').map((b) => b.kind), ['paragraph', 'rule']);
});

test('inline code, bold and links point at the original text', () => {
  const text = 'Use `npm test` and **be careful** see [docs](https://x.y)';
  const parts = parseInline(text, { start: 0, end: text.length });
  assert.deepEqual(parts.map((p) => [p.kind, slice(text, p.span)]), [
    ['text', 'Use '], ['code', 'npm test'], ['text', ' and '], ['bold', 'be careful'], ['text', ' see '], ['link', 'docs'],
  ]);
});

test('snippets lose their markdown symbols but keep highlights on the same words', () => {
  const text = '## Installing the hook Run `npm i` in **PowerShell**';
  const at = (word: string) => ({ start: text.indexOf(word), end: text.indexOf(word) + word.length });
  const plain = plainSnippet(text, [at('hook'), at('npm'), at('Power')]);
  assert.equal(plain.text, 'Installing the hook Run npm i in PowerShell');
  assert.deepEqual(plain.ranges.map((r) => plain.text.slice(r.start, r.end)), ['hook', 'npm', 'Power']);
});
