<script lang="ts">
    import DevicePanel from './components/DevicePanel.svelte';
    import FileOpener from './components/FileOpener.svelte';
    import LogView from './components/LogView.svelte';
    import { app } from './lib/state.svelte';
</script>

<header>
    <img src="./icon.svg" alt="" width="32" height="32" />
    <h1>DataDisc</h1>
</header>

<main>
    <section class="sources">
        <DevicePanel />
        <FileOpener />
    </section>

    {#if app.error}
        <p class="error" role="alert">{app.error}</p>
    {/if}

    {#if app.current}
        <LogView loaded={app.current} />
    {/if}
</main>

<style>
    header {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        padding: max(0.8rem, env(safe-area-inset-top)) 1rem 0.8rem;
        border-bottom: 1px solid var(--line);
    }
    h1 {
        font-size: 1.2rem;
        margin: 0;
        letter-spacing: 0.02em;
    }
    main {
        max-width: 72rem;
        margin: 0 auto;
        padding: 1rem 1rem max(2rem, env(safe-area-inset-bottom));
        display: grid;
        gap: 1rem;
    }
    .sources {
        display: grid;
        gap: 1rem;
        grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr));
    }
    .error {
        margin: 0;
        padding: 0.75rem 1rem;
        border-radius: var(--radius);
        background: var(--error-bg);
        color: var(--error);
    }
</style>
