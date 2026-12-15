import { describe, expect, it } from 'vitest';

import { analyze } from '../ddl/analysis';
import { THROW, type SynthOptions, synthThrow, worldForce } from '../testing/synth-throw';
import { estimateFlight, precession } from './flight';
import { G } from './geometry';
import { GRID_HZ, analyzeMotion } from './spin';

/** The synthetic disc drops further than a real one: tell the estimate how far. */
function run(opts: SynthOptions) {
    const summary = analyze(synthThrow(opts));
    const motion = analyzeMotion(summary)!;
    return { motion, est: estimateFlight(summary, motion, { releaseHeightM: -truth(opts).drop }) };
}

/** The true path, in the synthetic throw's world axes: release velocity and landing point from release. */
function truth(opts: SynthOptions) {
    const v = [0, 0, 0];
    const p = [0, 0, 0];
    let p0: number[] | null = null;
    let v0: number[] = [];
    const dt = 1e-4;
    for (let t = THROW.restEnd; t < THROW.landing; t += dt) {
        const f = worldForce(t, opts);
        const a = [f[0], f[1], f[2] - G];
        for (let k = 0; k < 3; k++) {
            v[k] += a[k] * dt;
            p[k] += v[k] * dt;
        }
        if (!p0 && t >= THROW.release) {
            p0 = [...p];
            v0 = [...v];
        }
    }
    const d = p.map((x, k) => x - p0![k]);
    // The throw is along +x, so left is +y.
    return { speed: Math.hypot(...v0), distance: Math.hypot(d[0], d[1]), lateral: d[1], drop: d[2] };
}

const tilted: SynthOptions = {
    handling: true,
    releaseTilt: { bankDeg: 15, noseDeg: -5 },
    landingTilt: { bankDeg: -10, noseDeg: 5 },
};

describe('estimateFlight on synthetic throws', () => {
    it('calibrates the magnetometer and follows a flat throw', () => {
        const opts = { handling: true };
        const { est } = run(opts);
        expect(est.notes).toEqual([]);
        expect(est.tiltFrom).toBe('magnetometer');
        const cal = est.magnetometer!;
        [18, 0.2, 42.9].forEach((v, k) => expect(Math.abs(cal.offset[k] - v)).toBeLessThan(0.5));
        expect(cal.strength).toBeCloseTo(65, 0);
        expect(cal.dipDeg!).toBeCloseTo(80, 0);

        expect(est.release!.kind).toBe('flat');
        const path = est.path!;
        const t = truth(opts);
        expect(Math.abs(path.releaseSpeed - t.speed) / t.speed).toBeLessThan(0.02);
        expect(Math.abs(path.distance - t.distance) / t.distance).toBeLessThan(0.05);
        expect(Math.abs(path.lateral)).toBeLessThan(1);
        expect(Math.abs(path.launchDeg)).toBeLessThan(2);
        expect(Math.abs(path.headingDeg! - 0) % 360).toBeLessThan(5);
    });

    for (const dipDeg of [80, 65]) {
        it(`measures tilt at release and as it changes in flight (dip ${dipDeg}°)`, () => {
            const opts = { ...tilted, dipDeg };
            const { motion, est } = run(opts);
            const r = est.release!;
            expect(Math.abs(r.bankDeg - 15)).toBeLessThan(8);
            expect(Math.abs(r.noseDeg + 5)).toBeLessThan(3);
            // Counterclockwise from above with the left side down: anhyzer.
            expect(r.kind).toBe('anhyzer');

            // Turning over in flight: right side down by the landing.
            const i = Math.round((4.0 - motion.time[0]) * GRID_HZ);
            expect(est.bankDeg[i]).toBeLessThan(-5);

            const t = truth(opts);
            const path = est.path!;
            expect(Math.abs(path.distance - t.distance) / t.distance).toBeLessThan(0.05);
            expect(Math.abs(path.lateral - t.lateral)).toBeLessThan(3);
        });
    }

    it('tells hyzer from anhyzer for clockwise spin', () => {
        const opts: SynthOptions = { handling: true, spinRps: -12, releaseTilt: { bankDeg: -20, noseDeg: 8 }, seed: 5 };
        const { est } = run(opts);
        expect(Math.abs(est.release!.bankDeg + 20)).toBeLessThan(6);
        expect(est.release!.kind).toBe('anhyzer');
        expect(Math.abs(est.path!.lateral - truth(opts).lateral)).toBeLessThan(2);

        const hyzer = run({ ...opts, releaseTilt: { bankDeg: 20, noseDeg: 0 } }).est.release!;
        expect(hyzer.kind).toBe('hyzer');
    });

    it('measures how fast the axis turns in flight', () => {
        const { motion } = run(tilted);
        const w = precession(motion);
        // 25° of bank over 3 s.
        const expected = ((25 * Math.PI) / 180) / 3;
        const mags: number[] = [];
        for (let t = 1.6; t < 3.8; t += 0.01) {
            const i = Math.round((t - motion.time[0]) * GRID_HZ);
            mags.push(Math.hypot(w.x[i], w.y[i]));
        }
        const mean = mags.reduce((s, x) => s + x, 0) / mags.length;
        expect(Math.abs(mean - expected) / expected).toBeLessThan(0.2);
    });

    it('still gives a path, but no tilt in flight, without a calibrated magnetometer', () => {
        for (const opts of [{}, { magnetometer: false }]) {
            const { est } = run(opts);
            expect(est.tiltFrom).toBe('rest');
            expect(est.release).toBeNull();
            expect(est.notes.length).toBeGreaterThan(0);
            const i = Math.round((2.5 - THROW.restEnd) * GRID_HZ);
            expect(est.tiltDeg[i]).toBeNaN();
            const t = truth(opts);
            expect(Math.abs(est.path!.distance - t.distance) / t.distance).toBeLessThan(0.05);
            expect(est.path!.headingDeg).toBeNull();
        }
    });

    it('gives neither for a log without a throw', () => {
        const { est } = run({ spinRps: 0 });
        expect(est.path).toBeNull();
        expect(est.release).toBeNull();
    });
});
