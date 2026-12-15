import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { parseCsv, isCsv } from './csv';
import { parse, toCsv } from './decode';

const sample = parse(new Uint8Array(readFileSync(new URL('../../../public/sample-throw.ddl', import.meta.url))));
const csv = toCsv(sample.records);

describe('parseCsv', () => {
    it('reads a combined export back', () => {
        expect(isCsv(csv)).toBe(true);
        const log = parseCsv([{ name: 'a.csv', text: csv }]);
        expect(log.records.length).toBe(sample.records.length);
        // Records slightly out of time order come back sorted.
        const sorted = [...sample.records].sort((p, q) => p.timeS - q.timeS);
        expect(toCsv(log.records)).toBe(toCsv(sorted));
    });

    it('merges one file per sensor, in time order', () => {
        const [header, ...rows] = csv.trim().split('\n');
        const bySensor = new Map<string, string[]>();
        for (const row of rows) {
            const name = row.split(',')[2];
            bySensor.set(name, [...(bySensor.get(name) ?? []), row]);
        }
        const files = [...bySensor].map(([name, r]) => ({ name: `${name}.csv`, text: [header, ...r].join('\r\n') }));
        const log = parseCsv(files.reverse());
        expect(log.records.length).toBe(sample.records.length);
        expect(log.records.every((r, i) => i === 0 || r.timeS >= log.records[i - 1].timeS)).toBe(true);
    });

    it('refuses other CSV files', () => {
        expect(isCsv('a,b,c\n1,2,3\n')).toBe(false);
        expect(() => parseCsv([{ name: 'x.csv', text: 'a,b,c\n' }])).toThrow(/not a DataDisc CSV/);
    });
});
