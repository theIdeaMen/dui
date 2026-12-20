import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { CalibrationFitError, calibrate } from './calibrate';
import { parseCalibration } from './calibration';
import { parse } from './decode';

/**
 * synthetic-calibration.ddl is the synthetic log from the DataDisc repository's
 * tools/test_ddl_calibrate.py (8 poses, then 25 s of turning), and
 * synthetic-calibration.json what ddl_calibrate.py made of it.
 */
const fixture = (name: string) => new URL(`./__fixtures__/${name}`, import.meta.url);
const log = parse(new Uint8Array(readFileSync(fixture('synthetic-calibration.ddl'))));
const expected = JSON.parse(readFileSync(fixture('synthetic-calibration.json'), 'utf8'));

describe('calibrate', () => {
    const got = calibrate([log], ['synthetic-calibration.ddl'], new Date('2026-12-20T00:00:00Z'));
    const j = got.json as any;

    it('finds the same poses as ddl_calibrate.py', () => {
        expect(got.poses.length).toBe(8);
        expect(got.orientations).toBe(8);
        expect(got.warnings).toEqual([]);
    });

    it('fits the same numbers as ddl_calibrate.py', () => {
        const close = (a: unknown, b: unknown, tol: number): void => {
            if (Array.isArray(b)) (b as unknown[]).forEach((x, i) => close((a as unknown[])[i], x, tol));
            else if (typeof b === 'number') expect(Math.abs((a as number) - b)).toBeLessThanOrEqual(tol);
            else expect(a).toEqual(b);
        };
        for (const key of ['accel_alpha', 'accel_beta']) {
            expect(j[key].model).toBe(expected[key].model);
            close(j[key].bias, expected[key].bias, 1e-5);
            close(j[key].scale, expected[key].scale, 1e-5);
            close(j[key].rms_error_after, expected[key].rms_error_after, 1e-4);
        }
        expect(j.magn.model).toBe(expected.magn.model);
        close(j.magn.offset, expected.magn.offset, 1e-3);
        close(j.magn.matrix, expected.magn.matrix, 1e-5);
        close(j.magn.field_uT, expected.magn.field_uT, 1e-3);
        close(j.magn.spread_after, expected.magn.spread_after, 1e-4);
        close(j.magn.inclination_deg, expected.magn.inclination_deg, 0.01);
        for (const key of ['beta_to_alpha', 'magn_to_alpha']) {
            expect(j[key].axes).toBe(expected[key].axes);
            close(j[key].matrix, expected[key].matrix, 1e-4);
            close(j[key].off_axis_deg, expected[key].off_axis_deg, 0.01);
        }
    });

    it('writes a file DUI and ddl_decode.py read back', () => {
        const cal = parseCalibration('cal.json', JSON.stringify(got.json));
        expect(cal.magn_to_alpha).not.toBeNull();
        expect(cal.created).toBe('2026-12-20T00:00:00+00:00');
    });

    it('says what is missing when there are too few poses', () => {
        const early = { ...log, records: log.records.filter(r => r.timeS < 8) };
        expect(() => calibrate([early], ['short.ddl'])).toThrow(CalibrationFitError);
        try {
            calibrate([early], ['short.ddl']);
        } catch (e) {
            expect((e as CalibrationFitError).report.join('\n')).toMatch(/Distinct orientations: 2/);
        }
    });
});
