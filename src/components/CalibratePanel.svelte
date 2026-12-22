<script lang="ts">
    import { type CalibrationResult, CalibrationFitError, calibrate } from '../lib/ddl/calibrate';
    import { parse } from '../lib/ddl/decode';
    import { LOG_FILES } from '../lib/device/ble';
    import { disc } from '../lib/device/session.svelte';
    import { CAL_FILE, driveSupported, isCancel, saveCalibrationToDrive } from '../lib/disc-drive';
    import { type DownloadProgress } from '../lib/smp/smp';
    import { saveFile } from '../lib/save';
    import { app, setCalibration } from '../lib/state.svelte';

    const drive = driveSupported();

    let source = $state<string | null>(null);
    let result = $state<CalibrationResult | null>(null);
    let failure = $state<{ message: string; report: string[] } | null>(null);
    let progress = $state<DownloadProgress | null>(null);
    let status = $state<string | null>(null);
    let saved = $state<{ dui: boolean; drive: string | null }>({ dui: false, drive: null });
    let input: HTMLInputElement;

    const text = $derived(result ? JSON.stringify(result.json, null, 2) + '\n' : '');

    function run(name: string, bytes: Uint8Array) {
        source = name;
        result = null;
        failure = null;
        status = null;
        saved = { dui: false, drive: null };
        try {
            result = calibrate([parse(bytes)], [name]);
        } catch (err) {
            failure =
                err instanceof CalibrationFitError
                    ? { message: err.message, report: err.report }
                    : { message: `${name} can’t be read: ${(err as Error).message}`, report: [] };
        }
    }

    async function download() {
        if (!disc.connection) return;
        disc.busy = 'download';
        status = null;
        progress = { received: 0, total: null };
        try {
            const bytes = await disc.connection.downloadLog(LOG_FILES[0].path, { onProgress: p => (progress = p) });
            run('latest.ddl', bytes);
        } catch (err) {
            status = `Download failed: ${(err as Error).message}`;
        } finally {
            disc.busy = null;
            progress = null;
        }
    }

    async function openFile(files: FileList | null) {
        const f = files?.[0];
        if (f) run(f.name, new Uint8Array(await f.arrayBuffer()));
    }

    function useInDui() {
        setCalibration(CAL_FILE, text);
        saved.dui = true;
    }

    async function saveToDrive() {
        status = null;
        try {
            saved.drive = await saveCalibrationToDrive(text);
            useInDui();
        } catch (err) {
            if (!isCancel(err)) status = (err as Error).message;
        }
    }

    const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
    const j = $derived(result?.json as Record<string, any> | undefined);
</script>

<section class="panel">
    <h2>Calibrate the disc</h2>
    <p class="muted">
        Each board’s accelerometers are off by a few percent, and the battery and board bend the magnetometer’s
        field. One calibration log fixes both, for this disc, until something magnetic near the sensors changes
        (a new battery, added metal).
    </p>

    <h3>1. Record a calibration log</h3>
    <ol class="steps">
        <li>
            Make room first. The disc holds 4 MB of logs and keeps the previous log as <code>oldest.ddl</code>;
            a calibration takes about 3 MB (2 minutes), and if the drive fills, the log stops early. Plug the disc
            in by USB, copy off any logs you want to keep, and delete <code>latest.ddl</code> and
            <code>oldest.ddl</code>.
        </li>
        <li>Double-tap the disc to start a log.</li>
        <li>
            Hold it still for 3–5 s in each of at least 7 orientations, moving it between holds: face up, face down,
            on its edge four ways (a quarter turn each time, so every part of the rim takes a turn at the bottom),
            and one or two tilted. Holding it by hand is fine; keep its angle steady.
        </li>
        <li>Don’t stay still for more than about 7 s, or the log ends.</li>
        <li>
            Away from metal (steel desks, laptops, phones), slowly turn it through every direction for 20–30 s:
            figure-eights, rolls and flips. Outdoors, where you throw, is best.
        </li>
        <li>Put it down and let the log end by itself (about 9 s).</li>
    </ol>
    <p class="muted small">
        Afterwards, delete <code>latest.ddl</code> from the drive once you have the calibration. Otherwise it becomes
        <code>oldest.ddl</code> and leaves the next log only about 1 MB (about 40 s).
    </p>

    <h3>2. Get the log</h3>
    <div class="actions">
        {#if disc.connection}
            <button class="primary" onclick={download} disabled={disc.busy !== null}>Download the latest log</button>
        {/if}
        <button onclick={() => input.click()}>Open the log file…</button>
    </div>
    {#if !disc.connection}
        <p class="muted small">Or connect to the disc on the Throws page to download it over Bluetooth.</p>
    {/if}
    <p class="muted small">
        A calibration log is large: over Bluetooth it takes several minutes. With the disc plugged in by USB,
        opening <code>latest.ddl</code> from its drive is much faster.
    </p>
    <input bind:this={input} type="file" accept=".ddl,application/octet-stream" hidden
        onchange={e => {
            void openFile(e.currentTarget.files);
            e.currentTarget.value = '';
        }} />
    {#if progress}
        <p class="muted small" role="status">
            Downloading: {(progress.received / 1024).toFixed(0)}{progress.total ? ` of ${(progress.total / 1024).toFixed(0)}` : ''} KB
        </p>
    {/if}

    {#if failure}
        <h3>3. Result</h3>
        <div class="problem" role="alert">
            <p>{source} can’t give a calibration: {failure.message}</p>
        </div>
        {#if failure.report.length}
            <details><summary>What was found</summary><pre>{failure.report.join('\n')}</pre></details>
        {/if}
    {:else if result && j}
        <h3>3. Result</h3>
        <dl class="stats">
            <div><dt>Still poses</dt><dd>{result.poses.length} ({result.orientations} orientations)</dd></div>
            {#each ['accel_alpha', 'accel_beta'] as a}
                <div>
                    <dt>Accelerometer {a === 'accel_alpha' ? 'α' : 'β'}</dt>
                    <dd>{j[a].rms_error_before.toFixed(2)} → {j[a].rms_error_after.toFixed(2)} m/s²</dd>
                </div>
            {/each}
            {#if j.magn}
                <div><dt>Field strength spread</dt><dd>{pct(j.magn.spread_before)} → {pct(j.magn.spread_after)}</dd></div>
                <div><dt>Field</dt><dd>{j.magn.field_uT.toFixed(1)} µT</dd></div>
                {#if j.magn.inclination_rms_deg !== undefined}
                    <div><dt>Field angle consistency</dt><dd>{j.magn.inclination_rms_deg.toFixed(1)}°</dd></div>
                {/if}
            {/if}
        </dl>
        <p class="muted small">
            Errors are how far a still reading is from 1 g, before and after. A clean magnetometer calibration has a
            spread of a few percent and a field angle consistent to 1–2°; more means metal nearby.
        </p>
        {#if result.warnings.length}
            <ul class="problem">
                {#each result.warnings as w}<li>{w}</li>{/each}
            </ul>
        {/if}
        <details><summary>Full report</summary><pre>{result.report.join('\n')}</pre></details>

        <h3>4. Save it</h3>
        <div class="actions">
            {#if drive}
                <button class="primary" onclick={saveToDrive}>Save on the disc (USB)</button>
            {/if}
            <button class:primary={!drive} onclick={useInDui} disabled={saved.dui}>
                {saved.dui ? 'Used for your logs' : 'Use for my logs'}
            </button>
            <button onclick={() => saveFile(text, 'datadisc-cal.json', 'application/json')}>Download the file</button>
        </div>
        {#if drive}
            <p class="muted small">
                Plug the disc in by USB and choose its drive: DUI writes <code>{CAL_FILE}</code> next to
                <code>PAIRING.TXT</code>, so the calibration stays with the disc. Don’t log while it’s plugged in.
            </p>
        {:else}
            <p class="muted small">
                To keep it with the disc, copy the downloaded file onto the disc’s USB drive as
                <code>{CAL_FILE}</code>, next to <code>PAIRING.TXT</code>. (Chrome or Edge on a computer can save it
                there for you.)
            </p>
        {/if}
        {#if saved.drive}<p class="ok" role="status">Saved as {saved.drive} on the disc, and used for your logs.</p>
        {:else if saved.dui}<p class="ok" role="status">Used for your logs from now on.</p>{/if}
    {/if}

    {#if status}<p class="problem" role="status">{status}</p>{/if}
    {#if app.calibration && !result}
        <p class="muted small">In use now: {app.calibration.name}{app.calibration.created ? ` (${app.calibration.created.slice(0, 10)})` : ''}.</p>
    {/if}
</section>

<style>
    h3 {
        margin: 1.25rem 0 0.5rem;
    }
    p {
        margin: 0 0 0.5rem;
    }
    .steps {
        margin: 0;
        padding-left: 1.25rem;
    }
    .steps li {
        margin-bottom: 0.3rem;
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        margin-bottom: 0.5rem;
    }
    .small {
        font-size: 0.9rem;
    }
    .stats {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
        gap: 0.75rem;
        margin: 0 0 0.75rem;
    }
    .stats dt {
        color: var(--muted);
        font-size: 0.85rem;
    }
    .stats dd {
        margin: 0;
        font-size: 1.1rem;
        font-variant-numeric: tabular-nums;
    }
    .problem {
        margin: 0.5rem 0;
        padding: 0.6rem 1rem;
        border-radius: var(--radius);
        background: var(--warning-bg);
        color: var(--warning);
    }
    ul.problem {
        padding-left: 2rem;
    }
    .ok {
        color: var(--accent);
    }
    pre {
        white-space: pre-wrap;
        font-size: 0.8rem;
    }
</style>
