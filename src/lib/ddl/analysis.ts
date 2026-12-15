/** Summaries and plot series computed from a decoded log. No browser APIs. */
import { type DdlLog, SENSORS, sensorName } from './decode';

export interface SensorSeries {
    sensorId: number;
    name: string;
    label: string;
    unit: string;
    /** Column arrays, ready for plotting: time, x, y, z, magnitude. */
    time: number[];
    x: number[];
    y: number[];
    z: number[];
    magnitude: number[];
    /** Average sample rate in Hz, or null with fewer than two samples. */
    rateHz: number | null;
    peakMagnitude: number;
    peakTimeS: number;
}

export interface LogSummary {
    records: number;
    durationS: number;
    complete: boolean;
    sensors: SensorSeries[];
    warnings: string[];
}

export function analyze(log: DdlLog): LogSummary {
    const bySensor = new Map<number, SensorSeries>();

    for (const r of log.records) {
        let s = bySensor.get(r.sensorId);
        if (!s) {
            const info = SENSORS[r.sensorId];
            s = {
                sensorId: r.sensorId,
                name: sensorName(r.sensorId),
                label: info?.label ?? sensorName(r.sensorId),
                unit: info?.unit ?? '',
                time: [],
                x: [],
                y: [],
                z: [],
                magnitude: [],
                rateHz: null,
                peakMagnitude: 0,
                peakTimeS: 0,
            };
            bySensor.set(r.sensorId, s);
        }
        const [x = NaN, y = NaN, z = NaN] = r.values;
        const m = Math.hypot(...r.values);
        s.time.push(r.timeS);
        s.x.push(x);
        s.y.push(y);
        s.z.push(z);
        s.magnitude.push(m);
        if (m > s.peakMagnitude) {
            s.peakMagnitude = m;
            s.peakTimeS = r.timeS;
        }
    }

    for (const s of bySensor.values()) {
        sortByTime(s);
        const span = s.time[s.time.length - 1] - s.time[0];
        s.rateHz = span > 0 ? (s.time.length - 1) / span : null;
    }

    const recs = log.records;
    return {
        records: recs.length,
        durationS: recs.length ? recs[recs.length - 1].timeS - recs[0].timeS : 0,
        complete: log.complete,
        sensors: [...bySensor.values()],
        warnings: log.warnings,
    };
}

/** Charts need time to increase; records can arrive slightly out of order. */
function sortByTime(s: SensorSeries): void {
    const sorted = s.time.every((t, i) => i === 0 || t >= s.time[i - 1]);
    if (sorted) return;
    const order = s.time.map((_, i) => i).sort((a, b) => s.time[a] - s.time[b]);
    for (const key of ['time', 'x', 'y', 'z', 'magnitude'] as const) {
        const col = s[key];
        s[key] = order.map(i => col[i]);
    }
}
