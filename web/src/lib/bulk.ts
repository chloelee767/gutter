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
