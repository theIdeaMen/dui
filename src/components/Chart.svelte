<script lang="ts" module>
    export interface Line {
        label: string;
        /** CSS custom property for the colour, e.g. --series-x. */
        color: string;
        values: number[];
        show?: boolean;
    }
</script>

<script lang="ts">
    import uPlot from 'uplot';
    import 'uplot/dist/uPlot.min.css';

    let {
        time,
        lines,
        unit,
        marker = null,
        height = 240,
    }: {
        time: number[];
        lines: Line[];
        unit: string;
        /** A time to mark with a vertical line, such as the playback position. */
        marker?: number | null;
        height?: number;
    } = $props();

    let container: HTMLDivElement;
    let plot: uPlot | null = null;

    const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

    $effect(() => {
        const axis = { stroke: css('--muted'), grid: { stroke: css('--line'), width: 1 }, ticks: { show: false } };
        const accent = css('--accent');

        const p = new uPlot(
            {
                width: container.clientWidth,
                height,
                scales: { x: { time: false } },
                cursor: { drag: { x: true, y: false } },
                axes: [
                    { ...axis, label: 'seconds' },
                    { ...axis, label: unit, size: 60 },
                ],
                series: [
                    { label: 't', value: (_: uPlot, v: number | null) => (v === null ? '–' : `${v.toFixed(3)} s`) },
                    ...lines.map(l => ({
                        label: l.label,
                        stroke: css(l.color),
                        width: 1.5,
                        show: l.show ?? true,
                        value: (_: uPlot, v: number | null) => (v === null ? '–' : v.toPrecision(4)),
                    })),
                ],
                hooks: {
                    draw: [
                        u => {
                            if (markerAt === null) return;
                            const x = u.valToPos(markerAt, 'x', true);
                            const ctx = u.ctx;
                            ctx.save();
                            ctx.strokeStyle = accent;
                            ctx.lineWidth = 2 * devicePixelRatio;
                            ctx.beginPath();
                            ctx.moveTo(x, u.bbox.top);
                            ctx.lineTo(x, u.bbox.top + u.bbox.height);
                            ctx.stroke();
                            ctx.restore();
                        },
                    ],
                },
            },
            // NaN (a gap, or not known) is a break in the line.
            [time, ...lines.map(l => l.values.map(v => (Number.isFinite(v) ? v : null)))] as uPlot.AlignedData,
            container,
        );
        plot = p;

        const resize = new ResizeObserver(() => p.setSize({ width: container.clientWidth, height }));
        resize.observe(container);

        return () => {
            resize.disconnect();
            p.destroy();
            plot = null;
        };
    });

    // Redraw for a new marker without rebuilding the chart.
    let markerAt: number | null = null;
    $effect(() => {
        markerAt = marker;
        plot?.redraw(false);
    });
</script>

<div class="chart" bind:this={container}></div>

<style>
    .chart {
        width: 100%;
        min-width: 0;
        color: var(--text);
    }
    .chart :global(.u-legend) {
        font-size: 0.85rem;
    }
</style>
