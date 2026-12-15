/**
 * Decoder for DataDisc log files (*.ddl).
 *
 * A TypeScript port of tools/ddl_decode.py in the DataDisc repository. Keep the
 * two in step: decode.test.ts checks this port against CSV written by the
 * Python decoder.
 *
 * File layout (written by spi_flash_thread() in the firmware, little-endian):
 *
 *     "DDL\n"                  4-byte header
 *     record, record, ...
 *     "EOF\n"                  4-byte footer, only if logging ended cleanly
 *
 * Each record:
 *
 *     offset  size  field
 *     0       1     length      total record length in bytes, including this byte
 *     1       1     sensor id   0x1A accel alpha, 0x2B accel beta, 0x3C magnetometer
 *     2       4     timestamp   uint32, microseconds since boot (wraps every ~71.6 min)
 *     6       4*n   values      n = (length - 6) / 4 float32 values (x, y, z)
 *
 * This module has no browser or Node dependencies, so it runs anywhere.
 */

export const HEADER = 'DDL\n';
export const FOOTER = 'EOF\n';
const PREFIX_SIZE = 6;
const TIMESTAMP_WRAP = 2 ** 32;

export interface SensorInfo {
    name: string;
    label: string;
    unit: string;
}

export const SENSORS: Record<number, SensorInfo> = {
    0x1a: { name: 'accel_alpha', label: 'Accelerometer α', unit: 'm/s²' },
    0x2b: { name: 'accel_beta', label: 'Accelerometer β', unit: 'm/s²' },
    0x3c: { name: 'magn', label: 'Magnetometer', unit: 'gauss' },
};

export const AXES = ['x', 'y', 'z'] as const;

export class DdlError extends Error {}

export interface DdlRecord {
    sensorId: number;
    /** Raw 32-bit timestamp from the device, in microseconds. */
    timestampUs: number;
    /** Seconds since the first record, with timestamp wrap-around undone. */
    timeS: number;
    values: number[];
}

export interface DdlLog {
    records: DdlRecord[];
    /** True if the EOF footer was found. */
    complete: boolean;
    /** Bytes left over after the last complete record. */
    trailingBytes: number;
    warnings: string[];
}

export function sensorName(id: number): string {
    return SENSORS[id]?.name ?? `unknown_0x${hex(id)}`;
}

function hex(n: number): string {
    return n.toString(16).toUpperCase().padStart(2, '0');
}

function matchesAt(data: Uint8Array, pos: number, text: string): boolean {
    if (pos + text.length > data.length) return false;
    for (let i = 0; i < text.length; i++) {
        if (data[pos + i] !== text.charCodeAt(i)) return false;
    }
    return true;
}

/** Parse the raw contents of a .ddl file. */
export function parse(data: Uint8Array): DdlLog {
    if (data.length === 0) throw new DdlError('the file is empty: the log has no data');
    if (!matchesAt(data, 0, HEADER)) {
        throw new DdlError('it does not start with the "DDL" header, so it is damaged or not a DataDisc log');
    }

    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const log: DdlLog = { records: [], complete: false, trailingBytes: 0, warnings: [] };
    const end = data.length;
    let pos = HEADER.length;
    let firstTs: number | null = null;
    let prevTs: number | null = null;
    let wraps = 0;

    while (pos < end) {
        if (matchesAt(data, pos, FOOTER)) {
            log.complete = true;
            pos += FOOTER.length;
            if (pos < end) log.warnings.push(`${end - pos} bytes after EOF footer ignored`);
            return log;
        }

        const length = data[pos];
        if (length < PREFIX_SIZE || (length - PREFIX_SIZE) % 4) {
            // Not a valid record length: unwritten flash or a torn write.
            log.trailingBytes = end - pos;
            log.warnings.push(
                `invalid record length ${length} at byte ${pos}; stopped with ${end - pos} bytes left`,
            );
            return log;
        }
        if (pos + length > end) {
            log.trailingBytes = end - pos;
            log.warnings.push(
                `last record at byte ${pos} is truncated (${end - pos} of ${length} bytes); file was cut off`,
            );
            return log;
        }

        const sensorId = data[pos + 1];
        const ts = view.getUint32(pos + 2, true);
        const values: number[] = [];
        for (let off = pos + PREFIX_SIZE; off < pos + length; off += 4) {
            values.push(view.getFloat32(off, true));
        }

        // The device clock is a 32-bit microsecond counter. Records from the
        // sensors can arrive slightly out of order, so only treat a large
        // backwards jump as a wrap.
        if (prevTs !== null && ts < prevTs && prevTs - ts > TIMESTAMP_WRAP / 2) wraps++;
        prevTs = ts;
        const fullTs = ts + wraps * TIMESTAMP_WRAP;
        if (firstTs === null) firstTs = fullTs;

        if (!(sensorId in SENSORS)) {
            log.warnings.push(`unknown sensor id 0x${hex(sensorId)} at byte ${pos}`);
        }

        log.records.push({ sensorId, timestampUs: ts, timeS: (fullTs - firstTs) / 1e6, values });
        pos += length;
    }

    return log;
}

/**
 * Format like Python's "%.<precision>g", so the CSV matches ddl_decode.py
 * byte for byte.
 */
export function formatG(v: number, precision = 6): string {
    if (Number.isNaN(v)) return 'nan';
    if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
    if (v === 0) return Object.is(v, -0) ? '-0' : '0';

    const [mantissa, expText] = v.toExponential(precision - 1).split('e');
    const exp = Number(expText);
    if (exp < -4 || exp >= precision) {
        const m = stripZeros(mantissa);
        const sign = exp < 0 ? '-' : '+';
        return `${m}e${sign}${String(Math.abs(exp)).padStart(2, '0')}`;
    }
    return stripZeros(v.toFixed(precision - 1 - exp));
}

function stripZeros(s: string): string {
    return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/** CSV with the same columns and formatting as ddl_decode.py. */
export function toCsv(records: Iterable<DdlRecord>): string {
    const lines = ['time_s,timestamp_us,sensor,' + AXES.join(',')];
    for (const r of records) {
        const values = AXES.map((_, i) => (i < r.values.length ? formatG(r.values[i]) : ''));
        lines.push([r.timeS.toFixed(6), r.timestampUs, sensorName(r.sensorId), ...values].join(','));
    }
    return lines.join('\n') + '\n';
}
