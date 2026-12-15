<script lang="ts">
    import DevicePanel from './components/DevicePanel.svelte';
    import FileOpener from './components/FileOpener.svelte';
    import FirmwarePanel from './components/FirmwarePanel.svelte';
    import LogView from './components/LogView.svelte';
    import { disc } from './lib/device/session.svelte';
    import { saveFile } from './lib/save';
    import { app } from './lib/state.svelte';

    let page = $state<'throws' | 'firmware'>('throws');
</script>

<header>
    <img src="./icon.svg" alt="" width="32" height="32" />
    <h1>DataDisc</h1>
    <nav aria-label="Sections">
        <button class:selected={page === 'throws'} aria-current={page === 'throws' ? 'page' : undefined}
            onclick={() => (page = 'throws')}>Throws</button>
        <button class:selected={page === 'firmware'} aria-current={page === 'firmware' ? 'page' : undefined}
            onclick={() => (page = 'firmware')}>Firmware{disc.busy === 'firmware' ? ' …' : ''}</button>
    </nav>
</header>

<main>
    <!-- Both pages stay mounted, so switching never interrupts a download or an update. -->
    <div class="page" hidden={page !== 'throws'}>
        <section class="sources">
            <DevicePanel />
            <FileOpener />
        </section>

        {#if app.error}
            <div class="error" role="alert">
                <p>{app.error}</p>
                {#if app.failed}
                    <p>
                        The disc sends a log exactly as it is stored, so a damaged log arrives damaged.
                        <button onclick={() => app.failed && saveFile(new Uint8Array(app.failed.bytes), app.failed.name)}>
                            Save the file as downloaded
                        </button>
                    </p>
                {/if}
            </div>
        {/if}

        {#if app.current}
            <LogView loaded={app.current} />
        {/if}
    </div>

    <div class="page" hidden={page !== 'firmware'}>
        <FirmwarePanel />
    </div>
</main>

<style>
    header {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        padding: max(0.6rem, env(safe-area-inset-top)) 1rem 0.6rem;
        border-bottom: 1px solid var(--line);
    }
    h1 {
        font-size: 1.2rem;
        margin: 0;
        letter-spacing: 0.02em;
    }
    nav {
        margin-left: auto;
        display: flex;
        gap: 0.25rem;
    }
    nav button {
        border-color: transparent;
        background: transparent;
    }
    nav button.selected {
        border-color: var(--line);
        background: var(--panel);
        font-weight: 600;
    }
    main {
        max-width: 72rem;
        margin: 0 auto;
        padding: 1rem 1rem max(2rem, env(safe-area-inset-bottom));
    }
    .page {
        display: grid;
        gap: 1rem;
    }
    .page[hidden] {
        display: none;
    }
    .sources {
        display: grid;
        gap: 1rem;
        grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr));
    }
    .error p {
        margin: 0;
    }
    .error p + p {
        margin-top: 0.5rem;
    }
    .error {
        margin: 0;
        padding: 0.75rem 1rem;
        border-radius: var(--radius);
        background: var(--error-bg);
        color: var(--error);
    }
</style>
