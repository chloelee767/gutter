import { describe, expect, it } from 'vitest';
import { failureText, runBulk } from './bulk';

describe('runBulk', () => {
  it('keeps going after a failure and reports done and failed in input order', async () => {
    const ran: string[] = [];
    const result = await runBulk(['a', 'b', 'c', 'd'], async (id) => {
      ran.push(id);
      if (id === 'b') throw new Error('nope');
    });
    expect(ran).toEqual(['a', 'b', 'c', 'd']);
    expect(result.done).toEqual(['a', 'c', 'd']);
    expect(result.failed).toEqual([{ id: 'b', message: 'nope' }]);
  });

  it('runs one id at a time', async () => {
    let running = 0;
    let maxRunning = 0;
    await runBulk(['a', 'b', 'c'], async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
    });
    expect(maxRunning).toBe(1);
  });

  it('uses the string form of a non-Error rejection as the message', async () => {
    const result = await runBulk(['a'], () => Promise.reject('plain'));
    expect(result.failed).toEqual([{ id: 'a', message: 'plain' }]);
  });
});

describe('failureText', () => {
  it('lists title and message per failure, falling back to the id', () => {
    const failed = [
      { id: 'a', message: 'CONFLICT' },
      { id: 'b', message: 'gone' },
    ];
    expect(failureText(failed, new Map([['a', 'Fix retries']]))).toBe('Fix retries: CONFLICT\nb: gone');
  });
});
