<script lang="ts">
    import CalibratePanel from './components/CalibratePanel.svelte';
    import DevicePanel from './components/DevicePanel.svelte';
    import FileOpener from './components/FileOpener.svelte';
    import FirmwarePanel from './components/FirmwarePanel.svelte';
    import LogView from './components/LogView.svelte';
    import { disc } from './lib/device/session.svelte';
    import { saveFile } from './lib/save';
    import { app } from './lib/state.svelte';

    let page = $state<'throws' | 'calibrate' | 'firmware'>('throws');
</script>

<header>
    <div class="frame">
        <span class="status" aria-hidden="true">{disc.connection ? 'Link active' : 'Standby'}</span>
        <nav aria-label="Sections">
            <button class:selected={page === 'throws'} aria-current={page === 'throws' ? 'page' : undefined}
                onclick={() => (page = 'throws')}>Throws</button>
            <button class:selected={page === 'calibrate'} aria-current={page === 'calibrate' ? 'page' : undefined}
                onclick={() => (page = 'calibrate')}>Calibrate</button>
            <button class:selected={page === 'firmware'} aria-current={page === 'firmware' ? 'page' : undefined}
                onclick={() => (page = 'firmware')}>Firmware{disc.busy === 'firmware' ? ' …' : ''}</button>
        </nav>
        <h1>DataDisc</h1>
    </div>
    <div class="bar" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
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

    <div class="page" hidden={page !== 'calibrate'}>
        <CalibratePanel />
    </div>

    <div class="page" hidden={page !== 'firmware'}>
        <FirmwarePanel />
    </div>
</main>

<style>
    header {
        --corner: 7rem;
        padding: max(0.6rem, env(safe-area-inset-top)) 1rem 0;
        max-width: 72rem;
        margin: 0 auto;
    }
    /* The top-left elbow: a wide orange rail that curves into the bar under the title. */
    .frame {
        position: relative;
        display: flex;
        flex-wrap: wrap;
        align-items: end;
        gap: 0.5rem 0.4rem;
        min-height: 5rem;
        padding: 0.4rem 0 0.6rem 0.75rem;
        border: 0 solid var(--lc-orange);
        border-width: 0 0 1.1rem var(--corner);
        border-radius: 0 0 0 3.25rem;
    }
    .status {
        position: absolute;
        left: calc(-1 * var(--corner));
        top: 0.4rem;
        width: calc(var(--corner) - 0.6rem);
        text-align: right;
        color: #000;
        font-weight: 700;
        font-size: 0.85rem;
        text-transform: uppercase;
        letter-spacing: 0.08em;
    }
    h1 {
        margin: 0 0 0 auto;
        font-size: clamp(1.9rem, 6vw, 2.8rem);
        line-height: 0.9;
        letter-spacing: 0.1em;
        color: var(--lc-orange);
    }
    nav {
        display: flex;
        gap: 0.35rem;
    }
    nav button {
        min-width: 7rem;
        background: var(--lc-violet);
    }
    nav button:nth-child(2) {
        background: var(--lc-lilac);
    }
    nav button.selected {
        background: var(--lc-peach);
    }
    /* Colored segments laid over the right end of the bar. */
    .bar {
        display: flex;
        justify-content: flex-end;
        gap: 0.3rem;
        margin-top: -1.1rem;
        height: 1.1rem;
        position: relative;
        padding-left: 40%;
    }
    .bar span {
        flex: 1;
        border-left: 0.3rem solid var(--bg);
        background: var(--lc-tan);
    }
    .bar span:nth-child(2) {
        flex: 0.4;
        background: var(--lc-periwinkle);
    }
    .bar span:nth-child(3) {
        flex: 2;
        background: var(--lc-orange);
    }
    .bar span:nth-child(4) {
        flex: 0.3;
        background: var(--lc-lilac);
        border-radius: 0 999px 999px 0;
    }
    @media (max-width: 30rem) {
        header {
            --corner: 4.5rem;
        }
        nav button {
            min-width: 0;
        }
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
    /* The first log panel follows these two, so start it on a different color. */
    .sources :global(.panel:nth-child(2)) {
        --frame: var(--lc-gold);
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
        border-left: var(--rail) solid var(--lc-red);
        border-radius: var(--radius) 0 0 var(--radius);
        background: var(--error-bg);
        color: var(--error);
    }
</style>
