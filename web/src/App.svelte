<script lang="ts">
  import Landing from './components/Landing.svelte';
  import NotFound from './components/NotFound.svelte';
  import ReviewPage from './components/ReviewPage.svelte';
  import Toasts from './components/Toasts.svelte';
  import { parseRoute } from './lib/urlstate';

  // Route changes are full page loads (landing <-> review), so the route is fixed for this document.
  const route = parseRoute(window.location.pathname);
</script>

{#if route.kind === 'landing'}
  <Landing />
{:else if route.kind === 'review'}
  <ReviewPage id={route.id} />
{:else}
  <NotFound title="Page not found" detail="There is nothing at this address." />
{/if}
<Toasts />
