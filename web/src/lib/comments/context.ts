import { getContext } from 'svelte';

export const ZONE_CONTEXT = Symbol('gutter-comments-zone');

export interface ZoneContext {
  /** Return keyboard focus to the code editor hosting the zone. */
  focusEditor(): void;
}

const noop: ZoneContext = { focusEditor() {} };

export function zoneContext(): ZoneContext {
  return getContext<ZoneContext | undefined>(ZONE_CONTEXT) ?? noop;
}
