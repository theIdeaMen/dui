<script lang="ts" generics="T extends string">
    let { steps, current, failed = false }: { steps: { id: T; label: string }[]; current: T | null; failed?: boolean } =
        $props();

    const index = $derived(current ? steps.findIndex(s => s.id === current) : -1);
</script>

<ol class="steps">
    {#each steps as step, i (step.id)}
        <li class:done={i < index} class:active={i === index && !failed} class:failed={i === index && failed}>
            {step.label}
        </li>
    {/each}
</ol>

<style>
    .steps {
        display: flex;
        flex-wrap: wrap;
        gap: 0.25rem 1rem;
        padding: 0;
        margin: 0.75rem 0;
        list-style: none;
        counter-reset: step;
        font-size: 0.9rem;
    }
    li {
        color: var(--muted);
        counter-increment: step;
    }
    li::before {
        content: counter(step) '. ';
    }
    .done::before {
        content: '✓ ';
    }
    .active {
        color: var(--text);
        font-weight: 600;
    }
    .failed {
        color: var(--error);
        font-weight: 600;
    }
</style>
