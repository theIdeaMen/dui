/**
 * Calibrate a DataDisc's accelerometers and magnetometer from a log.
 *
 * A TypeScript port of tools/ddl_calibrate.py in the DataDisc repository; its
 * docstring describes the recording and the models. Keep the two in step:
 * calibrate.test.ts checks this port against the Python tool's output for the
 * same log. The result is the same JSON (version 1), so either can read the
 * other's file.
 *
 * No browser APIs: this runs in Node tests and in a native app alike.
 */
import type { DdlLog } from './decode';
import { sensorName } from './decode';

export const G = 9.80665;

const WINDOW_S = 0.5;
const STILL_STD = 1.2;
const STEP_MAX = 0.4;
const DRIFT_MAX = 0.5;
const MIN_SCALE_POSES = 7;
const MIN_POSE_S = 1.5;
const EDGE_S = 0.25;
const SAME_POSE_DEG = 15.0;
const MAGN_MAX_POINTS = 6000;
const MAGN_MIN_SPREAD = 0.35;

const ACCELS = ['accel_alpha', 'accel_beta'] as const;
type Accel = (typeof ACCELS)[number];
type Vec = number[];
type Mat = number[][];

export class CalibrationFitError extends Error {
    constructor(
        message: string,
        readonly report: string[],
    ) {
        super(message);
    }
}

// ---------------------------------------------------------------- linear algebra

function solve(a: Mat, b: Vec): Vec {
    const n = b.length;
    const m = a.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
        let piv = col;
        for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
        if (Math.abs(m[piv][col]) < 1e-12) throw new Error('singular matrix');
        [m[col], m[piv]] = [m[piv], m[col]];
        for (let r = col + 1; r < n; r++) {
            const f = m[r][col] / m[col][col];
            for (let c = col; c <= n; c++) m[r][c] -= f * m[col][c];
        }
    }
    const x = new Array<number>(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let s = 0;
        for (let c = r + 1; c < n; c++) s += m[r][c] * x[c];
        x[r] = (m[r][n] - s) / m[r][r];
    }
    return x;
}

function lstsq(rows: Mat, rhs: Vec): Vec {
    const n = rows[0].length;
    const ata = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const atb = new Array<number>(n).fill(0);
    rows.forEach((r, k) => {
        for (let i = 0; i < n; i++) {
            atb[i] += r[i] * rhs[k];
            for (let j = 0; j < n; j++) ata[i][j] += r[i] * r[j];
        }
    });
    return solve(ata, atb);
}

export const matvec = (m: Mat, v: Vec): Vec => m.map(row => row.reduce((s, x, j) => s + x * v[j], 0));
export const matmul = (a: Mat, b: Mat): Mat =>
    a.map(row => b[0].map((_, j) => row.reduce((s, x, k) => s + x * b[k][j], 0)));
export const transpose = (m: Mat): Mat => m[0].map((_, j) => m.map(r => r[j]));
const norm = (v: Vec) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
const fmean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const pstdev = (v: number[]) => {
    const m = fmean(v);
    return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length);
};
const deg = (r: number) => (r * 180) / Math.PI;
const clamp1 = (x: number) => Math.max(-1, Math.min(1, x));
const round = (x: number, nd: number) => Number(x.toFixed(nd));

function angleDeg(u: Vec, v: Vec): number {
    const c = u.reduce((s, x, i) => s + x * v[i], 0) / (norm(u) * norm(v));
    return deg(Math.acos(clamp1(c)));
}

/** Eigenvalues and eigenvectors (columns) of a symmetric 3x3, by Jacobi rotations. */
export function eigSym3(a0: Mat): [Vec, Mat] {
    const a = a0.map(r => [...r]);
    const v: Mat = [0, 1, 2].map(i => [0, 1, 2].map(j => (i === j ? 1 : 0)));
    const pairs: [number, number][] = [
        [0, 1],
        [0, 2],
        [1, 2],
    ];
    for (let it = 0; it < 100; it++) {
        const [p, q] = pairs.reduce((best, pq) => (Math.abs(a[pq[0]][pq[1]]) > Math.abs(a[best[0]][best[1]]) ? pq : best));
        if (Math.abs(a[p][q]) < 1e-15 * (Math.abs(a[p][p]) + Math.abs(a[q][q]) + 1e-300)) break;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
            const [akp, akq] = [a[k][p], a[k][q]];
            a[k][p] = c * akp - s * akq;
            a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
            const [apk, aqk] = [a[p][k], a[q][k]];
            a[p][k] = c * apk - s * aqk;
            a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
            const [vkp, vkq] = [v[k][p], v[k][q]];
            v[k][p] = c * vkp - s * vkq;
            v[k][q] = s * vkp + c * vkq;
        }
    }
    return [[a[0][0], a[1][1], a[2][2]], v];
}

function sqrtmSym3(a: Mat): Mat {
    const [w, v] = eigSym3(a);
    if (Math.min(...w) <= 0) throw new Error('matrix is not positive definite');
    const d = [0, 1, 2].map(i => [0, 1, 2].map(j => (i === j ? Math.sqrt(w[i]) : 0)));
    return matmul(matmul(v, d), transpose(v));
}

// ---------------------------------------------------------------- still poses

export interface Pose {
    startS: number;
    endS: number;
    mean: Partial<Record<Accel | 'magn', Vec>>;
}

type Series = { t: number[]; v: Vec[] };

function seriesOf(log: DdlLog, name: string): Series {
    const recs = log.records
        .filter(r => sensorName(r.sensorId) === name && r.values.length === 3)
        .sort((p, q) => p.timeS - q.timeS);
    return { t: recs.map(r => r.timeS), v: recs.map(r => r.values) };
}

function bisectLeft(a: number[], x: number): number {
    let lo = 0;
    let hi = a.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (a[mid] < x) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

const meanVec = (vals: Vec[]) => [0, 1, 2].map(i => fmean(vals.map(v => v[i])));

/** Stretches where both accelerometers are still, with each sensor's mean. */
export function stillPoses(log: DdlLog): Pose[] {
    const data: Record<string, Series> = {};
    for (const name of [...ACCELS, 'magn']) data[name] = seriesOf(log, name);
    if (!ACCELS.every(a => data[a].t.length)) return [];
    const t0 = Math.max(...ACCELS.map(a => data[a].t[0]));
    const t1 = Math.min(...ACCELS.map(a => data[a].t[data[a].t.length - 1]));
    const inRange = (name: string, a: number, b: number) => {
        const s = data[name];
        return s.v.slice(bisectLeft(s.t, a), bisectLeft(s.t, b));
    };

    const windows: { t: number; ok: boolean; means: Record<string, Vec> }[] = [];
    // Python steps t by repeated addition; do the same so the windows match.
    for (let t = t0; t + WINDOW_S <= t1; t += WINDOW_S) {
        let ok = true;
        const means: Record<string, Vec> = {};
        for (const a of ACCELS) {
            const vals = inRange(a, t, t + WINDOW_S);
            if (vals.length < 10 || Math.max(...[0, 1, 2].map(i => pstdev(vals.map(v => v[i])))) > STILL_STD) {
                ok = false;
                break;
            }
            means[a] = meanVec(vals);
        }
        windows.push({ t, ok, means });
    }

    const runs: [number, number][] = [];
    let runStart: number | null = null;
    let prev: Record<string, Vec> | null = null;
    for (const { t, ok, means } of [...windows, { t: t1, ok: false, means: {} }]) {
        const jumped =
            ok && prev !== null && ACCELS.some(a => norm(means[a].map((x, i) => x - prev![a][i])) > STEP_MAX);
        if (runStart !== null && (!ok || jumped)) {
            runs.push([runStart, t]);
            runStart = null;
        }
        if (ok && runStart === null) runStart = t;
        prev = ok ? means : null;
    }

    const poses: Pose[] = [];
    for (const [ra, rb] of runs) {
        const a = ra + EDGE_S;
        const b = rb - EDGE_S;
        if (b - a < MIN_POSE_S) continue;
        const pose: Pose = { startS: a, endS: b, mean: {} };
        for (const name of Object.keys(data)) {
            const vals = inRange(name, a, b);
            if (vals.length) pose.mean[name as Accel | 'magn'] = meanVec(vals);
        }
        const mid = (a + b) / 2;
        const drift = Math.max(
            ...ACCELS.map(s => {
                const h1 = meanVec(inRange(s, a, mid));
                const h2 = meanVec(inRange(s, mid, b));
                return norm(h1.map((x, i) => x - h2[i]));
            }),
        );
        if (drift < DRIFT_MAX) poses.push(pose);
    }
    return poses;
}

export function distinctOrientations(poses: Pose[], sensor: Accel = 'accel_alpha'): number {
    const dirs: Vec[] = [];
    for (const p of poses) {
        const g = p.mean[sensor]!;
        if (dirs.every(d => angleDeg(g, d) > SAME_POSE_DEG)) dirs.push(g);
    }
    return dirs.length;
}

function coverage(vectors: Vec[]): [number, number][] {
    const units = vectors.map(v => v.map(x => x / norm(v)));
    return [0, 1, 2].map(i => [Math.min(...units.map(u => u[i])), Math.max(...units.map(u => u[i]))]);
}

// ---------------------------------------------------------------- accelerometer fit

export interface AccelFit {
    model: 'bias+scale' | 'bias';
    bias: Vec;
    scale: Vec;
    rms_error_before: number;
    rms_error_after: number;
}

const applyAccel = (p: { bias: Vec; scale: Vec }, v: Vec) => v.map((x, i) => p.scale[i] * (x - p.bias[i]));

function fitAccel(means: Vec[], full: boolean): AccelFit {
    let params = full ? [0, 0, 0, 1, 1, 1] : [0, 0, 0];
    const unpack = (x: Vec) => ({ bias: x.slice(0, 3), scale: full ? x.slice(3, 6) : [1, 1, 1] });
    const residuals = (x: Vec) => means.map(m => norm(applyAccel(unpack(x), m)) - G);
    for (let it = 0; it < 50; it++) {
        const r = residuals(params);
        const jac = params.map((_, j) => {
            const xp = [...params];
            xp[j] += 1e-6;
            return residuals(xp).map((a, i) => (a - r[i]) / 1e-6);
        });
        const step = lstsq(transpose(jac), r.map(x => -x));
        params = params.map((x, i) => x + step[i]);
        if (Math.max(...step.map(Math.abs)) < 1e-10) break;
    }
    const p = unpack(params);
    const after = means.map(m => norm(applyAccel(p, m)) - G);
    return {
        model: full ? 'bias+scale' : 'bias',
        bias: p.bias.map(x => round(x, 6)),
        scale: p.scale.map(x => round(x, 6)),
        rms_error_before: round(Math.sqrt(fmean(means.map(m => (norm(m) - G) ** 2))), 4),
        rms_error_after: round(Math.sqrt(fmean(after.map(e => e * e))), 4),
    };
}

// ---------------------------------------------------------------- magnetometer fit

export interface MagnFit {
    model: 'ellipsoid' | 'sphere';
    offset: Vec;
    matrix: Mat;
    field_uT: number;
    direction_spread: number;
    samples: number;
    spread_before: number;
    spread_after: number;
    inclination_deg?: number;
    inclination_rms_deg?: number;
}

const applyMagn = (p: { offset: Vec; matrix: Mat }, v: Vec) =>
    matvec(
        p.matrix,
        v.map((x, i) => x - p.offset[i]),
    );

function spreadRatio(points: Vec[]): number {
    const c = meanVec(points);
    const cov = [0, 1, 2].map(i => [0, 1, 2].map(j => fmean(points.map(p => (p[i] - c[i]) * (p[j] - c[j])))));
    const w = eigSym3(cov)[0].map(x => Math.max(x, 0));
    return Math.max(...w) > 0 ? Math.sqrt(Math.min(...w) / Math.max(...w)) : 0;
}

function fitSphere(points: Vec[]): [Vec, Mat, number] {
    const rows = points.map(([x, y, z]) => [2 * x, 2 * y, 2 * z, 1]);
    const rhs = points.map(([x, y, z]) => x * x + y * y + z * z);
    const [a, b, c, d] = lstsq(rows, rhs);
    return [
        [a, b, c],
        [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
        ],
        Math.sqrt(d + a * a + b * b + c * c),
    ];
}

function fitEllipsoid(points: Vec[]): [Vec, Mat, number] {
    const c0 = meanVec(points);
    const s0 = fmean(points.map(p => norm(p.map((x, i) => x - c0[i]))));
    const pts = points.map(p => p.map((x, i) => (x - c0[i]) / s0));
    const rows = pts.map(([x, y, z]) => [x * x, y * y, z * z, 2 * x * y, 2 * x * z, 2 * y * z, 2 * x, 2 * y, 2 * z]);
    const [a, b, c, d, e, f, g, h, i] = lstsq(
        rows,
        rows.map(() => 1),
    );
    const m = [
        [a, d, e],
        [d, b, f],
        [e, f, c],
    ];
    const centre = solve(m, [g, h, i]).map(x => -x);
    const k = 1 + centre.reduce((s, cr, r) => s + cr * m[r].reduce((t, x, j) => t + x * centre[j], 0), 0);
    const mn = m.map(row => row.map(x => x / k));
    const w = sqrtmSym3(mn);
    const prod = eigSym3(mn)[0].reduce((p, x) => p * x, 1);
    const radius = s0 * prod ** (-1 / 6);
    const matrix = w.map(row => row.map(x => (x * radius) / s0));
    const offset = c0.map((x, r) => x + s0 * centre[r]);
    return [offset, matrix, radius];
}

function fitMagn(samples: Vec[]): MagnFit {
    const step = Math.max(1, Math.floor(samples.length / MAGN_MAX_POINTS));
    const pts = samples.filter((_, i) => i % step === 0);
    const ratio = spreadRatio(pts);
    let model: MagnFit['model'] = ratio >= MAGN_MIN_SPREAD ? 'ellipsoid' : 'sphere';
    let fit: [Vec, Mat, number];
    try {
        fit = model === 'ellipsoid' ? fitEllipsoid(pts) : fitSphere(pts);
    } catch {
        model = 'sphere';
        fit = fitSphere(pts);
    }
    const [offset, matrix, radius] = fit;
    const before = pts.map(norm);
    const after = pts.map(v => norm(applyMagn({ offset, matrix }, v)));
    return {
        model,
        offset: offset.map(x => round(x, 4)),
        matrix: matrix.map(r => r.map(x => round(x, 6))),
        field_uT: round(radius, 3),
        direction_spread: round(ratio, 3),
        samples: pts.length,
        spread_before: round(pstdev(before) / fmean(before), 4),
        spread_after: round(pstdev(after) / fmean(after), 4),
    };
}

// ---------------------------------------------------------------- sensor alignment

function rodrigues(w: Vec): Mat {
    const th = norm(w);
    if (th < 1e-12)
        return [
            [1, -w[2], w[1]],
            [w[2], 1, -w[0]],
            [-w[1], w[0], 1],
        ];
    const [kx, ky, kz] = w.map(x => x / th);
    const c = Math.cos(th);
    const s = Math.sin(th);
    const v = 1 - c;
    return [
        [c + kx * kx * v, kx * ky * v - kz * s, kx * kz * v + ky * s],
        [ky * kx * v + kz * s, c + ky * ky * v, ky * kz * v - kx * s],
        [kz * kx * v - ky * s, kz * ky * v + kx * s, c + kz * kz * v],
    ];
}

let AXIS_ROTATIONS: Mat[] | null = null;
/** The 24 rotations that map axes onto axes, in the order Python's itertools gives them. */
function axisRotations(): Mat[] {
    if (AXIS_ROTATIONS) return AXIS_ROTATIONS;
    const perms = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    const out: Mat[] = [];
    for (const perm of perms) {
        for (const s0 of [1, -1])
            for (const s1 of [1, -1])
                for (const s2 of [1, -1]) {
                    const signs = [s0, s1, s2];
                    const m = [0, 1, 2].map(() => [0, 0, 0]);
                    for (let i = 0; i < 3; i++) m[i][perm[i]] = signs[i];
                    const det =
                        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
                        m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
                        m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
                    if (det > 0) out.push(m);
                }
    }
    return (AXIS_ROTATIONS = out);
}

function gaussNewton(residuals: (x: Vec) => Vec, x0: Vec, iters = 50): [Vec, Vec] {
    let x = [...x0];
    for (let it = 0; it < iters; it++) {
        const r = residuals(x);
        const cols = x.map((_, j) => {
            const xp = [...x];
            xp[j] += 1e-6;
            return residuals(xp).map((a, i) => (a - r[i]) / 1e-6);
        });
        let step: Vec;
        try {
            step = lstsq(transpose(cols), r.map(v => -v));
        } catch {
            break;
        }
        x = x.map((a, i) => a + step[i]);
        if (Math.max(...step.map(Math.abs)) < 1e-10) break;
    }
    return [x, residuals(x)];
}

function fitRotation(residualFor: (r: Mat, extra: Vec) => Vec, nExtra = 0): { cost: number; r: Mat; extra: Vec; resid: Vec } {
    let best: { cost: number; r: Mat; extra: Vec; resid: Vec } | null = null;
    for (const r0 of axisRotations()) {
        const res = (x: Vec) => residualFor(matmul(r0, rodrigues(x.slice(0, 3))), x.slice(3));
        const [x, r] = gaussNewton(res, new Array(3 + nExtra).fill(0));
        const cost = r.reduce((s, v) => s + v * v, 0);
        if (!best || cost < best.cost) best = { cost, r: matmul(r0, rodrigues(x.slice(0, 3))), extra: x.slice(3), resid: r };
    }
    return best!;
}

/** Describe a near axis-aligned rotation, e.g. 'x=-y, y=x, z=z' (target axis = source axis). */
export function axisMapping(r: Mat): string {
    return [0, 1, 2]
        .map(i => {
            let j = 0;
            for (let k = 1; k < 3; k++) if (Math.abs(r[i][k]) > Math.abs(r[i][j])) j = k;
            return `${'xyz'[i]}=${r[i][j] < 0 ? '-' : ''}${'xyz'[j]}`;
        })
        .join(', ');
}

function rotationFromAxisAlignedDeg(r: Mat): number {
    const dotM = (a: Mat) => a.reduce((s, row, i) => s + row.reduce((t, x, j) => t + x * r[i][j], 0), 0);
    const best = axisRotations().reduce((b, a) => (dotM(a) > dotM(b) ? a : b));
    return deg(Math.acos(clamp1((dotM(best) - 1) / 2)));
}

function fitBetaToAlpha(pairs: [Vec, Vec][]): [Mat, number] {
    const { cost, r } = fitRotation(rot => pairs.flatMap(([gb, ga]) => matvec(rot, gb).map((v, i) => v - ga[i])));
    return [r, deg(Math.sqrt(cost / Math.max(1, pairs.length)))];
}

function fitMagnToAlpha(pairs: [Vec, Vec][]): [Mat, number, number] {
    const { r, extra, resid } = fitRotation(
        (rot, ex) => pairs.map(([b, d]) => matvec(rot, b).reduce((s, x, i) => s + x * d[i], 0) - ex[0]),
        1,
    );
    const inc = deg(Math.asin(clamp1(extra[0])));
    const spread = resid.map(v => deg(Math.asin(clamp1(v + extra[0]))) - inc);
    return [r, inc, Math.sqrt(fmean(spread.map(x => x * x)))];
}

// ---------------------------------------------------------------- calibrate

export interface CalibrationResult {
    /** The calibration file's contents, as ddl_calibrate.py writes them. */
    json: Record<string, unknown>;
    /** What was found, line by line, as ddl_calibrate.py prints it. */
    report: string[];
    /** Lines of the report that are warnings. */
    warnings: string[];
    poses: Pose[];
    orientations: number;
}

const fmt = (v: Vec, nd = 3) => `[${v.map(x => x.toFixed(nd)).join(', ')}]`;

/** Fit a calibration from one or more logs. Throws CalibrationFitError if they can't give one. */
export function calibrate(logs: DdlLog[], names: string[], created = new Date()): CalibrationResult {
    const report: string[] = [];
    const warnings: string[] = [];
    const warn = (line: string) => {
        report.push(line);
        warnings.push(line.trim().replace(/^warning: /, ''));
    };
    const poses = logs.flatMap(stillPoses);
    const cal: Record<string, unknown> = {
        version: 1,
        created: created.toISOString().slice(0, 19) + '+00:00',
        logs: names,
        gravity: G,
        units: { accel: 'm/s^2', magn: 'uT' },
    };

    report.push(`Still poses: ${poses.length}`);
    poses.forEach((p, i) =>
        report.push(
            `  ${String(i + 1).padStart(2)}. ${p.startS.toFixed(2).padStart(7)}-${p.endS.toFixed(2).padStart(7)} s  ` +
                ACCELS.map(a => `${a} |a| ${norm(p.mean[a]!).toFixed(3).padStart(6)}`).join('  '),
        ),
    );

    const nOrient = poses.length ? Math.min(...ACCELS.map(a => distinctOrientations(poses, a))) : 0;
    report.push(`Distinct orientations: ${nOrient}`);
    if (nOrient < 4) {
        throw new CalibrationFitError(
            `need at least 4 distinct still orientations (7 or more for scale); found ${nOrient}. ` +
                'Hold the disc still for 3-5 s in each of 7 orientations.',
            report,
        );
    }
    const fits = {} as Record<Accel, AccelFit>;
    for (const a of ACCELS) {
        const means = poses.map(p => p.mean[a]!);
        const weak = coverage(means).flatMap(([lo, hi], i) =>
            lo > -0.7 || hi < 0.7 ? [`${'xyz'[i]}${lo > -0.7 ? '-' : ''}${hi < 0.7 ? '+' : ''}`] : [],
        );
        const full = nOrient >= MIN_SCALE_POSES && !weak.length;
        const res = fitAccel(means, full);
        cal[a] = res;
        fits[a] = res;
        report.push(
            `${a}: bias ${fmt(res.bias)} m/s^2, scale ${fmt(res.scale, 4)}; ` +
                `|a| error ${res.rms_error_before.toFixed(3)} -> ${res.rms_error_after.toFixed(3)} m/s^2 rms`,
        );
        if (!full) {
            const why = weak.length
                ? `gravity never pointed well along ${weak.join(', ')}`
                : `only ${nOrient} orientations, ${MIN_SCALE_POSES} needed`;
            warn(`  warning: ${why}; fitted the bias only (scale held at 1)`);
        }
    }

    const unit = (v: Vec) => v.map(x => x / norm(v));
    const down = poses.map(p => unit(applyAccel(fits.accel_alpha, p.mean.accel_alpha!).map(x => -x)));
    if (nOrient >= 3) {
        const pairs = poses.map((p, k): [Vec, Vec] => [unit(applyAccel(fits.accel_beta, p.mean.accel_beta!)), down[k].map(x => -x)]);
        const [r, rms] = fitBetaToAlpha(pairs);
        cal.beta_to_alpha = {
            matrix: r.map(row => row.map(x => round(x, 6))),
            axes: axisMapping(r),
            off_axis_deg: round(rotationFromAxisAlignedDeg(r), 2),
            rms_deg: round(rms, 3),
        };
        report.push(
            `accel_beta -> accel_alpha frame: ${axisMapping(r)} ` +
                `(plus ${rotationFromAxisAlignedDeg(r).toFixed(2)} deg mounting error), fit ${rms.toFixed(2)} deg rms`,
        );
    }

    const magn = logs.flatMap(l => l.records.filter(r => sensorName(r.sensorId) === 'magn' && r.values.length === 3).map(r => r.values));
    if (magn.length < 200) {
        warn('warning: too few magnetometer samples; magnetometer not calibrated');
    } else {
        const res = fitMagn(magn);
        cal.magn = res;
        report.push(
            `magn: ${res.model} fit, offset ${fmt(res.offset, 2)} uT, field ${res.field_uT.toFixed(1)} uT; ` +
                `|B| spread ${(100 * res.spread_before).toFixed(1)}% -> ${(100 * res.spread_after).toFixed(1)}%`,
        );
        if (res.model === 'sphere') {
            warn(
                `  warning: samples cover too few directions (spread ${res.direction_spread.toFixed(2)}) ` +
                    'for a soft-iron fit; turn the disc through every direction',
            );
        }
        if (!(res.field_uT >= 20 && res.field_uT <= 70)) {
            warn("  warning: field strength is outside the Earth's 25-65 uT; metal nearby?");
        }
        const pairs = poses.flatMap((p, k): [Vec, Vec][] => (p.mean.magn ? [[unit(applyMagn(res, p.mean.magn)), down[k]]] : []));
        if (nOrient >= 4 && pairs.length >= 4) {
            const [r, inc, rms] = fitMagnToAlpha(pairs);
            cal.magn_to_alpha = {
                matrix: r.map(row => row.map(x => round(x, 6))),
                axes: axisMapping(r),
                off_axis_deg: round(rotationFromAxisAlignedDeg(r), 2),
            };
            res.inclination_deg = round(inc, 2);
            res.inclination_rms_deg = round(rms, 3);
            report.push(
                `magn -> accel_alpha frame: ${axisMapping(r)} ` +
                    `(plus ${rotationFromAxisAlignedDeg(r).toFixed(2)} deg mounting error)`,
            );
            report.push(
                `  field inclination ${inc.toFixed(1)} deg, consistent to ${rms.toFixed(2)} deg rms over the still poses ` +
                    '(smaller is better)',
            );
        }
    }
    return { json: cal, report, warnings, poses, orientations: nOrient };
}
