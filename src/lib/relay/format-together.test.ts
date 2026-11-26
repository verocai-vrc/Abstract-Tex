// S18.19: "a live session with both people formatting one paragraph". Two authors press the toolbar's own
// presses at once on one paragraph, through the real relay, as y-codemirror passes an editor's changes
// on: each press is the pure function the bar calls, applied to that author's copy. Skipped, like the
// v0.8 exit demo, when the relay binary is not built (`cargo build -p abstract-tex-relay`).

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { toggleInline, type Edit } from '../editor/format/inline';
import { toggleList } from '../editor/format/list';
import type { Declined } from '../editor/format/inline';
import { tokens } from '../editor/format/reader';
import { createInvite } from './invite';
import { LiveSession } from './live-session';

const relayBinary = process.env.ABSTRACT_TEX_RELAY_BIN ?? path.resolve('target/debug/abstract-tex-relay');

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function waitUntil(check: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Braces and environments still pair: depth at the end, lowest depth on the way, open environments. */
function balance(text: string): string {
  let depth = 0;
  let lowest = 0;
  let environments = 0;
  for (const { kind } of tokens(text)) {
    if (kind === 'open') depth++;
    if (kind === 'close') lowest = Math.min(lowest, --depth);
    if (kind === 'begin') environments++;
    if (kind === 'end') environments--;
  }
  return `${depth} ${lowest} ${environments}`;
}

/** A press on one author's copy, passed on as an editor's changes are: last first, so offsets hold. */
function press(text: Y.Text, edit: Edit | Declined): void {
  if ('declined' in edit) throw new Error(`declined: ${edit.declined}`);
  text.doc!.transact(() => {
    for (const change of [...edit.changes].sort((a, b) => b.from - a.from)) {
      if (change.to > change.from) text.delete(change.from, change.to - change.from);
      if (change.insert) text.insert(change.from, change.insert);
    }
  });
}

const word = (text: string, w: string): [number, number] => [text.indexOf(w), text.indexOf(w) + w.length];

describe.skipIf(!existsSync(relayBinary))('two people formatting one paragraph, against the real relay', () => {
  let relay: ChildProcess | null = null;
  afterAll(() => {
    relay?.kill();
  });

  it('both presses land, the braces still pair, and the next presses read the merged paragraph', async () => {
    const relayPort = await freePort();
    relay = spawn(relayBinary, [], { env: { ...process.env, ABSTRACT_TEX_RELAY_ADDR: `127.0.0.1:${relayPort}` }, stdio: 'ignore' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const invite = createInvite(`127.0.0.1:${relayPort}`);

    const start = '\\begin{document}\nLocal compilation removes the queue and everything follows.\n\\end{document}\n';
    const adasDoc = new Y.Doc();
    const adas = adasDoc.getText('content');
    adas.insert(0, start);
    const ada = await LiveSession.connect(adasDoc, invite, { name: 'Ada', color: '#30bced', colorLight: '#30bced33' }, [100, 200]);
    const beasDoc = new Y.Doc();
    const beas = beasDoc.getText('content');
    const bea = await LiveSession.connect(beasDoc, invite, { name: 'Bea', color: '#ee6352', colorLight: '#ee635233' }, [100, 200]);
    await waitUntil(() => beas.toString() === start, 'Bea to receive the paragraph');

    // At once, before either sees the other: Ada bolds "compilation", Bea italicises "queue".
    press(adas, toggleInline(start, ...word(start, 'compilation'), 'bold'));
    press(beas, toggleInline(start, ...word(start, 'queue'), 'italic'));
    await waitUntil(() => adas.toString() === beas.toString() && adas.toString().includes('\\emph'), 'the two to converge');

    const merged = adas.toString();
    expect(merged).toContain('\\textbf{compilation}');
    expect(merged).toContain('\\emph{queue}');
    expect(balance(merged)).toBe(balance(start));

    // Then, at once again: Bea makes the paragraph a list, Ada takes her bold off.
    const at = merged.indexOf('follows');
    press(beas, toggleList(merged, at, at, 'itemize'));
    press(adas, toggleInline(merged, ...word(merged, 'compilation'), 'bold'));
    await waitUntil(
      () => adas.toString() === beas.toString() && adas.toString().includes('\\item') && !adas.toString().includes('\\textbf'),
      'the second round to converge',
    );
    const last = adas.toString();
    expect(last).toContain('\\item Local compilation removes the \\emph{queue}');
    expect(balance(last)).toBe(balance(start));

    await ada.destroy();
    await bea.destroy();
  }, 30_000);
});
