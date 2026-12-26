// Runs regex searches in a background thread.
// A regex the user types can be "catastrophic" (e.g. (a+)+$): it can take minutes on a big chat.
// In the main process that would freeze the whole app, hotkey included. Here, the main process
// just stops this thread after a few seconds and the app keeps working (see regex-search.ts).

import { parentPort } from 'node:worker_threads';
import { search, type SearchOptions } from '../../core/search.js';
import type { ChatMessage } from '../../core/types.js';

export type WorkerRequest =
  | { kind: 'messages'; messages: ChatMessage[] }
  | { kind: 'search'; id: number; query: string; options: SearchOptions };

// Hits as positions in the messages list: the main process has the messages already
export type WorkerHit = { index: number; ranges: { start: number; end: number }[]; count: number };

export type WorkerResponse =
  | { id: number; ok: true; hits: WorkerHit[]; totalMatches: number }
  | { id: number; ok: false; error: string };

let messages: ChatMessage[] = [];
let indexOf = new Map<ChatMessage, number>();

parentPort?.on('message', (request: WorkerRequest) => {
  if (request.kind === 'messages') {
    messages = request.messages;
    indexOf = new Map(messages.map((m, i) => [m, i]));
    return;
  }
  let response: WorkerResponse;
  try {
    const result = search(messages, request.query, { ...request.options, useRegex: true });
    response = result.ok
      ? {
          id: request.id,
          ok: true,
          totalMatches: result.totalMatches,
          hits: result.hits.map((h) => ({ index: indexOf.get(h.message) ?? -1, ranges: h.ranges, count: h.count })),
        }
      : { id: request.id, ok: false, error: result.error };
  } catch (error) {
    response = { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  parentPort?.postMessage(response);
});
