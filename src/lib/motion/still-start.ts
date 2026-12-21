/**
 * The firmware's steady and still rules, run on the logged accelerometers.
 *
 * Since firmware 06c6174 the disc's LED stays solid after a double tap until
 * both accelerometers have been held steady for 1 s (the "still start"), and
 * a log ends once both have been still for 9 s. The log carries no marker for
 * either, so DUI finds them with the same rule (still_update() in the
 * firmware's src/main.c):
 *
 *   - Each accelerometer's samples go into 0.5 s windows; a window with fewer
 *     than 10 samples is skipped. A gap of over 0.1 s starts afresh.
 *   - A window is steady when every axis has a standard deviation of at most
 *     1.2 m/s² and its mean is within 0.4 m/s² of the previous window's
 *     (about 2°). Still is stricter: 0.35 m/s² and 0.3 m/s².
 *   - Consecutive steady windows add up; any other window resets the count.
 *   - Both accelerometers steady for 1.0 s is a still start.
 *
 * The firmware sees every sample and the log keeps only every 10th in calm
 * periods (about 160 Hz), which is still 75-140 samples a window: Griffin
 * checked that the rule gives the same answers on logged data as on the board.
 *
 * No browser APIs: this runs in Node tests and in a native app alike.
 */
import type { LogSummary, SensorSeries } from '../ddl/analysis';

export const WINDOW_S = 0.5;
const MIN_SAMPLES = 10;
const GAP_S = 0.1;
export const STEADY = { stdMax: 1.2, stepMax: 0.4 };
export const STILL = { stdMax: 0.35, stepMax: 0.3 };
/** CONFIG_DATADISC_START_STILL_MS */
export const START_STILL_S = 1.0;
/** CONFIG_DATADISC_IDLE_TIMEOUT_MS */
export const IDLE_TIMEOUT_S = 9.0;

export interface Window {
    startS: number;
    endS: number;
    mean: [number, number, number];
    steady: boolean;
    still: boolean;
}

/** A time span over which both accelerometers were steady (or still). */
export interface Stretch {
    startS: number;
    endS: number;
}

export interface StillStart {
    /** When the firmware would have switched the LED from solid to flashing; null if never. */
    reachedS: number | null;
    /** Spans where both accelerometers were steady, in time order. */
    steady: Stretch[];
    /** Spans where both were still (lying down), in time order. */
    still: Stretch[];
    /** The still rest that ended the log (9 s or more at the end), if any. */
    endRest: Stretch | null;
}

/** The firmware's 0.5 s windows over one accelerometer. */
export function windows(s: SensorSeries): Window[] {
    const out: Window[] = [];
    let start = NaN;
    let last = NaN;
    let n = 0;
    let origin = [0, 0, 0];
    let sum = [0, 0, 0];
    let sumSq = [0, 0, 0];
    let prev: [number, number, number] | null = null;
    const begin = (t: number, v: number[]) => {
        start = t;
        n = 0;
        origin = v;
        sum = [0, 0, 0];
        sumSq = [0, 0, 0];
    };
    for (let i = 0; i < s.time.length; i++) {
        const t = s.time[i];
        const v = [s.x[i], s.y[i], s.z[i]];
        if (!v.every(Number.isFinite)) continue;
        if (n === 0 || t - last > GAP_S) {
            prev = null;
            begin(t, v);
        } else if (t - start >= WINDOW_S) {
            if (n >= MIN_SAMPLES) {
                let sdMax = 0;
                let stepSq = 0;
                const mean = [0, 1, 2].map(k => {
                    const m = sum[k] / n;
                    const sd = Math.sqrt(Math.max(0, sumSq[k] / n - m * m));
                    sdMax = Math.max(sdMax, sd);
                    const abs = origin[k] + m;
                    if (prev) stepSq += (abs - prev[k]) ** 2;
                    return abs;
                }) as [number, number, number];
                const step = Math.sqrt(stepSq);
                out.push({
                    startS: start,
                    endS: t,
                    mean,
                    steady: sdMax <= STEADY.stdMax && (!prev || step <= STEADY.stepMax),
                    still: sdMax <= STILL.stdMax && (!prev || step <= STILL.stepMax),
                });
                prev = mean;
            }
            begin(t, v);
        }
        last = t;
        n++;
        for (let k = 0; k < 3; k++) {
            const d = v[k] - origin[k];
            sum[k] += d;
            sumSq[k] += d * d;
        }
    }
    return out;
}

/** Runs of consecutive windows that pass, as time spans. */
function runs(ws: Window[], pass: (w: Window) => boolean): Stretch[] {
    const out: Stretch[] = [];
    let cur: Stretch | null = null;
    for (const w of ws) {
        if (pass(w)) {
            // Windows of one run follow on exactly; a gap starts a new run.
            if (cur && Math.abs(w.startS - cur.endS) < 1e-9) cur.endS = w.endS;
            else out.push((cur = { startS: w.startS, endS: w.endS }));
        } else {
            cur = null;
        }
    }
    return out;
}

/** Where two lists of spans overlap. */
function overlap(a: Stretch[], b: Stretch[]): Stretch[] {
    const out: Stretch[] = [];
    for (const p of a) {
        for (const q of b) {
            const startS = Math.max(p.startS, q.startS);
            const endS = Math.min(p.endS, q.endS);
            if (endS > startS) out.push({ startS, endS });
        }
    }
    return out.sort((p, q) => p.startS - q.startS);
}

export function findStillStart(summary: LogSummary): StillStart | null {
    const alpha = summary.sensors.find(s => s.name === 'accel_alpha');
    const beta = summary.sensors.find(s => s.name === 'accel_beta');
    if (!alpha || !beta) return null;
    const wa = windows(alpha);
    const wb = windows(beta);
    const steady = overlap(
        runs(wa, w => w.steady),
        runs(wb, w => w.steady),
    );
    const still = overlap(
        runs(wa, w => w.still),
        runs(wb, w => w.still),
    );
    const first = steady.find(s => s.endS - s.startS >= START_STILL_S - 1e-9);
    const end = Math.min(alpha.time[alpha.time.length - 1], beta.time[beta.time.length - 1]);
    const lastStill = still[still.length - 1];
    // The rest that ended the log reaches (within a window) to its last sample.
    const endRest =
        lastStill && end - lastStill.endS <= WINDOW_S + GAP_S && lastStill.endS - lastStill.startS >= IDLE_TIMEOUT_S - WINDOW_S
            ? lastStill
            : null;
    return {
        reachedS: first ? first.startS + START_STILL_S : null,
        steady,
        still,
        endRest,
    };
}

/**
 * The last stretch held steady for at least `minS` that ends before `beforeS`
 * (the start of the throw), or null. An early hold can be out of date: the
 * thrower may walk around before throwing.
 */
export function lastHoldBefore(start: StillStart, beforeS: number, minS = START_STILL_S): Stretch | null {
    for (let k = start.steady.length - 1; k >= 0; k--) {
        const s = start.steady[k];
        if (s.endS <= beforeS && s.endS - s.startS >= minS - 1e-9) return s;
    }
    return null;
}
