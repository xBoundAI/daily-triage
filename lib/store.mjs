// Keeps your banked time and pushed cards in one file on this computer.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { checkDay, emptyDay } from '../public/day.js';

export function fileStore(path) {
  return {
    load() {
      let text;
      try {
        text = readFileSync(path, 'utf8');
      } catch (e) {
        if (e.code === 'ENOENT') return emptyDay();
        throw e;
      }
      return checkDay(JSON.parse(text));
    },
    // Writes a new file, then swaps it in, so a crash cannot leave half a file.
    save(state) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.new`, JSON.stringify(state, null, 1));
      renameSync(`${path}.new`, path);
    },
  };
}

export function memoryStore() {
  let state = emptyDay();
  return { load: () => state, save: (s) => (state = s) };
}
