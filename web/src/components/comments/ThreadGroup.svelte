<script lang="ts">
  import type { PlacedThread } from '../../lib/comments/placement';
  import ThreadCard from './ThreadCard.svelte';

  let { model }: { model: { threads: PlacedThread[] } } = $props();
</script>

{#each model.threads as p (p.thread.id)}
  <ThreadCard thread={p.thread} mappedFromOld={p.mappedFromOld} />
{/each}
