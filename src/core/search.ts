import type { ChatMessage } from './types.js';
import { findSimilar, type SimilarMatch } from './similar.js';

export interface SearchOptions {
  matchCase?: boolean;  // Aa
  wholeWord?: boolean;  // ab
  useRegex?: boolean;   // .*
  role?: 'user' | 'assistant' | 'any';
}

// Where a match is inside a piece of text: text.slice(start, end) is the match
export interface MatchRange {
  start: number;
  end: number;
}

// A short piece of the message around the first match, for the results list
export interface Snippet {
  text: string;
  highlights: MatchRange[]; // positions inside snippet.text
}

export interface SearchHit {
  message: ChatMessage;
  ranges: MatchRange[]; // all matches inside message.text
  snippet: Snippet;
}

// Either it worked, or it failed with a reason (e.g. a broken regex)
export type SearchResult =
  // similar: messages that share most important words (3+ typed words), shown after the exact hits
  | { ok: true; hits: SearchHit[]; totalMatches: number; similar: SimilarMatch[] }
  | { ok: false; error: string };


// Make special characters like . * ( literal, so "a.b" means exactly "a.b"
function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildRegex(query: string, options: SearchOptions = {}): RegExp {
  let pattern = options.useRegex ? query : escapeRegex(query);
  if (options.wholeWord) pattern = `\\b(?:${pattern})\\b`;
  const flags = options.matchCase ? 'g' : 'gi'; // g = find all, i = ignore case
  return new RegExp(pattern, flags); // throws if the user's regex is broken
}


export function findRanges(text: string, regex: RegExp): MatchRange[] {
  const ranges: MatchRange[] = [];
  for (const m of text.matchAll(regex)) {
    if (m[0].length === 0) continue; // skip empty matches (e.g. regex "a*")
    ranges.push({ start: m.index, end: m.index + m[0].length });
  }
  return ranges;
}


export function makeSnippet(text: string, ranges: MatchRange[], radius = 40): Snippet {
  const first = ranges[0];
  const from = Math.max(0, first.start - radius);
  const to = Math.min(text.length, first.end + radius);

  const prefix = from > 0 ? '…' : '';
  const suffix = to < text.length ? '…' : '';
  const shift = prefix.length - from; // how far positions move inside the snippet

  const highlights = ranges
    .filter((r) => r.start >= from && r.end <= to)
    .map((r) => ({ start: r.start + shift, end: r.end + shift }));

  return { text: prefix + text.slice(from, to) + suffix, highlights };
}


export function search(
  messages: ChatMessage[],
  query: string,
  options: SearchOptions = {},
): SearchResult {
  if (query.trim() === '') return { ok: true, hits: [], totalMatches: 0, similar: [] };

  let regex: RegExp;
  try {
    regex = buildRegex(query, options);
  } catch {
    return { ok: false, error: 'Invalid regular expression' };
  }

  const role = options.role ?? 'any';
  const hits: SearchHit[] = [];
  let totalMatches = 0;

  for (const message of messages) {
    if (role !== 'any' && message.role !== role) continue;

    const ranges = findRanges(message.text, regex);
    if (ranges.length === 0) continue;

    hits.push({ message, ranges, snippet: makeSnippet(message.text, ranges) });
    totalMatches += ranges.length;
  }

  // Similar messages too, except in regex mode (a pattern has no "words" to compare)
  const similar = options.useRegex
    ? []
    : findSimilar(messages, query, new Set(hits.map((h) => h.message.id)), role);

  return { ok: true, hits, totalMatches, similar };
}