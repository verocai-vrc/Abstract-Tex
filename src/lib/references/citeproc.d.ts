// citeproc-js ships no types. Only what `format.ts` uses is described; the engine's own surface is typed
// there, where it is called.
declare module 'citeproc' {
  const CSL: {
    Engine: new (sys: unknown, style: string, lang?: string, forceLang?: boolean) => unknown;
    Output: { Formats: Record<string, Record<string, unknown>> & { text: Record<string, unknown> } };
  };
  export default CSL;
}
