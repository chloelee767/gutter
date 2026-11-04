import { randomInt } from 'node:crypto';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SUFFIX_LENGTH = 6;

export type IdPrefix = 't' | 'c';

/** "t_" / "c_" + 6 random [a-z0-9]. Pass `taken` to avoid ids already in use. */
export function newId(prefix: IdPrefix, taken?: ReadonlySet<string>): string {
  for (;;) {
    let suffix = '';
    for (let i = 0; i < SUFFIX_LENGTH; i++) suffix += ALPHABET[randomInt(ALPHABET.length)];
    const id = `${prefix}_${suffix}`;
    if (!taken?.has(id)) return id;
  }
}

export function isThreadId(id: string): boolean {
  return id.startsWith('t_');
}

export function isCommentId(id: string): boolean {
  return id.startsWith('c_');
}

/** Whether `id` matches a user-typed id or prefix, with or without its "t_"/"c_". */
export function matchesIdQuery(id: string, query: string): boolean {
  return id.startsWith(query) || id.slice(2).startsWith(query);
}
