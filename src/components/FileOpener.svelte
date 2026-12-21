<script lang="ts">
    import { driveSupported, isCancel, loadCalibrationFromDrive } from '../lib/disc-drive';
    import { app, clearCalibration, setCalibration, showCsv, showLog } from '../lib/state.svelte';

    const drive = driveSupported();

    async function loadFromDisc() {
        try {
            const found = await loadCalibrationFromDrive();
            if (found) setCalibration(found.name, found.text);
            else app.error = 'The disc’s drive has no calibration yet: make one on the Calibrate page.';
        } catch (err) {
            if (!isCancel(err)) app.error = (err as Error).message;
        }
    }

    let dragging = $state(false);
    let input: HTMLInputElement;

    /** A .ddl log, or CSV exports of one (one file, or one per sensor). */
    async function open(list: FileList | null | undefined) {
        let files = [...(list ?? [])];
        // A calibration from ddl_calibrate.py, alone or with a log.
        const json = files.find(f => /\.json$|^calib\.txt$/i.test(f.name));
        if (json) setCalibration(json.name, await json.text());
        files = files.filter(f => f !== json);
        if (!files.length) return;
        const csv = files.filter(f => /\.csv$/i.test(f.name));
        if (csv.length) {
            showCsv(await Promise.all(csv.map(async f => ({ name: f.name, text: await f.text() }))));
        } else {
            showLog(files[0].name, 'file', new Uint8Array(await files[0].arrayBuffer()));
        }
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
        void open(e.dataTransfer?.files);
    }
</script>

<svelte:window ondragover={onDragOver} ondragleave={() => (dragging = false)} ondrop={onDrop} />

<div class="panel" class:dragging>
    <h2>Log file</h2>
    <p class="muted">
        Open a <code>.ddl</code> file, for example from the disc’s USB drive, or its CSV export (choose all the CSV
        files of one log together). You can also drop them on the page.
    </p>
    <div class="actions">
        <button onclick={() => input.click()}>Open log file…</button>
        <button onclick={openSample}>Try a sample</button>
    </div>
    <p class="muted cal">
        {#if app.calibration}
            Sensors corrected with <strong>{app.calibration.name}</strong>{#if app.calibration.created}{' '}({app.calibration.created.slice(
                    0,
                    10,
                )}){/if}. It’s kept for later visits.
            <button class="small" onclick={clearCalibration}>Stop using it</button>
        {:else}
            For more accurate tilt and paths, calibrate your disc on the Calibrate page, or open its calibration
            file (<code>CALIB.TXT</code> from its USB drive, or the <code>.json</code> from <code>ddl_calibrate.py</code>).
            DUI keeps it for later logs.
        {/if}
        {#if drive}<button class="small" onclick={loadFromDisc}>Load from the disc (USB)</button>{/if}
    </p>
    <!-- A plain file input works in every browser, on phones and inside Capacitor. -->
    <input
        bind:this={input}
        type="file"
        accept=".ddl,.csv,.json,.txt,application/octet-stream,text/csv,application/json,text/plain"
        multiple
        hidden
        onchange={e => {
            void open(e.currentTarget.files);
            e.currentTarget.value = '';
        }}
    />
</div>

<style>
    p {
        margin: 0 0 0.75rem;
    }
    .cal {
        margin: 0.75rem 0 0;
        font-size: 0.9rem;
    }
    .small {
        margin-left: 0.5rem;
        font-size: 0.8rem;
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
