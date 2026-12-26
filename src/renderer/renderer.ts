import type { MatchRange, SearchOptions } from '../core/search.js';
import { closeSettings, initSettings, isSettingsOpen, openSettings } from './settings-panel.js';
import { plainSnippet, renderMarkdown } from './markdown.js';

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
const detailPane = byId('detail');
const loadingBox = byId('loading');
const loadingText = byId('loading-text');
const projectSelect = byId<HTMLSelectElement>('project-select');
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

// ---------- 2b. Loading screen ----------

// Shown only when something takes longer than this, so quick work never makes it flash
const LOADING_DELAY_MS = 200;
let loadingJobs = 0; // how many slow things are running right now
let loadingTimer: ReturnType<typeof setTimeout> | undefined;

// Start a job; returns the function that ends it. The screen hides when the last job ends.
function beginLoading(text: string): () => void {
  loadingJobs++;
  if (loadingJobs === 1) {
    clearTimeout(loadingTimer);
    loadingTimer = setTimeout(() => {
      loadingText.textContent = text;
      loadingBox.hidden = false;
    }, LOADING_DELAY_MS);
  }
  let ended = false;
  return () => {
    if (ended) return; // ending twice must not hide someone else's job
    ended = true;
    loadingJobs--;
    if (loadingJobs === 0) {
      clearTimeout(loadingTimer);
      loadingBox.hidden = true;
    }
  };
}

async function withLoading<T>(text: string, work: () => Promise<T>): Promise<T> {
  const end = beginLoading(text);
  try {
    return await work();
  } finally {
    end();
  }
}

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
  const when = el('span', '', formatTime(hit.time));
  // Similar results get a small score badge: "3/4" = 3 of the 4 important words
  if (hit.similar) when.prepend(scoreBadge(hit.similar));
  const meta = el('div', 'meta', who, when);

  const plain = plainSnippet(hit.snippet.text, hit.snippet.highlights);
  const snippet = el('div', 'snippet', highlight(plain.text, plain.ranges));
  li.append(meta, snippet);
  return li;
}

function scoreBadge(score: { matched: number; total: number }): HTMLSpanElement {
  const badge = el('span', 'score', `${score.matched}/${score.total}`);
  badge.title = `${score.matched} of the ${score.total} important words you typed`;
  return badge;
}

// Where the similar results start in the list (-1 = none)
const firstSimilar = (): number => hits.findIndex((h) => h.similar);

// The line above the similar results
function similarDivider(): HTMLLIElement {
  const count = hits.length - firstSimilar();
  const text = firstSimilar() === 0
    ? `No exact match · ${count} similar message${count === 1 ? '' : 's'}`
    : `Similar · ${count}`;
  const li = el('li', 'divider', text);
  li.title = 'Messages with a sentence that has most of the important words you typed';
  return li;
}

// ---------- 4b. The message pane: the selected message, drawn like the chat ----------

let shownDetail = ''; // which message the pane is showing, so it is only rebuilt when that changes

// Moving match by match inside the open message (like VS Code's ↑ ↓)
let paneHit = -1;            // which result the pane's matches belong to (-1 = none shown)
let paneMatches: number[] = []; // the match numbers shown in the pane, in order
let currentMatch = 0;        // position in paneMatches of the current match
let startAtLast = false;     // came from the next message with ↑: start at this one's last match

// Give the current match the strong highlight and scroll it to the middle of the pane
function showCurrentMatch(): void {
  for (const mark of detailPane.querySelectorAll('mark.current')) mark.classList.remove('current');
  const marks = detailPane.querySelectorAll(`mark[data-match="${paneMatches[currentMatch]}"]`);
  for (const mark of marks) mark.classList.add('current');
  marks[0]?.scrollIntoView({ block: 'center' });
  updateCounter();
}

function renderDetail(): void {
  if (current < 0) {
    detailPane.hidden = true; // nothing selected: the list gets the whole width
    detailPane.replaceChildren();
    shownDetail = '';
    paneHit = -1;
    paneMatches = [];
    return;
  }
  // Still loading the new message: keep the old one on screen instead of flashing "Loading…"
  if (detail?.index !== current) return;

  const hit = hits[current];
  const message = detail;
  // Same message, same search, same text: keep it as it is, with your scroll position
  // (new messages arriving in the chat redo the search, but must not make you lose your place)
  const key = [hit.id, queryInput.value, JSON.stringify(options), message.text.length].join('|');
  if (key === shownDetail) return;
  shownDetail = key;
  const who = el('span', 'detail-who', hit.role === 'user' ? '🧑 You' : '🤖 AI');
  if (hit.chatTitle) who.prepend(el('span', 'chat-label', hit.chatTitle));
  if (hit.similar) who.append(' ', el('span', 'similar-tag', 'Similar'), ' ', scoreBadge(hit.similar));

  const copyBtn = el('button', 'copy-btn', 'Copy message');
  copyBtn.addEventListener('click', async () => {
    await window.promptly.copyText(message.text);
    copyBtn.textContent = 'Copied ✓';
    setTimeout(() => (copyBtn.textContent = 'Copy message'), 1200);
  });

  const head = el('div', 'detail-head', who, el('span', 'detail-time', formatTime(hit.time)), copyBtn);
  const body = renderMarkdown(message.text, message.ranges, { onCopy: (text) => window.promptly.copyText(text) });
  body.classList.add(hit.role === 'user' ? 'from-user' : 'from-ai');

  detailPane.hidden = false;
  detailPane.replaceChildren(head, body);
  detailPane.scrollTop = 0;
  // Start at the first match (or the last one when coming back with ↑). Like VS Code, the
  // current match gets the strong highlight and the other matches a softer one.
  paneHit = current;
  paneMatches = [...new Set([...body.querySelectorAll<HTMLElement>('mark')].map((m) => Number(m.dataset.match)))];
  currentMatch = startAtLast ? Math.max(0, paneMatches.length - 1) : 0;
  startAtLast = false;
  showCurrentMatch();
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

  const rows: HTMLLIElement[] = [];
  const similarAt = firstSimilar();
  visible.forEach((hit, i) => {
    if (start + i === similarAt) rows.push(similarDivider());
    rows.push(renderResult(hit, start + i));
  });
  if (hits.length > MAX_ROWS) {
    rows.push(el('li', 'note',
      `Showing ${start + 1}–${start + visible.length} of ${hits.length}. Use ↑ ↓ to move, or type more to narrow it down.`));
  }
  const empty = emptyState();
  if (empty) rows.push(empty);
  resultsList.replaceChildren(...rows);

  // Keep the selected result in view
  resultsList.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });

  renderDetail();
  updateCounter();
}

function updateCounter(): void {
  if (!hasChats) counter.textContent = '';
  else if (queryInput.value.trim() === '') counter.textContent = `${messageCount} messages`;
  else if (hits.length === 0) counter.textContent = 'No results';
  else {
    const similar = hits.filter((h) => h.similar).length;
    const exact = hits.length - similar;
    const hit = hits[current];
    const extra = similar > 0 ? ` · ${similar} similar` : '';
    if (hit.similar) {
      counter.textContent = `Similar ${current + 1 - exact} of ${similar}${exact > 0 ? ` · ${exact} exact` : ''}`;
    } else {
      // "Match 5 of 12": matches in the messages before this one + where we are in this one
      const before = hits.slice(0, current).reduce((sum, h) => sum + h.matchCount, 0);
      const inThis = paneHit === current ? (paneMatches[currentMatch] ?? 0) : 0;
      counter.textContent = `Match ${before + inThis + 1} of ${totalMatches} · message ${current + 1} of ${exact}${extra}`;
    }
  }
}

// ---------- 5. Searching ----------

// keepSelection: stay on the same message (used when new messages arrive while you read)
async function runSearch(keepSelection = false): Promise<void> {
  const thisSearch = ++searchCount;
  const selectedId = hits[current]?.id;
  let result: SearchSummary;
  try {
    result = await withLoading('Searching…', () => window.promptly.search(queryInput.value, options));
  } catch (error) {
    // The request itself failed (should never happen): say so, keep the old results on screen
    console.error('Search failed', error);
    if (thisSearch === searchCount) counter.textContent = 'Search failed. Try again.';
    return;
  }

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
  const result = await window.promptly.getHitDetail(forSearch, index).catch(() => null);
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

// fromBelow: arrived with ↑, so start at the message's last match
function select(index: number, fromBelow = false): void {
  if (index === current) return;
  startAtLast = fromBelow;
  current = index;
  render();
  void loadDetail();
}

// ↓ / Enter: the next match in this message, then the first match of the next message.
// ↑ / Shift+Enter: the previous match in this message, then the last match of the previous one.
function move(step: 1 | -1): void {
  if (hits.length === 0) return;
  const shown = paneHit === current && paneMatches.length > 0; // this message's matches are on screen
  const next = currentMatch + step;
  if (shown && next >= 0 && next < paneMatches.length) {
    currentMatch = next;
    showCurrentMatch();
    return;
  }
  if (hits.length === 1) {
    // Only one message: wrap around inside it
    if (shown) {
      currentMatch = step === 1 ? 0 : paneMatches.length - 1;
      showCurrentMatch();
    }
    return;
  }
  // % wraps around: after the last result comes the first again
  select((current + step + hits.length) % hits.length, step === -1);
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

// Clicking a highlighted word in the message makes it the current match
detailPane.addEventListener('click', (e) => {
  const mark = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('mark[data-match]') : null;
  if (!mark || paneHit !== current) return;
  const at = paneMatches.indexOf(Number(mark.dataset.match));
  if (at >= 0) {
    currentMatch = at;
    showCurrentMatch();
  }
});

byId('prev-btn').addEventListener('click', () => move(-1));
byId('next-btn').addEventListener('click', () => move(1));
byId('close-btn').addEventListener('click', () => window.promptly.hideWindow());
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
      window.promptly.hideWindow(); // second Esc hides the window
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
  const info = await window.promptly.getChatInfo();
  messageCount = info.messageCount;
  hasChats = info.chats.length > 0;
  hotkey = info.hotkeyLabel;

  // The project may have changed (hook, hotkey from another window): show it in the dropdown
  if (info.projectDir && ![...projectSelect.options].some((o) => o.value === info.projectDir)) {
    await refreshProjects(); // a project we haven't listed yet
  }
  projectSelect.value = info.projectDir;

  // Rebuild the chat dropdown: every chat of the project + "all chats"
  const chatOptions = info.chats.map((c) => new Option(`${c.title} · ${timeAgo(c.updatedAt)}`, c.id));
  if (info.chats.length > 1) chatOptions.push(new Option(`All ${info.chats.length} chats in this project`, 'all'));
  chatSelect.replaceChildren(...chatOptions);
  chatSelect.value = info.selectedId;
  chatSelect.disabled = !hasChats;
  chatSelect.title = hasChats ? `Searching ${REASON_TEXT[info.reason]}` : '';

  hookBanner.hidden = info.hookInstalled || !hasChats;
}

// ---------- 8b. Which project ----------

const RECENT_HOURS = 48;

// Fill the project dropdown: "Recent (48 h)" first, then "Older"
async function refreshProjects(): Promise<void> {
  const projects = await window.promptly.listProjects();
  const cutoff = Date.now() - RECENT_HOURS * 3600_000;
  const groups = [
    { label: `Recent (${RECENT_HOURS} h)`, items: projects.filter((p) => new Date(p.lastActive).getTime() >= cutoff) },
    { label: 'Older', items: projects.filter((p) => new Date(p.lastActive).getTime() < cutoff) },
  ];

  const selected = projectSelect.value;
  projectSelect.replaceChildren(...groups
    .filter((g) => g.items.length > 0)
    .map((g) => {
      const group = document.createElement('optgroup');
      group.label = g.label;
      for (const p of g.items) {
        const option = new Option(`${p.name} · ${timeAgo(p.lastActive)}`, p.dir);
        option.title = p.fullPath; // full folder path on hover
        group.append(option);
      }
      return group;
    }));
  projectSelect.value = selected;
  projectSelect.disabled = projects.length === 0;
}

projectSelect.addEventListener('change', async () => {
  await withLoading('Loading chats…', async () => {
    await window.promptly.selectProject(projectSelect.value);
    await refreshChatInfo();
  });
  runSearch();
  queryInput.focus();
});

chatSelect.addEventListener('change', async () => {
  await withLoading('Loading chat…', async () => {
    await window.promptly.selectChat(chatSelect.value);
    await refreshChatInfo();
  });
  runSearch();
  queryInput.focus();
});

hookConnect.addEventListener('click', async () => {
  hookConnect.disabled = true;
  const error = await window.promptly.installHook().catch((e: unknown) => String(e));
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
// The hotkey opened the window and main is picking the chat (slow for big chats)
let endShowLoading: (() => void) | null = null;
window.promptly.onLoading(() => {
  endShowLoading?.();
  endShowLoading = beginLoading('Loading chat…');
});

window.promptly.onWindowShown(async () => {
  try {
    await refreshProjects();
    await refreshChatInfo();
  } finally {
    endShowLoading?.();
    endShowLoading = null;
  }
  if (isSettingsOpen()) return;
  queryInput.focus();
  queryInput.select();
  runSearch();
});

// New messages arrived, or the active chat changed (Part 7): update without losing your place
window.promptly.onChatUpdated(async () => {
  await refreshChatInfo();
  runSearch(true);
});

// A file dropped on the window must not open in it (main blocks it too; this also hides the "copy" cursor)
for (const type of ['dragover', 'drop'] as const) {
  document.addEventListener(type, (e) => e.preventDefault());
}

// Errors nobody caught: log them; the page keeps working
window.addEventListener('unhandledrejection', (e) => console.error('Unhandled', e.reason));

// First start: the loading screen is already visible (from index.html) until the chats are read
const endStartup = beginLoading('Loading chats…');
try {
  await refreshProjects();
  await refreshChatInfo();
} catch (error) {
  console.error('Start-up failed', error); // the next time the window opens tries again
} finally {
  endStartup();
}
render();
queryInput.focus();

// ---------- 10. Updates (Part 9) ----------

const updateBanner = byId('update-banner');
const updateText = byId('update-text');
const updateBtn = byId<HTMLButtonElement>('update-btn');
let updateState: UpdateStatus['state'] | null = null;

function showUpdate(status: UpdateStatus | null): void {
  if (!status) return;
  updateState = status.state;
  updateBanner.hidden = false;
  updateBtn.disabled = status.state === 'downloading';

  if (status.state === 'available') {
    updateText.textContent = `Promptly ${status.version} is available.`;
    updateBtn.textContent = 'Update';
  } else if (status.state === 'downloading') {
    updateText.textContent = `Downloading the update… ${status.percent}%`;
    updateBtn.textContent = 'Downloading…';
  } else if (status.state === 'ready') {
    updateText.textContent = `Promptly ${status.version} is ready. Restart to finish updating.`;
    updateBtn.textContent = 'Restart now';
  } else {
    updateText.textContent = "The update couldn't be downloaded.";
    updateBtn.textContent = 'Try again';
  }
}

updateBtn.addEventListener('click', () => {
  if (updateState === 'ready') {
    window.promptly.installUpdate();
  } else {
    showUpdate({ state: 'downloading', percent: 0 });
    void window.promptly.downloadUpdate();
  }
});

// "Later": hide it for now. A downloaded update still installs when the app quits.
byId('update-later').addEventListener('click', () => {
  updateBanner.hidden = true;
});

window.promptly.onUpdateStatus(showUpdate);
showUpdate(await window.promptly.getUpdateStatus().catch(() => null));
