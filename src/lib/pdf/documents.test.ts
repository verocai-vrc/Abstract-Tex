import { afterEach, expect, it } from 'vitest';
import { loadPdfJs, makePdf } from './pdf-test-support';
import { documentOpener } from './documents';

// The S20.9 exit walk: a chapter's draft PDF and the whole document's PDF arrive 80 ms apart. The draft's
// load gives up and destroys its document while the whole one is being opened. With only
// `GlobalWorkerOptions.workerPort` set, that destroy marked the one shared worker as going away, and opening
// the next document threw "PDFWorker.create - the worker is being destroyed" (the bar under the PDF went
// with it). The port here has nothing at its other end, so no document finishes opening: the failure is
// thrown by `getDocument` itself, before any of that.
const channels: MessageChannel[] = [];
afterEach(() => {
  for (const channel of channels.splice(0)) {
    channel.port1.close();
    channel.port2.close();
  }
});

it('a document destroyed while the next one is opened does not stop the next one', async () => {
  const { lib } = await loadPdfJs();
  const channel = new MessageChannel();
  channels.push(channel);
  // A port is what pdf.js asks for; Node has no `Worker`, and a `MessagePort` is all pdf.js uses of one.
  const open = documentOpener(lib, channel.port1 as unknown as Worker);

  const draft = open(makePdf([['draft']]));
  draft.promise.catch(() => {}); // it is given up, as the pane gives it up
  void draft.destroy(); // not awaited: the next PDF is already on its way
  expect(() => open(makePdf([['whole']]))).not.toThrow();
});
