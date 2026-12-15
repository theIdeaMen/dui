<script lang="ts">
    import { app, showLog } from '../lib/state.svelte';

    let dragging = $state(false);
    let input: HTMLInputElement;

    async function open(file: File | undefined) {
        if (!file) return;
        showLog(file.name, 'file', new Uint8Array(await file.arrayBuffer()));
    }

    async function openSample() {
        try {
            const rsp = await fetch('./sample-throw.ddl');
            if (!rsp.ok) throw new Error(`HTTP ${rsp.status}`);
            showLog('sample-throw.ddl', 'sample', new Uint8Array(await rsp.arrayBuffer()));
        } catch (err) {
            app.error = `Could not load the sample: ${(err as Error).message}`;
        }
    }

    // Accept a log dropped anywhere on the page.
    function onDragOver(e: DragEvent) {
        if (e.dataTransfer?.types.includes('Files')) {
            e.preventDefault();
            dragging = true;
        }
    }
    function onDrop(e: DragEvent) {
        e.preventDefault();
        dragging = false;
        void open(e.dataTransfer?.files[0]);
    }
</script>

<svelte:window ondragover={onDragOver} ondragleave={() => (dragging = false)} ondrop={onDrop} />

<div class="panel" class:dragging>
    <h2>Log file</h2>
    <p class="muted">
        Open a <code>.ddl</code> file, for example from the disc’s USB drive. You can also drop it on the page.
    </p>
    <div class="actions">
        <button onclick={() => input.click()}>Open log file…</button>
        <button onclick={openSample}>Try a sample</button>
    </div>
    <!-- A plain file input works in every browser, on phones and inside Capacitor. -->
    <input
        bind:this={input}
        type="file"
        accept=".ddl,application/octet-stream"
        hidden
        onchange={e => {
            void open(e.currentTarget.files?.[0]);
            e.currentTarget.value = '';
        }}
    />
</div>

<style>
    p {
        margin: 0 0 0.75rem;
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
    }
    .dragging {
        outline: 2px dashed var(--accent);
        outline-offset: 4px;
    }
</style>
