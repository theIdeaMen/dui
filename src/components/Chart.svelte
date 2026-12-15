<script lang="ts">
    import uPlot from 'uplot';
    import 'uplot/dist/uPlot.min.css';

    import type { SensorSeries } from '../lib/ddl/analysis';

    let { series }: { series: SensorSeries } = $props();

    let container: HTMLDivElement;

    const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

    $effect(() => {
        const s = series;
        const axis = { stroke: css('--muted'), grid: { stroke: css('--line'), width: 1 }, ticks: { show: false } };
        const line = (label: string, color: string, show = true) => ({
            label,
            stroke: css(color),
            width: 1.5,
            show,
            value: (_: uPlot, v: number | null) => (v === null ? '–' : v.toPrecision(4)),
        });

        const plot = new uPlot(
            {
                width: container.clientWidth,
                height: 240,
                scales: { x: { time: false } },
                cursor: { drag: { x: true, y: false } },
                axes: [
                    { ...axis, label: 'seconds' },
                    { ...axis, label: s.unit, size: 60 },
                ],
                series: [
                    { label: 't', value: (_: uPlot, v: number | null) => (v === null ? '–' : `${v.toFixed(3)} s`) },
                    line('x', '--series-x'),
                    line('y', '--series-y'),
                    line('z', '--series-z'),
                    line('|v|', '--series-m', false),
                ],
            },
            [s.time, s.x, s.y, s.z, s.magnitude],
            container,
        );

        const resize = new ResizeObserver(() => plot.setSize({ width: container.clientWidth, height: 240 }));
        resize.observe(container);

        return () => {
            resize.disconnect();
            plot.destroy();
        };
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
