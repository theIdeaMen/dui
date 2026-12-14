<script lang="ts">
    import { APP_SLOT_SIZE, type FirmwareImage, formatVersion, readFirmwareFile } from '../lib/firmware/image';
    import BleUpdate from './BleUpdate.svelte';
    import UsbUpdate from './UsbUpdate.svelte';

    let firmware = $state<FirmwareImage | null>(null);
    let error = $state<string | null>(null);
    let mode = $state<'bluetooth' | 'usb'>('bluetooth');
    /** An update is running: the file and mode stay put until it ends. */
    let running = $state(false);
    let input: HTMLInputElement;

    async function choose(file: File | undefined) {
        if (!file) return;
        firmware = null;
        error = null;
        try {
            firmware = await readFirmwareFile(file.name, new Uint8Array(await file.arrayBuffer()));
        } catch (err) {
            error = (err as Error).message;
        }
    }

    const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
</script>

<section class="panel">
    <h2>1. Choose the firmware</h2>
    <p class="muted">
        Use <code>zephyr.signed.bin</code> (in <code>build/datadisc/zephyr/</code>) or
        <code>dfu_application.zip</code> from a DataDisc build, signed with your key. Only the app can be updated
        here: the network core is updated with a programmer.
    </p>
    <button onclick={() => input.click()} disabled={running}>Choose firmware file…</button>
    <input
        bind:this={input}
        type="file"
        accept=".bin,.zip"
        hidden
        onchange={e => {
            void choose(e.currentTarget.files?.[0]);
            e.currentTarget.value = '';
        }}
    />

    {#if error}
        <p class="error" role="alert">{error}</p>
    {:else if firmware}
        <dl class="file">
            <div><dt>File</dt><dd>{firmware.name}</dd></div>
            <div><dt>Version</dt><dd>{formatVersion(firmware.version)}</dd></div>
            <div>
                <dt>Size</dt>
                <dd>{kb(firmware.bytes.length)} of {kb(APP_SLOT_SIZE)}</dd>
            </div>
            <div><dt>Check</dt><dd>Signed app image, not damaged</dd></div>
        </dl>
    {/if}
</section>

{#if firmware}
    <section class="panel">
        <h2>2. Send it to the disc</h2>
        <div class="modes" role="tablist" aria-label="How to connect">
            <button role="tab" aria-selected={mode === 'bluetooth'} class:selected={mode === 'bluetooth'}
                onclick={() => (mode = 'bluetooth')} disabled={running}>Bluetooth</button>
            <button role="tab" aria-selected={mode === 'usb'} class:selected={mode === 'usb'}
                onclick={() => (mode = 'usb')} disabled={running}>USB cable</button>
        </div>
        {#key firmware}
            {#if mode === 'bluetooth'}
                <BleUpdate {firmware} bind:running />
            {:else}
                <UsbUpdate {firmware} bind:running />
            {/if}
        {/key}
    </section>
{/if}

<style>
    p {
        margin: 0 0 0.75rem;
    }
    .error {
        margin: 0.75rem 0 0;
        padding: 0.75rem 1rem;
        border-radius: var(--radius);
        background: var(--error-bg);
        color: var(--error);
    }
    .file {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
        gap: 0.75rem;
        margin: 1rem 0 0;
    }
    .file dt {
        color: var(--muted);
        font-size: 0.85rem;
    }
    .file dd {
        margin: 0;
        overflow-wrap: anywhere;
    }
    .modes {
        display: inline-flex;
        border: 1px solid var(--line);
        border-radius: 8px;
        overflow: hidden;
        margin-bottom: 0.75rem;
    }
    .modes button {
        border: 0;
        border-radius: 0;
    }
    .modes button.selected {
        background: var(--accent);
        color: var(--accent-text);
        font-weight: 600;
    }
</style>
