/**
 * Spin of the disc, from the two accelerometers and the magnetometer.
 *
 * The accelerometers sit opposite each other, 31.2 mm apart, either side of
 * the disc's centre (geometry.ts). Their difference cancels everything that
 * moves both alike (gravity, the throw, lift and drag) and leaves only
 * rotation:
 *
 *     a_alpha - a_beta = w x (w x r) + dw/dt x r,   r = r_alpha - r_beta
 *
 * Along the line between them that is -w^2 |r| (centripetal), so the spin rate
 * is sqrt(|along| / |r|). Across it, it is dw/dt |r| (spin speeding up or
 * slowing down). The centripetal part says nothing about the direction of
 * spin: that comes from the magnetometer (Earth's field turns the other way
 * in the disc's frame), or else from integrating dw/dt through the throw.
 *
 * Their average is the acceleration at the disc's centre, without spin.
 *
 * No browser APIs: this runs in Node tests and in a native app alike.
 */
import type { LogSummary, SensorSeries } from '../ddl/analysis';
import { ACCEL_SEPARATION_M, ALPHA_AT, BASELINE, G, TANGENT } from './geometry';

/** Samples per second of the common time grid. */
export const GRID_HZ = 1000;
/** Longer gaps between samples than this are not interpolated across. */
const MAX_GAP_S = 0.05;
/** Spin needed before the disc counts as in flight. */
const FLIGHT_MIN_RPS = 2;
const FLIGHT_MIN_S = 0.3;
/** An impact at least this big ends the flight. */
const IMPACT_G = 2.5;

export interface Flight {
    /** Release: the spin is highest just as the hand lets go. */
    releaseS: number;
    /** Landing: the first impact, or the spin dropping off. */
    landingS: number;
    releaseRps: number;
    landingRps: number;
    peakRps: number;
}

export interface Motion {
    /** Common time grid, in seconds. */
    time: number[];
    /**
     * Spin in rev/s. Positive is counterclockwise seen from the component side
     * of the board (+z); 0 below what can be measured. NaN where a sensor has
     * a gap.
     */
    rps: number[];
    /** Turns since the start, for drawing the disc. */
    turns: number[];
    /** Acceleration at the disc's centre (average of the accelerometers), m/s². */
    centre: { x: number[]; y: number[]; z: number[] };
    /** True where the disc is still (calibrated accelerometers, not spinning). */
    rest: boolean[];
    /**
     * Accelerometer α minus β along z, m/s², not smoothed. A spinning disc
     * whose axis turns (wobble, or turning over in flight) shows it here.
     */
    diffZ: number[];
    /** Which board position accelerometer alpha is at, if the data shows it. */
    alphaIs: 'U12' | 'U10' | null;
    /** +1 counterclockwise seen from +z, -1 clockwise, 0 unknown. */
    direction: 1 | -1 | 0;
    directionFrom: 'magnetometer' | 'accelerometers' | null;
    /** Spin rate from the magnetometer alone, as a check, rev/s. */
    magnetometerRps: number | null;
    /** Spin below this can't be told apart from sensor error, rev/s. */
    floorRps: number;
    flight: Flight | null;
    notes: string[];
}

export function analyzeMotion(summary: LogSummary): Motion | null {
    const alpha = summary.sensors.find(s => s.name === 'accel_alpha');
    const beta = summary.sensors.find(s => s.name === 'accel_beta');
    if (!alpha || !beta || alpha.time.length < 2 || beta.time.length < 2) return null;
    const magn = summary.sensors.find(s => s.name === 'magn');
    const notes: string[] = [];

    const start = Math.max(alpha.time[0], beta.time[0]);
    const end = Math.min(alpha.time[alpha.time.length - 1], beta.time[beta.time.length - 1]);
    if (end - start < 0.1) return null;
    const n = Math.floor((end - start) * GRID_HZ) + 1;
    const time = Array.from({ length: n }, (_, i) => start + i / GRID_HZ);

    const a = resample(alpha, time);
    const b = resample(beta, time);

    // Match the two accelerometers' gains while the disc is still: a gain
    // difference would otherwise turn a hard pull into apparent spin. Only
    // their ratio, not 1 g: lying still each reads gravity on z with an offset
    // of about 0.75 m/s² (1 g reads 10.3-10.5 face up and 8.8-9.0 face down in
    // the throw of 2026-12-15), so scaling to 1 g would be 4-8% off, and would
    // say nothing about x and y, the axes the spin is measured in. The offsets
    // are much the same on both, so the ratio is good to about 0.5%. As is,
    // the accelerometers agree with the magnetometer's spin to about 3%.
    const rest0 = restMask(a, b);
    const ratio = restRatio(a, b, rest0);
    if (ratio !== null) {
        scale(a, Math.sqrt(ratio));
        scale(b, 1 / Math.sqrt(ratio));
    } else {
        notes.push('The disc is never still in this log, so the accelerometers are not matched.');
    }
    const rest = restMask(a, b);

    // What is left in x and y is an offset between the two accelerometers. Take
    // it from where the disc lies still, preferably after it has settled at the
    // end, when it lies the same way up as it flew.
    const bias = restBias(a, b, rest);

    // Difference, lightly smoothed (10 ms): spin changes slowly, noise doesn't.
    const w = Math.round(0.01 * GRID_HZ);
    const dx = smooth(sub(a.x, b.x).map(v => v - bias[0]), w);
    const dy = smooth(sub(a.y, b.y).map(v => v - bias[1]), w);
    const along = dx.map((v, i) => v * BASELINE[0] + dy[i] * BASELINE[1]);
    const across = dx.map((v, i) => v * TANGENT[0] + dy[i] * TANGENT[1]);

    // Centripetal acceleration points at the centre, so along is negative when
    // alpha is the sensor at the +BASELINE end (U12).
    let neg = 0;
    let pos = 0;
    for (const v of along) {
        if (v < -20) neg++;
        else if (v > 20) pos++;
    }
    let seen: 1 | -1 | null = null;
    if (neg + pos >= 50 && Math.max(neg, pos) >= 0.9 * (neg + pos)) seen = neg > pos ? 1 : -1;
    const alphaIs = seen === 1 ? 'U12' : seen === -1 ? 'U10' : null;
    if (alphaIs && alphaIs !== ALPHA_AT) {
        notes.push(`Accelerometer α reads as if it were at ${alphaIs}, not at ${ALPHA_AT} as on the boards so far.`);
    }
    // Without enough spin to tell, alpha is where it has always been.
    const sign: 1 | -1 = seen ?? (ALPHA_AT === 'U12' ? 1 : -1);

    const omega = along.map(v => Math.sqrt(Math.max(0, -sign * v) / ACCEL_SEPARATION_M));
    const speed = omega.map(v => v / (2 * Math.PI));

    const centre = { x: avg(a.x, b.x), y: avg(a.y, b.y), z: avg(a.z, b.z) };
    const centreMag = centre.x.map((v, i) => Math.hypot(v, centre.y[i], centre.z[i]));

    // What a disc at rest reads as spin is the floor of what can be measured.
    const restSpeeds = speed.filter((v, i) => rest[i] && Number.isFinite(v));
    const floorRps = Math.max(0.3, restSpeeds.length > 100 ? quantile(restSpeeds, 0.99) * 1.3 : 1);

    const flight = findFlight(time, speed, centreMag, Math.max(FLIGHT_MIN_RPS, 2 * floorRps));

    // Direction of spin.
    let direction: 1 | -1 | 0 = 0;
    let directionFrom: Motion['directionFrom'] = null;
    let magnetometerRps: number | null = null;
    if (flight) {
        const fromMagn = magn ? magnetometerSpin(magn, flight) : null;
        if (fromMagn !== null && Math.abs(Math.abs(fromMagn) - flight.releaseRps) < 0.5 * flight.releaseRps) {
            magnetometerRps = fromMagn;
            direction = fromMagn > 0 ? 1 : -1;
            directionFrom = 'magnetometer';
        } else if (fromMagn !== null) {
            magnetometerRps = fromMagn;
            notes.push(
                `The magnetometer shows ${Math.abs(fromMagn).toFixed(1)} rev/s, the accelerometers ` +
                    `${flight.releaseRps.toFixed(1)} rev/s, so it isn’t used for the direction of spin.`,
            );
        }
        {
            // Integrate dw/dt over the spin-up: from the last moment before
            // release when the disc spun at under a tenth of its release
            // spin. Not from the last still moment: the hand is rarely still,
            // and over a second or two a small offset across the board adds
            // up to more than the spin (it did in the throw of 2026-12-15).
            const iRelease = Math.round((flight.releaseS - start) * GRID_HZ);
            let i0 = iRelease;
            while (i0 > 0 && !(omega[i0] < 0.1 * omega[iRelease]) && iRelease - i0 < GRID_HZ) i0--;
            let w = 0;
            for (let i = i0; i < iRelease; i++) {
                const dw = (sign * across[i]) / ACCEL_SEPARATION_M;
                if (Number.isFinite(dw)) w += dw / GRID_HZ;
            }
            const fromAccel: 1 | -1 = w > 0 ? 1 : -1;
            if (directionFrom === null && Math.abs(w) > 0.3 * omega[iRelease]) {
                direction = fromAccel;
                directionFrom = 'accelerometers';
            } else if (directionFrom === 'magnetometer' && fromAccel !== direction) {
                notes.push('The magnetometer and the accelerometers disagree about the direction of spin.');
            }
        }
    }

    const rps = speed.map(v => (Number.isNaN(v) ? NaN : v < floorRps ? 0 : (direction || 1) * v));
    const turns: number[] = new Array(n);
    let t = 0;
    for (let i = 0; i < n; i++) {
        if (Number.isFinite(rps[i])) t += rps[i] / GRID_HZ;
        turns[i] = t;
    }

    const diffZ = sub(a.z, b.z);

    return { time, rps, turns, centre, rest, diffZ, alphaIs, direction, directionFrom, magnetometerRps, floorRps, flight, notes };
}

/** Linear interpolation of a sensor onto the grid; NaN across long gaps. */
export function resample(s: SensorSeries, grid: number[]): { x: number[]; y: number[]; z: number[] } {
    const t = s.time;
    const out = { x: new Array<number>(grid.length), y: new Array<number>(grid.length), z: new Array<number>(grid.length) };
    let j = 0;
    for (let i = 0; i < grid.length; i++) {
        const g = grid[i];
        while (j < t.length - 2 && t[j + 1] < g) j++;
        const t0 = t[j];
        const t1 = t[j + 1];
        if (g < t0 || g > t1 || t1 - t0 > MAX_GAP_S) {
            out.x[i] = out.y[i] = out.z[i] = NaN;
            continue;
        }
        const f = t1 > t0 ? (g - t0) / (t1 - t0) : 0;
        out.x[i] = s.x[j] + f * (s.x[j + 1] - s.x[j]);
        out.y[i] = s.y[j] + f * (s.y[j + 1] - s.y[j]);
        out.z[i] = s.z[j] + f * (s.z[j + 1] - s.z[j]);
    }
    return out;
}

/** Centred moving average over 2*half+1 samples, skipping NaN. */
export function smooth(v: number[], half: number): number[] {
    const n = v.length;
    const sum = new Float64Array(n + 1);
    const cnt = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
        const ok = Number.isFinite(v[i]);
        sum[i + 1] = sum[i] + (ok ? v[i] : 0);
        cnt[i + 1] = cnt[i] + (ok ? 1 : 0);
    }
    return v.map((x, i) => {
        if (!Number.isFinite(x)) return NaN;
        const lo = Math.max(0, i - half);
        const hi = Math.min(n, i + half + 1);
        return (sum[hi] - sum[lo]) / (cnt[hi] - cnt[lo]);
    });
}

type Xyz = { x: number[]; y: number[]; z: number[] };

/**
 * Still: a steady acceleration of about 1 g, with both accelerometers agreeing
 * (in flight the centre also feels about 1 g, but spin pulls them apart).
 */
function restMask(a: Xyz, b: Xyz): boolean[] {
    const centreMag = a.x.map((v, i) => Math.hypot(v + b.x[i], a.y[i] + b.y[i], a.z[i] + b.z[i]) / 2);
    const apart = smooth(
        a.x.map((v, i) => Math.hypot(v - b.x[i], a.y[i] - b.y[i])),
        10,
    );
    return stillMask(centreMag, Math.round(0.2 * GRID_HZ)).map((s, i) => s && apart[i] < 2);
}

/** Median |beta| / |alpha| while still, or null. */
function restRatio(a: Xyz, b: Xyz, rest: boolean[]): number | null {
    const r: number[] = [];
    for (let i = 0; i < rest.length; i++) {
        if (rest[i]) r.push(Math.hypot(b.x[i], b.y[i], b.z[i]) / Math.hypot(a.x[i], a.y[i], a.z[i]));
    }
    return r.length > 0.2 * GRID_HZ ? quantile(r, 0.5) : null;
}

function scale(s: Xyz, k: number): void {
    for (const key of ['x', 'y', 'z'] as const) s[key] = s[key].map(v => v * k);
}

/**
 * Median x and y of alpha minus beta while still, from the last still stretch
 * of at least 0.5 s (the disc settled after landing), else from all of them.
 */
function restBias(a: Xyz, b: Xyz, rest: boolean[]): [number, number] {
    const minRun = 0.5 * GRID_HZ;
    let last: [number, number] | null = null;
    for (let i = rest.length - 1, end = -1; i >= -1; i--) {
        const still = i >= 0 && rest[i];
        if (still && end < 0) end = i + 1;
        if (!still && end >= 0) {
            if (end - (i + 1) >= minRun) {
                last = [i + 1, end];
                break;
            }
            end = -1;
        }
    }
    const pick = (i: number) => (last ? i >= last[0] && i < last[1] : rest[i]);
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < rest.length; i++) {
        if (!pick(i)) continue;
        const x = a.x[i] - b.x[i];
        const y = a.y[i] - b.y[i];
        if (Number.isFinite(x) && Number.isFinite(y)) {
            xs.push(x);
            ys.push(y);
        }
    }
    return xs.length > 0.2 * GRID_HZ ? [quantile(xs, 0.5), quantile(ys, 0.5)] : [0, 0];
}

const sub = (p: number[], q: number[]) => p.map((v, i) => v - q[i]);
const avg = (p: number[], q: number[]) => p.map((v, i) => (v + q[i]) / 2);

function quantile(v: number[], q: number): number {
    const s = [...v].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** True where the acceleration barely changes over a window: the disc is still. */
function stillMask(mag: number[], win: number): boolean[] {
    const mean = smooth(mag, win >> 1);
    const sq = smooth(
        mag.map((v, i) => (v - mean[i]) ** 2),
        win >> 1,
    );
    return sq.map((v, i) => Number.isFinite(v) && Math.sqrt(v) < 0.3 && Math.abs(mean[i] - G) < 0.15 * G);
}

function findFlight(time: number[], speed: number[], centreMag: number[], threshold: number): Flight | null {
    // Longest stretch spinning faster than the threshold (smoothed over 0.1 s).
    const slow = smooth(speed, 0.05 * GRID_HZ);
    let best: [number, number] | null = null;
    let runStart = -1;
    for (let i = 0; i <= slow.length; i++) {
        const fast = i < slow.length && slow[i] > threshold;
        if (fast && runStart < 0) runStart = i;
        if (!fast && runStart >= 0) {
            if (!best || i - runStart > best[1] - best[0]) best = [runStart, i];
            runStart = -1;
        }
    }
    if (!best || (best[1] - best[0]) / GRID_HZ < FLIGHT_MIN_S) return null;
    const [i0, i1] = best;

    // Release: highest spin in the first 0.4 s.
    let iRelease = i0;
    for (let i = i0; i < Math.min(i1, i0 + 0.4 * GRID_HZ); i++) if (speed[i] > speed[iRelease]) iRelease = i;

    // Landing: first impact at least 0.2 s after release, else the end of the spin.
    let iLanding = i1 - 1;
    for (let i = iRelease + 0.2 * GRID_HZ; i < i1; i++) {
        if (centreMag[i] > IMPACT_G * G) {
            iLanding = i;
            break;
        }
    }
    let peak = 0;
    for (let i = i0; i < i1; i++) if (speed[i] > peak) peak = speed[i];
    return {
        releaseS: time[iRelease],
        landingS: time[iLanding],
        releaseRps: speed[iRelease],
        landingRps: speed[Math.max(iRelease, iLanding - 0.02 * GRID_HZ)],
        peakRps: peak,
    };
}

/**
 * Spin from the magnetometer, during the flight: Earth's field turns in the
 * board's x-y plane at minus the spin rate. A circle fit removes the board's
 * own magnetic offset. Positive is counterclockwise seen from +z. Null when
 * there are too few samples. Only valid below 50 rev/s (half the sample rate).
 */
export function magnetometerSpin(m: SensorSeries, flight: Flight): number | null {
    const idx: number[] = [];
    for (let i = 0; i < m.time.length; i++) {
        if (m.time[i] >= flight.releaseS && m.time[i] <= flight.landingS) idx.push(i);
    }
    if (idx.length < 20) return null;
    const xs = idx.map(i => m.x[i]);
    const ys = idx.map(i => m.y[i]);
    const c = fitCircle(xs, ys);
    if (!c) return null;
    let total = 0;
    let prev = Math.atan2(ys[0] - c[1], xs[0] - c[0]);
    for (let k = 1; k < idx.length; k++) {
        const ang = Math.atan2(ys[k] - c[1], xs[k] - c[0]);
        let d = ang - prev;
        d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
        total += d;
        prev = ang;
    }
    const dt = m.time[idx[idx.length - 1]] - m.time[idx[0]];
    return -total / (2 * Math.PI) / dt;
}

/** Least-squares circle through points (Kåsa): returns the centre. */
export function fitCircle(xs: number[], ys: number[]): [number, number] | null {
    // Solve [x y 1] [2cx 2cy k] = x^2 + y^2.
    let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, sz = 0, sxz = 0, syz = 0;
    const n = xs.length;
    for (let i = 0; i < n; i++) {
        const x = xs[i];
        const y = ys[i];
        const z = x * x + y * y;
        sxx += x * x; sxy += x * y; sx += x; syy += y * y; sy += y; sz += z; sxz += x * z; syz += y * z;
    }
    const M = [
        [sxx, sxy, sx],
        [sxy, syy, sy],
        [sx, sy, n],
    ];
    const r = solve3(M, [sxz, syz, sz]);
    return r ? [r[0] / 2, r[1] / 2] : null;
}

function solve3(M: number[][], v: number[]): number[] | null {
    const det = (m: number[][]) =>
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
        m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
        m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const d = det(M);
    if (Math.abs(d) < 1e-12) return null;
    return [0, 1, 2].map(c => det(M.map((row, i) => row.map((x, j) => (j === c ? v[i] : x)))) / d);
}
