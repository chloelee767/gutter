// Plain keys of the all-files stream: with vim keys off, and with vim keys on while no code is on screen to put a
// cursor in (collapsed cards, binary files).
import { adjacentFileTarget, markUnviewed, openFile, openPalette, toggleFlowMode, toggleViewedAndAdvance } from './actions';
import { editors } from './editors.svelte';
import { KEY_SEQUENCE_TIMEOUT_MS } from './keys';
import { cardFor, scrollStreamBy, scrollStreamTo, streamFile, streamScroller } from './flow.svelte';
import { ownsKeys, TREE_PANE_SELECTOR } from './vim/windows';

const LINE_STEP = 64;

let prefix: { key: string; at: number } | null = null;

function takePrefix(): string | null {
  const pending = prefix && performance.now() - prefix.at < KEY_SEQUENCE_TIMEOUT_MS ? prefix.key : null;
  prefix = null;
  return pending;
}

function stepFile(direction: 1 | -1, unviewedOnly = false): void {
  const target = adjacentFileTarget(direction, 1, unviewedOnly ? { unviewedOnly: true } : {});
  if (target) openFile(target);
}

function halfPage(): number {
  return Math.round((streamScroller()?.clientHeight ?? 600) / 2);
}

/** true = consumed. The file tree and the comments drawer keep their own keys; inside a code editor, cursor keys stay Monaco's. */
export function handleStreamKey(e: KeyboardEvent): boolean {
  const el = e.target instanceof Element ? e.target : null;
  if (e.metaKey || e.altKey || el?.closest(TREE_PANE_SELECTOR) || ownsKeys(el)) return false;
  if (e.ctrlKey) {
    if (e.key === 'd') scrollStreamBy(halfPage());
    else if (e.key === 'u') scrollStreamBy(-halfPage());
    else return false;
    return true;
  }
  const inEditor = !!el?.closest('.monaco-editor');
  // An editable file (vim keys off): letters are typed.
  if (inEditor && editors.hasEditorFocus() && !editors.focusedEditorIsReadOnly()) return false;
  const onControl = !!el?.closest('button, a, summary, [role="button"]');
  const pending = takePrefix();
  if (pending === ']' || pending === '[') {
    const direction = pending === ']' ? 1 : -1;
    if (e.key === 'f') stepFile(direction);
    else if (e.key === 'u') stepFile(direction, true);
    else return false;
    return true;
  }
  if (pending === 'g' && e.key === 'g') {
    scrollStreamTo('top');
    return true;
  }
  switch (e.key) {
    case 'ArrowDown':
    case 'ArrowUp':
      if (inEditor) return false;
      scrollStreamBy(e.key === 'ArrowDown' ? LINE_STEP : -LINE_STEP);
      return true;
    case 'j':
      scrollStreamBy(LINE_STEP);
      return true;
    case 'k':
      scrollStreamBy(-LINE_STEP);
      return true;
    case 'd':
      scrollStreamBy(halfPage());
      return true;
    case 'u':
      scrollStreamBy(-halfPage());
      return true;
    case 'G':
      scrollStreamTo('bottom');
      return true;
    case 'g':
    case ']':
    case '[':
      prefix = { key: e.key, at: performance.now() };
      return true;
    case 'J':
    case 'n':
      stepFile(1);
      return true;
    case 'K':
    case 'p':
      stepFile(-1);
      return true;
    case 'v':
    case 'm':
      void toggleViewedAndAdvance();
      return true;
    case 'M':
      void markUnviewed();
      return true;
    case 'x':
      cardFor(streamFile())?.toggleCollapsed();
      return true;
    case '/':
      openPalette();
      return true;
    case 'o':
      toggleFlowMode();
      return true;
    case 'Enter':
      if (inEditor || onControl) return false;
      toggleFlowMode();
      return true;
    default:
      return false;
  }
}
