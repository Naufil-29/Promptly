// "Similar" results: messages with a sentence that shares most of the important words of
// what you typed, even if the words are in another order or some are different.
//
// Example: "i have an idea to build an MCP tool"
//   important words: idea, build, mcp, tool  (tiny words like "i, have, an, to" are skipped)
//   needed: 60% of 4 → 3 words
//   "we could build a tool for MCP" has build + tool + mcp → similar (3/4)
//
// It is plain word counting: no AI.

import type { ChatMessage } from './types.js';
import type { MatchRange } from './search.js';

export const MIN_QUERY_WORDS = 3;   // similar results only for 3+ typed words
export const MATCH_SHARE = 0.6;     // at least 60% of the important words
export const MAX_SIMILAR = 200;     // enough to look through; more would only be noise

export interface SimilarMatch {
  message: ChatMessage;
  ranges: MatchRange[];             // the matched words, inside the best sentence
  matched: number;                  // how many important words were found
  total: number;                    // how many important words the query has
}

// Words so common that they say nothing about what a message is about
const STOP_WORDS = new Set((
  'a an and are as at be been but by can could did do does doing for from had has have having he her him his how ' +
  'i if im in into is it its ive just let lets me my no not now of on or our out so some than that the their them ' +
  'then there these they this those to too up us was we were what when where which who why will with would you your ' +
  'yours about also any all get got make made want need like use using should shall may might very really thing things ' +
  'one way here more most much many'
).split(' '));

// One word of the text, with where it is
interface Word { raw: string; stem: string; start: number; end: number }

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu; // letters/digits, plus "don't" style endings

// The same word in another form counts as the same word: build / builds / building, tool / tools
export function stem(word: string): string {
  let w = word.toLowerCase().replace(/['’]s$/, '');
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ied')) w = w.slice(0, -3) + 'y';
  else if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1); // image / imaging → imag
  return w;
}

function words(text: string): Word[] {
  return [...text.matchAll(WORD)].map((m) => ({ raw: m[0].toLowerCase(), stem: stem(m[0]), start: m.index, end: m.index + m[0].length }));
}

// The important words of the query (each only once), or null if similar search doesn't apply
export function keyWords(query: string): string[] | null {
  const all = words(query);
  if (all.length < MIN_QUERY_WORDS) return null;
  const keys = [...new Set(all.filter((w) => !STOP_WORDS.has(w.raw) && w.stem.length > 1).map((w) => w.stem))];
  return keys.length >= 2 ? keys : null; // "i have an" has nothing to compare
}

type Best = { matched: number; ranges: MatchRange[] };

// Words and sentence ends, found in one pass over the text.
// Group 1 = a sentence end (. ! ? before a space, or a line break); otherwise it's a word.
const TOKEN = /([.!?]+(?=\s)|\n+)|[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu;

// The sentence with the most important words (at least `needed`), or null.
// starts: the first 2 letters of every important word, a cheap way to skip most words.
function bestSentence(text: string, keySet: Set<string>, starts: Set<string>, needed: number): Best | null {
  const state = { best: null as Best | null, stems: new Set<string>(), ranges: [] as MatchRange[] };
  const endSentence = (): void => {
    const matched = state.stems.size;
    if (matched >= needed && (!state.best || matched > state.best.matched)) state.best = { matched, ranges: state.ranges };
    state.stems = new Set();
    state.ranges = [];
  };
  for (const m of text.matchAll(TOKEN)) {
    if (m[1] !== undefined) { endSentence(); continue; }
    if (!starts.has(m[0].slice(0, 2).toLowerCase())) continue; // can't be an important word
    const s = stem(m[0]);
    if (keySet.has(s)) {
      state.stems.add(s);
      state.ranges.push({ start: m.index, end: m.index + m[0].length });
    }
  }
  endSentence();
  return state.best;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// skip: ids of messages already found as exact matches
export function findSimilar(
  messages: ChatMessage[],
  query: string,
  skip: Set<string>,
  role: 'user' | 'assistant' | 'any' = 'any',
): SimilarMatch[] {
  const keys = keyWords(query);
  if (!keys) return [];
  const needed = Math.ceil(keys.length * MATCH_SHARE);
  const keySet = new Set(keys);
  const starts = new Set(keys.map((k) => k.slice(0, 2)));

  // Quick check first: does the message contain enough of the words anywhere?
  // Most messages fail here, so only a few get the slower sentence-by-sentence look.
  // (y is dropped from the end so "study" also finds "studies")
  const quick = keys.map((k) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(k.length > 3 ? k.replace(/y$/, '') : k)}`, 'iu'));

  const found: SimilarMatch[] = [];
  let perfect = 0;
  for (const message of messages) {
    if (skip.has(message.id)) continue;
    if (role !== 'any' && message.role !== role) continue;
    if (quick.filter((r) => r.test(message.text)).length < needed) continue;

    // Find the sentence that has the most important words
    const best = bestSentence(message.text, keySet, starts, needed);
    if (!best) continue;
    found.push({ message, ranges: best.ranges, matched: best.matched, total: keys.length });

    // 200 results that have every important word: nothing later can rank above them, so stop
    if (best.matched === keys.length && ++perfect >= MAX_SIMILAR) break;
  }

  // Best matches first; equal scores stay in chat order (sort is stable)
  found.sort((a, b) => b.matched - a.matched);
  return found.slice(0, MAX_SIMILAR);
}
