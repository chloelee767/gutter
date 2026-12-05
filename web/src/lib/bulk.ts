export interface BulkResult {
  done: string[];
  failed: { id: string; message: string }[];
}

/** Runs `run` for each id one at a time, in order; a failure is recorded and the remaining ids still run. */
export async function runBulk(ids: readonly string[], run: (id: string) => Promise<unknown>): Promise<BulkResult> {
  const result: BulkResult = { done: [], failed: [] };
  for (const id of ids) {
    try {
      await run(id);
      result.done.push(id);
    } catch (err) {
      result.failed.push({ id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

/** One `<title>: <message>` line per failure, for an error toast; an id with no known title is shown as the id. */
export function failureText(failed: BulkResult['failed'], titles: ReadonlyMap<string, string>): string {
  return failed.map((f) => `${titles.get(f.id) ?? f.id}: ${f.message}`).join('\n');
}
