import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { analyze } from '../ddl/analysis';
import { applyCalibration, parseCalibration } from '../ddl/calibration';
import { parse } from '../ddl/decode';
import { checkCalibration } from './calibration-check';

const cal = parseCalibration(
    'datadisc-cal.json',
    readFileSync(new URL('../ddl/__fixtures__/datadisc-cal-2026-12-19.json', import.meta.url), 'utf8'),
);
const throw15 = parse(
    new Uint8Array(readFileSync(new URL('./__fixtures__/rhbh-throw-2026-12-15.ddl', import.meta.url))),
);

describe('checkCalibration', () => {
    it('reads the test board’s calibration file of 2026-12-19', () => {
        expect(cal.accel_alpha.scale[2]).toBeCloseTo(0.97102, 5);
        expect(cal.magn!.field_uT).toBeCloseTo(46.2, 1);
        expect(cal.beta_to_alpha).not.toBeNull();
        expect(cal.magn_to_alpha).not.toBeNull();
    });

    it('finds that it doesn’t fit the throw of 2026-12-15', () => {
        // The file moves the field's offset by about 20 µT from what that log shows, and
        // alpha reads 9.18 m/s² lying still (beta 10.05): the board was different then.
        const fit = checkCalibration(analyze(applyCalibration(throw15, cal)));
        expect(fit.magnSpread!).toBeGreaterThan(0.15);
        expect(fit.problems.some(p => /α reads 9\.18/.test(p))).toBe(true);
        expect(fit.problems.some(p => /offset has moved/.test(p))).toBe(true);
    });

    it('finds nothing wrong with the raw log’s magnetometer apart from its offset', () => {
        const fit = checkCalibration(analyze(throw15));
        expect(fit.magnSpread!).toBeGreaterThan(0.05); // offset not taken off
    });
});
