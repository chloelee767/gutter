// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from 'vitest';
import { closeOnBackdrop, popover, trackOverlayFocus } from './overlay';

let action: { destroy(): void } | null = null;

afterEach(() => {
  action?.destroy();
  action = null;
  document.body.innerHTML = '';
});

describe('trackOverlayFocus', () => {
  test('restore() refocuses the captured element', () => {
    document.body.innerHTML = '<button id="origin">origin</button><input id="overlay">';
    const origin = document.getElementById('origin')!;
    origin.focus();
    const focus = trackOverlayFocus({
      focusCode: () => {
        throw new Error('fallback must not run');
      },
      pageTakesKeyboard: () => true,
    });
    document.getElementById('overlay')!.focus();

    focus.restore();

    expect(document.activeElement).toBe(origin);
  });

  test('restore() calls the fallback when the captured element was removed', () => {
    document.body.innerHTML = '<button id="origin">origin</button><button id="fallback">fallback</button>';
    const origin = document.getElementById('origin')!;
    origin.focus();
    const focus = trackOverlayFocus({ focusCode: () => document.getElementById('fallback')!.focus(), pageTakesKeyboard: () => true });
    origin.remove();

    focus.restore();

    expect(document.activeElement?.id).toBe('fallback');
  });

  test('restore() calls the fallback when the captured element can no longer take focus', () => {
    document.body.innerHTML = '<div id="view"><button id="origin">origin</button></div><input id="overlay"><button id="fallback">fallback</button>';
    document.getElementById('origin')!.focus();
    const focus = trackOverlayFocus({ focusCode: () => document.getElementById('fallback')!.focus(), pageTakesKeyboard: () => true });
    document.getElementById('overlay')!.focus();
    document.getElementById('view')!.inert = true;

    focus.restore();

    expect(document.activeElement?.id).toBe('fallback');
  });

  test('opened from the page where the page keeps the keyboard (all files, vim keys off): focus stays on the page', () => {
    document.body.innerHTML = '<button id="fallback">fallback</button>';
    const focus = trackOverlayFocus({ focusCode: () => document.getElementById('fallback')!.focus(), pageTakesKeyboard: () => false });

    focus.restore();

    expect(document.activeElement).toBe(document.body);
  });

  test('an origin that is gone follows the same page rule', () => {
    document.body.innerHTML = '<button id="origin">origin</button><button id="fallback">fallback</button>';
    document.getElementById('origin')!.focus();
    const focus = trackOverlayFocus({ focusCode: () => document.getElementById('fallback')!.focus(), pageTakesKeyboard: () => false });
    document.getElementById('origin')!.remove();

    focus.restore();

    expect(document.activeElement).toBe(document.body);
  });

  test('restore() calls the fallback when nothing had focus', () => {
    document.body.innerHTML = '<button id="fallback">fallback</button>';
    const focus = trackOverlayFocus({ focusCode: () => document.getElementById('fallback')!.focus(), pageTakesKeyboard: () => true });

    focus.restore();

    expect(document.activeElement?.id).toBe('fallback');
  });
});

describe('closeOnBackdrop', () => {
  function setup() {
    document.body.innerHTML = '<div id="backdrop"><div id="panel">panel</div></div>';
    const backdrop = document.getElementById('backdrop')!;
    const panel = document.getElementById('panel')!;
    let closed = 0;
    action = closeOnBackdrop(backdrop, () => closed++);
    return { backdrop, panel, closed: () => closed };
  }

  test('a click on the backdrop closes', () => {
    const { backdrop, closed } = setup();

    backdrop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(closed()).toBe(1);
  });

  test('a click inside the panel does not close', () => {
    const { panel, closed } = setup();

    panel.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    panel.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(closed()).toBe(0);
  });

  test('a drag from the panel released on the backdrop does not close', () => {
    const { backdrop, panel, closed } = setup();

    panel.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(closed()).toBe(0);
  });
});

describe('popover', () => {
  function setup() {
    document.body.innerHTML =
      '<div id="wrap"><button id="trigger">gear</button><div id="pop" tabindex="-1"><button id="a">a</button><button id="b">b</button></div></div><button id="out">out</button>';
    const trigger = document.getElementById('trigger')!;
    trigger.focus();
    let closed = 0;
    action = popover(document.getElementById('pop')!, () => closed++);
    return { trigger, closed: () => closed };
  }
  const key = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

  test('focus moves to the first button on open', () => {
    setup();

    expect(document.activeElement?.id).toBe('a');
  });

  test('ArrowDown and ArrowUp move between the buttons and wrap', () => {
    setup();

    key('ArrowDown');
    expect(document.activeElement?.id).toBe('b');
    key('ArrowDown');
    expect(document.activeElement?.id).toBe('a');
    key('ArrowUp');
    expect(document.activeElement?.id).toBe('b');
  });

  test('j and k move like the arrows', () => {
    setup();

    key('j');
    expect(document.activeElement?.id).toBe('b');
    key('k');
    expect(document.activeElement?.id).toBe('a');
  });

  test('Escape closes and gives focus back to the trigger', () => {
    const { trigger, closed } = setup();

    key('Escape');

    expect(closed()).toBe(1);
    expect(document.activeElement).toBe(trigger);
  });

  test('a pointerdown outside closes without moving focus', () => {
    const { closed } = setup();

    document.getElementById('out')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));

    expect(closed()).toBe(1);
    expect(document.activeElement?.id).toBe('a');
  });

  test('a pointerdown on the trigger leaves closing to its click', () => {
    const { trigger, closed } = setup();

    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));

    expect(closed()).toBe(0);
  });

  test('focus leaving the popover closes it', () => {
    const { closed } = setup();

    document.getElementById('out')!.focus();

    expect(closed()).toBe(1);
  });
});
