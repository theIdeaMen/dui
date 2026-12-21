<script lang="ts">
    import type { TiltAndPath } from '../lib/motion/flight';
    import { GRID_HZ, type Motion } from '../lib/motion/spin';
    import Chart from './Chart.svelte';

    /** t: the playback position from the spin view, in seconds. */
    let { motion, flight, t }: { motion: Motion; flight: TiltAndPath; t: number } = $props();

    const path = $derived(flight.path);
    const release = $derived(flight.release);
    const i = $derived(Math.min(motion.time.length - 1, Math.max(0, Math.round((t - motion.time[0]) * GRID_HZ))));
    const bank = $derived(flight.bankDeg[i]);
    const nose = $derived(flight.noseDeg[i]);
    const tilt = $derived(flight.tiltDeg[i]);
    // Where the disc is on the path now: before release at the start, after landing at the end.
    const k = $derived(path ? Math.min(path.time.length - 1, Math.max(0, i - path.releaseIndex)) : 0);

    const deg = (v: number) => `${Math.abs(v).toFixed(0)}°`;
    const m = (v: number) => `${Math.abs(v).toFixed(1)} m`;
    const side = (b: number) => (Math.abs(b) < 0.5 ? 'level' : `${b > 0 ? 'left' : 'right'} side down ${deg(b)}`);
    const noseText = (v: number) => (Math.abs(v) < 0.5 ? 'level' : `nose ${v > 0 ? 'up' : 'down'} ${deg(v)}`);
    const compass = (h: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(h / 45) % 8];

    // Top view: the throw goes up the page, left is left. Side view: the throw goes right.
    const PAD = 0.08;
    function frame(xs: number[], ys: number[], minSpan: number) {
        let x0 = Math.min(0, ...xs);
        let x1 = Math.max(0, ...xs);
        let y0 = Math.min(0, ...ys);
        let y1 = Math.max(0, ...ys);
        const span = Math.max(x1 - x0, y1 - y0, minSpan);
        const px = PAD * span;
        return { x: x0 - px, y: y0 - px, w: x1 - x0 + 2 * px, h: y1 - y0 + 2 * px, span };
    }
    const topXs = $derived(path ? path.left.map(v => -v) : []);
    const topYs = $derived(path ? path.forward.map(v => -v) : []);
    const top = $derived(frame(topXs, topYs, 10));
    const sideXs = $derived(path ? path.forward : []);
    const sideYs = $derived(path ? path.up.map(v => -v) : []);
    const sideBox = $derived(frame(sideXs, sideYs, 4));
    // The chart covers the throw, with a little either side.
    const window = $derived.by(() => {
        if (!path) return [0, 0];
        const startIndex = Math.round((path.startS - motion.time[0]) * GRID_HZ);
        return [Math.max(0, startIndex - GRID_HZ / 2), Math.min(motion.time.length, path.landingIndex + GRID_HZ / 2)];
    });
    const cut = (v: number[]) => v.slice(window[0], window[1]);

    // Every 10 ms is plenty for a line.
    function pts(xs: number[], ys: number[]): string {
        const out: string[] = [];
        for (let j = 0; j < xs.length; j++) {
            if (j % 10 === 0 || j === xs.length - 1) out.push(`${xs[j].toFixed(2)},${ys[j].toFixed(2)}`);
        }
        return out.join(' ');
    }
</script>

<section class="panel">
    <div class="title">
        <h2>Tilt and flight path</h2>
        <p class="muted">
            Estimated from the accelerometers and the magnetometer. The DataDisc has no gyroscope, so treat these as
            estimates.
        </p>
    </div>

    {#if path || release}
        <dl class="stats">
            {#if path}
                <div><dt>Speed at release</dt><dd>{path.releaseSpeed.toFixed(1)} m/s · {(path.releaseSpeed * 3.6).toFixed(0)} km/h</dd></div>
                <div><dt>Launch angle</dt><dd>{path.launchDeg >= 0 ? 'up' : 'down'} {deg(path.launchDeg)}</dd></div>
            {/if}
            {#if release}
                <div>
                    <dt>Tilt at release</dt>
                    <dd>
                        {release.kind === 'flat' ? 'flat' : side(release.bankDeg)}{#if release.kind && release.kind !== 'flat'}
                            ({release.kind}){/if}
                    </dd>
                </div>
                <div><dt>Nose at release</dt><dd>{noseText(release.noseDeg)}</dd></div>
            {/if}
            {#if path}
                <div><dt>Distance</dt><dd>{m(path.distance)}</dd></div>
                <div>
                    <dt>Curve by landing</dt>
                    <dd>{Math.abs(path.lateral) < 0.5 ? 'straight' : `${m(path.lateral)} ${path.lateral > 0 ? 'left' : 'right'}`}</dd>
                </div>
                <div><dt>Highest point</dt><dd>{path.maxHeight.toFixed(1)} m above release</dd></div>
                {#if path.headingDeg !== null}
                    <div><dt>Thrown toward</dt><dd>{compass(path.headingDeg)} · {path.headingDeg.toFixed(0)}° magnetic</dd></div>
                {/if}
            {/if}
        </dl>
    {/if}

    <div class="views">
        {#if path}
            <figure>
                <svg
                    viewBox="{top.x} {top.y} {top.w} {top.h}"
                    role="img"
                    aria-label="Flight path seen from above, thrown up the page"
                >
                    <line x1="0" y1={top.y} x2="0" y2={top.y + top.h} class="axis" />
                    <polyline points={pts(topXs, topYs)} class="path" style:stroke-width={top.span / 150} />
                    <circle cx="0" cy="0" r={top.span / 80} class="start" />
                    <circle cx={topXs[k]} cy={topYs[k]} r={top.span / 50} class="now" />
                </svg>
                <figcaption class="muted">From above · thrown up the page</figcaption>
            </figure>
            <figure>
                <svg
                    class="wide"
                    viewBox="{sideBox.x} {sideBox.y} {sideBox.w} {sideBox.h}"
                    role="img"
                    aria-label="Flight path seen from the side, thrown to the right"
                >
                    <line x1={sideBox.x} y1="0" x2={sideBox.x + sideBox.w} y2="0" class="axis" />
                    <polyline points={pts(sideXs, sideYs)} class="path" style:stroke-width={sideBox.span / 150} />
                    <circle cx="0" cy="0" r={sideBox.span / 80} class="start" />
                    <circle cx={sideXs[k]} cy={sideYs[k]} r={sideBox.span / 50} class="now" />
                </svg>
                <figcaption class="muted">From the side · height relative to release</figcaption>
            </figure>
        {/if}

        <div class="attitude">
            <figure>
                <svg viewBox="-60 -40 120 80" role="img" aria-label="The disc seen from behind">
                    <line x1="-55" y1="0" x2="55" y2="0" class="axis" />
                    {#if Number.isFinite(bank)}
                        <g transform="rotate({-bank})">
                            <rect x="-45" y="-4" width="90" height="8" rx="4" class="edge" />
                        </g>
                    {:else}
                        <text y="4" class="unknown">not known</text>
                    {/if}
                </svg>
                <figcaption class="muted">
                    From behind{#if Number.isFinite(bank)}{` · ${side(bank)}`}{/if}
                </figcaption>
            </figure>
            <figure>
                <svg viewBox="-60 -40 120 80" role="img" aria-label="The disc seen from the side, flying right">
                    <line x1="-55" y1="0" x2="55" y2="0" class="axis" />
                    {#if Number.isFinite(nose)}
                        <g transform="rotate({-nose})">
                            <rect x="-45" y="-4" width="90" height="8" rx="4" class="edge" />
                            <path d="M 45 -4 L 52 0 L 45 4 Z" class="front" />
                        </g>
                    {:else}
                        <text y="4" class="unknown">not known</text>
                    {/if}
                </svg>
                <figcaption class="muted">
                    From the side{#if Number.isFinite(nose)}{` · ${noseText(nose)}`}{/if}
                </figcaption>
            </figure>
            <p class="muted small now-tilt">
                {#if Number.isFinite(tilt)}Tilted {deg(tilt)} from level at {t.toFixed(3)} s{:else}Tilt not known at
                    {t.toFixed(3)} s{/if}
            </p>
        </div>
    </div>

    {#if path}
        <Chart
            time={cut(motion.time)}
            lines={[
                { label: 'left side down', color: '--series-x', values: cut(flight.bankDeg) },
                { label: 'nose up', color: '--series-y', values: cut(flight.noseDeg) },
            ]}
            unit="degrees"
            marker={t}
            height={180}
        />
    {/if}

    <p class="muted small">
        Bank and nose are measured against the direction of the throw and against level. The path is the
        acceleration added up from the last steady moment before release{#if path}{` (${(
                motion.time[path.releaseIndex] - path.startS
            ).toFixed(2)} s before it)`}{/if}, so small errors grow with time: expect a few metres over a long flight. One
        angle, a turn about Earth’s field during the reach-back, isn’t measured: it is chosen so the disc lands
        about 1 m below where it left the hand, as level as possible at release.
    </p>
    {#if flight.hold}
        <p class="muted small">
            Tilt and heading are set from the steady hold at {flight.hold.startS.toFixed(1)}–{flight.hold.endS.toFixed(1)} s{#if motion.flight},
                {(motion.flight.releaseS - flight.hold.endS).toFixed(2)} s before release{/if}, and carried from there
            through the reach-back. The shorter that gap, the better.
        </p>
    {:else if motion.flight && flight.magnetometer}
        <p class="muted small">
            The disc isn’t held steady for 1 s before this throw, so its tilt and heading at the throw are carried
            from earlier and are less certain. On firmware that keeps the LED solid after the double tap, wait for it
            to start flashing before you throw.
        </p>
    {/if}
    {#each flight.notes as note}<p class="muted small">{note}</p>{/each}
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
    .views {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
        gap: 1rem 2rem;
        align-items: start;
        margin-bottom: 0.75rem;
    }
    figure {
        margin: 0;
    }
    figure svg {
        display: block;
        width: 100%;
        height: 260px;
    }
    figure svg.wide {
        height: auto;
        max-height: 260px;
    }
    .attitude figure svg {
        height: auto;
        width: 180px;
    }
    figcaption {
        font-size: 0.85rem;
    }
    .axis {
        stroke: var(--line);
        stroke-width: 1;
        vector-effect: non-scaling-stroke;
    }
    .path {
        fill: none;
        stroke: var(--series-x);
        stroke-linejoin: round;
        stroke-linecap: round;
    }
    .start {
        fill: var(--muted);
    }
    .now {
        fill: var(--accent);
    }
    .edge {
        fill: var(--accent);
        opacity: 0.8;
    }
    .front {
        fill: var(--accent);
    }
    .unknown {
        fill: var(--muted);
        font-size: 10px;
        text-anchor: middle;
    }
    .now-tilt {
        flex-basis: 100%;
    }
    .small {
        font-size: 0.85rem;
        margin: 0.5rem 0 0;
    }
</style>
