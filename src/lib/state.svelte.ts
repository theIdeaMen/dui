import { type LogSummary, analyze } from './ddl/analysis';
import { type DdlLog, parse } from './ddl/decode';

export interface LoadedLog {
    /** File name to show and to base saved files on. */
    name: string;
    source: 'file' | 'bluetooth' | 'sample';
    bytes: Uint8Array;
    log: DdlLog;
    summary: LogSummary;
}

export const app = $state<{ current: LoadedLog | null; error: string | null }>({ current: null, error: null });

/** Decode and show a log. Shows the error instead if it cannot be decoded. */
export function showLog(name: string, source: LoadedLog['source'], bytes: Uint8Array): void {
    try {
        const log = parse(bytes);
        app.current = { name, source, bytes, log, summary: analyze(log) };
        app.error = null;
    } catch (err) {
        app.error = `${name}: ${(err as Error).message}`;
    }
}
