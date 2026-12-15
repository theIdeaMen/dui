import { type LogSummary, analyze } from './ddl/analysis';
import { parseCsv } from './ddl/csv';
import { type DdlLog, parse } from './ddl/decode';

export interface LoadedLog {
    /** File name to show and to base saved files on. */
    name: string;
    source: 'file' | 'csv' | 'bluetooth' | 'sample';
    bytes: Uint8Array;
    log: DdlLog;
    summary: LogSummary;
}

export const app = $state<{
    current: LoadedLog | null;
    error: string | null;
    /** A download that could not be decoded, kept so it can still be saved. */
    failed: { name: string; bytes: Uint8Array } | null;
}>({ current: null, error: null, failed: null });

/** Decode and show a log. Shows the error instead if it cannot be decoded. */
export function showLog(name: string, source: LoadedLog['source'], bytes: Uint8Array): void {
    try {
        const log = parse(bytes);
        app.current = { name, source, bytes, log, summary: analyze(log) };
        app.error = null;
        app.failed = null;
    } catch (err) {
        app.error = `${name} can’t be read: ${(err as Error).message}.`;
        app.failed = source === 'bluetooth' ? { name, bytes } : null;
    }
}

/** Show a log exported as CSV: one combined file, or one per sensor. */
export function showCsv(files: { name: string; text: string }[]): void {
    const name = files.length === 1 ? files[0].name : `${files.length} CSV files`;
    try {
        const log = parseCsv(files);
        app.current = { name, source: 'csv', bytes: new Uint8Array(0), log, summary: analyze(log) };
        app.error = null;
        app.failed = null;
    } catch (err) {
        app.error = `${name} can’t be read: ${(err as Error).message}.`;
        app.failed = null;
    }
}
