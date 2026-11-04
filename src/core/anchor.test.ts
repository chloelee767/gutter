import { describe, expect, it } from 'vitest';
import type { Anchor } from '../shared/types.js';
import { makeSnapshot, resolveAnchor } from './anchor.js';
import { sha256Hex as sha256 } from './hash.js';

const snapshots = new Map<string, string>();
const getSnapshot = (hash: string) => snapshots.get(hash) ?? null;
const noSnapshots = () => null;

interface Version {
  content: string;
  hash: string;
}

function version(content: string): Version {
  const hash = sha256(content);
  snapshots.set(hash, content);
  return { content, hash };
}

function anchorOn(doc: Version, quote: string, fromIndex = 0): Anchor {
  const start = doc.content.indexOf(quote, fromIndex);
  if (start === -1) throw new Error(`quote not in doc: ${quote}`);
  const snapshot = makeSnapshot(doc.content, doc.hash, { start, end: start + quote.length });
  return { original: snapshot, current: snapshot };
}

function resolve(anchor: Anchor, doc: Version, snapshotLookup = getSnapshot) {
  return resolveAnchor(anchor, doc.content, doc.hash, snapshotLookup);
}

const BASE = `# Plan

The quick brown fox jumps over the lazy dog.

## Details

We should migrate the database before launch.
Another sentence here for context.

## Risks

Latency may increase during migration.
`;

describe('resolveAnchor', () => {
  it('keeps the same range when nothing changed', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'quick brown fox');
    const { resolution, current } = resolve(anchor, v1);
    expect(resolution).toMatchObject({ state: 'anchored', text: 'quick brown fox', startLine: 3, endLine: 3 });
    expect(current).toBe(anchor.current);
  });

  it('shifts when text is inserted before the anchor', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'migrate the database');
    const v2 = version(BASE.replace('# Plan\n', '# Plan\n\nA brand new intro paragraph.\n'));
    const { resolution, current } = resolve(anchor, v2);
    expect(resolution).toMatchObject({ state: 'anchored', text: 'migrate the database', startLine: 9 });
    expect(current.start).toBe(v2.content.indexOf('migrate the database'));
    expect(current.docHash).toBe(v2.hash);
  });

  it('grows and becomes changed when text is inserted inside the anchor', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'quick brown fox');
    const v2 = version(BASE.replace('quick brown', 'quick and very brown'));
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'changed', text: 'quick and very brown fox' });
  });

  it('does not absorb text inserted exactly at the start boundary', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'quick brown fox');
    const v2 = version(BASE.replace('The quick', 'The very quick'));
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'anchored', text: 'quick brown fox' });
  });

  it('does not absorb text inserted exactly at the end boundary', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'quick brown fox');
    const v2 = version(BASE.replace('brown fox jumps', 'brown fox and a cat jumps'));
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'anchored', text: 'quick brown fox' });
  });

  it('does not absorb text glued directly onto either edge', () => {
    const v1 = version('alpha [target] omega\n');
    const anchor = anchorOn(v1, 'target');
    const v2 = version('alpha [XXtargetYY] omega\n');
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'anchored', text: 'target' });
  });

  it('shifts back when text before the anchor is deleted', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'Latency may increase');
    const v2 = version(BASE.replace('Another sentence here for context.\n', ''));
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'anchored', text: 'Latency may increase', startLine: 11 });
  });

  it('is changed when a word inside the anchor is edited', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'We should migrate the database before launch.');
    const v2 = version(BASE.replace('the database before', 'the old database right before'));
    const { resolution, current } = resolve(anchor, v2);
    expect(resolution).toMatchObject({ state: 'changed', text: 'We should migrate the old database right before launch.' });
    expect(current.quote).toBe(resolution.text);
    expect(anchor.original.quote).toBe('We should migrate the database before launch.');
  });

  it('is orphaned with a nearLine when the anchored sentence is deleted', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'We should migrate the database before launch.\n');
    const v2 = version(BASE.replace('We should migrate the database before launch.\n', ''));
    const { resolution, current } = resolve(anchor, v2);
    expect(resolution).toMatchObject({ state: 'orphaned', start: null, end: null, text: null, nearLine: 7 });
    expect(current).toBe(anchor.current);
  });

  it('is orphaned when the anchored text is rewritten completely', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'We should migrate the database before launch.');
    const v2 = version(BASE.replace('We should migrate the database before launch.', 'Postpone everything; Q3 is off.'));
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'orphaned', nearLine: 7 });
  });

  it('follows a paragraph moved elsewhere', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'Latency may increase during migration.');
    const moved = BASE.replace('\n## Risks\n\nLatency may increase during migration.\n', '').replace(
      '# Plan\n',
      '# Plan\n\nLatency may increase during migration.\n',
    );
    const v2 = version(moved);
    expect(resolve(anchor, v2).resolution).toMatchObject({
      state: 'anchored',
      text: 'Latency may increase during migration.',
      startLine: 3,
    });
  });

  it('stays on the right occurrence when identical text is duplicated elsewhere', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'We should migrate the database before launch.');
    const v2 = version(BASE.replace('# Plan\n', '# Plan\n\nWe should migrate the database before launch.\n'));
    const { resolution } = resolve(anchor, v2);
    expect(resolution).toMatchObject({ state: 'anchored', startLine: 9 });
    expect(resolution.start).toBe(v2.content.lastIndexOf('We should migrate the database before launch.'));
  });

  it('uses prefix/suffix to pick among duplicates when no snapshot is available', () => {
    const v1 = version('Intro A: repeat me please. End A.\n\nIntro B: repeat me please. End B.\n');
    const anchor = anchorOn(v1, 'repeat me please', 20);
    const v2 = version('New first line.\n' + v1.content);
    const { resolution } = resolve(anchor, v2, noSnapshots);
    expect(resolution.start).toBe(v2.content.lastIndexOf('repeat me please'));
    expect(resolution.state).toBe('anchored');
  });

  it('prefers the closest occurrence when duplicates have identical context', () => {
    const block = 'same context before -- the quote -- same context after\n';
    const v1 = version(block + block + block);
    const anchor = anchorOn(v1, 'the quote', block.length);
    const v2 = version('x' + v1.content);
    const { resolution } = resolve(anchor, v2, noSnapshots);
    expect(resolution.start).toBe(block.length + 1 + block.indexOf('the quote'));
  });

  it('stays anchored through whitespace-only reflow', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'We should migrate the database before launch.');
    const v2 = version(BASE.replace('We should migrate the database before launch.', 'We should migrate the\ndatabase   before launch.'));
    expect(resolve(anchor, v2).resolution).toMatchObject({
      state: 'anchored',
      text: 'We should migrate the\ndatabase   before launch.',
      startLine: 7,
      endLine: 8,
    });
  });

  it('stays anchored when line endings switch to CRLF', () => {
    const v1 = version(BASE);
    const singleLine = anchorOn(v1, 'quick brown fox');
    const multiLine = anchorOn(v1, 'launch.\nAnother sentence');
    const v2 = version(BASE.replaceAll('\n', '\r\n'));
    expect(resolve(singleLine, v2).resolution).toMatchObject({ state: 'anchored', text: 'quick brown fox', startLine: 3 });
    expect(resolve(multiLine, v2).resolution).toMatchObject({
      state: 'anchored',
      text: 'launch.\r\nAnother sentence',
      startLine: 7,
      endLine: 8,
    });
  });

  it('handles emoji (surrogate pairs) before and inside the anchor', () => {
    const v1 = version('Party 🎉 time: celebrate the 🚀 launch today.\n');
    const anchor = anchorOn(v1, 'celebrate the 🚀 launch');
    const v2 = version('🔥🔥 Party 🎉 time: celebrate the 🚀 launch today.\n');
    const { resolution } = resolve(anchor, v2);
    expect(resolution).toMatchObject({ state: 'anchored', text: 'celebrate the 🚀 launch' });
    expect(resolution.start).toBe(anchor.current.start + 5);
  });

  it('never leaves a range edge inside a surrogate pair', () => {
    const v1 = version('a 🎉 b\n');
    const halfEmojiStart = v1.content.indexOf('🎉') + 1;
    const snapshot = makeSnapshot(v1.content, v1.hash, { start: halfEmojiStart, end: halfEmojiStart + 1 });
    expect(snapshot.quote).toBe('🎉');

    const v2 = version('a 🎉🎉 b\n');
    const { resolution } = resolve({ original: snapshot, current: snapshot }, v2);
    expect(resolution.text).toBe('🎉');
  });

  it('falls back to quote search when the snapshot is missing', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'Latency may increase');
    const v2 = version(BASE.replace('# Plan', '# Plan, revised and extended'));
    const { resolution } = resolve(anchor, v2, noSnapshots);
    expect(resolution).toMatchObject({ state: 'anchored', text: 'Latency may increase', startLine: 12 });
  });

  it('finds lightly edited text by fuzzy search when the snapshot is missing', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'We should migrate the database before launch.');
    const v2 = version(BASE.replace('migrate the database', 'migrate that database'));
    const { resolution } = resolve(anchor, v2, noSnapshots);
    expect(resolution.state).toBe('changed');
    expect(resolution.text).toContain('migrate that database');
    expect(resolution.startLine).toBe(7);
  });

  it('is orphaned with no nearLine when the snapshot is missing and the text is gone', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'We should migrate the database before launch.');
    const v2 = version(BASE.replace('We should migrate the database before launch.', ''));
    expect(resolve(anchor, v2, noSnapshots).resolution).toMatchObject({ state: 'orphaned', nearLine: null });
  });

  it('does not jump to an identical short phrase elsewhere when its own line is deleted', () => {
    const v1 = version('Latency may rise during migration.\nLatency may rise during peak hours.\n');
    const anchor = anchorOn(v1, 'Latency may rise', 10);
    const v2 = version('Latency may rise during migration.\n');
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'orphaned', nearLine: 2 });
  });

  it('re-finds text that was deleted and later restored', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'We should migrate the database before launch.');
    const v2 = version(BASE.replace('We should migrate the database before launch.\n', ''));
    const orphaned = resolve(anchor, v2);
    expect(orphaned.resolution.state).toBe('orphaned');

    const v3 = version(v2.content + '\nWe should migrate the database before launch.\n');
    const sticky: Anchor = { original: anchor.original, current: orphaned.current };
    expect(resolve(sticky, v3).resolution).toMatchObject({ state: 'anchored', startLine: 13 });
  });

  it('tracks through multiple successive edits via the sticky current snapshot', () => {
    let anchor = anchorOn(version(BASE), 'migrate the database');
    const edits = [
      (s: string) => s.replace('# Plan', '# Launch plan'),
      (s: string) => s.replace('migrate the database', 'migrate the main database'),
      (s: string) => s.replace('## Details\n', '## Details\n\nSome extra context first.\n'),
      (s: string) => s.replace('the main database', 'the primary database'),
    ];
    let content = BASE;
    for (const edit of edits) {
      content = edit(content);
      const doc = version(content);
      const { current } = resolve(anchor, doc);
      expect(current.docHash).toBe(doc.hash);
      anchor = { original: anchor.original, current };
    }
    const final = version(content);
    expect(resolve(anchor, final).resolution).toMatchObject({
      state: 'changed',
      text: 'migrate the primary database',
      startLine: 9,
    });
  });

  it('returns to anchored when an edit is reverted', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'quick brown fox');
    const v2 = version(BASE.replace('brown', 'red'));
    const changed = resolve(anchor, v2);
    expect(changed.resolution.state).toBe('changed');
    const sticky: Anchor = { original: anchor.original, current: changed.current };
    expect(resolve(sticky, version(BASE)).resolution).toMatchObject({ state: 'anchored', text: 'quick brown fox' });
  });

  it('reports line numbers for a range ending right after a newline', () => {
    const v1 = version(BASE);
    const anchor = anchorOn(v1, 'Another sentence here for context.\n');
    expect(resolve(anchor, v1).resolution).toMatchObject({ startLine: 8, endLine: 8 });
  });
});

describe('resolveAnchor never attaches to a different copy of repeated text', () => {
  const BOILERPLATE = 'This section is a placeholder and will be filled in later by the owning team.';

  it('orphans a deleted boilerplate paragraph instead of jumping to an identical copy', () => {
    const v1 = version(`# Doc\n\n## A\n\n${BOILERPLATE}\n\n## B\n\n${BOILERPLATE}\n\n## C\n`);
    const anchor = anchorOn(v1, BOILERPLATE, v1.content.indexOf('## B'));
    const v2 = version(`# Doc\n\n## A\n\n${BOILERPLATE}\n\n## C\n`);
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'orphaned', nearLine: 7 });
  });

  it('orphans a rewritten boilerplate paragraph, then re-finds it when the rewrite is undone', () => {
    const v1 = version(`# Doc\n\n## A\n\n${BOILERPLATE}\n\n## B\n\n${BOILERPLATE}\n`);
    const anchor = anchorOn(v1, BOILERPLATE, v1.content.indexOf('## B'));
    const v2 = version(`# Doc\n\n## A\n\n${BOILERPLATE}\n\n## B\n\nB is now written.\n`);
    const orphaned = resolve(anchor, v2);
    expect(orphaned.resolution.state).toBe('orphaned');

    const sticky: Anchor = { original: anchor.original, current: orphaned.current };
    expect(resolve(sticky, v1).resolution).toMatchObject({ state: 'anchored', startLine: 9 });
  });

  it('orphans a short word whose line was rewritten instead of using the same word on another line', () => {
    const lines = Array.from({ length: 50 }, (_, i) => `Item ${i} uses the cache for reads.`).join('\n');
    const v1 = version(lines);
    const anchor = anchorOn(v1, 'cache', v1.content.indexOf('Item 37 '));
    const v2 = version(lines.replace('Item 37 uses the cache', 'Item 37 uses the database'));
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'orphaned', nearLine: 38 });
  });

  it('orphans a table cell whose row was deleted instead of using the same value in another row', () => {
    const rows = ['| orders | Kafka | 3 |', '| payments | Kafka | 5 |', '| search | Kafka | 2 |'];
    const table = (r: string[]) => `| svc | bus | n |\n|---|---|---|\n${r.join('\n')}\n`;
    const v1 = version(table(rows));
    const anchor = anchorOn(v1, 'Kafka', v1.content.indexOf('payments'));
    const v2 = version(table([rows[0]!, rows[2]!]));
    expect(resolve(anchor, v2).resolution.state).toBe('orphaned');
  });

  it('orphans a deleted checklist item instead of attaching to a fragment of the next one', () => {
    const items = ['- [ ] Review the migration script', '- [ ] Run the migration script in staging', '- [ ] Run the migration script in prod'];
    const v1 = version(items.join('\n') + '\n');
    const anchor = anchorOn(v1, 'Run the migration script in staging');
    const v2 = version([items[0], items[2]].join('\n') + '\n');
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'orphaned', nearLine: 2 });
  });

  it('keeps a repeated line in its own section when sections are reordered', () => {
    const section = (name: string, owner: string) => `## ${name}\n\nOwner: ${owner}\nStatus: in progress\n`;
    const [auth, billing, search] = [section('Auth', 'alice'), section('Billing', 'bob'), section('Search', 'carol')];
    const v1 = version([auth, billing, search].join('\n'));
    const anchor = anchorOn(v1, 'Status: in progress', v1.content.indexOf('## Billing'));
    const v2 = version([search, auth, billing].join('\n'));
    const { resolution } = resolve(anchor, v2);
    expect(resolution.state).toBe('anchored');
    expect(resolution.start).toBe(v2.content.lastIndexOf('Status: in progress'));
  });
});

describe('resolveAnchor follows reordered look-alike lines', () => {
  const ITEMS = [
    '- checkout latency budget: 200ms at p99',
    '- search latency budget: 500ms at p99',
    '- payments latency budget: 300ms at p99',
    '- account latency budget: 250ms at p99',
  ];
  const list = (items: string[]) => `# SLOs\n\n${items.join('\n')}\n`;

  it('follows a list item moved by sorting instead of marking its old slot changed', () => {
    const v1 = version(list(ITEMS));
    const anchor = anchorOn(v1, ITEMS[0]!);
    const v2 = version(list([...ITEMS].sort()));
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'anchored', text: ITEMS[0], startLine: 4 });
  });

  it('follows a swapped item, and a short quote inside it', () => {
    const swapped = version(list([ITEMS[0]!, ITEMS[2]!, ITEMS[1]!, ITEMS[3]!]));
    const v1 = version(list(ITEMS));
    expect(resolve(anchorOn(v1, ITEMS[1]!), swapped).resolution).toMatchObject({ state: 'anchored', startLine: 5 });
    expect(resolve(anchorOn(v1, '500ms'), swapped).resolution).toMatchObject({ state: 'anchored', startLine: 5 });
  });
});

describe('resolveAnchor does not jump to a new copy when the original was edited or deleted in place', () => {
  const rows = (statuses: string[]) => statuses.map((status, i) => `| svc-${i} | ${status} | notes |`);
  const table = (lines: string[]) => `| svc | status | notes |\n|---|---|---|\n${lines.join('\n')}\n`;
  const STATUSES = ['done', 'TBD', 'done', 'TBD', 'done', 'TBD', 'done', 'TBD', 'done', 'TBD'];

  it('orphans a table cell edited in place instead of using the same value in a new row', () => {
    const v1 = version(table(rows(STATUSES)));
    const anchor = anchorOn(v1, 'TBD', v1.content.indexOf('svc-5'));
    const edited = rows(STATUSES);
    edited[5] = edited[5]!.replace('TBD', 'done');
    edited.splice(8, 0, '| svc-new | TBD | notes |');
    expect(resolve(anchor, version(table(edited))).resolution).toMatchObject({ state: 'orphaned', nearLine: 8 });
  });

  it('orphans a table cell whose row was deleted while a look-alike row was added elsewhere', () => {
    const v1 = version(table(rows(STATUSES)));
    const anchor = anchorOn(v1, 'TBD', v1.content.indexOf('svc-5'));
    const edited = rows(STATUSES);
    edited.splice(5, 1);
    edited.splice(7, 0, '| svc-new | TBD | notes |');
    expect(resolve(anchor, version(table(edited))).resolution.state).toBe('orphaned');
  });

  it('stays on a reworded phrase rather than moving to a new paragraph quoting the old wording', () => {
    const v1 = version('# Plan\n\nWe should cache the session tokens in Redis to cut login latency.\n\nOther text.\n');
    const anchor = anchorOn(v1, 'cache the session tokens in Redis');
    const v2 = version(
      '# Plan\n\nWe should keep session tokens in memory to cut login latency.\n\nOther text.\n\n' +
        'Alternative considered: cache the session tokens in Redis, rejected due to cost.\n',
    );
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'changed', startLine: 3 });
  });

  it('stays on an edited sentence rather than an unchanged copy pasted into a new summary', () => {
    const sentence = 'We will migrate the user table to the new cluster during the weekend window.';
    const v1 = version(`# Plan\n\n## Details\n\n${sentence}\n\nOther stuff here.\n`);
    const anchor = anchorOn(v1, sentence);
    const edited = 'We will migrate the user and orders tables to the new cluster during the weekend window, with a rollback plan.';
    const v2 = version(`# Plan\n\n## TL;DR\n\n${sentence}\n\n## Details\n\n${edited}\n\nOther stuff here.\n`);
    const { resolution } = resolve(anchor, v2);
    expect(resolution).toMatchObject({ state: 'changed', startLine: 9 });
    expect(resolution.text).toContain('user and orders tables');
  });

  it('stays on a ticked checklist item rather than an identical unticked item added elsewhere', () => {
    const v1 = version('## Backend\n\n- [ ] Write tests\n- [ ] Deploy\n\n## Frontend\n\n- [ ] Deploy\n');
    const anchor = anchorOn(v1, '- [ ] Write tests');
    const v2 = version('## Backend\n\n- [x] Write tests\n- [ ] Deploy\n\n## Frontend\n\n- [ ] Write tests\n- [ ] Deploy\n');
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'changed', text: '- [x] Write tests', startLine: 3 });
  });
});

describe('resolveAnchor in big or repetitive docs', () => {
  const NOTE = 'Note: this requires sign-off from the security team before release.';
  const tickets = (n: number) =>
    '# Tickets\n\n' + Array.from({ length: n }, (_, i) => `## Ticket ${i}\n\nDescription of ticket ${i}.\n\n> ${NOTE}\n\n`).join('');

  it('keeps a repeated note on its own copy when a 200 KB doc switches to CRLF', () => {
    const v1 = version(tickets(1800));
    expect(v1.content.length).toBeGreaterThan(200_000);
    const anchor = anchorOn(v1, NOTE, v1.content.indexOf('## Ticket 1200\n'));
    const v2 = version(v1.content.replaceAll('\n', '\r\n'));
    const { resolution } = resolve(anchor, v2);
    expect(resolution.state).toBe('anchored');
    expect(resolution.start).toBe(v2.content.indexOf(NOTE, v2.content.indexOf('## Ticket 1200\r\n')));
  });

  it('keeps a repeated cell on its own row in a 180 KB single-line table edited elsewhere', () => {
    const cell = 'status: TODO confirm with legal';
    const row = (i: number) =>
      `<tr><td>Item ${i}</td><td>reviewed by the platform team</td><td>${cell}</td><td>notes: none recorded so far</td></tr>`;
    const v1 = version('# Table\n\n<table>' + Array.from({ length: 1300 }, (_, i) => row(i)).join('') + '</table>\n');
    const anchor = anchorOn(v1, cell, v1.content.indexOf('Item 1000<'));
    const v2 = version(v1.content.replace('<td>Item 3</td>', '<td>Item three</td>'));
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'anchored', start: anchor.current.start + 4 });
  });

  it('keeps a repeated line on its own block when more than 20,000 identical lines shift', () => {
    const block = (status: string) => `### Item\n\nStatus: ${status}\nOwner: platform\n\n---\n`;
    const blocks = Array.from({ length: 4000 }, () => block('pending'));
    const v1 = version(blocks.join(''));
    const anchor = anchorOn(v1, 'Owner: platform', 3000 * block('pending').length);
    const edited = blocks.map((b, i) => (i % 97 === 0 ? block('done') : b));
    edited.splice(10, 0, block('new'));
    const v2 = version(edited.join(''));
    const { resolution } = resolve(anchor, v2);
    expect(resolution.state).toBe('anchored');
    expect(v2.content.slice(0, resolution.start!).split('Owner: platform').length - 1).toBe(3001);
  });

  it('finds a unique sentence inside a rewrite too big to refine, but not a repeated one', () => {
    const words = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta'];
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const filler = (n: number) => Array.from({ length: n }, () => words[Math.floor(random() * words.length)]).join(' ');
    const unique = 'The launch date moves to the second week of March.';
    const repeated = 'TODO confirm with legal.';
    const v1 = version(`# Doc\n\n${filler(15000)} ${unique} ${repeated} ${filler(15000)} ${repeated}\n`);
    const v2 = version(`# Doc\n\n${filler(15000)} ${repeated} ${unique} ${filler(15000)} ${repeated}\n`);
    expect(resolve(anchorOn(v1, unique), v2).resolution).toMatchObject({ state: 'anchored', text: unique });
    expect(resolve(anchorOn(v1, repeated), v2).resolution.state).toBe('orphaned');
  });
});

describe('resolveAnchor follows edited, reordered lines', () => {
  const items = ['auth', 'billing', 'search', 'feeds', 'chat', 'media'].map(
    (s) => `- Migrate the ${s} service to the new cluster by Q3, then decommission the old ${s} hosts.`,
  );
  const list = (lines: string[]) => `# Migration\n\n${lines.join('\n')}\n`;
  const moveBilling = (lines: string[]) => [lines[0]!, lines[2]!, lines[3]!, lines[4]!, lines[1]!, lines[5]!];

  it('follows a moved item when every item was reworded', () => {
    const v1 = version(list(items));
    const v2 = version(list(moveBilling(items).map((line) => line.replace('by Q3', 'by end of Q3'))));
    const { resolution } = resolve(anchorOn(v1, items[1]!), v2);
    expect(resolution).toMatchObject({ state: 'changed', startLine: 7 });
    expect(resolution.text).toContain('billing');
  });

  it('follows a phrase repeated on every line to its own moved item', () => {
    const v1 = version(list(items));
    const v2 = version(list(moveBilling(items).map((line) => line.replace('Migrate', 'Move'))));
    const anchor = anchorOn(v1, 'service to the new cluster by Q3', v1.content.indexOf('billing'));
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'anchored', startLine: 7 });
  });

  it('follows a moved table row by a short cell when the row is unchanged', () => {
    const table = (r: string[]) => `| svc | owner | tier |\n|---|---|---|\n${r.join('\n')}\n`;
    const r = ['| auth | alice | 1 |', '| cart | bob | 2 |', '| feed | alice | 2 |', '| pay | carol | 1 |'];
    const v1 = version(table(r));
    const v2 = version(table([...r].reverse()));
    expect(resolve(anchorOn(v1, 'alice'), v2).resolution).toMatchObject({ state: 'anchored', startLine: 6 });
  });
});

describe('resolveAnchor with duplicated sections', () => {
  const section = (rps: number) => `### Endpoint\n\nReturns 200 on success.\nRequires auth token.\nRate limited to ${rps} rps.\n`;

  it('keeps an unchanged line with its original section when an edited copy is pasted above it', () => {
    const v1 = version(`# API\n\n${section(10)}\n### Notes\n`);
    const anchor = anchorOn(v1, 'Requires auth token.');
    const v2 = version(`# API\n\n${section(50)}\n${section(10)}\n### Notes\n`);
    expect(resolve(anchor, v2).resolution).toMatchObject({ state: 'anchored', startLine: 12 });
  });
});

describe('resolveAnchor without the current snapshot', () => {
  const step = (i: number) =>
    `## Step ${i}\n\nBefore you start, take a backup. Then run the migration script and verify the row counts match.\n`;
  const runbook = '# Runbook\n\n' + Array.from({ length: 6 }, (_, i) => step(i)).join('\n');
  const prerequisites = 'Prerequisites: VPN access, database credentials, the on-call rota and a quiet hour.\n\n'.repeat(3);
  const withPrerequisites = runbook.replace('# Runbook\n\n', `# Runbook\n\n${prerequisites}`);

  it('diffs from the original snapshot when the current one is gone', () => {
    const v1 = version(runbook);
    const anchor = anchorOn(v1, 'run the migration script', v1.content.indexOf('## Step 4'));
    const lostCurrent = { ...anchor.current, docHash: 'garbage-collected' };
    const v2 = version(withPrerequisites);
    const { resolution } = resolve({ original: anchor.original, current: lostCurrent }, v2);
    expect(resolution.state).toBe('anchored');
    expect(resolution.start).toBe(v2.content.indexOf('run the migration script', v2.content.indexOf('## Step 4')));
  });

  it('orphans instead of guessing between identical copies when no snapshot is left', () => {
    const v1 = version(runbook);
    const anchor = anchorOn(v1, 'run the migration script', v1.content.indexOf('## Step 4'));
    expect(resolve(anchor, version(withPrerequisites), noSnapshots).resolution.state).toBe('orphaned');
  });
});
