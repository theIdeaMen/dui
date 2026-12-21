import { describe, expect, it } from 'vitest';

import type { LogSummary, SensorSeries } from '../ddl/analysis';
import { findStillStart, lastHoldBefore, windows } from './still-start';

/** An accelerometer at 160 Hz (the firmware's calm rate) reading `at(t)`, with per-axis noise of `sd`. */
function series(name: string, durationS: number, at: (t: number) => number[], sd = 0.2, seed = 1): SensorSeries {
    let x = seed;
    // Uniform noise scaled to the wanted standard deviation.
    const noise = () => {
        x = (x * 16807) % 2147483647;
        return (x / 2147483647 - 0.5) * sd * Math.sqrt(12);
    };
    const s: SensorSeries = {
        sensorId: 0, name, label: name, unit: 'm/s²',
        time: [], x: [], y: [], z: [], magnitude: [], rateHz: 160, peakMagnitude: 0, peakTimeS: 0,
    };
    for (let i = 0; i < durationS * 160; i++) {
        const t = i / 160;
        const v = at(t);
        s.time.push(t);
        s.x.push(v[0] + noise());
        s.y.push(v[1] + noise());
        s.z.push(v[2] + noise());
    }
    return s;
}

const summaryOf = (...sensors: SensorSeries[]): LogSummary => ({
    records: 0, durationS: 0, complete: true, sensors, warnings: [],
});

const flat = () => [0, 0, -9.8];

describe('the firmware still rules', () => {
    it('finds a still start after 1 s lying still, and the rest at the end', () => {
        const st = findStillStart(summaryOf(series('accel_alpha', 12, flat), series('accel_beta', 12, flat, 0.2, 7)))!;
        expect(st.reachedS).toBeCloseTo(1.0, 1);
        expect(st.endRest!.endS - st.endRest!.startS).toBeGreaterThan(11);
    });

    it('counts a trembling hand as steady but not still', () => {
        const hand = (seed: number) => series(seed === 1 ? 'accel_alpha' : 'accel_beta', 3, flat, 0.8, seed);
        const st = findStillStart(summaryOf(hand(1), hand(2)))!;
        expect(st.reachedS).not.toBeNull();
        expect(st.still).toEqual([]);
        expect(windows(hand(1)).every(w => w.steady && !w.still)).toBe(true);
    });

    it('needs the angle to hold: a slow turn of 4° a window is not steady', () => {
        // 0.7 m/s² between window means, over the 0.4 limit.
        const turning = (t: number) => {
            const a = (t / 0.5) * 4 * (Math.PI / 180);
            return [9.8 * Math.sin(a), 0, -9.8 * Math.cos(a)];
        };
        const st = findStillStart(summaryOf(series('accel_alpha', 4, turning), series('accel_beta', 4, turning, 0.2, 3)))!;
        expect(st.reachedS).toBeNull();
    });

    it('needs both accelerometers', () => {
        const shaking = (t: number) => [5 * Math.sin(40 * t), 0, -9.8];
        const st = findStillStart(summaryOf(series('accel_alpha', 4, flat), series('accel_beta', 4, shaking)))!;
        expect(st.reachedS).toBeNull();
    });

    it('takes the last hold before the throw, not the first', () => {
        // Held 0-2 s, moved about 2-3 s, held again 3-5 s, thrown at 5 s.
        const walk = (t: number) => (t >= 2 && t < 3 ? [6 * Math.sin(20 * t), 3 * Math.cos(15 * t), -9.8] : flat());
        const st = findStillStart(summaryOf(series('accel_alpha', 5, walk), series('accel_beta', 5, walk, 0.2, 5)))!;
        expect(st.reachedS).toBeCloseTo(1.0, 1);
        const hold = lastHoldBefore(st, 5)!;
        expect(hold.startS).toBeGreaterThanOrEqual(3);
        expect(hold.endS).toBeGreaterThan(4.4);
    });
});
