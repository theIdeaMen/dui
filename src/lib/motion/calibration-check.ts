/**
 * Does a board's calibration file fit this log? Each file belongs to one
 * board, as it was when calibrated: a new battery or added metal moves the
 * magnetometer's offset, and logs from another board won't fit at all. Two
 * checks on the calibrated log:
 *
 *   - Lying still, each accelerometer should read 1 g. ddl_calibrate.py fits
 *     them to within about 0.05-0.08 m/s²; 0.3 m/s² off (about 2°) is a misfit.
 *   - The field's strength should hardly change as the disc turns: the file's
 *     own fit leaves about 6% spread. Over 12% is a misfit. (Its size can be a
 *     few µT off the file's field_uT, which is from where it was recorded.)
 *
 * No browser APIs: this runs in Node tests and in a native app alike.
 */
import type { LogSummary } from '../ddl/analysis';
import { G } from './geometry';
import { findStillStart } from './still-start';

const ACCEL_MAX_ERROR = 0.3;
const MAGN_MAX_SPREAD = 0.12;

export interface CalibrationFit {
    /** Median |a| lying still, per accelerometer, m/s²; null if never still. */
    accel: { name: string; lengthStill: number | null }[];
    /** Standard deviation of |B| over its mean; null without a magnetometer. */
    magnSpread: number | null;
    /** What doesn't fit, in words; empty if it fits. */
    problems: string[];
}

const median = (v: number[]) => {
    const s = [...v].sort((p, q) => p - q);
    return s[s.length >> 1];
};

/** Check a summary of a log with the calibration applied. */
export function checkCalibration(summary: LogSummary): CalibrationFit {
    const still = findStillStart(summary)?.still ?? [];
    const problems: string[] = [];
    const accel = (['accel_alpha', 'accel_beta'] as const).map(name => {
        const s = summary.sensors.find(x => x.name === name);
        if (!s) return { name, lengthStill: null };
        const mags: number[] = [];
        for (let i = 0; i < s.time.length; i++) {
            const t = s.time[i];
            if (still.some(w => t >= w.startS && t <= w.endS)) mags.push(Math.hypot(s.x[i], s.y[i], s.z[i]));
        }
        const lengthStill = mags.length >= 20 ? median(mags) : null;
        if (lengthStill !== null && Math.abs(lengthStill - G) > ACCEL_MAX_ERROR) {
            const label = name === 'accel_alpha' ? 'Accelerometer α' : 'Accelerometer β';
            problems.push(`${label} reads ${lengthStill.toFixed(2)} m/s² lying still, not ${G.toFixed(2)}.`);
        }
        return { name, lengthStill };
    });
    const m = summary.sensors.find(x => x.name === 'magn');
    let magnSpread: number | null = null;
    if (m && m.time.length >= 50) {
        const mags = m.time.map((_, i) => Math.hypot(m.x[i], m.y[i], m.z[i])).filter(Number.isFinite);
        const mean = mags.reduce((a, b) => a + b, 0) / mags.length;
        magnSpread = Math.sqrt(mags.reduce((a, b) => a + (b - mean) ** 2, 0) / mags.length) / mean;
        if (magnSpread > MAGN_MAX_SPREAD) {
            problems.push(
                `The field’s strength varies by ${(magnSpread * 100).toFixed(0)}% as the disc turns, against about 6% ` +
                    'when it was calibrated: the magnetometer’s offset has moved (a new battery, or metal nearby?).',
            );
        }
    }
    return { accel, magnSpread, problems };
}
