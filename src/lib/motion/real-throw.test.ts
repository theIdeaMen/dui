/**
 * Real logs from a DataDisc v2, 2026-12-15, board components facing the bottom
 * of the disc:
 *   rhbh-throw: a right-hand backhand throw (clockwise seen from above). The
 *     disc lies face up, is turned over, held, thrown, and settles after landing.
 *   handled: the disc knocked and turned a little by hand, never thrown.
 * Both count time in 32768 Hz ticks.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { analyze } from '../ddl/analysis';
import { TICK_HZ, parse } from '../ddl/decode';
import { estimateFlight } from './flight';
import { Z_UP } from './geometry';
import { analyzeMotion } from './spin';

const load = (name: string) => parse(new Uint8Array(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url))));

describe('a real right-hand backhand throw', () => {
    const log = load('rhbh-throw-2026-12-15.ddl');
    const summary = analyze(log);
    const m = analyzeMotion(summary)!;

    it('is read with a 32768 Hz clock', () => {
        expect(log.clockHz).toBe(TICK_HZ);
        expect(log.warnings).toEqual([expect.stringMatching(/32768 Hz clock/)]);
        expect(summary.durationS).toBeCloseTo(15.1, 1);
        const rate = (name: string) => summary.sensors.find(s => s.name === name)!.rateHz!;
        expect(rate('magn')).toBeGreaterThan(450);
        expect(rate('magn')).toBeLessThan(560);
    });

    it('has alpha at U12', () => {
        expect(m.alphaIs).toBe('U12');
    });

    it('spins clockwise seen from above', () => {
        expect(m.directionFrom).toBe('magnetometer');
        expect(m.direction).toBe(1); // counterclockwise about +z, which points down
        expect(m.direction * Z_UP).toBe(-1);
        expect(m.notes).toEqual([]);
    });

    it('measures the same spin with the accelerometers and the magnetometer', () => {
        const f = m.flight!;
        expect(f.releaseS).toBeCloseTo(2.84, 1);
        expect(f.landingS).toBeCloseTo(4.16, 1);
        expect(m.magnetometerRps!).toBeGreaterThan(7.2);
        expect(m.magnetometerRps!).toBeLessThan(7.7);
        // Release is the peak, the magnetometer an average over the flight.
        expect(f.releaseRps / m.magnetometerRps!).toBeGreaterThan(1);
        expect(f.releaseRps / m.magnetometerRps!).toBeLessThan(1.08);
        expect(m.floorRps).toBeLessThan(0.6);
    });

    it('gets the direction from the spin-up without the magnetometer', () => {
        const noMagn = { ...summary, sensors: summary.sensors.filter(s => s.name !== 'magn') };
        const m2 = analyzeMotion(noMagn)!;
        expect(m2.directionFrom).toBe('accelerometers');
        expect(m2.direction).toBe(1);
    });
});

describe('a real log of the disc handled but not thrown', () => {
    const m = analyzeMotion(analyze(load('handled-2026-12-15.ddl')))!;

    it('shows no flight and only slow turning', () => {
        expect(m.flight).toBeNull();
        // It is knocked as logging starts, and turned in the hand at 1.2 s.
        expect(m.rps.every(v => Number.isNaN(v) || Math.abs(v) < 2)).toBe(true);
    });
});

describe('tilt and flight path of the real right-hand backhand throw', () => {
    // No ground truth for this throw: these bounds only say the estimate is a
    // believable backhand, released near level, fading left at the end.
    const summary = analyze(load('rhbh-throw-2026-12-15.ddl'));
    const m = analyzeMotion(summary)!;
    const est = estimateFlight(summary, m);

    it('calibrates the magnetometer from the turn-over before the throw', () => {
        expect(est.notes).toEqual([]);
        expect(est.magnetometer!.dipDeg!).toBeGreaterThan(55);
        expect(est.magnetometer!.dipDeg!).toBeLessThan(70);
    });

    it('has no still start before the throw (logged before the firmware asked for one)', () => {
        expect(est.hold).toBeNull();
        expect(est.stillStartS!).toBeGreaterThan(m.flight!.landingS);
    });

    it('releases near level and fades left (hyzer) by the landing', () => {
        const r = est.release!;
        expect(Math.abs(r.bankDeg)).toBeLessThan(10);
        expect(Math.abs(r.noseDeg)).toBeLessThan(15);
        const path = est.path!;
        expect(est.bankDeg[path.landingIndex]).toBeGreaterThan(10); // left side down
    });

    it('gives a believable path', () => {
        const path = est.path!;
        expect(path.releaseSpeed).toBeGreaterThan(10);
        expect(path.releaseSpeed).toBeLessThan(18);
        expect(path.distance).toBeGreaterThan(10);
        expect(path.distance).toBeLessThan(25);
        expect(Math.abs(path.launchDeg)).toBeLessThan(15);
    });
});
