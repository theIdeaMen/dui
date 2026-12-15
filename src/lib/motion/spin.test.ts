import { describe, expect, it } from 'vitest';

import { analyze } from '../ddl/analysis';
import { THROW, spinAt, synthThrow } from '../testing/synth-throw';
import { GRID_HZ, analyzeMotion, fitCircle } from './spin';

function motionOf(opts: Parameters<typeof synthThrow>[0]) {
    const m = analyzeMotion(analyze(synthThrow(opts)));
    if (!m) throw new Error('no motion');
    return m;
}

const at = (m: { time: number[] }, t: number) => Math.round((t - m.time[0]) * GRID_HZ);

describe('analyzeMotion on a synthetic throw', () => {
    it('measures spin, release and landing', () => {
        const m = motionOf({ spinRps: 15 });
        expect(m.alphaIs).toBe('U12');
        expect(m.direction).toBe(1);
        expect(m.directionFrom).toBe('magnetometer');
        expect(m.floorRps).toBeLessThan(1.5);

        const f = m.flight!;
        expect(f.releaseS).toBeCloseTo(THROW.release, 1);
        expect(Math.abs(f.landingS - THROW.landing)).toBeLessThan(0.05);
        expect(f.releaseRps).toBeGreaterThan(15 * 0.97);
        expect(f.releaseRps).toBeLessThan(15 * 1.03);
        expect(m.magnetometerRps!).toBeCloseTo(f.releaseRps, -0.5);

        for (const t of [1.5, 2.5, 3.5]) {
            const truth = spinAt(t, 15);
            expect(Math.abs(m.rps[at(m, t)] - truth) / truth).toBeLessThan(0.02);
        }
        // Turns in flight match the true spin angle within a few percent.
        const turns = m.turns[at(m, 4.0)] - m.turns[at(m, 1.3)];
        let truth = 0;
        for (let t = 1.3; t < 4.0; t += 1e-4) truth += spinAt(t, 15) * 1e-4;
        expect(Math.abs(turns - truth) / truth).toBeLessThan(0.02);
    });

    it('finds clockwise spin and alpha at U10', () => {
        const m = motionOf({ spinRps: -12, alphaAt: 'U10', seed: 7 });
        expect(m.alphaIs).toBe('U10');
        expect(m.direction).toBe(-1);
        expect(m.rps[at(m, 2)]).toBeLessThan(0);
    });

    it('gets the direction from the throw when there is no magnetometer', () => {
        for (const spinRps of [10, -10]) {
            const m = motionOf({ spinRps, magnetometer: false, seed: 3 });
            expect(m.directionFrom).toBe('accelerometers');
            expect(m.direction).toBe(Math.sign(spinRps));
        }
    });

    it('shows no flight and no more than noise for a throw without spin', () => {
        const m = motionOf({ spinRps: 0 });
        expect(m.flight).toBeNull();
        expect(m.alphaIs).toBeNull();
        expect(m.rps.every(v => Number.isNaN(v) || Math.abs(v) < 1)).toBe(true);
        expect(Math.abs(m.turns[m.turns.length - 1])).toBeLessThan(0.5);
    });
});

describe('fitCircle', () => {
    it('finds the centre of points on an arc', () => {
        const xs: number[] = [];
        const ys: number[] = [];
        for (let a = 0; a < 2; a += 0.1) {
            xs.push(3 + 5 * Math.cos(a));
            ys.push(-2 + 5 * Math.sin(a));
        }
        const c = fitCircle(xs, ys)!;
        expect(c[0]).toBeCloseTo(3, 6);
        expect(c[1]).toBeCloseTo(-2, 6);
    });
});
