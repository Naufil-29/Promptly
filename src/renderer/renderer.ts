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
const projectName = byId('project-name');
const chatSelect = byId<HTMLSelectElement>('chat-select');
const hookBanner = byId('hook-banner');
const hookBannerText = byId('hook-banner-text');
const hookConnect = byId<HTMLButtonElement>('hook-connect');

// ---------- 2. State: everything the window needs to remember ----------

type ToggleKey = 'matchCase' | 'wholeWord' | 'useRegex';

const options: SearchOptions = { matchCase: false, wholeWord: false, useRegex: false, role: 'any' };
let hits: SearchHit[] = [];
let totalMatches = 0;
let current = -1;      // index of the selected hit (-1 = none)
let searchCount = 0;   // used to ignore answers to old searches
let messageCount = 0;  // messages in the chat being searched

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
  // Searching all chats: show which chat the message is from
  if (hit.message.chatTitle) {
    const label = document.createElement('span');
    label.className = 'chat-label';
    label.textContent = hit.message.chatTitle;
    who.prepend(label);
  }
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
  if (queryInput.value.trim() === '') counter.textContent = `${messageCount} messages`;
  else if (hits.length === 0) counter.textContent = 'No results';
  else counter.textContent = `${current + 1} of ${hits.length} messages · ${totalMatches} matches`;
}

// ---------- 5. Searching ----------

// keepSelection: stay on the same message (used when new messages arrive while you read)
async function runSearch(keepSelection = false): Promise<void> {
  const thisSearch = ++searchCount;
  const selectedId = hits[current]?.message.id;
  const result = await window.searcher.search(queryInput.value, options);

  // While we waited, the user may have typed more: ignore this outdated answer
  if (thisSearch !== searchCount) return;

  queryInput.classList.toggle('error', !result.ok);
  if (result.ok) {
    hits = result.hits;
    totalMatches = result.totalMatches;
    const kept = keepSelection ? hits.findIndex((h) => h.message.id === selectedId) : -1;
    current = kept >= 0 ? kept : hits.length > 0 ? 0 : -1;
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
  typingTimer = setTimeout(() => runSearch(), 150);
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
  // Inside a dropdown, arrows and Enter belong to the dropdown
  if (e.target instanceof HTMLSelectElement && e.key !== 'Escape') return;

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

// ---------- 8. Which chat (Part 6) ----------

const REASON_TEXT: Record<ChatInfo['reason'], string> = {
  hook: 'the chat you last typed in',
  window: 'the newest chat of the project you were in',
  newest: 'the most recently changed chat',
  manual: 'picked by you',
};

// "5m ago", "3h ago", "2d ago"
function timeAgo(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 60 / 24)}d ago`;
}

async function refreshChatInfo(): Promise<void> {
  const info = await window.searcher.getChatInfo();
  messageCount = info.messageCount;
  projectName.textContent = info.projectName || 'No chat found';

  // Rebuild the chat dropdown: every chat of the project + "all chats"
  const chatOptions = info.chats.map((c) => new Option(`${c.title} · ${timeAgo(c.updatedAt)}`, c.id));
  if (info.chats.length > 1) chatOptions.push(new Option(`All ${info.chats.length} chats in this project`, 'all'));
  chatSelect.replaceChildren(...chatOptions);
  chatSelect.value = info.selectedId;
  chatSelect.title = `Searching ${REASON_TEXT[info.reason]}`;

  hookBanner.hidden = info.hookInstalled;
  updateCounter();
}

chatSelect.addEventListener('change', async () => {
  await window.searcher.selectChat(chatSelect.value);
  await refreshChatInfo();
  runSearch();
  queryInput.focus();
});

hookConnect.addEventListener('click', async () => {
  hookConnect.disabled = true;
  const error = await window.searcher.installHook();
  hookConnect.disabled = false;
  if (error) {
    hookBannerText.textContent = `Couldn't connect: ${error}`;
  } else {
    hookBanner.hidden = true;
  }
});

// ---------- 9. Start ----------

// Every time the window is shown (hotkey, tray, second launch):
// show the latest chat info, select the old query so typing replaces it, and redo the search
window.searcher.onWindowShown(async () => {
  await refreshChatInfo();
  queryInput.focus();
  queryInput.select();
  runSearch();
});

// New messages arrived, or the active chat changed (Part 7): update without losing your place
window.searcher.onChatUpdated(async () => {
  await refreshChatInfo();
  runSearch(true);
});

await refreshChatInfo();
queryInput.focus();
