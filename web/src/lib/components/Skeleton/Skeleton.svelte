<script lang="ts">
  interface Props {
    /** What is loading, for screen readers. */
    label: string;
    /** Number of placeholder blocks. */
    rows?: number;
    /** One text line each instead of a list item. */
    line?: boolean;
  }
  let { label, rows = 1, line = false }: Props = $props();
</script>

<div class="skeleton" role="status" aria-label="Loading {label}">
  {#each { length: rows }}<span class:line></span>{/each}
</div>

<style>
  .skeleton {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  span {
    height: calc(var(--size-control-lg) + var(--size-control-lg));
    border-radius: var(--radius-lg);
    background: var(--raised);
    animation: pulse 1.2s ease-in-out infinite alternate;
  }

  .line {
    height: var(--size-control-xs);
    border-radius: var(--radius-sm);
  }

  @keyframes pulse {
    to {
      opacity: 0.4;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    span {
      animation: none;
    }
  }
</style>
