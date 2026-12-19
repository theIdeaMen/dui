import { describe, expect, it } from 'vitest';

import { analyze } from '../ddl/analysis';
import type { DdlLog, DdlRecord } from '../ddl/decode';
import { THROW, type SynthOptions, synthThrow, worldForce } from '../testing/synth-throw';
import { estimateFlight, precession } from './flight';
import { G } from './geometry';
import { GRID_HZ, analyzeMotion } from './spin';

/** The synthetic disc is built board up, and drops further than a real one: tell the estimate both. */
function run(opts: SynthOptions) {
    const summary = analyze(synthThrow(opts));
    const motion = analyzeMotion(summary)!;
    return { motion, est: estimateFlight(summary, motion, { releaseHeightM: -truth(opts).drop, zUp: 1 }) };
}

/** The log with `extraS` more seconds of the opening rest (repeating its first 0.5 s), times shifted to match. */
function withRest(log: DdlLog, extraS: number): DdlLog {
    const first = log.records.filter(r => r.timeS < 0.5);
    const pad: DdlRecord[] = [];
    for (let k = 0; k < extraS / 0.5; k++)
        for (const r of first) pad.push({ ...r, timeS: r.timeS + 0.5 * k, timestampUs: 0 });
    return { ...log, records: [...pad, ...log.records.map(r => ({ ...r, timeS: r.timeS + extraS }))] };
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

    it('has no still start before a throw that follows only 1 s of rest', () => {
        // The firmware's 0.5 s windows don't fit twice into the rest before the pull.
        const { est } = run({ handling: true });
        expect(est.hold).toBeNull();
        expect(est.stillStartS === null || est.stillStartS > THROW.landing).toBe(true);
    });

    it('sets the orientation from the still start just before the throw', () => {
        const opts = { ...tilted, releaseTilt: { bankDeg: 15, noseDeg: -5 } };
        // The same throw after 3 s lying still: a still start, then the throw.
        const log = withRest(synthThrow(opts), 2);
        const summary = analyze(log);
        const motion = analyzeMotion(summary)!;
        const est = estimateFlight(summary, motion, { releaseHeightM: -truth(opts).drop, zUp: 1 });
        expect(est.stillStartS).toBeCloseTo(1.0, 0);
        expect(est.hold!.endS).toBeGreaterThan(2.5);
        expect(est.hold!.endS).toBeLessThan(2 + THROW.release);
        expect(est.release!.bankDeg).toBeCloseTo(15, -1);
        const t = truth(opts);
        expect(Math.abs(est.path!.releaseSpeed - t.speed) / t.speed).toBeLessThan(0.03);
    });

    for (const dipDeg of [80, 65]) {
        it(`measures tilt at release and as it changes in flight (dip ${dipDeg}°)`, () => {
            const opts = { ...tilted, dipDeg };
            const { motion, est } = run(opts);
            const r = est.release!;
            expect(Math.abs(r.bankDeg - 15)).toBeLessThan(8);
            expect(Math.abs(r.noseDeg + 5)).toBeLessThan(5);
            // Counterclockwise from above with the left side down: anhyzer.
            expect(r.kind).toBe('anhyzer');

            // Turning over in flight: right side down by the landing.
            const i = Math.round((4.0 - motion.time[0]) * GRID_HZ);
            expect(est.bankDeg[i]).toBeLessThan(-5);

            const t = truth(opts);
            const path = est.path!;
            expect(Math.abs(path.distance - t.distance) / t.distance).toBeLessThan(0.05);
            expect(Math.abs(path.lateral - t.lateral)).toBeLessThan(5);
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

    it('gives no tilt in flight and no path without a calibrated magnetometer', () => {
        for (const opts of [{}, { magnetometer: false }]) {
            const { est } = run(opts);
            expect(est.tiltFrom).toBe('rest');
            expect(est.release).toBeNull();
            expect(est.path).toBeNull();
            expect(est.notes.length).toBe(2);
            const i = Math.round((2.5 - THROW.restEnd) * GRID_HZ);
            expect(est.tiltDeg[i]).toBeNaN();
        }
    });

    it('uses a magnetometer corrected by the calibration file without turning the disc over', () => {
        // No handling, so the log can't fit the offset; the file has taken it off already.
        const log = synthThrow({});
        for (const r of log.records) if (r.sensorId === 0x3c) r.values = r.values.map((v, k) => v - [18, 0.2, 42.9][k]);
        const summary = analyze(log);
        const motion = analyzeMotion(summary)!;
        const est = estimateFlight(summary, motion, { releaseHeightM: -truth({}).drop, zUp: 1, magnCalibrated: true });
        expect(est.tiltFrom).toBe('magnetometer');
        expect(est.magnetometer!.offset).toEqual([0, 0, 0]);
        expect(est.magnetometer!.strength).toBeCloseTo(65, -1);
        expect(est.release!.kind).toBe('flat');
        const t = truth({});
        expect(Math.abs(est.path!.releaseSpeed - t.speed) / t.speed).toBeLessThan(0.03);
    });

    it('gives neither for a log without a throw', () => {
        const { est } = run({ spinRps: 0 });
        expect(est.path).toBeNull();
        expect(est.release).toBeNull();
    });
});
