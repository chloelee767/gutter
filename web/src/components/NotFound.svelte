<script lang="ts">
  import TopBar from './TopBar.svelte';

  let { title, detail }: { title: string; detail: string } = $props();
</script>

<div class="page">
  <TopBar />
  <main>
    <div class="card">
      <h1>{title}</h1>
      <p class="muted">{detail}</p>
      <a class="btn" href="/">All reviews</a>
    </div>
  </main>
</div>

<style>
  .page {
    height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  main {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 16px 20px;
  }
  .card {
    max-width: 460px;
    padding: 24px 28px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-elev);
    text-align: center;
  }
  h1 {
    margin: 0 0 6px;
    font-size: var(--fs-xl);
    font-weight: 600;
  }
  p {
    margin: 0 0 18px;
    overflow-wrap: anywhere;
  }
</style>
