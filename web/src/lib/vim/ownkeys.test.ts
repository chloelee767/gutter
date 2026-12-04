// @vitest-environment happy-dom
import { afterEach, expect, test } from 'vitest';
import { ownKeysRoute } from './windows';

afterEach(() => {
  document.body.innerHTML = '';
});

/** The route for a key pressed with focus on `el`. */
function routeFor(el: Element, init: KeyboardEventInit, pending = ''): ReturnType<typeof ownKeysRoute> {
  let route: ReturnType<typeof ownKeysRoute> | undefined;
  el.addEventListener('keydown', (e) => (route = ownKeysRoute(e as KeyboardEvent, pending)), { once: true });
  el.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true }));
  return route!;
}

test('in the drawer, stream and vim keys stay in the drawer', () => {
  document.body.innerHTML = '<aside data-own-keys><button id="row">thread</button></aside>';
  const row = document.getElementById('row')!;

  expect(routeFor(row, { key: 'j' })).toBe('panel');
  expect(routeFor(row, { key: 'v' })).toBe('panel');
  expect(routeFor(row, { key: 'd', ctrlKey: true })).toBe('panel');
});

test('in the drawer, Ctrl-w and the key after it go to vim', () => {
  document.body.innerHTML = '<aside data-own-keys><button id="row">thread</button></aside>';
  const row = document.getElementById('row')!;

  expect(routeFor(row, { key: 'w', ctrlKey: true })).toBe('ctrl-w');
  expect(routeFor(row, { key: 'l' }, '^W')).toBe('ctrl-w');
});

test('outside a panel that owns its keys (body, the file tree) the keys are routed as usual', () => {
  document.body.innerHTML = '<div data-vim-pane="tree"><button id="tree-row">a.go</button></div>';

  expect(routeFor(document.getElementById('tree-row')!, { key: 'j' })).toBeNull();
  expect(routeFor(document.body, { key: 'j' })).toBeNull();
});
