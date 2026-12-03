<script lang="ts">
  // A drag handle on one edge of a side panel (file list, comments drawer). The panel's parent positions it.
  import { onDestroy } from 'svelte';

  let {
    edge,
    width,
    label,
    onresize,
    onstart,
    onend,
  }: { edge: 'left' | 'right'; width: number; label: string; onresize: (width: number) => void; onstart?: () => void; onend?: () => void } = $props();

  let dragging = $state(false);

  function start(e: PointerEvent) {
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = width;
    const sign = edge === 'right' ? 1 : -1;
    dragging = true;
    onstart?.();
    const move = (ev: PointerEvent) => onresize(startW + sign * (ev.clientX - startX));
    const up = () => {
      dragging = false;
      onend?.();
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  // Removed mid-drag (Esc or Alt+C closes the drawer, the window turns narrow): the pointerup never reaches it.
  onDestroy(() => {
    if (dragging) onend?.();
  });
</script>

<div class="resizer {edge}" class:dragging role="separator" aria-orientation="vertical" aria-label={label} onpointerdown={start}></div>

<style>
  .resizer {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 7px;
    cursor: col-resize;
    z-index: 5;
  }
  .resizer.right {
    right: -3px;
  }
  /* Inside the panel: just left of it is the stage's scrollbar. */
  .resizer.left {
    left: 0;
  }
  .resizer.right:hover,
  .resizer.right.dragging {
    background: linear-gradient(to right, transparent 3px, var(--accent) 3px, var(--accent) 5px, transparent 5px);
  }
  .resizer.left:hover,
  .resizer.left.dragging {
    background: linear-gradient(to right, var(--accent) 2px, transparent 2px);
  }
</style>
