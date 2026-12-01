// Opening a PDF's bytes with pdf.js, on the one worker the window has (S20.9).
//
// Owns: the `PDFWorker` every document is opened on. Never destroys it: it lives as long as the window.
//
// pdf.js can be told about a worker two ways. With `GlobalWorkerOptions.workerPort`, each
// `getDocument` wraps the port in a `PDFWorker` that its document owns, so destroying any document marks
// that worker as going away, and a document opened meanwhile is refused ("the worker is being destroyed").
// The pane does exactly that when a newer PDF arrives while one is still opening. Passing a `PDFWorker` we
// made ourselves as `worker` makes it nobody's to destroy. So `workerPort` is not set at all: a
// `getDocument` without our worker would be handed this same one, and could destroy it.

/** The two things of pdf.js this needs; the app's build and the tests' Node build both have them. */
/** (`create`, not `new`: pdf.js's own types say its constructor takes no port, which is a slip in them.) */
interface PdfLib<SharedWorker, Task> {
  PDFWorker: { create(options: { port: Worker }): SharedWorker };
  getDocument(source: { data: Uint8Array; worker: SharedWorker }): Task;
}

/** A function that opens a PDF's bytes, every time on the same worker, behind `port`. */
export function documentOpener<SharedWorker, Task>(lib: PdfLib<SharedWorker, Task>, port: Worker): (data: Uint8Array) => Task {
  const worker = lib.PDFWorker.create({ port });
  return (data) => lib.getDocument({ data, worker });
}
