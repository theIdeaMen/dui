/**
 * Tilt of the disc and its flight path, from the accelerometers and the
 * magnetometer. The DataDisc has no gyroscope, so this is an estimate.
 *
 * Orientation. While the disc is still, the accelerometers give "up" and the
 * magnetometer gives magnetic north: that fixes the orientation completely.
 * Once it moves, the orientation is carried forward with the spin measured by
 * the accelerometers (spin.ts) and kept in step with Earth's field as the
 * magnetometer sees it. In flight the accelerometers feel lift and drag, not
 * gravity, so only the magnetometer says how the disc is tilted. It fixes two
 * of the three angles; the third, a turn about the direction of Earth's
 * field, can't be seen by it. The accelerometers fill that in while the disc
 * spins fast: when its axis turns (wobble, or turning over in flight), the
 * two accelerometers feel it along z in opposite directions, once per
 * revolution (precession() below). During the throw itself, before the disc
 * spins, nothing measures that third angle: it is held at its last known
 * value. Where the field is steep (dip of 60° or more, as across most of
 * North America and Europe) that angle is mostly a change of heading, which
 * turns the disc and its velocity together, so bank and nose are still
 * fairly well measured.
 *
 * The hold before the throw. Since firmware 06c6174 the disc asks for a
 * still start: held steady for 1 s (still-start.ts) before the LED stops
 * being solid. Averaged over that hold, gravity gives the tilt to about 0.1°
 * and the field gives the heading to about 0.03°, far better than any single
 * moment. The orientation is set afresh from the last such hold before the
 * throw (not the first: the thrower may walk around in between), and carried
 * from there through the reach-back and the throw.
 *
 * Path. The acceleration at the centre, turned into world axes with that
 * orientation and with gravity taken off, is integrated twice from the last
 * still moment before release (when the speed is known to be zero).
 *
 * World axes: x toward magnetic north (or an arbitrary level direction without
 * a magnetometer), y to its left, z up.
 *
 * No browser APIs: this runs in Node tests and in a native app alike.
 */
import type { LogSummary, SensorSeries } from '../ddl/analysis';
import { ACCEL_SEPARATION_M, BASELINE, G, Z_UP } from './geometry';
import { GRID_HZ, type Motion, smooth } from './spin';
import { type Stretch, findStillStart, lastHoldBefore } from './still-start';

export type Vec3 = [number, number, number];
/** Unit quaternion [w, x, y, z], turning body axes into world axes. */
type Quat = [number, number, number, number];

/** How fast the orientation follows the accelerometers while still, and while held steady, 1/s. */
const GAIN_REST = 10;
const GAIN_STEADY = 4;
/** How fast the tilt follows the magnetometer, 1/s: while still, in the throw, in flight. */
const GAIN_MAGN = { rest: 4, moving: 30, flight: 2 };
/** Spin needed to measure the axis turning, rev/s. */
const PRECESSION_MIN_RPS = 3;
/** Half the window over which the axis's turning is taken as steady, s. */
const PRECESSION_HALF_S = 0.1;
/** Share of the spin angle error the magnetometer corrects at each sample. */
const GAIN_PHASE = 0.3;
/** The path starts at the last steady moment, at most this long before the pull. */
const MAX_WINDUP_S = 1;
const MIN_HELD_S = 0.1;
/** How far from the expected landing height still counts as a fit, m. */
const HEIGHT_SLACK_M = 0.5;

export interface MagnetometerCalibration {
    /** The board's own field (hard iron), in the magnetometer's units. */
    offset: Vec3;
    /** Earth's field strength, in the same units. */
    strength: number;
    /** Angle of the field below level, degrees, from the first still moment. */
    dipDeg: number | null;
}

export interface FlightPath {
    /** Grid indexes into Motion.time: release and landing. */
    releaseIndex: number;
    landingIndex: number;
    /** Seconds, from release to landing. */
    time: number[];
    /** Metres from the release point: along the throw, to its left, up. */
    forward: number[];
    left: number[];
    up: number[];
    /** m/s. */
    speed: number[];
    releaseSpeed: number;
    /** Angle of the release velocity above level, degrees. */
    launchDeg: number;
    /** Compass bearing of the throw from magnetic north, degrees clockwise; null without a magnetometer. */
    headingDeg: number | null;
    /** Horizontal distance from release to landing, metres. */
    distance: number;
    /** Left (+) or right (−) of the release direction at landing, metres. */
    lateral: number;
    /** Highest point above the release, metres. */
    maxHeight: number;
    /** Height at landing relative to release, metres (expect about −1). */
    landingHeight: number;
    /** When integration started (the last still moment), seconds. */
    startS: number;
    /** True when the path starts at the pull, leaving out a run-up. */
    fromPull: boolean;
    /** The turn about Earth's field that makes the disc land as expected, degrees (see estimateFlight). */
    turnDeg: number;
}

export interface ReleaseTilt {
    /** Left side down (+) or right side down (−), seen from behind, degrees. */
    bankDeg: number;
    /** Front edge up (+) or down (−), degrees. */
    noseDeg: number;
    /** Hyzer when the edge the spin carries forward is down. Null if the spin direction is unknown. */
    kind: 'hyzer' | 'anhyzer' | 'flat' | null;
}

export interface TiltAndPath {
    /** The disc's top side in world axes, per grid sample; NaN where unknown. */
    normal: { x: number[]; y: number[]; z: number[] };
    /** Angle between the disc and level, degrees; NaN where unknown. */
    tiltDeg: number[];
    /** Relative to the direction of the throw (see ReleaseTilt), during the throw only; NaN elsewhere. */
    bankDeg: number[];
    noseDeg: number[];
    /** Where the tilt in flight comes from: the magnetometer, or only known while still. */
    tiltFrom: 'magnetometer' | 'rest' | null;
    release: ReleaseTilt | null;
    path: FlightPath | null;
    magnetometer: MagnetometerCalibration | null;
    /**
     * The last 1 s steady hold before the throw, which sets the orientation
     * (null if there is none, or no throw). See still-start.ts.
     */
    hold: Stretch | null;
    /** When the firmware's LED would have stopped being solid; null if never. */
    stillStartS: number | null;
    notes: string[];
}

export interface FlightOptions {
    /** How far above where it lands the disc leaves the hand, metres. */
    releaseHeightM?: number;
    /** Which way the board faces in the disc (geometry.ts); synthetic throws are built board up. */
    zUp?: 1 | -1;
    /**
     * The magnetometer is already corrected by the board's calibration file
     * (hard and soft iron): if the log doesn't turn the disc enough to fit its
     * offset, take it as zero.
     */
    magnCalibrated?: boolean;
}

export function estimateFlight(summary: LogSummary, motion: Motion, opts: FlightOptions = {}): TiltAndPath {
    const { releaseHeightM = 1, zUp = Z_UP, magnCalibrated = false } = opts;
    const { time, rest, flight } = motion;
    const centre = toOneG(motion.centre, rest);
    const n = time.length;
    const notes: string[] = [];
    const nan = () => new Array<number>(n).fill(NaN);
    const out: TiltAndPath = {
        normal: { x: nan(), y: nan(), z: nan() },
        tiltDeg: nan(),
        bankDeg: nan(),
        noseDeg: nan(),
        tiltFrom: null,
        release: null,
        path: null,
        magnetometer: null,
        hold: null,
        stillStartS: null,
        notes,
    };
    const stillStart = findStillStart(summary);
    out.stillStartS = stillStart?.reachedS ?? null;
    const hold = stillStart && flight ? lastHoldBefore(stillStart, flight.releaseS) : null;
    out.hold = hold;

    const magn = summary.sensors.find(s => s.name === 'magn');
    // Fit from the log when it can: a calibration file from another day may
    // not fit this log (calibration-check.ts says so).
    let cal = magn ? (calibrateMagnetometer(magn) ?? (magnCalibrated ? calibratedField(magn) : null)) : null;
    if (!magn) notes.push('There is no magnetometer in this log, so the tilt in flight can’t be measured.');
    else if (!cal)
        notes.push(
            'The magnetometer can’t be calibrated from this log: turn the disc over in your hand before or ' +
                'after the throw so it sees Earth’s field from all sides, or open the disc’s calibration file. Without it ' +
                'the tilt in flight isn’t measured.',
        );
    if (cal && flight && motion.direction === 0) {
        notes.push('The direction of spin isn’t known, so the magnetometer can’t follow the disc in flight.');
        cal = null;
    }

    const held = steadyMask(motion, centre);
    const iInit = held.findIndex((r, i) => r && Number.isFinite(centre.x[i]));
    if (iInit < 0) {
        notes.push('The disc is never held still in this log, so its tilt and path can’t be worked out.');
        return out;
    }

    // Starting orientation, from "up" and (if calibrated) magnetic north.
    const up0 = norm([centre.x[iInit], centre.y[iInit], centre.z[iInit]]);
    let field: Vec3 | null = null;
    let north0: Vec3;
    let mi = 0; // next magnetometer sample
    const mt = magn?.time ?? [];
    if (cal && magn) {
        const k = nearest(mt, time[iInit]);
        const b = sub([magn.x[k], magn.y[k], magn.z[k]], cal.offset);
        const h = sub(b, scale(up0, dot(b, up0)));
        north0 = norm(h);
        field = [Math.hypot(...h), 0, dot(b, up0)];
        cal.dipDeg = (Math.atan2(-field[2], field[0]) * 180) / Math.PI;
        while (mi < mt.length && mt[mi] < time[iInit]) mi++;
    } else {
        const x: Vec3 = [1, 0, 0];
        north0 = norm(sub(x, scale(up0, dot(x, up0))));
    }
    let q = fromAxes(north0, cross(up0, north0), up0);
    out.tiltFrom = cal ? 'magnetometer' : 'rest';
    out.magnetometer = cal;

    // Indexes of the hold before the throw: the orientation is set from it at its end.
    const toIndex = (t: number) => Math.round((t - time[0]) * GRID_HZ);
    const iHoldEnd = hold ? Math.min(n - 1, toIndex(hold.endS)) : -1;
    const iHoldStart = hold ? Math.max(0, toIndex(hold.startS)) : -1;

    const inFlight = (i: number) => !!flight && time[i] >= flight.releaseS && time[i] <= flight.landingS + 0.1;
    const turning = precession(motion);
    // Acceleration at the centre in world axes, gravity removed.
    const acc = { x: nan(), y: nan(), z: nan() };
    const dt = 1 / GRID_HZ;
    let lastMagT = -Infinity;

    for (let i = iInit; i < n; i++) {
        if (i === iHoldEnd && cal && magn) {
            const a = holdAttitude(centre, magn, cal, time[iHoldStart], time[iHoldEnd], iHoldStart, iHoldEnd);
            if (a) {
                q = a.q;
                field = a.field;
                cal.dipDeg = a.dipDeg;
            }
        }
        const fb: Vec3 = [centre.x[i], centre.y[i], centre.z[i]];
        const fOk = fb.every(Number.isFinite);
        const wz = Number.isFinite(motion.rps[i]) ? 2 * Math.PI * motion.rps[i] : 0;

        // While still or held steady, "up" is what the accelerometers read.
        if ((rest[i] || held[i]) && fOk && !inFlight(i)) {
            const e = cross(norm(fb), rotateInv(q, [0, 0, 1]));
            q = turnBody(q, scale(e, (rest[i] ? GAIN_REST : GAIN_STEADY) * dt));
        }

        // Magnetometer samples up to the next grid point.
        while (cal && field && magn && mi < mt.length && mt[mi] < time[i] + dt) {
            const tm = mt[mi];
            const bm = sub([magn.x[mi], magn.y[mi], magn.z[mi]], cal.offset);
            mi++;
            if (!bm.every(Number.isFinite) || tm < time[i]) continue;
            const ahead = wz * (tm - time[i]);
            const expect = () => rotZ(rotateInv(q, field!), -ahead);

            // Spin angle: turn about the board's z until the field lines up across the board.
            const be = expect();
            if (Math.hypot(bm[0], bm[1]) > 0.1 * cal.strength && Math.hypot(be[0], be[1]) > 0.1 * cal.strength) {
                const d = wrap(Math.atan2(bm[1], bm[0]) - Math.atan2(be[1], be[0]));
                q = turnBody(q, [0, 0, -GAIN_PHASE * d]);
            }
            // Tilt: turn about the board's x and y toward the measured field.
            const e = cross(norm(bm), norm(expect()));
            const step = Math.min(0.05, tm - lastMagT);
            lastMagT = tm;
            const gain = inFlight(i) ? GAIN_MAGN.flight : rest[i] ? GAIN_MAGN.rest : GAIN_MAGN.moving;
            if (Number.isFinite(step)) q = turnBody(q, [gain * step * e[0], gain * step * e[1], 0]);
        }

        const nz = rotate(q, [0, 0, zUp]);
        if (cal || rest[i] || held[i]) {
            out.normal.x[i] = nz[0];
            out.normal.y[i] = nz[1];
            out.normal.z[i] = nz[2];
            out.tiltDeg[i] = (Math.acos(Math.min(1, Math.abs(nz[2]))) * 180) / Math.PI;
        }
        if (fOk) {
            const fw = rotate(q, fb);
            acc.x[i] = fw[0];
            acc.y[i] = fw[1];
            acc.z[i] = fw[2] - G;
        }

        const wx = Number.isFinite(turning.x[i]) ? turning.x[i] : 0;
        const wy = Number.isFinite(turning.y[i]) ? turning.y[i] : 0;
        q = turnBody(q, [wx * dt, wy * dt, wz * dt]);
    }

    if (!flight) return out;
    // Without the magnetometer, a spin rate a few percent off soon turns drag
    // into a sideways push: the path would be made up.
    if (!cal) {
        notes.push('Without a calibrated magnetometer the flight path isn’t worked out either.');
        return out;
    }
    const iRelease = Math.round((flight.releaseS - time[0]) * GRID_HZ);
    const iLanding = Math.min(n - 1, Math.round((flight.landingS - time[0]) * GRID_HZ));
    // The pull: back from its peak, in the 0.3 s before release, to the last
    // moment the disc felt under 2 g.
    const mag = (i: number) => Math.hypot(centre.x[i], centre.y[i], centre.z[i]);
    const limit = Math.max(iInit, iRelease - GRID_HZ);
    let iPull = iRelease;
    for (let i = iRelease; i > Math.max(limit, iRelease - 0.3 * GRID_HZ); i--) if (mag(i) > mag(iPull)) iPull = i;
    while (iPull > limit && !(mag(iPull) < 2 * G)) iPull--;
    // Start where the disc was last held steady, if that was just before the
    // pull. Further back, the hand was probably moving (a run-up or an x-step
    // can look steady for a moment), so start at the pull and leave out the
    // speed the disc had then.
    // A moment counts only inside a steady stretch of MIN_HELD_S: in a walk the
    // disc looks steady for a few hundredths of a second each step.
    const heldFor = (i: number) => {
        let a = i;
        let b = i;
        while (a > 0 && held[a - 1]) a--;
        while (b < n - 1 && held[b + 1]) b++;
        return (b - a + 1) / GRID_HZ;
    };
    let iStart = iPull;
    while (iStart > iInit && !(held[iStart] && heldFor(iStart) >= MIN_HELD_S) && iPull - iStart < MAX_WINDUP_S * GRID_HZ)
        iStart--;
    const fromPull = !(held[iStart] && heldFor(iStart) >= MIN_HELD_S);
    if (fromPull) {
        iStart = iPull;
        notes.push(
            'The disc isn’t held steady just before the throw (a run-up or an x-step?), so the path starts at ' +
                'the pull and leaves out the speed the disc already had: speed and distance are too low.',
        );
    }

    // Integrate from rest, with the orientation turned by `turn` (see below).
    const fly = (turn: Quat) => {
        const v: Vec3 = [0, 0, 0];
        const p: Vec3 = [0, 0, 0];
        const vs: Vec3[] = [];
        const ps: Vec3[] = [];
        let a: Vec3 = [0, 0, 0];
        for (let i = iStart; i <= iLanding; i++) {
            if (Number.isFinite(acc.x[i])) {
                const f = rotate(turn, [acc.x[i], acc.y[i], acc.z[i] + G]);
                a = [f[0], f[1], f[2] - G];
            }
            for (let k = 0; k < 3; k++) {
                v[k] += a[k] * dt;
                p[k] += v[k] * dt;
            }
            if (i >= iRelease) {
                vs.push([...v]);
                ps.push([...p]);
            }
        }
        return { vs, ps };
    };
    // The magnetometer can't see a turn about Earth's field, and nothing else
    // measures it before the disc spins: the orientation through the throw can
    // be off by such a turn. It changes how steeply the disc leaves the hand
    // and how much its lift holds it up, so it decides how far the disc drops.
    // Take the smallest turn that lands the disc releaseHeightM below release.
    let turn: Quat = [1, 0, 0, 0];
    let turnDeg = 0;
    if (field) {
        const axis = norm(field);
        const turned = (d: number) => axisAngle(axis, (d * Math.PI) / 180);
        const miss = (d: number) => {
            const { ps } = fly(turned(d));
            return ps[ps.length - 1][2] - ps[0][2] + releaseHeightM;
        };
        // Release heights vary, so a landing within HEIGHT_SLACK_M of the
        // expected height fits. Of each run of turns that fit, take the one
        // closest to no turn at all.
        const fits = Array.from({ length: 360 }, (_, k) => Math.abs(miss(k - 180)) <= HEIGHT_SLACK_M);
        const roots: number[] = [];
        if (fits.every(Boolean)) roots.push(0);
        else
            for (let k = 0; k < 360; k++) {
                if (!fits[k] || fits[(k + 359) % 360]) continue;
                let end = k;
                while (fits[(end + 1) % 360]) end++;
                const run = Array.from({ length: end - k + 1 }, (_, j) => ((k + j) % 360) - 180);
                roots.push(run.reduce((best, d) => (Math.abs(d) < Math.abs(best) ? d : best)));
            }
        // Several fit (a steeper launch can make up for more tilt). Discs leave
        // the hand near level, so take the one with the least tilt and launch angle.
        const unlikeliness = (d: number) => {
            const q = turned(d);
            const nv = rotate(q, [out.normal.x[iRelease], out.normal.y[iRelease], out.normal.z[iRelease]]);
            const v0 = fly(q).vs[0];
            const tiltR = Math.acos(Math.min(1, Math.abs(nv[2])));
            const launch = Math.atan2(v0[2], Math.hypot(v0[0], v0[1]));
            return tiltR ** 2 + launch ** 2;
        };
        if (roots.length) {
            turnDeg = roots.reduce((best, d) => (unlikeliness(d) < unlikeliness(best) ? d : best));
            turn = turned(turnDeg);
        } else {
            notes.push(
                `No orientation lands the disc ${releaseHeightM} m below where it left the hand, so the tilt ` +
                    'and path are less certain than usual.',
            );
        }
    }
    const { vs, ps } = fly(turn);
    if (turnDeg !== 0) {
        for (let i = iStart; i < n; i++) {
            const nv = rotate(turn, [out.normal.x[i], out.normal.y[i], out.normal.z[i]]);
            if (!nv.every(Number.isFinite)) continue;
            out.normal.x[i] = nv[0];
            out.normal.y[i] = nv[1];
            out.normal.z[i] = nv[2];
            out.tiltDeg[i] = (Math.acos(Math.min(1, Math.abs(nv[2]))) * 180) / Math.PI;
        }
    }
    const v0 = vs[0];
    const horizontal = Math.hypot(v0[0], v0[1]);
    if (horizontal < 1) {
        notes.push('The disc hardly moves forward at release, so the flight path isn’t worked out.');
        return out;
    }
    const fwd: Vec3 = [v0[0] / horizontal, v0[1] / horizontal, 0];
    const left: Vec3 = [-fwd[1], fwd[0], 0];
    const p0 = ps[0];
    const rel = ps.map(q => sub(q, p0));
    const path: FlightPath = {
        releaseIndex: iRelease,
        landingIndex: iLanding,
        time: vs.map((_, k) => time[iRelease + k]),
        forward: rel.map(r => dot(r, fwd)),
        left: rel.map(r => dot(r, left)),
        up: rel.map(r => r[2]),
        speed: vs.map(v => Math.hypot(...v)),
        releaseSpeed: Math.hypot(...v0),
        launchDeg: (Math.atan2(v0[2], horizontal) * 180) / Math.PI,
        headingDeg: cal ? (((Math.atan2(-fwd[1], fwd[0]) * 180) / Math.PI + 360) % 360) : null,
        distance: 0,
        lateral: 0,
        maxHeight: 0,
        landingHeight: 0,
        startS: time[iStart],
        fromPull,
        turnDeg,
    };
    const last = rel.length - 1;
    path.distance = Math.hypot(rel[last][0], rel[last][1]);
    path.lateral = path.left[last];
    path.maxHeight = Math.max(0, ...path.up);
    path.landingHeight = path.up[last];
    // A disc ends up off to the side by a fraction of how far it flies. Much
    // more means the orientation went wrong somewhere (long flights add up
    // small errors fastest).
    if (Math.abs(path.lateral) > 0.4 * Math.abs(path.forward[last])) {
        notes.push('This path curves further sideways than a disc can, so treat the path and tilt as unreliable.');
    }
    out.path = path;

    // Bank and nose, relative to the direction of the throw, from the start of the throw to landing.
    for (let i = iStart; i <= iLanding; i++) {
        const nv: Vec3 = [out.normal.x[i], out.normal.y[i], out.normal.z[i]];
        if (!nv.every(Number.isFinite)) continue;
        out.bankDeg[i] = (Math.atan2(dot(nv, left), nv[2]) * 180) / Math.PI;
        out.noseDeg[i] = (Math.atan2(-dot(nv, fwd), nv[2]) * 180) / Math.PI;
    }
    if (cal) {
        const span = Math.round(0.05 * GRID_HZ);
        const bank = mean(out.bankDeg.slice(iRelease, iRelease + span));
        const nose = mean(out.noseDeg.slice(iRelease, iRelease + span));
        // Seen from above, counterclockwise spin carries the right edge forward.
        const ccw = motion.direction * zUp;
        let kind: ReleaseTilt['kind'] = null;
        if (Math.abs(bank) < 3) kind = 'flat';
        else if (ccw !== 0) kind = (ccw > 0 ? bank < 0 : bank > 0) ? 'hyzer' : 'anhyzer';
        out.release = { bankDeg: bank, noseDeg: nose, kind };
    }
    return out;
}

/**
 * The orientation from a hold: "up" from the centre's acceleration and the
 * field from the magnetometer, each averaged over it. World axes as at the
 * start (x along the field's level part), so it continues the same frame.
 */
function holdAttitude(
    centre: Motion['centre'],
    magn: SensorSeries,
    cal: MagnetometerCalibration,
    t0: number,
    t1: number,
    i0: number,
    i1: number,
): { q: Quat; field: Vec3; dipDeg: number } | null {
    const a: Vec3 = [0, 0, 0];
    let na = 0;
    for (let i = i0; i <= i1; i++) {
        const v: Vec3 = [centre.x[i], centre.y[i], centre.z[i]];
        if (!v.every(Number.isFinite)) continue;
        for (let k = 0; k < 3; k++) a[k] += v[k];
        na++;
    }
    const b: Vec3 = [0, 0, 0];
    let nb = 0;
    for (let k = 0; k < magn.time.length; k++) {
        if (magn.time[k] < t0 || magn.time[k] > t1) continue;
        const v = sub([magn.x[k], magn.y[k], magn.z[k]], cal.offset);
        if (!v.every(Number.isFinite)) continue;
        for (let j = 0; j < 3; j++) b[j] += v[j];
        nb++;
    }
    if (na < 10 || nb < 10) return null;
    const up = norm(a);
    const bm = scale(b, 1 / nb);
    const h = sub(bm, scale(up, dot(bm, up)));
    if (Math.hypot(...h) < 1e-6 * cal.strength) return null;
    const north = norm(h);
    const field: Vec3 = [Math.hypot(...h), 0, dot(bm, up)];
    return {
        q: fromAxes(north, cross(up, north), up),
        field,
        dipDeg: (Math.atan2(-field[2], field[0]) * 180) / Math.PI,
    };
}

/**
 * The centre's acceleration scaled to read 1 g while still. spin.ts only
 * matches the two accelerometers; their common gain is left to here. Each
 * reads gravity with an offset along z, so the scale is taken from the last
 * still stretch of 0.5 s or more (the disc settled after landing, lying the
 * way up it flew), else from every still moment.
 */
function toOneG(c: Motion['centre'], rest: boolean[]): Motion['centre'] {
    const mag = (i: number) => Math.hypot(c.x[i], c.y[i], c.z[i]);
    let pick: number[] = [];
    for (let i = rest.length - 1, end = -1; i >= -1; i--) {
        const still = i >= 0 && rest[i];
        if (still && end < 0) end = i + 1;
        if (!still && end >= 0) {
            if (end - (i + 1) >= 0.5 * GRID_HZ) {
                for (let k = i + 1; k < end; k++) pick.push(k);
                break;
            }
            end = -1;
        }
    }
    if (!pick.length) pick = rest.flatMap((r, i) => (r ? [i] : []));
    const mags = pick.map(mag).filter(Number.isFinite).sort((p, q) => p - q);
    if (mags.length < 0.2 * GRID_HZ) return c;
    const k = G / mags[mags.length >> 1];
    return { x: c.x.map(v => v * k), y: c.y.map(v => v * k), z: c.z.map(v => v * k) };
}

/**
 * Held steady: not spinning, and the acceleration close to 1 g and barely
 * changing over 0.1 s. Looser than Motion.rest, which needs the disc put
 * down: a hand holding the disc before a throw is steady, not still. The
 * speed is taken as zero there, and "up" as what the accelerometers read.
 */
export function steadyMask(motion: Motion, centre = motion.centre): boolean[] {
    const { rps, rest } = motion;
    const mag = centre.x.map((v, i) => Math.hypot(v, centre.y[i], centre.z[i]));
    const half = Math.round(0.05 * GRID_HZ);
    const mean = smooth(mag, half);
    const sd = smooth(
        mag.map((v, i) => (v - mean[i]) ** 2),
        half,
    ).map(Math.sqrt);
    return mag.map(
        (_, i) => rest[i] || (rps[i] === 0 && sd[i] < 1 && Math.abs(mean[i] - G) < 0.12 * G),
    );
}

/**
 * How fast the disc's axis turns, in board axes (rad/s), from the two
 * accelerometers along z. NaN where the disc spins too slowly, and from
 * landing on.
 *
 * With the spin w along z and the axis turning at W (x and y), the sensors
 * at r_alpha and r_beta, r = r_alpha - r_beta, feel along z
 *
 *     (a_alpha - a_beta)_z = |r| (w W_r - dW_t/dt)
 *
 * (W_r along r, W_t across it). Seen from the board, a turn that is steady
 * in space goes round once per revolution, backward, so dW_t/dt = -w W_r:
 * the difference is 2 |r| w W_r. Over a few revolutions r points every way,
 * which gives both components. A constant offset (sensors not quite
 * parallel) is fitted and dropped.
 */
export function precession(motion: Motion): { x: number[]; y: number[] } {
    const n = motion.time.length;
    const out = { x: new Array<number>(n).fill(NaN), y: new Array<number>(n).fill(NaN) };
    const sign = motion.alphaIs === 'U12' ? 1 : motion.alphaIs === 'U10' ? -1 : 0;
    const f = motion.flight;
    if (!sign || !f) return out;
    // Not across the landing, whose impact shakes the disc far more than its axis turns. The end
    // of the throw counts: once the disc spins, the same sums measure the hand tilting it.
    const from = Math.max(0, Math.round((f.releaseS - 0.5 - motion.time[0]) * GRID_HZ));
    const to = Math.min(n, Math.round((f.landingS - 0.02 - motion.time[0]) * GRID_HZ));
    const ok = (i: number) => i >= from && i < to && Math.abs(motion.rps[i]) >= PRECESSION_MIN_RPS;
    const r: [number, number] = [sign * BASELINE[0], sign * BASELINE[1]];

    // Running sums for least squares of y = W·r_s + c, in a frame that doesn't spin.
    const keys = 9;
    const sums = new Float64Array((n + 1) * keys);
    for (let i = 0; i < n; i++) {
        const base = i * keys;
        for (let k = 0; k < keys; k++) sums[base + keys + k] = sums[base + k];
        const w = 2 * Math.PI * motion.rps[i];
        const d = motion.diffZ[i];
        if (!ok(i) || !Number.isFinite(d)) continue;
        const y = d / (2 * ACCEL_SEPARATION_M * w);
        const psi = 2 * Math.PI * motion.turns[i];
        const rx = r[0] * Math.cos(psi) - r[1] * Math.sin(psi);
        const ry = r[0] * Math.sin(psi) + r[1] * Math.cos(psi);
        const row = [rx * rx, rx * ry, ry * ry, rx, ry, 1, y * rx, y * ry, y];
        for (let k = 0; k < keys; k++) sums[base + keys + k] += row[k];
    }
    const half = Math.round(PRECESSION_HALF_S * GRID_HZ);
    for (let i = 0; i < n; i++) {
        if (!ok(i)) continue;
        const lo = Math.max(0, i - half) * keys;
        const hi = Math.min(n, i + half + 1) * keys;
        const s = (k: number) => sums[hi + k] - sums[lo + k];
        if (s(5) < 20) continue;
        const A = [
            [s(0), s(1), s(3)],
            [s(1), s(2), s(4)],
            [s(3), s(4), s(5)],
        ];
        const W = solve(A, [s(6), s(7), s(8)]);
        if (!W) continue;
        // Back into board axes.
        const psi = 2 * Math.PI * motion.turns[i];
        out.x[i] = W[0] * Math.cos(psi) + W[1] * Math.sin(psi);
        out.y[i] = -W[0] * Math.sin(psi) + W[1] * Math.cos(psi);
    }
    return out;
}

/**
 * For a magnetometer already corrected by the calibration file: no offset,
 * and the field strength as this log sees it (the file's field_uT is from
 * where the calibration was recorded, and can be a few µT off).
 */
function calibratedField(m: SensorSeries): MagnetometerCalibration | null {
    const mags: number[] = [];
    for (let i = 0; i < m.time.length; i++) {
        const v = Math.hypot(m.x[i], m.y[i], m.z[i]);
        if (Number.isFinite(v)) mags.push(v);
    }
    if (mags.length < 50) return null;
    mags.sort((p, q) => p - q);
    return { offset: [0, 0, 0], strength: mags[mags.length >> 1], dipDeg: null };
}

/**
 * Hard-iron calibration: the sphere that fits the magnetometer's samples best.
 * Null unless the samples cover enough directions to pin down all three
 * offsets, and lie close to a sphere.
 */
export function calibrateMagnetometer(m: SensorSeries): MagnetometerCalibration | null {
    const pts: Vec3[] = [];
    for (let i = 0; i < m.time.length; i++) {
        const v: Vec3 = [m.x[i], m.y[i], m.z[i]];
        if (v.every(Number.isFinite)) pts.push(v);
    }
    if (pts.length < 50) return null;
    // Solve x² + y² + z² = 2 c·v + k by least squares.
    const A = Array.from({ length: 4 }, () => new Array<number>(4).fill(0));
    const b = new Array<number>(4).fill(0);
    for (const v of pts) {
        const row = [v[0], v[1], v[2], 1];
        const r = dot(v, v);
        for (let i = 0; i < 4; i++) {
            b[i] += row[i] * r;
            for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j];
        }
    }
    const s = solve(A, b);
    if (!s) return null;
    const offset: Vec3 = [s[0] / 2, s[1] / 2, s[2] / 2];
    const r2 = s[3] + dot(offset, offset);
    if (!(r2 > 0)) return null;
    const strength = Math.sqrt(r2);
    let err = 0;
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const v of pts) {
        const d = sub(v, offset);
        err += (Math.hypot(...d) - strength) ** 2;
        for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], d[k]);
            hi[k] = Math.max(hi[k], d[k]);
        }
    }
    const rms = Math.sqrt(err / pts.length);
    // Each axis must see the field from both sides, or its offset is a guess.
    const spread = Math.min(...[0, 1, 2].map(k => hi[k] - lo[k])) / strength;
    if (rms > 0.06 * strength || spread < 0.6) return null;
    return { offset, strength, dipDeg: null };
}

// Vectors and quaternions.

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Vec3): Vec3 => scale(a, 1 / Math.hypot(...a));
const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const rotZ = (v: Vec3, a: number): Vec3 => [
    v[0] * Math.cos(a) - v[1] * Math.sin(a),
    v[0] * Math.sin(a) + v[1] * Math.cos(a),
    v[2],
];

function mulQ(a: Quat, b: Quat): Quat {
    return [
        a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
        a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
        a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
        a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
    ];
}

/** Turn the body by a rotation vector given in body axes. */
function turnBody(q: Quat, r: Vec3): Quat {
    const angle = Math.hypot(...r);
    if (angle < 1e-12) return q;
    const s = Math.sin(angle / 2) / angle;
    const out = mulQ(q, [Math.cos(angle / 2), r[0] * s, r[1] * s, r[2] * s]);
    const len = Math.hypot(...out);
    return out.map(x => x / len) as Quat;
}

/** Turn by an angle about a unit axis. */
function axisAngle(axis: Vec3, angle: number): Quat {
    const s = Math.sin(angle / 2);
    return [Math.cos(angle / 2), axis[0] * s, axis[1] * s, axis[2] * s];
}

/** Body to world. */
export function rotate(q: Quat, v: Vec3): Vec3 {
    const r = mulQ(mulQ(q, [0, ...v]), [q[0], -q[1], -q[2], -q[3]]);
    return [r[1], r[2], r[3]];
}

/** World to body. */
function rotateInv(q: Quat, v: Vec3): Vec3 {
    return rotate([q[0], -q[1], -q[2], -q[3]], v);
}

/** The orientation whose world x, y and z are these body vectors. */
function fromAxes(x: Vec3, y: Vec3, z: Vec3): Quat {
    // Rows of the body-to-world matrix are the world axes in body axes.
    const m = [x, y, z];
    const tr = m[0][0] + m[1][1] + m[2][2];
    let q: Quat;
    if (tr > 0) {
        const s = Math.sqrt(tr + 1) * 2;
        q = [s / 4, (m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s];
    } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
        const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
        q = [(m[2][1] - m[1][2]) / s, s / 4, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s];
    } else if (m[1][1] > m[2][2]) {
        const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
        q = [(m[0][2] - m[2][0]) / s, (m[0][1] + m[1][0]) / s, s / 4, (m[1][2] + m[2][1]) / s];
    } else {
        const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
        q = [(m[1][0] - m[0][1]) / s, (m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, s / 4];
    }
    const len = Math.hypot(...q);
    return q.map(v => v / len) as Quat;
}

function nearest(t: number[], x: number): number {
    let best = 0;
    for (let i = 1; i < t.length; i++) if (Math.abs(t[i] - x) < Math.abs(t[best] - x)) best = i;
    return best;
}

/** Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] | null {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
        if (Math.abs(M[p][c]) < 1e-12) return null;
        [M[c], M[p]] = [M[p], M[c]];
        for (let r = 0; r < n; r++) {
            if (r === c) continue;
            const f = M[r][c] / M[c][c];
            for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
        }
    }
    return M.map((row, i) => row[n] / row[i]);
}
