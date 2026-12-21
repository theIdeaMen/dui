import { type LogSummary, analyze } from './ddl/analysis';
import { type Calibration, CalibrationError, applyCalibration, parseCalibration } from './ddl/calibration';
import { parseCsv } from './ddl/csv';
import { type DdlLog, parse } from './ddl/decode';

export interface LoadedLog {
    /** File name to show and to base saved files on. */
    name: string;
    source: 'file' | 'csv' | 'bluetooth' | 'sample';
    bytes: Uint8Array;
    /** As recorded: CSV export saves this. */
    log: DdlLog;
    /** Of the log with the calibration applied, if there is one. */
    summary: LogSummary;
    /** The calibration applied to summary, or null. */
    calibration: Calibration | null;
}

const CAL_KEY = 'dui.calibration';

export const app = $state<{
    current: LoadedLog | null;
    error: string | null;
    /** A download that could not be decoded, kept so it can still be saved. */
    failed: { name: string; bytes: Uint8Array } | null;
    /** The board's calibration from ddl_calibrate.py, kept between visits. */
    calibration: Calibration | null;
}>({ current: null, error: null, failed: null, calibration: loadCalibration() });

function loadCalibration(): Calibration | null {
    try {
        const saved = globalThis.localStorage?.getItem(CAL_KEY);
        if (!saved) return null;
        const { name, text } = JSON.parse(saved);
        return parseCalibration(name, text);
    } catch {
        return null;
    }
}

function summarize(log: DdlLog, source: LoadedLog['source']): Pick<LoadedLog, 'summary' | 'calibration'> {
    // The sample isn't from a real board, so a board's calibration doesn't fit it.
    const cal = source === 'sample' ? null : app.calibration;
    return { summary: analyze(cal ? applyCalibration(log, cal) : log), calibration: cal };
}

/** Use a calibration file for this and later logs. Shows an error if it isn't one. */
export function setCalibration(name: string, text: string): void {
    try {
        app.calibration = parseCalibration(name, text);
        globalThis.localStorage?.setItem(CAL_KEY, JSON.stringify({ name, text }));
        app.error = null;
    } catch (err) {
        app.error = err instanceof CalibrationError ? `${err.message}.` : `${name} can’t be read.`;
        return;
    }
    if (app.current) app.current = { ...app.current, ...summarize(app.current.log, app.current.source) };
}

export function clearCalibration(): void {
    app.calibration = null;
    globalThis.localStorage?.removeItem(CAL_KEY);
    if (app.current) app.current = { ...app.current, ...summarize(app.current.log, app.current.source) };
}

/** Decode and show a log. Shows the error instead if it cannot be decoded. */
export function showLog(name: string, source: LoadedLog['source'], bytes: Uint8Array): void {
    try {
        const log = parse(bytes);
        app.current = { name, source, bytes, log, ...summarize(log, source) };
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
        app.current = { name, source: 'csv', bytes: new Uint8Array(0), log, ...summarize(log, 'csv') };
        app.error = null;
        app.failed = null;
    } catch (err) {
        app.error = `${name} can’t be read: ${(err as Error).message}.`;
        app.failed = null;
    }
}
