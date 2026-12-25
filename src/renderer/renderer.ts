import type { MatchRange, SearchHit, SearchOptions } from '../core/search.js';

// ---------- 1. Grab the elements from index.html ----------

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} is missing from index.html`);
  return el as T;
}

const queryInput = byId<HTMLInputElement>('query');
const roleSelect = byId<HTMLSelectElement>('role');
const counter = byId('counter');
const resultsList = byId<HTMLUListElement>('results');
const chatTitle = byId('chat-title');

// ---------- 2. State: everything the window needs to remember ----------

type ToggleKey = 'matchCase' | 'wholeWord' | 'useRegex';

const options: SearchOptions = { matchCase: false, wholeWord: false, useRegex: false, role: 'any' };
let hits: SearchHit[] = [];
let totalMatches = 0;
let current = -1;      // index of the selected hit (-1 = none)
let searchCount = 0;   // used to ignore answers to old searches

// ---------- 3. Highlighting (safely, without innerHTML) ----------

function highlight(text: string, ranges: MatchRange[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  let last = 0;
  for (const r of ranges) {
    fragment.append(text.slice(last, r.start)); // plain text before the match
    const mark = document.createElement('mark');
    mark.textContent = text.slice(r.start, r.end); // the match itself
    fragment.append(mark);
    last = r.end;
  }
  fragment.append(text.slice(last)); // plain text after the last match
  return fragment;
}

// ---------- 4. Drawing the results ----------

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

function renderResult(hit: SearchHit, index: number): HTMLLIElement {
  const li = document.createElement('li');
  li.className = index === current ? 'result selected' : 'result';
  li.addEventListener('click', () => select(index));

  const meta = document.createElement('div');
  meta.className = 'meta';
  const who = document.createElement('span');
  who.textContent = hit.message.role === 'user' ? '🧑 You' : '🤖 AI';
  const when = document.createElement('span');
  when.textContent = formatTime(hit.message.time);
  meta.append(who, when);

  const snippet = document.createElement('div');
  snippet.className = 'snippet';
  snippet.append(highlight(hit.snippet.text, hit.snippet.highlights));

  li.append(meta, snippet);

  // The selected result also shows the full message + a copy button
  if (index === current) {
    const full = document.createElement('div');
    full.className = 'full';
    full.append(highlight(hit.message.text, hit.ranges));
    full.addEventListener('click', (e) => e.stopPropagation()); // let the user select text

    const copyBtn = document.createElement('button');
    copyBtn.className = 'copy-btn';
    copyBtn.textContent = 'Copy message';
    copyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await window.searcher.copyText(hit.message.text);
      copyBtn.textContent = 'Copied ✓';
      setTimeout(() => (copyBtn.textContent = 'Copy message'), 1200);
    });

    li.append(full, copyBtn);
  }
  return li;
}

function render(): void {
  resultsList.replaceChildren(...hits.map(renderResult));

  if (hits.length === 0 && queryInput.value.trim() !== '') {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'No matches';
    resultsList.append(empty);
  }

  // Scroll the selected result into view, and its first match inside the full message
  const selected = resultsList.querySelector('.selected');
  selected?.scrollIntoView({ block: 'nearest' });
  selected?.querySelector('.full mark')?.scrollIntoView({ block: 'nearest' });

  updateCounter();
}

function updateCounter(): void {
  if (queryInput.value.trim() === '') counter.textContent = '';
  else if (hits.length === 0) counter.textContent = 'No results';
  else counter.textContent = `${current + 1} of ${hits.length} messages · ${totalMatches} matches`;
}

// ---------- 5. Searching ----------

async function runSearch(): Promise<void> {
  const thisSearch = ++searchCount;
  const result = await window.searcher.search(queryInput.value, options);

  // While we waited, the user may have typed more: ignore this outdated answer
  if (thisSearch !== searchCount) return;

  queryInput.classList.toggle('error', !result.ok);
  if (result.ok) {
    hits = result.hits;
    totalMatches = result.totalMatches;
    current = hits.length > 0 ? 0 : -1;
    render();
  } else {
    hits = [];
    current = -1;
    render();
    counter.textContent = result.error;
  }
}

// Wait until the user pauses typing for 150 ms, then search once
let typingTimer: ReturnType<typeof setTimeout> | undefined;
function searchSoon(): void {
  clearTimeout(typingTimer);
  typingTimer = setTimeout(runSearch, 150);
}

// ---------- 6. Moving between results ----------

function select(index: number): void {
  current = index;
  render();
}

function move(step: 1 | -1): void {
  if (hits.length === 0) return;
  // % wraps around: after the last result comes the first again
  select((current + step + hits.length) % hits.length);
}

// ---------- 7. Wiring up buttons and keys ----------

queryInput.addEventListener('input', searchSoon);

roleSelect.addEventListener('change', () => {
  const value = roleSelect.value;
  options.role = value === 'user' || value === 'assistant' ? value : 'any';
  runSearch();
});

for (const button of document.querySelectorAll<HTMLButtonElement>('.toggle')) {
  button.addEventListener('click', () => {
    const key = button.dataset.option as ToggleKey;
    options[key] = !options[key];
    button.classList.toggle('active', options[key]);
    queryInput.focus();
    runSearch();
  });
}

byId('prev-btn').addEventListener('click', () => move(-1));
byId('next-btn').addEventListener('click', () => move(1));
byId('close-btn').addEventListener('click', () => window.searcher.hideWindow());

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    move(e.shiftKey ? -1 : 1);
  } else if (e.key === 'ArrowDown') {
    e.preventDefault(); // don't scroll the list as well
    move(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    move(-1);
  } else if (e.key === 'Escape') {
    if (queryInput.value !== '') {
      queryInput.value = ''; // first Esc clears the search
      runSearch();
    } else {
      window.searcher.hideWindow(); // second Esc hides the window
    }
  }
});

// ---------- 8. Start ----------

async function refreshChatInfo(): Promise<void> {
  const info = await window.searcher.getChatInfo();
  chatTitle.textContent = `${info.title} · ${info.messageCount} msgs`;
}

// Every time the window is shown (hotkey, tray, second launch):
// show the latest chat info, select the old query so typing replaces it, and redo the search
window.searcher.onWindowShown(async () => {
  await refreshChatInfo();
  queryInput.focus();
  queryInput.select();
  if (queryInput.value.trim() !== '') runSearch();
});

await refreshChatInfo();
queryInput.focus();
