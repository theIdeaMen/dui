<script lang="ts">
    import { toCsv } from '../lib/ddl/decode';
    import { saveFile } from '../lib/save';
    import type { LoadedLog } from '../lib/state.svelte';
    import { estimateFlight } from '../lib/motion/flight';
    import { analyzeMotion } from '../lib/motion/spin';
    import { findStillStart } from '../lib/motion/still-start';
    import { checkCalibration } from '../lib/motion/calibration-check';
    import Chart from './Chart.svelte';
    import FlightView from './FlightView.svelte';
    import SpinView from './SpinView.svelte';

    let { loaded }: { loaded: LoadedLog } = $props();

    const summary = $derived(loaded.summary);
    const base = $derived(loaded.name.replace(/\.(ddl|csv)$/i, ''));
    const motion = $derived(analyzeMotion(summary));
    const calFit = $derived(loaded.calibration ? checkCalibration(summary) : null);
    const flight = $derived(
        motion
            ? estimateFlight(summary, motion, {
                  // Only trust the file's magnetometer correction where it fits this log.
                  magnCalibrated: !!loaded.calibration?.magn && (calFit?.magnSpread ?? 0) <= 0.12,
              })
            : null,
    );
    const stillStart = $derived(findStillStart(summary));
    /** Playback position, shared by the spin and flight views. */
    let t = $state(0);
    const G = 9.80665;

    function exportCsv() {
        saveFile(toCsv(loaded.log.records), `${base}.csv`, 'text/csv');
    }

    function saveRaw() {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
        saveFile(new Uint8Array(loaded.bytes), `${base}-${stamp}.ddl`);
    }
</script>

<section class="panel">
    <div class="title">
        <div>
            <h2 class="keep-case">{loaded.name}</h2>
            <p class="muted">
                {#if loaded.source === 'sample'}
                    Synthetic example, not recorded on a disc
                {:else if loaded.source === 'bluetooth'}
                    Downloaded over Bluetooth
                {:else if loaded.source === 'csv'}
                    Opened from a CSV export
                {:else}
                    Opened from a file
                {/if}
            </p>
        </div>
        <div class="actions">
            {#if loaded.source === 'bluetooth'}
                <button onclick={saveRaw}>Save .ddl</button>
            {/if}
            <button onclick={exportCsv}>Export CSV</button>
        </div>
    </div>

    <dl class="stats">
        <div><dt>Duration</dt><dd>{summary.durationS.toFixed(3)} s</dd></div>
        <div><dt>Records</dt><dd>{summary.records.toLocaleString()}</dd></div>
        <div><dt>Ended cleanly</dt><dd>
                {#if loaded.source === 'csv'}Not known (CSV){:else}{summary.complete ? 'Yes' : 'No, the log was cut off'}{/if}
            </dd></div>
        {#if stillStart}
            <div title="Held steady for 1 s: when the disc's LED stops being solid">
                <dt>Still start</dt>
                <dd>{stillStart.reachedS === null ? 'None' : `at ${stillStart.reachedS.toFixed(1)} s`}</dd>
            </div>
            {#if stillStart.endRest}
                <div title="Lying still until the log ended">
                    <dt>Rest at the end</dt>
                    <dd>{(stillStart.endRest.endS - stillStart.endRest.startS).toFixed(1)} s</dd>
                </div>
            {/if}
        {/if}
    </dl>

    {#if loaded.log.trailingBytes > 0}
        <p class="damage" role="status">
            The end of this log is damaged: its last {loaded.log.trailingBytes.toLocaleString()} bytes can’t be read
            (for example, USB was plugged in while it was logging). The {summary.records.toLocaleString()} records
            before that are shown.
        </p>
    {:else if !summary.complete}
        <p class="damage" role="status">
            This log has no end marker, so it was cut off (for example, the disc lost power). Up to about a second at
            the end may be missing.
        </p>
    {/if}

    {#if loaded.calibration && calFit?.problems.length}
        <div class="damage" role="status">
            <p>
                {loaded.calibration.name} doesn’t seem to fit this log. It may be from another board, or the board
                has changed since it was calibrated:
            </p>
            <ul>
                {#each calFit.problems as p}<li>{p}</li>{/each}
            </ul>
            <p>Record a new calibration log, or stop using this file.</p>
        </div>
    {/if}

    {#if summary.warnings.length}
        <details class="warnings">
            <summary>{summary.warnings.length} warning{summary.warnings.length > 1 ? 's' : ''}</summary>
            <ul>
                {#each summary.warnings as w}<li>{w}</li>{/each}
            </ul>
        </details>
    {/if}
</section>

{#if motion}
    <SpinView {motion} bind:t />
    {#if flight}
        <FlightView {motion} {flight} {t} />
    {/if}
{/if}

{#each summary.sensors as s (s.sensorId)}
    <section class="panel">
        <div class="title">
            <h2>{s.label}</h2>
            <p class="muted">
                {s.time.length.toLocaleString()} samples
                {#if s.rateHz}· {s.rateHz.toFixed(0)} Hz{/if}
                {#if s.targets}
                    · echo in {(s.targets.share * 100).toFixed(0)}%
                    {#if s.targets.minMm !== null && s.targets.maxMm !== null}
                        · {s.targets.minMm.toFixed(0)} to {s.targets.maxMm.toFixed(0)} mm
                    {/if}
                {:else}
                    · peak {s.peakMagnitude.toPrecision(3)} {s.unit}
                    {#if s.unit === 'm/s²'}({(s.peakMagnitude / G).toFixed(1)} g){/if}
                    at {s.peakTimeS.toFixed(3)} s
                {/if}
            </p>
        </div>
        {#if s.targets}
            <p class="muted note">
                From the downward-facing CH201, as the disc reports it (not corrected). Gaps are measurements with no
                echo. Amplitude is the echo's strength.
            </p>
            <Chart
                time={s.time}
                unit={s.unit}
                lines={[
                    { label: 'distance', color: '--series-x', values: s.x },
                    { label: 'amplitude', color: '--series-m', values: s.y, show: false },
                ]}
            />
        {:else}
            <Chart
                time={s.time}
                unit={s.unit}
                lines={[
                    { label: 'x', color: '--series-x', values: s.x },
                    { label: 'y', color: '--series-y', values: s.y },
                    { label: 'z', color: '--series-z', values: s.z },
                    { label: '|v|', color: '--series-m', values: s.magnitude, show: false },
                ]}
            />
        {/if}
    </section>
{:else}
    <p class="muted">This log has no records.</p>
{/each}

<style>
    .title {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        align-items: start;
        gap: 0.5rem 1rem;
        margin-bottom: 0.75rem;
    }
    .title h2 {
        margin: 0;
        overflow-wrap: anywhere;
    }
    .title p {
        margin: 0.1rem 0 0;
    }
    .note {
        margin: -0.5rem 0 0.75rem;
        font-size: 0.9rem;
    }
    .actions {
        display: flex;
        gap: 0.5rem;
    }
    .stats {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
        gap: 0.75rem;
        margin: 0;
    }
    .stats dt {
        color: var(--muted);
        font-size: 0.85rem;
    }
    .stats dd {
        margin: 0;
        font-size: 1.15rem;
        font-variant-numeric: tabular-nums;
    }
    .warnings {
        margin-top: 0.75rem;
    }
    .damage {
        margin: 0.75rem 0 0;
        padding: 0.75rem 1rem;
        border-radius: var(--radius);
        background: var(--warning-bg);
        color: var(--warning);
    }
    div.damage p,
    div.damage ul {
        margin: 0.25rem 0;
    }
</style>
