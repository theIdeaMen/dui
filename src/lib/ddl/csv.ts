/**
 * Read logs exported as CSV (by DUI's "Export CSV" or tools/ddl_decode.py),
 * either one combined file or one file per sensor (`ddl_decode.py --split`).
 */
import { type DdlLog, type DdlRecord, DdlError, SENSORS, fixClock } from './decode';

const HEADER = 'time_s,timestamp_us,sensor';

const ID_BY_NAME = new Map(Object.entries(SENSORS).map(([id, info]) => [info.name, Number(id)]));

export function isCsv(text: string): boolean {
    return text.replace(/^﻿/, '').startsWith(HEADER);
}

/** Merge one or more exported CSV files into a log, sorted by time. */
export function parseCsv(files: { name: string; text: string }[]): DdlLog {
    const log: DdlLog = { records: [], complete: true, trailingBytes: 0, warnings: [], clockHz: 1e6 };
    for (const { name, text } of files) {
        const lines = text.replace(/^﻿/, '').split(/\r?\n/);
        if (!lines[0].startsWith(HEADER)) {
            throw new DdlError(`${name} is not a DataDisc CSV export: it must start with "${HEADER}"`);
        }
        let unknown = 0;
        for (let i = 1; i < lines.length; i++) {
            const line = lines[i];
            if (!line) continue;
            const [timeS, timestampUs, sensor, ...values] = line.split(',');
            const sensorId = ID_BY_NAME.get(sensor) ?? parseUnknown(sensor);
            if (sensorId === null) {
                unknown++;
                continue;
            }
            const record: DdlRecord = {
                sensorId,
                timestampUs: Number(timestampUs),
                timeS: Number(timeS),
                values: values.filter(v => v !== '').map(Number),
            };
            if (!Number.isFinite(record.timeS)) {
                throw new DdlError(`${name}, line ${i + 1}: "${timeS}" is not a time`);
            }
            log.records.push(record);
        }
        if (unknown) log.warnings.push(`${name}: ${unknown} rows with an unknown sensor skipped`);
    }
    if (!log.records.length) throw new DdlError('the CSV has no samples');
    log.records.sort((a, b) => a.timeS - b.timeS);
    return fixClock(log);
}

/** ddl_decode.py names unknown sensors "unknown_0xNN". */
function parseUnknown(name: string): number | null {
    const m = /^unknown_0x([0-9a-f]{2})$/i.exec(name);
    return m ? parseInt(m[1], 16) : null;
}
