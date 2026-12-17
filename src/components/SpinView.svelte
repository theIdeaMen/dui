<script lang="ts">
    import { Z_UP } from '../lib/motion/geometry';
    import { GRID_HZ, type Motion } from '../lib/motion/spin';
    import Chart from './Chart.svelte';

    /** t: the playback position, in seconds, shared with the flight view. */
    let { motion, t = $bindable(0) }: { motion: Motion; t?: number } = $props();

    const SPEEDS = [
        { label: '1/50', value: 1 / 50 },
        { label: '1/20', value: 1 / 20 },
        { label: '1/5', value: 1 / 5 },
        { label: 'Real time', value: 1 },
    ];

    const start = $derived(motion.time[0]);
    const speedOnly = $derived(motion.rps.map(Math.abs));
    const end = $derived(motion.time[motion.time.length - 1]);
    const flight = $derived(motion.flight);

    let playing = $state(false);
    let speed = $state(1 / 20);

    // A new log starts just before the release, or at the beginning.
    $effect(() => {
        t = motion.flight ? Math.max(motion.time[0], motion.flight.releaseS - 0.3) : motion.time[0];
        playing = false;
    });

    const i = $derived(Math.min(motion.time.length - 1, Math.max(0, Math.round((t - start) * GRID_HZ))));
    const rps = $derived(motion.rps[i]);
    // Seen from above: counterclockwise is a negative SVG rotation.
    const angle = $derived(-Z_UP * motion.turns[i] * 360);
    const phase = $derived(
        !flight
            ? ''
            : t < flight.releaseS
              ? 'Before release'
              : // The first moments out of the hand get a Star Trek name.
                t < flight.releaseS + 0.15
                ? 'Saucer separation'
                : t <= flight.landingS
                  ? 'In flight'
                  : 'Landed',
    );

    $effect(() => {
        if (!playing) return;
        let last = performance.now();
        let frame = requestAnimationFrame(function step(now) {
            t = Math.min(end, t + ((now - last) / 1000) * speed);
            last = now;
            if (t >= end) playing = false;
            else frame = requestAnimationFrame(step);
        });
        return () => cancelAnimationFrame(frame);
    });

    function togglePlay() {
        if (!playing && t >= end) t = start;
        playing = !playing;
    }

    const rpm = (v: number) => Math.round(Math.abs(v) * 60).toLocaleString();
    const dirText = $derived(
        motion.direction === 0
            ? 'unknown'
            : (motion.direction * Z_UP > 0 ? 'counterclockwise' : 'clockwise') + ' seen from above',
    );

    // Accelerometer dots (U12 up-right, U10 down-left) and the magnetometer
    // (U9 up-left), 15.6 mm from the centre of a 211 mm disc drawn 100 wide.
    const R = 100;
    const MM = R / 105.5;
    const s = 15.6 * MM * Math.SQRT1_2;
</script>

<section class="panel">
    <div class="title">
        <div>
            <h2>Spin</h2>
            <p class="muted">From the difference between the two accelerometers, 31.2 mm apart.</p>
        </div>
    </div>

    {#if flight}
        <dl class="stats">
            <div><dt>Spin at release</dt><dd>{flight.releaseRps.toFixed(1)} rev/s · {rpm(flight.releaseRps)} rpm</dd></div>
            <div><dt>Spin at landing</dt><dd>{flight.landingRps.toFixed(1)} rev/s · {rpm(flight.landingRps)} rpm</dd></div>
            <div><dt>Flight time</dt><dd>{(flight.landingS - flight.releaseS).toFixed(2)} s</dd></div>
            <div><dt>Direction</dt><dd>{dirText}</dd></div>
        </dl>
    {:else}
        <p class="muted">
            No flight in this log: the disc never spun faster than
            {Math.max(2, 2 * motion.floorRps).toFixed(1)} rev/s for 0.3 s.
        </p>
    {/if}

    <div class="player">
        <svg viewBox="-110 -110 220 220" role="img" aria-label="The disc seen from above, spinning">
            <g transform="rotate({angle})">
                <circle r={R} class="disc" />
                <circle r={R * 0.93} class="rim" />
                <circle r={R * 0.6} class="plate" />
                <path d="M 0 0 L {R * 0.93} -8 A {R * 0.93} {R * 0.93} 0 0 1 {R * 0.93} 8 Z" class="mark" />
                <circle r={12.2 * MM * 1.6} class="board" />
                <circle cx={s} cy={-s} r="2.2" class="sensor"><title>U12 (accelerometer)</title></circle>
                <circle cx={-s} cy={s} r="2.2" class="sensor"><title>U10 (accelerometer)</title></circle>
                <circle cx={-s} cy={-s} r="1.6" class="magn"><title>U9 (magnetometer)</title></circle>
            </g>
        </svg>

        <div class="readout">
            <div class="now">{t.toFixed(3)} s {#if phase}<span class="muted">· {phase}</span>{/if}</div>
            <div class="big">
                {#if Number.isFinite(rps)}{Math.abs(rps).toFixed(1)} rev/s{:else}–{/if}
            </div>
            <div class="muted">{Number.isFinite(rps) ? `${rpm(rps)} rpm` : 'a sensor has a gap here'}</div>

            <div class="controls">
                <button onclick={togglePlay}>{playing ? 'Pause' : 'Play'}</button>
                {#if flight}
                    <button onclick={() => (t = Math.max(start, flight.releaseS - 0.3))}>Go to release</button>
                {/if}
            </div>
            <label class="speed">
                Speed
                <select bind:value={speed}>
                    {#each SPEEDS as o}<option value={o.value}>{o.label}</option>{/each}
                </select>
            </label>
        </div>
    </div>

    <input
        class="scrub"
        type="range"
        min={start}
        max={end}
        step="any"
        bind:value={t}
        aria-label="Time in the log"
    />

    <Chart
        time={motion.time}
        lines={[{ label: 'spin', color: '--series-x', values: speedOnly }]}
        unit="rev/s"
        marker={t}
        height={180}
    />

    <p class="muted small">
        Slow motion is the default: at real time a disc spinning 15 times a second looks still or backwards on a
        screen. The top view shows spin only; tilt and flight path are below.
        {#if motion.alphaIs}Accelerometer α is at {motion.alphaIs}.{/if}
        Spin below {motion.floorRps.toFixed(1)} rev/s can’t be told apart from sensor error and shows as 0.
    </p>
    {#each motion.notes as note}<p class="muted small">{note}</p>{/each}
</section>

<style>
    .title h2 {
        margin: 0;
    }
    .title p {
        margin: 0.1rem 0 0.75rem;
    }
    .stats {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
        gap: 0.75rem;
        margin: 0 0 1rem;
    }
    .stats dt {
        color: var(--muted);
        font-size: 0.85rem;
    }
    .stats dd {
        margin: 0;
        font-size: 1.05rem;
    }
    .player {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 1rem 2rem;
    }
    svg {
        width: min(100%, 260px);
        height: auto;
    }
    .disc {
        fill: var(--accent);
        opacity: 0.25;
    }
    .rim {
        fill: none;
        stroke: var(--accent);
        stroke-width: 6;
        opacity: 0.6;
    }
    .plate {
        fill: none;
        stroke: var(--accent);
        stroke-width: 1;
        opacity: 0.5;
    }
    .mark {
        fill: var(--accent);
    }
    .board {
        fill: var(--panel);
        stroke: var(--muted);
        stroke-width: 1;
    }
    .sensor {
        fill: var(--series-x);
    }
    .magn {
        fill: var(--series-z);
    }
    .readout .now {
        font-variant-numeric: tabular-nums;
    }
    .big {
        font-size: 2rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
    }
    .controls {
        display: flex;
        gap: 0.5rem;
        margin: 0.75rem 0 0.5rem;
    }
    .speed {
        display: flex;
        gap: 0.5rem;
        align-items: center;
        color: var(--muted);
    }
    .scrub {
        width: 100%;
        margin: 0.75rem 0;
        accent-color: var(--accent);
    }
    .small {
        font-size: 0.85rem;
        margin: 0.5rem 0 0;
    }
</style>
