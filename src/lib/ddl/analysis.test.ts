import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { analyze } from './analysis';
import { parse } from './decode';

describe('analyze', () => {
    const ddl = readFileSync(new URL('../../../public/sample-throw.ddl', import.meta.url));
    const summary = analyze(parse(new Uint8Array(ddl)));

    it('matches the summary from ddl_decode.py --summary', () => {
        expect(summary.records).toBe(1720);
        expect(summary.durationS).toBeCloseTo(0.999, 3);
        expect(summary.complete).toBe(true);
        expect(
            summary.sensors.map(s => [s.name, s.time.length, s.rateHz?.toFixed(1), s.peakMagnitude.toPrecision(3)]),
        ).toEqual([
            ['accel_alpha', 800, '800.0', '444'],
            ['accel_beta', 800, '800.0', '266'],
            ['magn', 100, '100.0', '46.5'],
            ['range', 20, '20.0', '1.73e+3'],
        ]);
    });

    it('summarizes how often the rangefinder heard the ground, and how far', () => {
        const range = summary.sensors.find(s => s.name === 'range');
        expect(range?.targets?.share).toBeCloseTo(0.9);
        expect(range?.targets?.minMm).toBe(945);
        expect(range?.targets?.maxMm?.toFixed(0)).toBe('1733');
    });

    it('sorts each series by time', () => {
        for (const s of summary.sensors) {
            for (let i = 1; i < s.time.length; i++) expect(s.time[i]).toBeGreaterThanOrEqual(s.time[i - 1]);
        }
    });
});
