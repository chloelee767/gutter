// The editor context menu's rows: which actions, their labels and keys, as the action table has them. Pure.
import { action, actionKeysText, actionLabel, availability, type ActionContext, type ActionId, type Availability } from './actiontable';

const MENU_ITEMS: readonly (ActionId | 'separator')[] = [
  'definition',
  'type-definition',
  'references',
  'implementations',
  'separator',
  'add-comment',
  'collapse-unchanged-here',
  'separator',
  'copy-selection',
  'permalink-copy',
  'permalink-open',
];

export interface MenuEntry {
  id: ActionId;
  label: string;
  keys: string;
  availability: Exclude<Availability, { state: 'hidden' }>;
}

export interface MenuModel {
  entries: (MenuEntry | 'separator')[];
  /** The reason most disabled rows share, shown once under the rows. */
  reason: string | null;
}

export function menuModel(ctx: ActionContext, vimKeys: boolean): MenuModel {
  const entries: MenuModel['entries'] = [];
  for (const item of MENU_ITEMS) {
    if (item === 'separator') {
      if (entries.length > 0 && entries.at(-1) !== 'separator') entries.push('separator');
      continue;
    }
    const def = action(item);
    const state = availability(def, ctx);
    if (state.state === 'hidden') continue;
    entries.push({
      id: item,
      label: actionLabel(def, ctx),
      keys: actionKeysText(def, { vimKeys, stream: ctx.stream }),
      availability: state,
    });
  }
  if (entries.at(-1) === 'separator') entries.pop();
  return { entries, reason: commonReason(entries) };
}

function commonReason(entries: MenuModel['entries']): string | null {
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (e !== 'separator' && e.availability.state === 'disabled') counts.set(e.availability.reason, (counts.get(e.availability.reason) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [reason, count] of counts) if (best === null || count > counts.get(best)!) best = reason;
  return best;
}

/** The next enabled row from `from` (-1: none selected) in `dir`, wrapping; -1 when no row is enabled. */
export function stepIndex(entries: MenuModel['entries'], from: number, dir: 1 | -1): number {
  const n = entries.length;
  let i = from < 0 ? (dir === 1 ? -1 : n) : from;
  for (let step = 0; step < n; step++) {
    i = (i + dir + n) % n;
    const e = entries[i];
    if (e !== 'separator' && e.availability.state === 'enabled') return i;
  }
  return -1;
}
