// Shows a chat message the way Claude Code's chat does: code in boxes, real tables,
// headings, lists and `inline code`. It only covers the markdown AI chats actually use.
//
// Two steps:
//   1. parseBlocks() reads the text and finds the blocks. It needs no DOM, so it can be tested in Node.
//   2. renderMarkdown() turns the blocks into elements, still without innerHTML.
//
// Every piece is stored as a Span: start/end positions in the ORIGINAL text, not a copy.
// That keeps the search highlights (which are positions in the original text) in the right
// places, even though markdown symbols like ``` and ** are not shown.

import type { MatchRange } from '../core/search.js';

export interface Span { start: number; end: number }

export type Align = 'left' | 'center' | 'right' | '';

export type Block =
  | { kind: 'code'; lang: string; body: Span }
  | { kind: 'table'; header: Span[]; align: Align[]; rows: Span[][] }
  | { kind: 'heading'; level: number; text: Span }
  | { kind: 'list'; marker: string; indent: number; text: Span }
  | { kind: 'quote'; lines: Span[] }
  | { kind: 'rule' }
  | { kind: 'paragraph'; text: Span };

export type Inline =
  | { kind: 'text'; span: Span }
  | { kind: 'code'; span: Span }
  | { kind: 'bold'; span: Span }
  | { kind: 'link'; span: Span; url: string };

// ---------- 1. Finding the blocks ----------

interface Line extends Span { text: string }

const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/;          // ```ts  or  ~~~
const HEADING = /^\s{0,3}(#{1,6})\s+/;                   // ## Title
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;         // ---  or  ***
const LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+/;             // - item  or  1. item
const QUOTE = /^\s{0,3}>\s?/;                            // > quoted
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/; // |---|:---:|

function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  while (start <= text.length) {
    let nl = text.indexOf('\n', start);
    if (nl === -1) nl = text.length;
    const end = nl > start && text[nl - 1] === '\r' ? nl - 1 : nl; // Windows line endings
    lines.push({ start, end, text: text.slice(start, end) });
    start = nl + 1;
  }
  return lines;
}

const isBlank = (line: Line): boolean => line.text.trim() === '';

// Shrink a span so it has no spaces at either end
function trim(text: string, start: number, end: number): Span {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return { start, end };
}

function isTableStart(lines: Line[], i: number): boolean {
  const next = lines[i + 1];
  return lines[i].text.includes('|') && !!next && next.text.includes('|') && next.text.includes('-') && TABLE_SEP.test(next.text);
}

// Does this line begin a block other than a paragraph?
function startsBlock(lines: Line[], i: number): boolean {
  const t = lines[i].text;
  return FENCE.test(t) || HEADING.test(t) || RULE.test(t) || QUOTE.test(t) || LIST.test(t) || isTableStart(lines, i);
}

// The cells of one table row: "| a | b |" → spans of "a" and "b"
function tableCells(text: string, line: Line): Span[] {
  let { start, end } = trim(text, line.start, line.end);
  if (text[start] === '|') start++;
  if (end > start && text[end - 1] === '|' && text[end - 2] !== '\\') end--;

  const cells: Span[] = [];
  let cellStart = start;
  let inCode = false; // a | inside `code` does not split the cell
  for (let p = start; p < end; p++) {
    if (text[p] === '`') inCode = !inCode;
    else if (text[p] === '|' && !inCode && text[p - 1] !== '\\') {
      cells.push(trim(text, cellStart, p));
      cellStart = p + 1;
    }
  }
  cells.push(trim(text, cellStart, end));
  return cells;
}

function cellAlign(text: string, cell: Span): Align {
  const t = text.slice(cell.start, cell.end);
  const left = t.startsWith(':'), right = t.endsWith(':');
  return left && right ? 'center' : right ? 'right' : left ? 'left' : '';
}

export function parseBlocks(text: string): Block[] {
  const lines = splitLines(text);
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }

    // ```lang … ``` : a code box. A missing closing fence runs to the end of the message.
    const fence = FENCE.exec(line.text);
    if (fence) {
      const mark = fence[1];
      let j = i + 1;
      while (j < lines.length && !(lines[j].text.trim().startsWith(mark[0].repeat(mark.length)) &&
        lines[j].text.trim().replaceAll(mark[0], '') === '')) j++;
      const body = j > i + 1 ? { start: lines[i + 1].start, end: lines[j - 1].end } : { start: line.end, end: line.end };
      blocks.push({ kind: 'code', lang: fence[2], body });
      i = j + 1;
      continue;
    }

    // Table: a row with | followed by a |---|---| line
    if (isTableStart(lines, i)) {
      const header = tableCells(text, line);
      const align = tableCells(text, lines[i + 1]).map((c) => cellAlign(text, c));
      const rows: Span[][] = [];
      let j = i + 2;
      while (j < lines.length && !isBlank(lines[j]) && lines[j].text.includes('|')) {
        rows.push(tableCells(text, lines[j]));
        j++;
      }
      blocks.push({ kind: 'table', header, align, rows });
      i = j;
      continue;
    }

    const heading = HEADING.exec(line.text);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: trim(text, line.start + heading[0].length, line.end) });
      i++;
      continue;
    }

    // Before lists: "* * *" is a line, not a list item
    if (RULE.test(line.text)) {
      blocks.push({ kind: 'rule' });
      i++;
      continue;
    }

    if (QUOTE.test(line.text)) {
      const quoted: Span[] = [];
      while (i < lines.length && QUOTE.test(lines[i].text)) {
        const prefix = QUOTE.exec(lines[i].text)![0].length;
        quoted.push({ start: lines[i].start + prefix, end: lines[i].end });
        i++;
      }
      blocks.push({ kind: 'quote', lines: quoted });
      continue;
    }

    // A list item, plus the indented lines that continue it
    const item = LIST.exec(line.text);
    if (item) {
      let end = line.end;
      let j = i + 1;
      while (j < lines.length && !isBlank(lines[j]) && /^\s/.test(lines[j].text) && !startsBlock(lines, j)) {
        end = lines[j].end;
        j++;
      }
      const marker = /\d/.test(item[2]) ? item[2] : '•';
      blocks.push({ kind: 'list', marker, indent: item[1].replace(/\t/g, '  ').length, text: { start: line.start + item[0].length, end } });
      i = j;
      continue;
    }

    // Paragraph: lines up to a blank line or the start of another block
    let j = i + 1;
    while (j < lines.length && !isBlank(lines[j]) && !startsBlock(lines, j)) j++;
    blocks.push({ kind: 'paragraph', text: { start: line.start, end: lines[j - 1].end } });
    i = j;
  }
  return blocks;
}

// ---------- 2. Inline pieces: `code`, **bold**, [links](url) ----------

const INLINE = /`([^`\n]+)`|\*\*(?=\S)([^\n]*?\S)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

export function parseInline(text: string, span: Span): Inline[] {
  const parts: Inline[] = [];
  const source = text.slice(span.start, span.end);
  let last = 0;
  for (const m of source.matchAll(INLINE)) {
    const at = m.index;
    if (at > last) parts.push({ kind: 'text', span: { start: span.start + last, end: span.start + at } });
    const inner = span.start + at + (m[1] !== undefined ? 1 : m[2] !== undefined ? 2 : 1); // skip ` or ** or [
    const innerText = m[1] ?? m[2] ?? m[3];
    const innerSpan = { start: inner, end: inner + innerText.length };
    if (m[1] !== undefined) parts.push({ kind: 'code', span: innerSpan });
    else if (m[2] !== undefined) parts.push({ kind: 'bold', span: innerSpan });
    else parts.push({ kind: 'link', span: innerSpan, url: m[4] });
    last = at + m[0].length;
  }
  if (last < source.length) parts.push({ kind: 'text', span: { start: span.start + last, end: span.end } });
  return parts;
}

// For the one-line snippets in the results list: drop the markdown symbols (## ** ``` `)
// and move the highlight positions so they still sit on the same words.
const SYMBOLS = /(^|\s)(#{1,6}\s)|\*\*|```[\w+-]*|`/g;

export function plainSnippet(text: string, ranges: MatchRange[]): { text: string; ranges: MatchRange[] } {
  const keep = new Array<boolean>(text.length).fill(true);
  for (const m of text.matchAll(SYMBOLS)) {
    const start = m.index + (m[1]?.length ?? 0);
    const length = m[2] ? m[2].length : m[0].length;
    keep.fill(false, start, start + length);
  }
  let out = '';
  const newPos: number[] = []; // newPos[i] = where position i of the old text is in the new text
  for (let i = 0; i <= text.length; i++) {
    newPos[i] = out.length;
    if (i < text.length && keep[i]) out += text[i];
  }
  const moved = ranges
    .map((r) => ({ start: newPos[r.start], end: newPos[r.end] }))
    .filter((r) => r.end > r.start); // a match made only of symbols disappears
  return { text: out, ranges: moved };
}

// ---------- 3. Building the elements ----------

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}

// Text of a span, with the search matches inside it wrapped in <mark>
function marked(text: string, ranges: MatchRange[], span: Span): DocumentFragment {
  const fragment = document.createDocumentFragment();
  let pos = span.start;
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (r.end <= pos) continue;
    if (r.start >= span.end) break;
    const a = Math.max(r.start, pos), b = Math.min(r.end, span.end);
    if (a > pos) fragment.append(text.slice(pos, a));
    const mark = make('mark');
    mark.dataset.match = String(i); // which match this is, for ↑ ↓ (one match can be split over 2 marks)
    mark.textContent = text.slice(a, b);
    fragment.append(mark);
    pos = b;
  }
  if (pos < span.end) fragment.append(text.slice(pos, span.end));
  return fragment;
}

function inline(text: string, ranges: MatchRange[], span: Span): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const part of parseInline(text, span)) {
    const content = marked(text, ranges, part.span);
    if (part.kind === 'text') { fragment.append(content); continue; }
    const element = part.kind === 'code' ? make('code', 'md-inline-code') : part.kind === 'bold' ? make('strong') : make('span', 'md-link');
    if (part.kind === 'link') element.title = part.url; // not clickable: it would open inside SearcheR
    element.append(content);
    fragment.append(element);
  }
  return fragment;
}

export interface RenderOptions {
  onCopy: (text: string) => Promise<void>; // the Copy button on code boxes
}

function codeBox(text: string, ranges: MatchRange[], block: Extract<Block, { kind: 'code' }>, options: RenderOptions): HTMLElement {
  const box = make('div', 'md-code');
  const head = make('div', 'md-code-head');
  const label = make('span');
  label.textContent = block.lang || 'code';
  const copy = make('button', 'md-copy');
  copy.textContent = 'Copy';
  copy.addEventListener('click', async (e) => {
    e.stopPropagation();
    await options.onCopy(text.slice(block.body.start, block.body.end));
    copy.textContent = 'Copied ✓';
    setTimeout(() => (copy.textContent = 'Copy'), 1200);
  });
  head.append(label, copy);

  const pre = make('pre');
  const code = make('code');
  code.append(marked(text, ranges, block.body));
  pre.append(code);
  box.append(head, pre);
  return box;
}

function table(text: string, ranges: MatchRange[], block: Extract<Block, { kind: 'table' }>): HTMLElement {
  const wrap = make('div', 'md-table-wrap'); // scrolls sideways when the table is wide
  const tableEl = make('table');
  const row = (cells: Span[], tag: 'th' | 'td'): HTMLTableRowElement => {
    const tr = make('tr');
    for (let c = 0; c < block.header.length; c++) { // every row gets as many cells as the header
      const cell = make(tag);
      if (block.align[c]) cell.style.textAlign = block.align[c];
      if (cells[c]) cell.append(inline(text, ranges, cells[c]));
      tr.append(cell);
    }
    return tr;
  };
  const thead = make('thead');
  thead.append(row(block.header, 'th'));
  const tbody = make('tbody');
  for (const r of block.rows) tbody.append(row(r, 'td'));
  tableEl.append(thead, tbody);
  wrap.append(tableEl);
  return wrap;
}

export function renderMarkdown(text: string, ranges: MatchRange[], options: RenderOptions): HTMLElement {
  const root = make('div', 'md');
  for (const block of parseBlocks(text)) {
    switch (block.kind) {
      case 'code':
        root.append(codeBox(text, ranges, block, options));
        break;
      case 'table':
        root.append(table(text, ranges, block));
        break;
      case 'heading': {
        const h = make(`h${Math.min(block.level, 4) as 1 | 2 | 3 | 4}`);
        h.append(inline(text, ranges, block.text));
        root.append(h);
        break;
      }
      case 'list': {
        const li = make('div', 'md-li');
        li.style.paddingLeft = `${Math.min(block.indent, 12) * 6}px`;
        const bullet = make('span', 'md-bullet');
        bullet.textContent = block.marker;
        const body = make('span', 'md-li-text');
        body.append(inline(text, ranges, block.text));
        li.append(bullet, body);
        root.append(li);
        break;
      }
      case 'quote': {
        const quote = make('blockquote');
        block.lines.forEach((line, n) => {
          if (n > 0) quote.append(make('br'));
          quote.append(inline(text, ranges, line));
        });
        root.append(quote);
        break;
      }
      case 'rule':
        root.append(make('hr'));
        break;
      case 'paragraph': {
        const p = make('p'); // keeps the message's own line breaks (white-space: pre-wrap)
        p.append(inline(text, ranges, block.text));
        root.append(p);
        break;
      }
    }
  }
  return root;
}
