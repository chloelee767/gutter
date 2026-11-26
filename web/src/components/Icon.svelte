<script lang="ts" module>
  // 16x16 stroke icons (lucide-like). Keep the set small.
  const PATHS: Record<string, string> = {
    back: 'M10 3 5 8l5 5',
    forward: 'm6 3 5 5-5 5',
    up: 'm4 10 4-4 4 4',
    down: 'm4 6 4 4 4-4',
    'chevron-right': 'm6 4 4 4-4 4',
    'chevron-down': 'm4 6 4 4 4-4',
    refresh: 'M13.5 8A5.5 5.5 0 1 1 11.9 4.1M13.5 2.5v3h-3',
    check: 'm3.5 8.5 3 3 6-7',
    copy: 'M5.5 5.5h7v7h-7zM3.5 10.5v-7h7',
    settings:
      'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
    sidebar: 'M2.5 3.5h11v9h-11zM6 3.5v9',
    columns: 'M2.5 3.5h11v9h-11zM8 3.5v9',
    rows: 'M2.5 3.5h11v9h-11zM2.5 8h11',
    external: 'M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v4h-9v-9h4',
    file: 'M4 1.5h5l3 3v10H4zM9 1.5v3h3',
    folder: 'M1.5 4V12.5h13v-7H7.5l-1.5-2h-4.5Z',
    comment: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z',
    x: 'm4 4 8 8M12 4l-8 8',
    search: 'M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM10.5 10.5 14 14',
    alert: 'M8 2 14.5 13.5h-13ZM8 6.5v3M8 11.5v.01',
    info: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM8 7.5v4M8 5v.01',
    keyboard: 'M1.5 4.5h13v7h-13zM4 7h.01M6.5 7h.01M9 7h.01M11.5 7h.01M5 9.5h6',
    branch: 'M5 2.5v8M5 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM11 2.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM11 5.5c0 3-6 2-6 5',
    'pull-request': 'M4.5 2.5v11M4.5 2.5a1.5 1.5 0 1 0 0 .01M11.5 13.5V6c0-1.5-1-2.5-2.5-2.5H7M8.5 2 7 3.5 8.5 5',
    wrap: 'M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H8M2.5 12H5M9.5 10.5 8 12l1.5 1.5',
    eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8ZM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
    dot: 'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
    fold: 'M2.5 8h11M5.5 2.5 8 5l2.5-2.5M5.5 13.5 8 11l2.5 2.5',
    symbol: 'M3 5.5 8 2.5l5 3v5l-5 3-5-3z',
    command: 'M5.5 5.5h5v5h-5zM5.5 5.5a2 2 0 1 1 0-.01M10.5 5.5a2 2 0 1 1 0 .01M10.5 10.5a2 2 0 1 1 0 .01M5.5 10.5a2 2 0 1 1 0-.01',
    hash: 'M6 2 5 14M11 2l-1 12M2.5 5.5h11M2 10.5h11',
    line: 'M2.5 8h11M5 5 2.5 8 5 11',
  };
</script>

<script lang="ts">
  let { name, size = 16, class: className = '' }: { name: string; size?: number; class?: string } = $props();
</script>

<svg
  class="icon {className}"
  width={size}
  height={size}
  viewBox="0 0 16 16"
  fill="none"
  stroke="currentColor"
  stroke-width="1.4"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d={PATHS[name] ?? PATHS.dot} />
</svg>

<style>
  .icon {
    flex: none;
    display: block;
  }
</style>
