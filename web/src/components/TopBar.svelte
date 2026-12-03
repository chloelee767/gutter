<script lang="ts">
  // The bar on pages outside a review (landing, not found).
</script>

<header>
  <a class="logo" href="/" title="All reviews">gutter</a>
  <span class="muted">local reviews</span>
</header>

<style>
  header {
    display: flex;
    flex: none;
    align-items: baseline;
    gap: 10px;
    height: var(--topbar-h);
    padding: 0 18px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-elev);
    line-height: var(--topbar-h);
  }
  .logo {
    font-weight: 650;
    letter-spacing: -0.02em;
    color: var(--accent);
  }
  .logo:hover {
    text-decoration: none;
  }
</style>
