// How file and change steps land: whether they take the keyboard, and one step at a time.

/** Parts of an editor with selectable text or inputs of their own (not chrome): comment zones, find, peek, hover. */
export const EDITOR_CONTENT = '.view-zones, .overlayWidgets, .contentWidgets, .overflowingContentWidgets';

/** Where the trigger came from: a code editor, the page itself (body, the view), or elsewhere (file list, drawer). */
export type KeyboardOrigin = 'code' | 'page' | 'elsewhere';

/**
 * Classifies the focused element. A comment box or widget inside an editor is elsewhere, in both views: the keyboard
 * there belongs to it.
 */
export function originOf(el: Element | null, view: { stream: boolean }): KeyboardOrigin {
  if (!el || el.tagName === 'BODY') return 'page';
  if (el.closest(`${EDITOR_CONTENT}, [data-rendered-rail]`)) return 'elsewhere';
  if (el.closest('.monaco-editor')) return 'code';
  if (el.closest(view.stream ? '[data-flow-stream]' : '[data-rendered-view]')) return 'page';
  return 'elsewhere';
}

/**
 * Decided once, when the step is triggered. From the code a landing keeps the keyboard in the code. From the page it
 * takes it too, except in the all-files view with vim keys off: there the view's plain keys (`J`, `m`) need it, and an
 * editable file would type them. Elsewhere keeps it.
 */
export function landingTakesKeyboard(o: { stream: boolean; vimKeys: boolean; origin: KeyboardOrigin }): boolean {
  if (o.origin === 'code') return true;
  if (o.origin === 'elsewhere') return false;
  return !o.stream || o.vimKeys;
}

/** Runs tasks one after another, so a step computes its target from where the previous one landed. */
export function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      waiting++;
      const start = () => {
        waiting--;
        return task();
      };
      const done = tail.then(start, start);
      tail = done.catch(() => {});
      return done;
    },
    /** Tasks queued that have not started yet. */
    waiting(): number {
      return waiting;
    },
  };
}
