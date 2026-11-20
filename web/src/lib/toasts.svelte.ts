// Transient notices. Identical messages shown in quick succession are coalesced.

export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'error';
  count: number;
  action?: ToastAction;
}

export interface ToastAction {
  label: string;
  run(): void;
}

export const toasts = $state<Toast[]>([]);

let nextId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function schedule(id: number, kind: Toast['kind']): void {
  const old = timers.get(id);
  if (old) clearTimeout(old);
  timers.set(
    id,
    setTimeout(() => dismissToast(id), kind === 'error' ? 8000 : 3500),
  );
}

export function pushToast(message: string, kind: Toast['kind'] = 'info', action?: ToastAction): void {
  // An action toast is never merged: the button must belong to this call's closure.
  const existing = action ? undefined : toasts.find((t) => t.message === message && t.kind === kind && !t.action);
  if (existing) {
    existing.count++;
    schedule(existing.id, kind);
    return;
  }
  const id = nextId++;
  toasts.push({ id, message, kind, count: 1, ...(action ? { action } : {}) });
  if (toasts.length > 5) dismissToast(toasts[0].id);
  schedule(id, kind);
}

export function dismissToast(id: number): void {
  const i = toasts.findIndex((t) => t.id === id);
  if (i >= 0) toasts.splice(i, 1);
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
}

const lastShown = new Map<string, number>();

/** Like pushToast, but at most once per `intervalMs` for the same message (for LSP notices on hover etc.). */
export function pushToastThrottled(message: string, kind: Toast['kind'] = 'info', intervalMs = 5000): void {
  const now = Date.now();
  if ((lastShown.get(message) ?? 0) + intervalMs > now) return;
  lastShown.set(message, now);
  pushToast(message, kind);
}
