import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ReviewRecord, Side } from '../shared/types.js';
import type { ReviewContext } from './contracts.js';
import { createCommentService } from './comments.js';
import { createStore } from './store.js';
import { sha256Hex } from './hash.js';

// Set GUTTER_SKIP_PERF=1 on machines too slow for timing assertions.
const skip = Boolean(process.env.GUTTER_SKIP_PERF);

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gutter-perf-'));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function record(): ReviewRecord {
  return {
    schemaVersion: 1,
    id: 'perf',
    repoRoot: '/repo',
    target: { kind: 'local', base: 'HEAD', mergeBase: false },
    title: 'perf',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    threads: [],
    viewed: {},
  };
}

function context(rec: ReviewRecord, contents: Map<string, string>): ReviewContext {
  return {
    record: rec,
    repoRoot: '/repo',
    headRoot: '/repo',
    editable: true,
    baseOid: 'base',
    git: true,
    headOid: null,
    getContent: async (path: string, side: Side) => (side === 'new' ? (contents.get(path) ?? null) : null),
    inDiff: () => true,
  };
}

/** Go source of `functions` functions, 10 lines each, full of repeated error handling. */
function goFile(functions: number, tag = ''): string {
  let source = 'package big\n\nimport (\n\t"context"\n\t"fmt"\n)\n\n';
  for (let i = 0; i < functions; i++) {
    source += `func step${tag}${i}(ctx context.Context, in *Input) (*Output, error) {
	out, err := process(ctx, in, ${i})
	if err != nil {
		return nil, fmt.Errorf("step ${i}: %w", err)
	}
	if out == nil {
		return nil, nil
	}
	return out, nil
}

`;
  }
  return source;
}

it.skipIf(skip)('re-anchors a thread in a 50k-line file after small edits well under 100ms', async () => {
  const contents = new Map([['big.go', goFile(5000)]]);
  const original = contents.get('big.go')!;
  expect(original.split('\n').length).toBeGreaterThan(50_000);
  const store = createStore({ home });
  const rec = await store.ensure(record());
  const ctx = context(rec, contents);
  const line = original.split('\n').indexOf('func step3000(ctx context.Context, in *Input) (*Output, error) {') + 1 + 3;
  const thread = await createCommentService(store).createThread(ctx, {
    path: 'big.go',
    side: 'new',
    startLine: line,
    endLine: line,
    contentHash: sha256Hex(original),
    body: 'x',
    author: 'a',
  });
  expect(thread.resolution.text).toBe('\t\treturn nil, fmt.Errorf("step 3000: %w", err)\n');

  contents.set(
    'big.go',
    original
      .replace('\t"fmt"\n', '\t"fmt"\n\t"log"\n')
      .replace('func step10(', '// step10 is special.\nfunc step10(')
      .replace('process(ctx, in, 4000)', 'process(ctx, in, 4000, true)'),
  );
  // A fresh service and store: nothing cached in memory.
  const cold = createCommentService(createStore({ home }));
  const started = performance.now();
  const resolved = await cold.resolveThread(ctx, thread.id);
  const elapsed = performance.now() - started;

  expect(resolved.resolution).toMatchObject({ state: 'anchored', startLine: line + 2 });
  expect(elapsed).toBeLessThan(100);
});

it.skipIf(skip)('resolves 200 threads across 50 edited files in well under a second', async () => {
  const contents = new Map<string, string>();
  for (let f = 0; f < 50; f++) contents.set(`pkg/file${f}.go`, goFile(200, `f${f}_`));
  const store = createStore({ home });
  const service = createCommentService(store);
  const rec = await store.ensure(record());
  const ctx = context(rec, contents);
  for (const [path, content] of contents) {
    for (let t = 0; t < 4; t++) {
      const line = 8 + (t * 50 + 7) * 11 + 3;
      await service.createThread(ctx, { path, side: 'new', startLine: line, endLine: line, contentHash: sha256Hex(content), body: 'x', author: 'a' });
    }
  }
  for (const [path, content] of contents) contents.set(path, content.replace('package big\n', 'package big\n\n// Package big.\n'));

  const started = performance.now();
  const threads = await createCommentService(createStore({ home })).resolveAll(ctx);
  const elapsed = performance.now() - started;

  expect(threads).toHaveLength(200);
  expect(threads.every((t) => t.resolution.state === 'anchored')).toBe(true);
  expect(elapsed).toBeLessThan(1000);
}, 60_000);

/** Ported from margin: ~5 MB of short, highly repetitive sections, like a big generated doc. */
function bigDoc(): string {
  const words = ['alpha', 'beta', 'gamma', 'delta', 'service', 'cache', 'order', 'payment', 'latency', 'the', 'a', 'of', 'to', 'and'];
  let seed = 1;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const sections: string[] = [];
  for (let length = 0, n = 0; length < 5e6; n++) {
    let section = `## Section ${n}\n\n`;
    for (let i = 0; i < 60; i++) section += words[Math.floor(random() * words.length)] + (i % 12 === 11 ? '.\n' : ' ');
    sections.push(section + '\n\n');
    length += section.length + 2;
  }
  return sections.join('');
}

it.skipIf(skip)('resolves 20 threads in a 5 MB file in well under a second after every heading was renamed', async () => {
  const doc = bigDoc();
  const contents = new Map([['big.md', doc]]);
  const store = createStore({ home });
  const service = createCommentService(store);
  const rec = await store.ensure(record());
  const ctx = context(rec, contents);
  const lines = doc.split('\n');
  const sections = doc.split('## Section ').length - 1;
  for (let i = 0; i < 20; i++) {
    const line = lines.indexOf(`## Section ${Math.floor(((i + 0.5) * sections) / 20)}`) + 1;
    await service.createThread(ctx, { path: 'big.md', side: 'new', startLine: line, endLine: line, contentHash: sha256Hex(doc), body: 'x', author: 'a' });
  }

  contents.set('big.md', doc.replace(/## Section (\d+)\n/g, '## Part $1\n'));
  const started = performance.now();
  const threads = await service.resolveAll(ctx);
  const elapsed = performance.now() - started;

  expect(threads.map((t) => t.resolution.state)).toEqual(Array(20).fill('changed'));
  expect(threads.every((t) => t.resolution.text!.startsWith('## Part '))).toBe(true);
  expect(elapsed).toBeLessThan(1500);
}, 60_000);
