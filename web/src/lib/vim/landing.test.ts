// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { landingTakesKeyboard, originOf, serialQueue } from './landing';

function dom(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}

describe('originOf', () => {
  it('nothing focused or body -> page', () => {
    expect(originOf(null, { stream: true })).toBe('page');
    expect(originOf(document.body, { stream: true })).toBe('page');
  });

  it("an editor's input -> code", () => {
    const root = dom('<div data-flow-stream><div class="monaco-editor"><div class="native-edit-context" id="t"></div></div></div>');
    expect(originOf(root.querySelector('#t'), { stream: true })).toBe('code');
  });

  it('a comment box inside an editor -> elsewhere, in both views', () => {
    const root = dom('<div data-flow-stream><div class="monaco-editor"><div class="view-zones"><textarea id="t"></textarea></div></div></div>');
    expect(originOf(root.querySelector('#t'), { stream: true })).toBe('elsewhere');
    expect(originOf(root.querySelector('#t'), { stream: false })).toBe('elsewhere');
  });

  it('a sticky hover (an overflowing widget) -> elsewhere', () => {
    const root = dom('<div data-flow-stream><div class="monaco-editor"><div class="overflowingContentWidgets"><a id="t" href="#">x</a></div></div></div>');
    expect(originOf(root.querySelector('#t'), { stream: true })).toBe('elsewhere');
  });

  it('a card header button in the all-files view -> page', () => {
    const root = dom('<div data-flow-stream><button id="t">Viewed</button></div>');
    expect(originOf(root.querySelector('#t'), { stream: true })).toBe('page');
  });

  it('the file list -> elsewhere', () => {
    const root = dom('<div data-vim-pane="tree" tabindex="0" id="t"></div>');
    expect(originOf(root.querySelector('#t'), { stream: true })).toBe('elsewhere');
  });
});

describe('landingTakesKeyboard', () => {
  it('from the code -> takes the keyboard, in every view and vim setting', () => {
    for (const stream of [true, false]) {
      for (const vimKeys of [true, false]) expect(landingTakesKeyboard({ stream, vimKeys, origin: 'code' })).toBe(true);
    }
  });

  it('from elsewhere (file list, drawer) -> never takes the keyboard', () => {
    expect(landingTakesKeyboard({ stream: true, vimKeys: true, origin: 'elsewhere' })).toBe(false);
    expect(landingTakesKeyboard({ stream: false, vimKeys: false, origin: 'elsewhere' })).toBe(false);
  });

  it('from the page in the all-files view -> takes it with vim keys on only', () => {
    expect(landingTakesKeyboard({ stream: true, vimKeys: true, origin: 'page' })).toBe(true);
    expect(landingTakesKeyboard({ stream: true, vimKeys: false, origin: 'page' })).toBe(false);
  });

  it('from the page in the one-file view -> takes it', () => {
    expect(landingTakesKeyboard({ stream: false, vimKeys: false, origin: 'page' })).toBe(true);
  });
});

describe('serialQueue', () => {
  it('starts a task only after the previous one settled', async () => {
    const queue = serialQueue();
    const log: string[] = [];
    let finishFirst!: () => void;
    const first = queue.run(() => new Promise<void>((resolve) => (finishFirst = resolve)).then(() => void log.push('first')));
    const second = queue.run(async () => void log.push('second'));
    await Promise.resolve();
    expect(log).toEqual([]);
    finishFirst();
    await Promise.all([first, second]);
    expect(log).toEqual(['first', 'second']);
  });

  it('a failed task does not stop the next one', async () => {
    const queue = serialQueue();
    const failed = queue.run(async () => {
      throw new Error('boom');
    });
    const next = queue.run(async () => 'ran');
    await expect(failed).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ran');
  });

  it('waiting() counts the tasks that have not started yet', async () => {
    const queue = serialQueue();
    let finish!: () => void;
    const first = queue.run(() => new Promise<void>((resolve) => (finish = resolve)));
    await Promise.resolve();
    const second = queue.run(async () => {});
    expect(queue.waiting()).toBe(1);
    finish();
    await Promise.all([first, second]);
    expect(queue.waiting()).toBe(0);
  });
});
