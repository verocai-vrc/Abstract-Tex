import { describe, expect, it } from 'vitest';
import { formatClient, type Reply, type Request, type WorkerLike } from './client';

/** A Worker that answers only when told to, in any order. */
function fakeWorker() {
  const received: Request[] = [];
  const worker: WorkerLike & { answer(id: number, result: unknown): void } = {
    onmessage: null,
    postMessage: (request) => received.push(request),
    answer(id, result) {
      worker.onmessage?.({ data: { id, ok: true, result } as Reply } as MessageEvent<Reply>);
    },
  };
  return { worker, received };
}

const input = { style: 'apa' as const, items: [], cited: [] };
const made = { citations: new Map(), list: [], missing: [] };

describe('formatClient', () => {
  it('makes its Worker only when first asked', () => {
    let made = 0;
    const client = formatClient(() => {
      made++;
      return fakeWorker().worker;
    });
    expect(made).toBe(0);
    void client.references({ style: 'apa', items: [], output: 'html' });
    void client.references({ style: 'apa', items: [], output: 'html' });
    expect(made).toBe(1);
  });

  it('answers a document request that a newer one replaced with null', async () => {
    const { worker, received } = fakeWorker();
    const client = formatClient(() => worker);
    const first = client.document({ input, output: 'latex' });
    const second = client.document({ input, output: 'latex' });
    worker.answer(received[1]!.id, made);
    worker.answer(received[0]!.id, made);
    expect(await second).toBe(made);
    expect(await first).toBeNull();
  });

  it('passes on a formatter error as a rejection', async () => {
    const { worker, received } = fakeWorker();
    const client = formatClient(() => worker);
    const asked = client.one({ style: 'ieee', items: [], written: { form: 'name', keys: ['x'] }, output: 'html' });
    worker.onmessage?.({ data: { id: received[0]!.id, ok: false, error: 'bad style' } } as MessageEvent<Reply>);
    await expect(asked).rejects.toThrow('bad style');
  });
});
