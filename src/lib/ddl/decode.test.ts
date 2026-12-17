import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { DdlError, FOOTER, HEADER, TICK_HZ, detectClockHz, formatG, parse, toCsv } from './decode';

/** Encode one record the way spi_flash_thread() in the firmware does. */
function record(sensorId: number, ts: number, ...values: number[]): Uint8Array {
    const bytes = new Uint8Array(6 + 4 * values.length);
    const view = new DataView(bytes.buffer);
    view.setUint8(0, bytes.length);
    view.setUint8(1, sensorId);
    view.setUint32(2, ts, true);
    values.forEach((v, i) => view.setFloat32(6 + 4 * i, v, true));
    return bytes;
}

function logBytes(records: Uint8Array[], footer = true): Uint8Array {
    const parts = [new TextEncoder().encode(HEADER), ...records];
    if (footer) parts.push(new TextEncoder().encode(FOOTER));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let pos = 0;
    for (const p of parts) {
        out.set(p, pos);
        pos += p.length;
    }
    return out;
}

const f32 = (v: number) => Math.fround(v);

describe('parse', () => {
    it('decodes a complete log', () => {
        const log = parse(
            logBytes([
                record(0x1a, 1_000_000, 1, 2, 9.81),
                record(0x2b, 1_000_500, -1.5, 0, 9.5),
                record(0x3c, 1_010_000, 0.25, -0.5, 0.125),
            ]),
        );
        expect(log.complete).toBe(true);
        expect(log.warnings).toEqual([]);
        expect(log.records.map(r => r.sensorId)).toEqual([0x1a, 0x2b, 0x3c]);
        expect(log.records[0].values).toEqual([1, 2, f32(9.81)]);
        expect(log.records[2].values).toEqual([0.25, -0.5, 0.125]);
        expect(log.records[1].timeS).toBeCloseTo(0.0005);
        expect(log.records[2].timeS).toBeCloseTo(0.01);
    });

    it('accepts an empty log', () => {
        const log = parse(logBytes([]));
        expect(log.complete).toBe(true);
        expect(log.records).toEqual([]);
    });

    it('rejects a file without the header', () => {
        const data = logBytes([record(0x1a, 0, 0, 0, 0)]);
        data.set(new TextEncoder().encode('XYZ\n'));
        expect(() => parse(data)).toThrow(DdlError);
    });

    it('keeps everything before a missing footer', () => {
        const log = parse(logBytes([record(0x1a, 5, 1, 1, 1)], false));
        expect(log.complete).toBe(false);
        expect(log.records).toHaveLength(1);
        expect(log.warnings).toEqual([]);
    });

    it('stops at a truncated last record', () => {
        const data = logBytes([record(0x1a, 5, 1, 1, 1), record(0x2b, 9, 2, 2, 2)], false);
        const log = parse(data.subarray(0, data.length - 7));
        expect(log.complete).toBe(false);
        expect(log.records).toHaveLength(1);
        expect(log.trailingBytes).toBe(11);
        expect(log.warnings[0]).toMatch(/truncated/);
    });

    it('stops at unwritten flash', () => {
        const data = logBytes([record(0x1a, 5, 1, 1, 1)], false);
        const withErased = new Uint8Array(data.length + 32).fill(0xff);
        withErased.set(data);
        const log = parse(withErased);
        expect(log.records).toHaveLength(1);
        expect(log.trailingBytes).toBe(32);
        expect(log.warnings[0]).toMatch(/invalid record length 255/);
    });

    it('undoes a clock wrap but not small reorderings', () => {
        const log = parse(
            logBytes([
                record(0x1a, 2 ** 32 - 1000, 0, 0, 0),
                record(0x2b, 2 ** 32 - 1500, 0, 0, 0), // slightly out of order
                record(0x1a, 500, 0, 0, 0), // wrapped
            ]),
        );
        expect(log.records.map(r => Math.round(r.timeS * 1e6))).toEqual([0, -500, 1500]);
    });

    it('decodes range records, NaN for no echo', () => {
        const log = parse(
            logBytes([record(0x4d, 1_000_000, 594.625, 8915, 4352), record(0x4d, 1_050_000, NaN, 312, 65535)]),
        );
        expect(log.warnings).toEqual([]);
        expect(log.records[0].values).toEqual([594.625, 8915, 4352]);
        expect(log.records[1].values[0]).toBeNaN();
    });

    it('warns about unknown sensors and keeps their records', () => {
        const log = parse(logBytes([record(0x77, 0, 1, 2, 3)]));
        expect(log.records).toHaveLength(1);
        expect(log.warnings).toEqual(['unknown sensor id 0x77 at byte 4']);
    });
});

describe('formatG', () => {
    it.each([
        [0, '0'],
        [-0, '-0'],
        [1, '1'],
        [-9.81, '-9.81'],
        [123456, '123456'],
        [1234567, '1.23457e+06'],
        [0.0001, '0.0001'],
        [0.00001234, '1.234e-05'],
        [1.5e-300, '1.5e-300'],
        [f32(9.81), '9.81'],
        [Infinity, 'inf'],
        [NaN, 'nan'],
    ])('formats %s as %s', (v, expected) => {
        expect(formatG(v)).toBe(expected);
    });
});

describe('the sample throw', () => {
    const ddl = readFileSync(new URL('../../../public/sample-throw.ddl', import.meta.url));
    const csv = readFileSync(new URL('./__fixtures__/sample-throw.csv', import.meta.url), 'utf8');

    it('decodes to the same CSV as ddl_decode.py', () => {
        const log = parse(new Uint8Array(ddl));
        expect(log.complete).toBe(true);
        expect(log.warnings).toEqual([]);
        expect(toCsv(log.records)).toBe(csv);
    });
});

describe('errors for damaged files', () => {
    it('says an empty file is empty', () => {
        expect(() => parse(new Uint8Array(0))).toThrow(/empty/);
    });
});

describe('detectClockHz', () => {
    const at = (sensorId: number, gap: number, n = 20) =>
        Array.from({ length: n }, (_, i) => ({ sensorId, timestampUs: i * gap, timeS: (i * gap) / 1e6, values: [] }));

    it('reads microseconds when the slowest sensor is 100 Hz', () => {
        expect(detectClockHz([...at(0x1a, 1250), ...at(0x3c, 10_000)])).toBe(1e6);
    });

    it('reads 32768 Hz ticks when samples are a few dozen apart', () => {
        expect(detectClockHz([...at(0x1a, 81), ...at(0x3c, 65)])).toBe(TICK_HZ);
    });

    it('ignores the rangefinder, which is far slower than either clock limit', () => {
        // 50 ms apart: 1638 ticks, which alone would look like microseconds.
        expect(detectClockHz([...at(0x1a, 81), ...at(0x3c, 65), ...at(0x4d, 1638)])).toBe(TICK_HZ);
        expect(detectClockHz([...at(0x1a, 1250), ...at(0x3c, 10_000), ...at(0x4d, 50_000)])).toBe(1e6);
    });
});
