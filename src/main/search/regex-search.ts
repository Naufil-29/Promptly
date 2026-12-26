// The main-process side of regex-worker.ts: sends it the messages, asks it to search,
// and stops it if a search takes too long (a "catastrophic" regex) or a newer search arrives.

import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { makeSnippet, type SearchHit, type SearchOptions } from '../../core/search.js';
import type { ChatMessage } from '../../core/types.js';
import type { WorkerRequest, WorkerResponse } from './regex-worker.js';

export const REGEX_TIMEOUT_MS = 3000;
export const TOO_SLOW = 'This pattern takes too long to search. Try a simpler one.';

export type RegexResult =
  | { ok: true; hits: SearchHit[]; totalMatches: number }
  | { ok: false; error: string };

interface Pending {
  id: number;
  resolve: (result: RegexResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RegexSearcher {
  private worker: Worker | null = null;
  private sent: ChatMessage[] | null = null; // the messages list the worker has…
  private sentLength = 0;                    // …and how long it was (a chat file grows in place)
  private pending: Pending | null = null;
  private nextId = 0;

  constructor(
    private workerFile = path.join(import.meta.dirname, 'regex-worker.js'),
    private timeoutMs = REGEX_TIMEOUT_MS,
  ) {}

  search(messages: ChatMessage[], query: string, options: SearchOptions): Promise<RegexResult> {
    // A newer search makes the running one pointless: stop it (it may be stuck on a slow regex)
    if (this.pending) this.stop({ ok: false, error: 'Cancelled' });

    const worker = this.ensureWorker();
    if (this.sent !== messages || this.sentLength !== messages.length) {
      this.post(worker, { kind: 'messages', messages });
      this.sent = messages;
      this.sentLength = messages.length;
    }

    const id = ++this.nextId;
    return new Promise<RegexResult>((resolve) => {
      const timer = setTimeout(() => this.stop({ ok: false, error: TOO_SLOW }), this.timeoutMs);
      this.pending = { id, timer, resolve };
      this.post(worker, { kind: 'search', id, query, options });
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    // Its own memory limit: a runaway search runs out of memory in the worker, not the app
    const worker = new Worker(this.workerFile, { resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    worker.on('message', (response: WorkerResponse) => this.finish(response));
    worker.on('error', (error: unknown) => {
      this.stop({ ok: false, error: `Search failed: ${error instanceof Error ? error.message : String(error)}` });
    });
    worker.on('exit', () => {
      if (this.worker === worker) this.reset();
    });
    worker.unref(); // never keeps the app from quitting
    this.worker = worker;
    return worker;
  }

  private post(worker: Worker, request: WorkerRequest): void {
    worker.postMessage(request);
  }

  private finish(response: WorkerResponse): void {
    const pending = this.pending;
    if (!pending || response.id !== pending.id) return; // an answer to a cancelled search
    clearTimeout(pending.timer);
    this.pending = null;
    if (!response.ok) {
      pending.resolve({ ok: false, error: response.error });
      return;
    }
    // Turn positions back into hits, using the same messages list the worker searched
    const messages = this.sent ?? [];
    const hits: SearchHit[] = [];
    for (const h of response.hits) {
      const message = messages[h.index];
      if (!message || h.ranges.length === 0) continue;
      hits.push({ message, ranges: h.ranges, count: h.count, snippet: makeSnippet(message.text, h.ranges) });
    }
    pending.resolve({ ok: true, hits, totalMatches: response.totalMatches });
  }

  // Stop the worker (a new one is started for the next search) and answer the waiting search
  private stop(result: RegexResult): void {
    const pending = this.pending;
    this.pending = null;
    if (pending) clearTimeout(pending.timer);
    const worker = this.worker;
    this.reset();
    void worker?.terminate();
    pending?.resolve(result);
  }

  private reset(): void {
    this.worker = null;
    this.sent = null;
    this.sentLength = 0;
  }

  dispose(): void {
    this.stop({ ok: false, error: 'Cancelled' });
  }
}
