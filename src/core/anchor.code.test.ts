// Re-anchoring line comments on code: short, repetitive lines (`return err`, `}`)
// must follow their own line through edits, and go orphaned rather than jump to a look-alike.
import { describe, expect, it } from 'vitest';
import type { Anchor } from '../shared/types.js';
import { makeSnapshot, resolveAnchor } from './anchor.js';
import { lineRange } from './comments.js';
import { sha256Hex } from './hash.js';
import { LineIndex } from './text.js';

const snapshots = new Map<string, string>();
const getSnapshot = (hash: string) => snapshots.get(hash) ?? null;

interface Version {
  content: string;
  hash: string;
}

function version(content: string): Version {
  const hash = sha256Hex(content);
  snapshots.set(hash, content);
  return { content, hash };
}

function anchorLines(doc: Version, startLine: number, endLine = startLine): Anchor {
  const snapshot = makeSnapshot(doc.content, doc.hash, lineRange(new LineIndex(doc.content), startLine, endLine));
  return { original: snapshot, current: snapshot };
}

function lineOf(doc: Version, text: string, occurrence = 1): number {
  const lines = doc.content.split('\n');
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.replace(/\r$/, '') === text && ++seen === occurrence) return i + 1;
  }
  throw new Error(`line not found: ${JSON.stringify(text)} #${occurrence}`);
}

function resolve(anchor: Anchor, doc: Version) {
  return resolveAnchor(anchor, doc.content, doc.hash, getSnapshot).resolution;
}

const SERVICE = `package service

import (
	"context"
	"errors"
	"fmt"
	"os"
)

type Service struct {
	users  UserStore
	orders OrderStore
}

func (s *Service) LoadUser(ctx context.Context, id string) (*User, error) {
	user, err := s.users.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	return user, nil
}

func (s *Service) PlaceOrder(ctx context.Context, userID string, items []Item) error {
	user, err := s.LoadUser(ctx, userID)
	if err != nil {
		return err
	}
	order, err := newOrder(user, items)
	if err != nil {
		return err
	}
	if err := s.orders.Save(ctx, order); err != nil {
		return err
	}
	return nil
}

func (s *Service) CancelOrder(ctx context.Context, orderID string) error {
	order, err := s.orders.Get(ctx, orderID)
	if err != nil {
		return err
	}
	if order.Shipped {
		return errors.New("already shipped")
	}
	return s.orders.Delete(ctx, orderID)
}

func helper() {
	fmt.Fprintln(os.Stderr, "x")
}
`;

describe('anchoring code lines', () => {
  it('stores whole lines including the final newline', () => {
    const v1 = version(SERVICE);
    const line = lineOf(v1, '\t\treturn err', 2);
    const anchor = anchorLines(v1, line);
    expect(anchor.original.quote).toBe('\t\treturn err\n');
    expect(resolve(anchor, v1)).toMatchObject({ state: 'anchored', startLine: line, endLine: line });
  });

  it('keeps a repeated `return err` on its own line when a line is inserted above', () => {
    const v1 = version(SERVICE);
    const anchor = anchorLines(v1, lineOf(v1, '\t\treturn err', 2));
    const v2 = version(SERVICE.replace('package service\n', 'package service\n\n// Package service does things.\n'));
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: lineOf(v1, '\t\treturn err', 2) + 2 });
  });

  it('keeps a repeated `return err` on its own line when an identical block above it is removed', () => {
    const v1 = version(SERVICE);
    const anchor = anchorLines(v1, lineOf(v1, '\t\treturn err', 3));
    const v2 = version(
      SERVICE.replace('\torder, err := newOrder(user, items)\n\tif err != nil {\n\t\treturn err\n\t}\n', '\torder := newOrder(user, items)\n'),
    );
    const expected = lineOf(v2, '\tif err := s.orders.Save(ctx, order); err != nil {') + 1;
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: expected, endLine: expected });
  });

  it('keeps a repeated `return err` on its own line when an identical block is added above it', () => {
    const v1 = version(SERVICE);
    const anchor = anchorLines(v1, lineOf(v1, '\t\treturn err', 4));
    const v2 = version(
      SERVICE.replace(
        '\tif order.Shipped {',
        '\tif err := s.audit(ctx, orderID); err != nil {\n\t\treturn err\n\t}\n\tif order.Shipped {',
      ),
    );
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: lineOf(v1, '\t\treturn err', 4) });
  });

  it('keeps a `return err` in place when the lines right around it are edited', () => {
    const v1 = version(SERVICE);
    const line = lineOf(v1, '\t\treturn err', 4);
    const anchor = anchorLines(v1, line);
    const v2 = version(
      SERVICE.replace('\torder, err := s.orders.Get(ctx, orderID)\n\tif err != nil {\n', '\torder, err := s.orders.Get(ctx, orderID, withLock)\n\tif err != nil {\n\t\tlog.Printf("get %s: %v", orderID, err)\n'),
    );
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: line + 1 });
  });

  it('stays on the original when a function is copy-pasted right below it', () => {
    const cancel = /\nfunc \(s \*Service\) CancelOrder[\s\S]*?\n}\n/.exec(SERVICE)![0];
    const v1 = version(SERVICE);
    const line = lineOf(v1, '\t\treturn err', 4);
    const anchor = anchorLines(v1, line);
    const v2 = version(SERVICE.replace(cancel, cancel + cancel.replace('CancelOrder', 'CancelOrderV2')));
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: line });
  });

  it('keeps a lone `}` on its own line after edits in other functions', () => {
    const v1 = version(SERVICE);
    // Closing brace of PlaceOrder's `if err := s.orders.Save(...)` block.
    const line = lineOf(v1, '\tif err := s.orders.Save(ctx, order); err != nil {') + 2;
    const anchor = anchorLines(v1, line);
    expect(anchor.original.quote).toBe('\t}\n');
    const v2 = version(
      SERVICE.replace('\treturn user, nil\n', '\tlog.Printf("loaded %s", id)\n\treturn user, nil\n').replace(
        '\treturn s.orders.Delete(ctx, orderID)\n',
        '\tif err := s.orders.Delete(ctx, orderID); err != nil {\n\t\treturn err\n\t}\n\treturn nil\n',
      ),
    );
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: line + 1 });
  });

  it('orphans a `return err` whose block was removed instead of jumping to another one', () => {
    const v1 = version(SERVICE);
    const anchor = anchorLines(v1, lineOf(v1, '\t\treturn err', 2));
    const v2 = version(SERVICE.replace('\torder, err := newOrder(user, items)\n\tif err != nil {\n\t\treturn err\n\t}\n', '\torder := newOrder(user, items)\n'));
    expect(resolve(anchor, v2)).toMatchObject({ state: 'orphaned' });
  });

  it('orphans a `return err` when its function body is rewritten, even if new `return err` lines appear', () => {
    const v1 = version(SERVICE);
    const anchor = anchorLines(v1, lineOf(v1, '\t\treturn err', 4));
    const v2 = version(
      SERVICE.replace(
        /func \(s \*Service\) CancelOrder[\s\S]*?\n}\n/,
        `func (s *Service) CancelOrder(ctx context.Context, orderID string) error {
	return s.orders.Cancel(ctx, orderID)
}

func (s *Service) RefundOrder(ctx context.Context, orderID string) error {
	payment, err := s.payments.Find(ctx, orderID)
	if err != nil {
		return err
	}
	return s.payments.Refund(ctx, payment)
}
`,
      ),
    );
    expect(resolve(anchor, v2)).toMatchObject({ state: 'orphaned' });
  });

  it('orphans a lone `}` whose function was deleted instead of jumping to another `}`', () => {
    const v1 = version(SERVICE);
    const anchor = anchorLines(v1, lineOf(v1, '\treturn s.orders.Delete(ctx, orderID)') + 1);
    expect(anchor.original.quote).toBe('}\n');
    const v2 = version(SERVICE.replace(/func \(s \*Service\) CancelOrder[\s\S]*?\n}\n\n/, ''));
    expect(resolve(anchor, v2)).toMatchObject({ state: 'orphaned' });
  });

  it('follows an import line through an imports block edit', () => {
    const v1 = version(SERVICE);
    const anchor = anchorLines(v1, lineOf(v1, '\t"fmt"'));
    const v2 = version(SERVICE.replace('import (\n\t"context"\n\t"errors"\n\t"fmt"\n\t"os"\n)', 'import (\n\t"context"\n\t"fmt"\n\t"log"\n\t"strings"\n\n\t"example.com/x/y"\n)'));
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: lineOf(v2, '\t"fmt"') });
  });

  it('keeps a comment on the closing `)` of the imports block when imports are added', () => {
    const v1 = version(SERVICE);
    const anchor = anchorLines(v1, lineOf(v1, ')'));
    const v2 = version(SERVICE.replace('\t"os"\n)', '\t"os"\n\t"strings"\n\t"time"\n)'));
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: lineOf(v2, ')') });
  });

  it('follows the lines of a function moved within the file', () => {
    const cancel = /\nfunc \(s \*Service\) CancelOrder[\s\S]*?\n}\n/.exec(SERVICE)![0];
    const v1 = version(SERVICE);
    const distinctive = anchorLines(v1, lineOf(v1, '\t\treturn errors.New("already shipped")'));
    const repetitive = anchorLines(v1, lineOf(v1, '\t\treturn err', 4));
    const brace = anchorLines(v1, lineOf(v1, '\treturn s.orders.Delete(ctx, orderID)') + 1);
    const moved = SERVICE.replace(cancel, '').replace('\ntype Service struct', cancel + '\ntype Service struct');
    const v2 = version(moved);

    expect(resolve(distinctive, v2)).toMatchObject({ state: 'anchored', startLine: lineOf(v2, '\t\treturn errors.New("already shipped")') });
    const cancelStart = lineOf(v2, 'func (s *Service) CancelOrder(ctx context.Context, orderID string) error {');
    expect(resolve(repetitive, v2)).toMatchObject({ state: 'anchored', startLine: cancelStart + 3 });
    expect(resolve(brace, v2)).toMatchObject({ state: 'anchored', startLine: lineOf(v2, '\treturn s.orders.Delete(ctx, orderID)') + 1 });
  });

  it('keeps a comment on a renamed function signature, marked changed', () => {
    const v1 = version(SERVICE);
    const signature = 'func (s *Service) LoadUser(ctx context.Context, id string) (*User, error) {';
    const onSignature = anchorLines(v1, lineOf(v1, signature));
    const inBody = anchorLines(v1, lineOf(v1, signature) + 3);
    const v2 = version(SERVICE.replaceAll('LoadUser', 'FetchUser'));
    const renamed = lineOf(v2, signature.replace('LoadUser', 'FetchUser'));
    expect(resolve(onSignature, v2)).toMatchObject({ state: 'changed', startLine: renamed, endLine: renamed });
    expect(resolve(inBody, v2)).toMatchObject({ state: 'anchored', startLine: renamed + 3 });
  });

  it('treats gofmt re-alignment and re-indentation as unchanged', () => {
    const v1 = version(SERVICE);
    const field = anchorLines(v1, lineOf(v1, '\tusers  UserStore'));
    const body = anchorLines(v1, lineOf(v1, '\t\treturn nil, err'));
    const v2 = version(
      SERVICE.replace('\tusers  UserStore\n\torders OrderStore\n', '\tusers    UserStore\n\torders   OrderStore\n\tpayments PaymentStore\n').replace(
        '\tuser, err := s.users.Get(ctx, id)\n\tif err != nil {\n\t\treturn nil, err\n\t}\n',
        '\tif s.users != nil {\n\t\tuser, err := s.users.Get(ctx, id)\n\t\tif err != nil {\n\t\t\treturn nil, err\n\t\t}\n\t}\n',
      ),
    );
    expect(resolve(field, v2)).toMatchObject({ state: 'anchored', startLine: lineOf(v2, '\tusers    UserStore') });
    expect(resolve(body, v2)).toMatchObject({ state: 'anchored', startLine: lineOf(v2, '\t\t\treturn nil, err') });
  });

  it('survives a switch to CRLF line endings', () => {
    const v1 = version(SERVICE);
    const line = lineOf(v1, '\t\treturn err', 3);
    const anchor = anchorLines(v1, line, line + 1);
    const v2 = version(SERVICE.replaceAll('\n', '\r\n'));
    const result = resolveAnchor(anchor, v2.content, v2.hash, getSnapshot);
    expect(result.resolution).toMatchObject({ state: 'anchored', startLine: line, endLine: line + 1 });
    expect(result.current.quote).toBe('\t\treturn err\r\n\t}\r\n');
  });

  it('anchors lines of a CRLF file and follows them through an edit above', () => {
    const crlf = SERVICE.replaceAll('\n', '\r\n');
    const v1 = version(crlf);
    const line = lineOf(v1, '\t\treturn err', 2);
    const anchor = anchorLines(v1, line);
    expect(anchor.original.quote).toBe('\t\treturn err\r\n');
    const v2 = version(crlf.replace('package service\r\n', 'package service\r\n\r\n// Doc.\r\n'));
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: line + 2 });
  });

  it('anchors the last line of a file without a trailing newline', () => {
    const v1 = version('package a\n\nfunc f() {\n}');
    const anchor = anchorLines(v1, 4);
    expect(anchor.original.quote).toBe('}');
    const v2 = version('package a\n\nimport "fmt"\n\nfunc f() {\n}');
    expect(resolve(anchor, v2)).toMatchObject({ state: 'anchored', startLine: 6, endLine: 6 });
  });

  it('keeps a multi-line range and reports changed when a line inside was edited', () => {
    const v1 = version(SERVICE);
    const start = lineOf(v1, '\torder, err := newOrder(user, items)');
    const anchor = anchorLines(v1, start, start + 3);
    const v2 = version(SERVICE.replace('\torder, err := newOrder(user, items)', '\torder, err := newOrder(ctx, user, items)'));
    expect(resolve(anchor, v2)).toMatchObject({ state: 'changed', startLine: start, endLine: start + 3 });
  });
});
