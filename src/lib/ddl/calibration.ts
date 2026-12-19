/**
 * A board's sensor calibration, as written by tools/ddl_calibrate.py in the
 * DataDisc repository (version 1):
 *
 *   accelerometers   a = scale * (raw - bias), per axis, m/s²
 *   magnetometer     b = matrix @ (raw - offset), µT
 *   beta_to_alpha, magn_to_alpha
 *                    rotations from accel beta's and the magnetometer's axes
 *                    into accel alpha's
 *
 * ddl_decode.py --calibration applies the first two and leaves each sensor in
 * its own axes. DUI also applies the rotations: its motion analysis takes all
 * three sensors to share the board's axes (geometry.ts), and the rotations
 * make that true, mounting errors included.
 *
 * No browser APIs: this runs in Node tests and in a native app alike.
 */
import { type DdlLog, sensorName } from './decode';

type Vec = [number, number, number];
type Mat = [Vec, Vec, Vec];

export interface Calibration {
    /** File name it was loaded from, to show. */
    name: string;
    created: string | null;
    accel_alpha: { bias: Vec; scale: Vec };
    accel_beta: { bias: Vec; scale: Vec };
    magn: { offset: Vec; matrix: Mat; field_uT: number | null; inclination_deg: number | null } | null;
    beta_to_alpha: Mat | null;
    magn_to_alpha: Mat | null;
}

export class CalibrationError extends Error {}

const isVec = (v: unknown): v is Vec => Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x));
const isMat = (m: unknown): m is Mat => Array.isArray(m) && m.length === 3 && m.every(isVec);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Read a calibration JSON. Throws CalibrationError if it isn't one. */
export function parseCalibration(name: string, text: string): Calibration {
    let j: Record<string, any>;
    try {
        j = JSON.parse(text);
    } catch {
        throw new CalibrationError(`${name} isn’t JSON`);
    }
    if (!j || typeof j !== 'object' || j.version !== 1) {
        throw new CalibrationError(`${name} isn’t a calibration from ddl_calibrate.py (version 1)`);
    }
    const accel = (key: string) => {
        const a = j[key];
        if (!a || !isVec(a.bias) || !isVec(a.scale)) throw new CalibrationError(`${name} has no ${key} bias and scale`);
        return { bias: a.bias, scale: a.scale };
    };
    const m = j.magn;
    return {
        name,
        created: typeof j.created === 'string' ? j.created : null,
        accel_alpha: accel('accel_alpha'),
        accel_beta: accel('accel_beta'),
        magn:
            m && isVec(m.offset) && isMat(m.matrix)
                ? { offset: m.offset, matrix: m.matrix, field_uT: num(m.field_uT), inclination_deg: num(m.inclination_deg) }
                : null,
        beta_to_alpha: isMat(j.beta_to_alpha?.matrix) ? j.beta_to_alpha.matrix : null,
        magn_to_alpha: isMat(j.magn_to_alpha?.matrix) ? j.magn_to_alpha.matrix : null,
    };
}

const mulMV = (m: Mat, v: number[]): number[] => m.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);

/** A copy of the log with the calibration applied; the original is left raw. */
export function applyCalibration(log: DdlLog, cal: Calibration): DdlLog {
    const records = log.records.map(r => {
        if (r.values.length !== 3) return r;
        const s = sensorName(r.sensorId);
        let v = r.values;
        if (s === 'accel_alpha' || s === 'accel_beta') {
            const p = cal[s];
            v = v.map((x, k) => p.scale[k] * (x - p.bias[k]));
            if (s === 'accel_beta' && cal.beta_to_alpha) v = mulMV(cal.beta_to_alpha, v);
        } else if (s === 'magn' && cal.magn) {
            const p = cal.magn;
            v = mulMV(p.matrix, v.map((x, k) => x - p.offset[k]));
            if (cal.magn_to_alpha) v = mulMV(cal.magn_to_alpha, v);
        } else {
            return r;
        }
        return { ...r, values: v };
    });
    return { ...log, records };
}
