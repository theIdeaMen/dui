import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { analyze } from './analysis';
import { parse } from './decode';

describe('analyze', () => {
    const ddl = readFileSync(new URL('../../../public/sample-throw.ddl', import.meta.url));
    const summary = analyze(parse(new Uint8Array(ddl)));

    it('matches the summary from ddl_decode.py --summary', () => {
        expect(summary.records).toBe(1700);
        expect(summary.durationS).toBeCloseTo(0.999, 3);
        expect(summary.complete).toBe(true);
        expect(
            summary.sensors.map(s => [s.name, s.time.length, s.rateHz?.toFixed(1), s.peakMagnitude.toPrecision(3)]),
        ).toEqual([
            ['accel_alpha', 800, '800.0', '444'],
            ['accel_beta', 800, '800.0', '266'],
            ['magn', 100, '100.0', '0.465'],
        ]);
    });

    it('sorts each series by time', () => {
        for (const s of summary.sensors) {
            for (let i = 1; i < s.time.length; i++) expect(s.time[i]).toBeGreaterThanOrEqual(s.time[i - 1]);
        }
    });
});
