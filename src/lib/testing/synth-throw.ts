/**
 * A synthetic throw with known answers, for tests: the disc lies flat, is spun
 * up in 0.15 s, flies for 3 s with its spin slowly decaying, lands with an
 * impact and comes to rest. Sensors as on the DataDisc v2 board (geometry.ts),
 * with gain errors, noise, the firmware's uneven sampling and the board's own
 * magnetic offset.
 *
 * World axes: x toward magnetic north (the direction of the throw), y to the
 * left (west), z up. Optionally the disc tilts during the pull and changes
 * tilt in flight, and is turned over in the hand after landing (which is what
 * calibrates the magnetometer).
 */
import type { DdlLog, DdlRecord } from '../ddl/decode';
import { G, SENSOR_RADIUS_M } from '../motion/geometry';

export interface SynthOptions {
    /** Spin at release, rev/s; positive is counterclockwise seen from +z. */
    spinRps?: number;
    alphaAt?: 'U12' | 'U10';
    magnetometer?: boolean;
    seed?: number;
    /** Tilt at release and at landing (changing steadily in flight). */
    releaseTilt?: Tilt;
    landingTilt?: Tilt;
    /** Turn the disc over in the hand after it lands, for 3 s. */
    handling?: boolean;
    /** Magnetic dip (inclination), degrees. */
    dipDeg?: number;
}

/** Bank: left side down, seen from behind. Nose: front edge up. Degrees. */
export interface Tilt {
    bankDeg: number;
    noseDeg: number;
}

type Vec = [number, number, number];
type Mat = [Vec, Vec, Vec];

export const THROW = { restEnd: 1.0, release: 1.15, landing: 4.15, end: 6.5 };

const DECAY_PER_S = 0.05;
const ACCEL_HZ = 1600;
const MAGN_HZ = 100;

export function spinAt(t: number, rps: number): number {
    const { restEnd, release, landing } = THROW;
    if (t < restEnd) return 0;
    if (t < release) return (rps * (1 - Math.cos((Math.PI * (t - restEnd)) / (release - restEnd)))) / 2;
    if (t < landing) return rps * Math.exp(-DECAY_PER_S * (t - release));
    return rps * Math.exp(-DECAY_PER_S * (landing - release)) * Math.exp(-(t - landing) / 0.3);
}

const HANDLING = { start: 4.8, end: 7.8 };
export const endOf = (opts: SynthOptions) => (opts.handling ? 9 : THROW.end);

const deg = Math.PI / 180;
const rotX = (a: number): Mat => [
    [1, 0, 0],
    [0, Math.cos(a), -Math.sin(a)],
    [0, Math.sin(a), Math.cos(a)],
];
const rotY = (a: number): Mat => [
    [Math.cos(a), 0, Math.sin(a)],
    [0, 1, 0],
    [-Math.sin(a), 0, Math.cos(a)],
];
const mul = (a: Mat, b: Mat): Mat =>
    [0, 1, 2].map(i => [0, 1, 2].map(j => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j])) as Mat;
const apply = (m: Mat, v: Vec): Vec => [0, 1, 2].map(i => m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2]) as Vec;
const applyT = (m: Mat, v: Vec): Vec => [0, 1, 2].map(i => m[0][i] * v[0] + m[1][i] * v[1] + m[2][i] * v[2]) as Vec;
const fromTilt = (t: Tilt): Mat => mul(rotY(-t.noseDeg * deg), rotX(-t.bankDeg * deg));

/** The tilt of the disc (without its spin): body to world, at time t. */
export function tiltMatrix(t: number, opts: SynthOptions = {}): Mat {
    const flat: Tilt = { bankDeg: 0, noseDeg: 0 };
    const r = opts.releaseTilt ?? flat;
    const l = opts.landingTilt ?? r;
    const { restEnd, release, landing } = THROW;
    const mix = (f: number): Tilt => ({
        bankDeg: r.bankDeg + f * (l.bankDeg - r.bankDeg),
        noseDeg: r.noseDeg + f * (l.noseDeg - r.noseDeg),
    });
    if (t < restEnd) return fromTilt(flat);
    if (t < release) {
        const f = (t - restEnd) / (release - restEnd);
        return fromTilt({ bankDeg: f * r.bankDeg, noseDeg: f * r.noseDeg });
    }
    if (t < landing) return fromTilt(mix((t - release) / (landing - release)));
    if (opts.handling && t > HANDLING.start && t < HANDLING.end) {
        const u = (t - HANDLING.start) / (HANDLING.end - HANDLING.start);
        const env = Math.sin(Math.PI * u);
        return mul(rotX(1.4 * env * Math.sin(2 * Math.PI * 1.5 * u)), rotY(1.2 * env * Math.sin(2 * Math.PI * u)));
    }
    return fromTilt(flat);
}

/** The disc's normal (top side, board +z) in world axes. */
export function normalAt(t: number, opts: SynthOptions = {}): Vec {
    return apply(tiltMatrix(t, opts), [0, 0, 1]);
}

/** Force per unit mass at the centre (what an accelerometer reads), world axes. */
export function worldForce(t: number, opts: SynthOptions = {}): Vec {
    const { restEnd, release, landing } = THROW;
    if (t < restEnd) return [0, 0, G];
    if (t < release) return [15 * G * Math.sin((Math.PI * (t - restEnd)) / (release - restEnd)), 0, G];
    if (t < landing) {
        // Lift along the disc's normal, drag backward.
        const n = normalAt(t, opts);
        return [9 * n[0] - 3, 9 * n[1], 9 * n[2]];
    }
    if (t < landing + 0.03) return [-4 * G, 0, 3 * G];
    return [0, 0, G];
}

export function synthThrow(opts: SynthOptions = {}): DdlLog {
    const { spinRps = 15, alphaAt = 'U12', magnetometer = true, seed = 1, dipDeg = 80 } = opts;
    const end = endOf(opts);
    const rand = gaussian(seed);
    const r = SENSOR_RADIUS_M * Math.SQRT1_2;
    const u12: [number, number] = [r, -r];
    const u10: [number, number] = [-r, r];
    const pos = { alpha: alphaAt === 'U12' ? u12 : u10, beta: alphaAt === 'U12' ? u10 : u12 };

    // Spin angle on a fine grid.
    const STEP = 1e-4;
    const steps = Math.ceil(end / STEP) + 2;
    const phi = new Float64Array(steps);
    for (let i = 1; i < steps; i++) phi[i] = phi[i - 1] + 2 * Math.PI * spinAt(i * STEP, spinRps) * STEP;
    const angle = (t: number) => phi[Math.min(steps - 1, Math.round(t / STEP))];
    // Angular velocity in the disc's frame: the spin, plus the tilt changing.
    const H = 1e-4;
    const omegaBody = (t: number): Vec => {
        const m = tiltMatrix(t, opts);
        const a = tiltMatrix(t - H, opts);
        const b = tiltMatrix(t + H, opts);
        const d = (i: number, j: number) =>
            (m[0][i] * (b[0][j] - a[0][j]) + m[1][i] * (b[1][j] - a[1][j]) + m[2][i] * (b[2][j] - a[2][j])) / (2 * H);
        const tilt: Vec = [d(2, 1), d(0, 2), d(1, 0)];
        const c = Math.cos(-angle(t));
        const s = Math.sin(-angle(t));
        return [c * tilt[0] - s * tilt[1], s * tilt[0] + c * tilt[1], tilt[2] + 2 * Math.PI * spinAt(t, spinRps)];
    };

    const accel = (t: number, p: [number, number], gain: number): number[] => {
        const [fx, fy, fz] = applyT(tiltMatrix(t, opts), worldForce(t, opts));
        const c = Math.cos(-angle(t));
        const s = Math.sin(-angle(t));
        // Into the disc's frame, then add the centripetal and tangential terms
        // for a sensor at p: w x (w x p) + dw/dt x p.
        const w = omegaBody(t);
        const w0 = omegaBody(t - H);
        const w1 = omegaBody(t + H);
        const wd = [0, 1, 2].map(k => (w1[k] - w0[k]) / (2 * H));
        const wp = w[0] * p[0] + w[1] * p[1];
        const ww = w[0] * w[0] + w[1] * w[1] + w[2] * w[2];
        const bx = c * fx - s * fy + w[0] * wp - ww * p[0] - wd[2] * p[1];
        const by = s * fx + c * fy + w[1] * wp - ww * p[1] + wd[2] * p[0];
        const bz = fz + w[2] * wp + wd[0] * p[1] - wd[1] * p[0];
        return [bx, by, bz].map(v => gain * v + 0.14 * rand());
    };

    const records: DdlRecord[] = [];
    const busy = (t: number) => (t > 0.95 && t < 1.3) || (t > 4.1 && t < 4.4);
    const addAccel = (id: number, p: [number, number], gain: number, offset: number) => {
        let k = 0;
        for (let t = offset; t < end; t += 1 / ACCEL_HZ, k++) {
            if (!busy(t) && k % 10) continue; // the firmware keeps every 10th sample when calm
            records.push(rec(id, t + 2e-5 * rand(), accel(t, p, gain)));
        }
    };
    addAccel(0x1a, pos.alpha, 1.04, 0.0003);
    addAccel(0x2b, pos.beta, 0.995, 0.0007);

    if (magnetometer) {
        const dip = dipDeg * deg;
        const world: Vec = [65 * Math.cos(dip), 0, -65 * Math.sin(dip)];
        const offset = [18, 0.2, 42.9];
        for (let t = 0; t < end; t += 1 / MAGN_HZ) {
            const c = Math.cos(-angle(t));
            const s = Math.sin(-angle(t));
            const field = applyT(tiltMatrix(t, opts), world);
            records.push(
                rec(0x3c, t, [
                    c * field[0] - s * field[1] + offset[0] + 0.2 * rand(),
                    s * field[0] + c * field[1] + offset[1] + 0.2 * rand(),
                    field[2] + offset[2] + 0.2 * rand(),
                ]),
            );
        }
    }
    records.sort((p, q) => p.timeS - q.timeS);
    return { records, complete: true, trailingBytes: 0, warnings: [], clockHz: 1e6 };
}

function rec(sensorId: number, t: number, values: number[]): DdlRecord {
    return { sensorId, timeS: t, timestampUs: Math.round(t * 1e6), values };
}

/** Seeded normal random numbers (mulberry32 and Box–Muller). */
function gaussian(seed: number): () => number {
    let a = seed >>> 0;
    const uniform = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return () => Math.sqrt(-2 * Math.log(uniform() + 1e-12)) * Math.cos(2 * Math.PI * uniform());
}
