<script lang="ts">
  let { title, detail }: { title: string; detail: string } = $props();
</script>

<div class="page">
  <div class="card">
    <div class="logo">gutter</div>
    <h1>{title}</h1>
    <p class="muted">{detail}</p>
    <a class="btn" href="/">All reviews</a>
  </div>
</div>

<style>
  .page {
    height: 100%;
    display: grid;
    place-items: center;
    background: var(--bg-elev);
  }
  .card {
    max-width: 460px;
    padding: 28px 32px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg);
    text-align: center;
  }
  .logo {
    font-weight: 650;
    letter-spacing: -0.02em;
    color: var(--accent);
  }
  h1 {
    margin: 10px 0 6px;
    font-size: var(--fs-xl);
    font-weight: 600;
  }
  p {
    margin: 0 0 18px;
    overflow-wrap: anywhere;
  }
</style>
