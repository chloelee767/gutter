import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Works from both src/core (tests) and dist/core (built). */
export const packageRoot = fileURLToPath(new URL('../../', import.meta.url));

export const packageVersion: string = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
).version;
