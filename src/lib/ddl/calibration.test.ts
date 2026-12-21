import { describe, expect, it } from 'vitest';

import { CalibrationError, applyCalibration, parseCalibration } from './calibration';
import type { DdlLog } from './decode';

const cal = {
    version: 1,
    created: '2026-12-19T10:00:00+00:00',
    units: { accel: 'm/s^2', magn: 'uT' },
    accel_alpha: { model: 'bias+scale', bias: [0.1, -0.2, 0.75], scale: [1.01, 0.99, 1.02] },
    accel_beta: { model: 'bias+scale', bias: [0, 0, 0.5], scale: [1, 1, 1.03] },
    magn: { model: 'ellipsoid', offset: [10, -5, 20], matrix: [[2, 0, 0], [0, 1, 0], [0, 0, 1]], field_uT: 51 },
    // Beta's x and y run the other way round to alpha's.
    beta_to_alpha: { matrix: [[0, 1, 0], [1, 0, 0], [0, 0, 1]] },
};

const log = (): DdlLog => ({
    records: [
        { sensorId: 0x1a, timestampUs: 0, timeS: 0, values: [1, 2, 3] },
        { sensorId: 0x2b, timestampUs: 0, timeS: 0, values: [1, 2, 3] },
        { sensorId: 0x3c, timestampUs: 0, timeS: 0, values: [11, -5, 20] },
        { sensorId: 0x4d, timestampUs: 0, timeS: 0, values: [500, 4000, 3650] },
    ],
    complete: true, trailingBytes: 0, warnings: [], clockHz: 1e6,
});

describe('calibration from ddl_calibrate.py', () => {
    const c = parseCalibration('cal.json', JSON.stringify(cal));

    it('applies the models like ddl_decode.py, plus the rotation into alpha’s axes', () => {
        const raw = log();
        const out = applyCalibration(raw, c).records.map(r => r.values);
        [1.01 * 0.9, 0.99 * 2.2, 1.02 * 2.25].forEach((v, k) => expect(out[0][k]).toBeCloseTo(v, 6));
        // Beta: scale and bias, then x and y swapped.
        [2, 1, 1.03 * 2.5].forEach((v, k) => expect(out[1][k]).toBeCloseTo(v, 6));
        expect(out[2]).toEqual([2, 0, 0]);
        // The rangefinder is left alone, and so is the raw log.
        expect(out[3]).toEqual([500, 4000, 3650]);
        expect(raw.records[0].values).toEqual([1, 2, 3]);
    });

    it('refuses other JSON', () => {
        expect(() => parseCalibration('x.json', '{"version": 2}')).toThrow(CalibrationError);
        expect(() => parseCalibration('x.json', 'not json')).toThrow(CalibrationError);
        expect(() => parseCalibration('x.json', '{"version": 1}')).toThrow(/accel_alpha/);
    });

    it('works without a magnetometer part', () => {
        const { magn: _, ...rest } = cal;
        const c2 = parseCalibration('cal.json', JSON.stringify(rest));
        expect(applyCalibration(log(), c2).records[2].values).toEqual([11, -5, 20]);
    });
});
