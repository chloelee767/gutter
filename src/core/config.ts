import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_TRASH_RETENTION_DAYS = 7;

/** `trashRetentionDays` from `$GUTTER_HOME/config.json`: how long a deleted review stays restorable. */
export function readTrashRetentionDays(home: string): number {
  try {
    const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as { trashRetentionDays?: unknown };
    const days = config.trashRetentionDays;
    if (typeof days === 'number' && Number.isFinite(days) && days > 0) return days;
  } catch {
    // Missing or malformed: the default applies.
  }
  return DEFAULT_TRASH_RETENTION_DAYS;
}
