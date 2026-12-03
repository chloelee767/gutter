// The app's fallback for trackOverlayFocus (overlay.ts): the active editor, under the page rule of landings.
import { editors } from './editors.svelte';
import { inStream } from './flow.svelte';
import { trackOverlayFocus } from './overlay';
import { settings } from './settings.svelte';
import { landingTakesKeyboard } from './vim/landing';

export function trackOverlayFocusOrCode(): ReturnType<typeof trackOverlayFocus> {
  return trackOverlayFocus({
    focusCode: () => editors.focus(),
    pageTakesKeyboard: () => landingTakesKeyboard({ stream: inStream(), vimKeys: settings.vimKeys, origin: 'page' }),
  });
}
