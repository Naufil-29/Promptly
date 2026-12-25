import type { MatchRange, SearchOptions } from '../core/search.js';
import { closeSettings, initSettings, isSettingsOpen, openSettings } from './settings-panel.js';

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

// At most this many results are drawn at once: drawing thousands of rows froze the window (Part 8)
const MAX_ROWS = 200;

const options: SearchOptions = { matchCase: false, wholeWord: false, useRegex: false, role: 'any' };
let hits: HitSummary[] = [];
let totalMatches = 0;
let current = -1;      // index of the selected hit (-1 = none)
let searchCount = 0;   // used to ignore answers to old searches
let searchId = 0;      // main's id for the latest results, needed to ask for a hit's full text
let detail: (HitDetail & { index: number }) | null = null; // full text of the selected hit

let messageCount = 0;  // messages in the chat being searched
let hasChats = true;   // false = no Claude Code chats found at all
let hotkey = 'Ctrl+Alt+F';

// ---------- 3. Building elements (safely, without innerHTML) ----------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: (string | Node)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children); // strings become plain text, never HTML
  return element;
}

function highlight(text: string, ranges: MatchRange[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  let last = 0;
  for (const r of ranges) {
    fragment.append(text.slice(last, r.start)); // plain text before the match
    fragment.append(el('mark', '', text.slice(r.start, r.end))); // the match itself
    last = r.end;
  }
  fragment.append(text.slice(last)); // plain text after the last match
  return fragment;
}

// ---------- 4. Drawing the results ----------

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
}

function renderResult(hit: HitSummary, index: number): HTMLLIElement {
  const li = el('li', index === current ? 'result selected' : 'result');
  li.addEventListener('click', () => select(index));

  const who = el('span', '', hit.role === 'user' ? '🧑 You' : '🤖 AI');
  // Searching all chats: show which chat the message is from
  if (hit.chatTitle) who.prepend(el('span', 'chat-label', hit.chatTitle));
  const meta = el('div', 'meta', who, el('span', '', formatTime(hit.time)));

  const snippet = el('div', 'snippet', highlight(hit.snippet.text, hit.snippet.highlights));
  li.append(meta, snippet);

  // The selected result also shows the full message + a copy button
  if (index === current) {
    const loaded = detail?.index === index ? detail : null;
    const full = el('div', loaded ? 'full' : 'full loading');
    full.append(loaded ? highlight(loaded.text, loaded.ranges) : 'Loading…');
    full.addEventListener('click', (e) => e.stopPropagation()); // let the user select text

    const copyBtn = el('button', 'copy-btn', 'Copy message');
    copyBtn.disabled = !loaded;
    copyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!loaded) return;
      await window.searcher.copyText(loaded.text);
      copyBtn.textContent = 'Copied ✓';
      setTimeout(() => (copyBtn.textContent = 'Copy message'), 1200);
    });

    li.append(full, copyBtn);
  }
  return li;
}

// What to show instead of results
function emptyState(): HTMLLIElement | null {
  const query = queryInput.value.trim();

  if (!hasChats) {
    return el('li', 'empty',
      el('strong', '', 'No Claude Code chats found yet'),
      'Start a chat in Claude Code, then press ', el('kbd', '', hotkey), ' again.');
  }
  if (query === '') {
    return el('li', 'empty',
      el('strong', '', `Search ${messageCount} messages`),
      'Type a word you remember.', el('br'),
      el('kbd', '', 'Enter'), ' next · ', el('kbd', '', 'Shift+Enter'), ' previous · ', el('kbd', '', 'Esc'), ' hide');
  }
  if (hits.length === 0) {
    const tips: string[] = [];
    if (options.matchCase || options.wholeWord || options.useRegex) tips.push('Try turning off Aa / ab / .*');
    if (options.role !== 'any') tips.push(`You're only searching ${options.role === 'user' ? 'your' : "the AI's"} messages`);
    if (chatSelect.value !== 'all' && chatSelect.options.length > 1) tips.push('Or search all chats from the list at the top');
    return el('li', 'empty', el('strong', '', 'No matches'), tips.join('. '));
  }
  return null;
}

function render(): void {
  // Only draw a window of MAX_ROWS results around the selected one
  const start = hits.length <= MAX_ROWS
    ? 0
    : Math.min(Math.max(0, current - MAX_ROWS / 2), hits.length - MAX_ROWS);
  const visible = hits.slice(start, start + MAX_ROWS);

  const rows: HTMLLIElement[] = visible.map((hit, i) => renderResult(hit, start + i));
  if (hits.length > MAX_ROWS) {
    rows.push(el('li', 'note',
      `Showing ${start + 1}–${start + visible.length} of ${hits.length}. Use ↑ ↓ to move, or type more to narrow it down.`));
  }
  const empty = emptyState();
  if (empty) rows.push(empty);
  resultsList.replaceChildren(...rows);

  // Scroll the selected result into view, and its first match inside the full message
  const selected = resultsList.querySelector('.selected');
  selected?.scrollIntoView({ block: 'nearest' });
  selected?.querySelector('.full mark')?.scrollIntoView({ block: 'nearest' });

  updateCounter();
}

function updateCounter(): void {
  if (!hasChats) counter.textContent = '';
  else if (queryInput.value.trim() === '') counter.textContent = `${messageCount} messages`;
  else if (hits.length === 0) counter.textContent = 'No results';
  else counter.textContent = `${current + 1} of ${hits.length} messages · ${totalMatches} matches`;
}

// ---------- 5. Searching ----------

// keepSelection: stay on the same message (used when new messages arrive while you read)
async function runSearch(keepSelection = false): Promise<void> {
  const thisSearch = ++searchCount;
  const selectedId = hits[current]?.id;
  const result = await window.searcher.search(queryInput.value, options);

  // While we waited, the user may have typed more: ignore this outdated answer
  if (thisSearch !== searchCount) return;

  queryInput.classList.toggle('error', !result.ok);
  searchId = result.searchId;
  detail = null;
  if (result.ok) {
    hits = result.hits;
    totalMatches = result.totalMatches;
    const kept = keepSelection ? hits.findIndex((h) => h.id === selectedId) : -1;
    current = kept >= 0 ? kept : hits.length > 0 ? 0 : -1;
    render();
    void loadDetail();
  } else {
    hits = [];
    current = -1;
    render();
    counter.textContent = result.error;
  }
}

// Ask main for the full text of the selected hit
async function loadDetail(): Promise<void> {
  const index = current;
  const forSearch = searchId;
  if (index < 0) return;
  const result = await window.searcher.getHitDetail(forSearch, index);
  // The user may have moved on to another result or search meanwhile
  if (!result || index !== current || forSearch !== searchId) return;
  detail = { ...result, index };
  render();
}

// Wait until the user pauses typing for 150 ms, then search once
let typingTimer: ReturnType<typeof setTimeout> | undefined;
function searchSoon(): void {
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => runSearch(), 150);
}

// ---------- 6. Moving between results ----------

function select(index: number): void {
  if (index === current) return;
  current = index;
  render();
  void loadDetail();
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
byId('settings-btn').addEventListener('click', () => (isSettingsOpen() ? closeSettings() : openSettings()));

document.addEventListener('keydown', (e) => {
  // In settings, Esc goes back to the search; other keys belong to the settings controls
  if (isSettingsOpen()) {
    if (e.key === 'Escape') closeSettings();
    return;
  }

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
  hasChats = info.chats.length > 0;
  hotkey = info.hotkeyLabel;
  projectName.textContent = info.projectName || 'SearcheR';

  // Rebuild the chat dropdown: every chat of the project + "all chats"
  const chatOptions = info.chats.map((c) => new Option(`${c.title} · ${timeAgo(c.updatedAt)}`, c.id));
  if (info.chats.length > 1) chatOptions.push(new Option(`All ${info.chats.length} chats in this project`, 'all'));
  chatSelect.replaceChildren(...chatOptions);
  chatSelect.value = info.selectedId;
  chatSelect.disabled = !hasChats;
  chatSelect.title = hasChats ? `Searching ${REASON_TEXT[info.reason]}` : '';

  hookBanner.hidden = info.hookInstalled || !hasChats;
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

// Leaving settings: the shortcut or tracking may have changed, so refresh
initSettings(async () => {
  await refreshChatInfo();
  render();
  queryInput.focus();
});

// Every time the window is shown (hotkey, tray, second launch):
// show the latest chat info, select the old query so typing replaces it, and redo the search
window.searcher.onWindowShown(async () => {
  await refreshChatInfo();
  if (isSettingsOpen()) return;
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
render();
queryInput.focus();
