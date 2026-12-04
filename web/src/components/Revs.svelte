<script lang="ts">
  // What a review compares, base first: the header, the all-files intro and the landing show it the same way.
  import type { Target } from '../../../src/shared/types';
  import { formatRevs } from '../lib/format';

  let { review }: { review: { target: Target; base?: { label: string } | null; head?: { label: string } } } = $props();

  const revs = $derived(formatRevs(review));
</script>

<span class="mono">{#if revs.base}{revs.base} <span class="arrow">→</span>{' '}{/if}{revs.head}</span>

<style>
  .arrow {
    color: var(--text-faint);
  }
</style>
