// Plain keys of the all-files stream: with vim keys off, and with vim keys on while no code is on screen to put a
// cursor in (collapsed cards, binary files). The keys of actions come from the action table (`streamKeys`).
import { actionForStreamKey, STREAM_PREFIXES } from './actiontable';
import { runAction } from './commands';
import { editors } from './editors.svelte';
import { scrollStreamBy, scrollStreamTo, streamScroller } from './flow.svelte';
import { KEY_SEQUENCE_TIMEOUT_MS } from './keys';
import { ownsKeys, TREE_PANE_SELECTOR } from './vim/windows';

const LINE_STEP = 64;

let prefix: { key: string; at: number } | null = null;

function takePrefix(): string | null {
  const pending = prefix && performance.now() - prefix.at < KEY_SEQUENCE_TIMEOUT_MS ? prefix.key : null;
  prefix = null;
  return pending;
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
  if (pending === 'g' && e.key === 'g') {
    scrollStreamTo('top');
    return true;
  }
  const inSequence = pending === ']' || pending === '[';
  const id = actionForStreamKey(inSequence ? pending + e.key : e.key);
  // Enter on a control presses it; in the code it is the editor's.
  if (id && !(e.key === 'Enter' && (inEditor || onControl))) {
    runAction(id);
    return true;
  }
  if (inSequence) return false;
  if (STREAM_PREFIXES.includes(e.key)) {
    prefix = { key: e.key, at: performance.now() };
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
    default:
      return false;
  }
}
