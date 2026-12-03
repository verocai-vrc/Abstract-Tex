// The one way the rest of the app asks for formatting (S21.4): a request posted to the formatter's Worker,
// answered by a promise. Imports only types from `format.ts`, so citeproc-js is never in the window's own
// bundle: the Worker is made, and the formatter loaded, the first time a document with an app style asks.
//
// A document is formatted after every save that changes its citations or references. When saves come
// quicker than the formatter, an answer to a request that a newer one has replaced resolves to `null`, so
// only the newest is ever written to disk.

import type { CslItem } from '../ipc';
import type { Formatted, Output, StyleId, Written } from './written';

export type Request = { id: number } & (
  | { kind: 'document'; input: { style: StyleId; items: CslItem[]; cited: Written[]; all?: boolean }; output: Output }
  | { kind: 'references'; style: StyleId; items: CslItem[]; output: Output }
  | { kind: 'one'; style: StyleId; items: CslItem[]; written: Written; output: Output }
);

export type Reply =
  | { id: number; ok: true; result: Formatted | Array<{ id: string; text: string }> | string | null }
  | { id: number; ok: false; error: string };

/** What the client needs of a Worker, so a test can hand it a fake one. */
export interface WorkerLike {
  postMessage(request: Request): void;
  onmessage: ((event: MessageEvent<Reply>) => void) | null;
}

type Payload<K extends Request['kind']> = Omit<Extract<Request, { kind: K }>, 'id' | 'kind'>;

export function formatClient(makeWorker: () => WorkerLike) {
  let worker: WorkerLike | null = null;
  let nextId = 1;
  let newestDocument = 0;
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  function ask<T>(request: Request): Promise<T> {
    if (!worker) {
      worker = makeWorker();
      worker.onmessage = (event) => {
        const reply = event.data;
        const promise = waiting.get(reply.id);
        if (!promise) return;
        waiting.delete(reply.id);
        if (reply.ok) promise.resolve(reply.result);
        else promise.reject(new Error(reply.error));
      };
    }
    return new Promise<T>((resolve, reject) => {
      waiting.set(request.id, { resolve: resolve as (value: unknown) => void, reject });
      worker!.postMessage(request);
    });
  }

  return {
    /** A whole document; `null` when a newer request for a document has been made since. */
    async document(payload: Payload<'document'>): Promise<Formatted | null> {
      const id = nextId++;
      newestDocument = id;
      const result = await ask<Formatted>({ id, kind: 'document', ...payload });
      return id === newestDocument ? result : null;
    },
    /** Every reference as the list prints it, for the *References* window. */
    references(payload: Payload<'references'>): Promise<Array<{ id: string; text: string }>> {
      return ask({ id: nextId++, kind: 'references', ...payload });
    },
    /** One citation, for *Cite*'s examples; `null` when a key has no reference. */
    one(payload: Payload<'one'>): Promise<string | null> {
      return ask({ id: nextId++, kind: 'one', ...payload });
    },
  };
}
