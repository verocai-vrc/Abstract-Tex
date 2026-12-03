// The formatter's own thread (S21.4). citeproc-js takes about half a second to build a style and most of a
// second to format a long thesis from scratch, so it never runs where the editor does: typing must never wait
// for it (DESIGN.md §2, rule 2). This file only unwraps a request, calls `format.ts`, and posts the answer.

import { formatDocument, formatOne, formatReferences } from './format';
import type { Request, Reply } from './client';

function answer(request: Request): Extract<Reply, { ok: true }>['result'] {
  switch (request.kind) {
    case 'document':
      return formatDocument(request.input, request.output);
    case 'references':
      return formatReferences(request.style, request.items, request.output);
    case 'one':
      return formatOne(request.style, request.items, request.written, request.output);
  }
}

self.onmessage = (event: MessageEvent<Request>) => {
  const request = event.data;
  let reply: Reply;
  try {
    reply = { id: request.id, ok: true, result: answer(request) };
  } catch (error) {
    reply = { id: request.id, ok: false, error: String(error) };
  }
  self.postMessage(reply);
};
