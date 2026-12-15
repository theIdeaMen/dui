/**
 * A synthetic throw with known answers, for tests: the disc lies flat, is spun
 * up in 0.15 s, flies for 3 s with its spin slowly decaying, lands with an
 * impact and comes to rest. Sensors as on the DataDisc v2 board (geometry.ts),
 * with gain errors, noise, the firmware's uneven sampling and the board's own
 * magnetic offset.
 */
import type { DdlLog, DdlRecord } from '../ddl/decode';
import { G, SENSOR_RADIUS_M } from '../motion/geometry';

export interface SynthOptions {
    /** Spin at release, rev/s; positive is counterclockwise seen from +z. */
    spinRps?: number;
    alphaAt?: 'U12' | 'U10';
    magnetometer?: boolean;
    seed?: number;
}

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

export function synthThrow(opts: SynthOptions = {}): DdlLog {
    const { spinRps = 15, alphaAt = 'U12', magnetometer = true, seed = 1 } = opts;
    const rand = gaussian(seed);
    const r = SENSOR_RADIUS_M * Math.SQRT1_2;
    const u12: [number, number] = [r, -r];
    const u10: [number, number] = [-r, r];
    const pos = { alpha: alphaAt === 'U12' ? u12 : u10, beta: alphaAt === 'U12' ? u10 : u12 };

    // Spin angle on a fine grid.
    const STEP = 1e-4;
    const steps = Math.ceil(THROW.end / STEP) + 2;
    const phi = new Float64Array(steps);
    for (let i = 1; i < steps; i++) phi[i] = phi[i - 1] + 2 * Math.PI * spinAt(i * STEP, spinRps) * STEP;
    const angle = (t: number) => phi[Math.min(steps - 1, Math.round(t / STEP))];
    const omega = (t: number) => 2 * Math.PI * spinAt(t, spinRps);
    const omegaDot = (t: number) => (omega(t + 1e-4) - omega(t - 1e-4)) / 2e-4;

    // Force per unit mass at the centre, in world axes (x, y level, z up).
    const centreWorld = (t: number): [number, number, number] => {
        const { restEnd, release, landing } = THROW;
        if (t < restEnd) return [0, 0, G];
        if (t < release) return [15 * G * Math.sin((Math.PI * (t - restEnd)) / (release - restEnd)), 0, G];
        if (t < landing) return [-3, 0, 9];
        if (t < landing + 0.03) return [-4 * G, 0, 3 * G];
        return [0, 0, G];
    };

    const accel = (t: number, p: [number, number], gain: number): number[] => {
        const [fx, fy, fz] = centreWorld(t);
        const c = Math.cos(-angle(t));
        const s = Math.sin(-angle(t));
        const w = omega(t);
        const wd = omegaDot(t);
        // Into the disc's frame, then add centripetal and tangential terms.
        const bx = c * fx - s * fy - w * w * p[0] - wd * p[1];
        const by = s * fx + c * fy - w * w * p[1] + wd * p[0];
        return [bx, by, fz].map(v => gain * v + 0.14 * rand());
    };

    const records: DdlRecord[] = [];
    const busy = (t: number) => (t > 0.95 && t < 1.3) || (t > 4.1 && t < 4.4);
    const addAccel = (id: number, p: [number, number], gain: number, offset: number) => {
        let k = 0;
        for (let t = offset; t < THROW.end; t += 1 / ACCEL_HZ, k++) {
            if (!busy(t) && k % 10) continue; // the firmware keeps every 10th sample when calm
            records.push(rec(id, t + 2e-5 * rand(), accel(t, p, gain)));
        }
    };
    addAccel(0x1a, pos.alpha, 1.04, 0.0003);
    addAccel(0x2b, pos.beta, 0.995, 0.0007);

    if (magnetometer) {
        const dip = (80 * Math.PI) / 180;
        const field = [65 * Math.cos(dip), 0, -65 * Math.sin(dip)];
        const offset = [18, 0.2, 42.9];
        for (let t = 0; t < THROW.end; t += 1 / MAGN_HZ) {
            const c = Math.cos(-angle(t));
            const s = Math.sin(-angle(t));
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
