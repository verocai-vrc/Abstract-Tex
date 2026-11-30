// For the tests of this folder only: every `.tex` file the app ships or tries itself on.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Sample {
  name: string;
  text: string;
}

/** With `\n` alone, as a buffer has them. */
export function corpus(): Sample[] {
  const found: Sample[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder)) {
      const path = join(folder, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (path.endsWith('.tex')) found.push({ name: path, text: readFileSync(path, 'utf8').replace(/\r\n?/g, '\n') });
    }
  };
  for (const folder of ['templates', 'fixtures']) walk(folder);
  return found;
}
