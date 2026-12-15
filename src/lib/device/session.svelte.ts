/**
 * The Bluetooth connection to a DataDisc, shared by the log download and the
 * firmware update panels.
 */
import { DataDiscConnection } from './ble';

export const disc = $state<{
    connection: DataDiscConnection | null;
    battery: number | null;
    connecting: boolean;
    message: string | null;
    /** What is using the connection; other actions wait. */
    busy: null | 'download' | 'firmware';
}>({ connection: null, battery: null, connecting: false, message: null, busy: null });

/** The disc of the current or last connection, for reconnecting. */
let lastDevice: DataDiscConnection['device'] | null = null;

/** While true, a disconnect is part of the plan (the disc restarting) and not reported. */
let expectingDisconnect = false;

/**
 * Connecting again within about 3 s of a disconnect times out half the time
 * (seen with the DataDisc firmware; cause unknown), so DUI waits this long.
 */
const RECONNECT_DELAY_MS = 4000;
let lastDisconnect = 0;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function onDisconnect() {
    lastDisconnect = Date.now();
    disc.connection = null;
    disc.battery = null;
    if (!expectingDisconnect) disc.message = 'The disc disconnected.';
}

async function adopt(connection: DataDiscConnection) {
    disc.connection = connection;
    lastDevice = connection.device;
    disc.battery = await connection.watchBattery(level => (disc.battery = level));
}

export async function connectDisc(): Promise<void> {
    disc.connecting = true;
    disc.message = null;
    try {
        const device = await DataDiscConnection.choose();
        const wait = lastDisconnect + RECONNECT_DELAY_MS - Date.now();
        if (wait > 0) await sleep(wait);
        let connection;
        try {
            connection = await DataDiscConnection.open(device, onDisconnect);
        } catch {
            await sleep(3000); // one retry: the first attempt sometimes times out
            connection = await DataDiscConnection.open(device, onDisconnect);
        }
        await adopt(connection);
    } catch (err) {
        const text = (err as Error).message ?? String(err);
        // Closing the browser's device list is not an error worth showing,
        // but it is often closed because the disc was not in it.
        disc.message = /cancel/i.test(text)
            ? 'No disc chosen. If your DataDisc was not in the list, see "Can’t find the disc?" below.'
            : `Could not connect: ${text}`;
    } finally {
        disc.connecting = false;
    }
}

export async function disconnectDisc(): Promise<void> {
    const c = disc.connection;
    disc.connection = null;
    disc.battery = null;
    lastDisconnect = Date.now();
    await c?.disconnect().catch(() => {});
}

export function expectDisconnect(on: boolean) {
    expectingDisconnect = on;
}

/** Wait until the current connection has dropped, as after a reset. */
export async function waitForDisconnect(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (disc.connection && Date.now() < deadline) await new Promise(r => setTimeout(r, 200));
    if (disc.connection) await disconnectDisc(); // never noticed: drop it ourselves
}

/**
 * Reconnect to the same disc after it restarted. Tries until `timeoutMs`
 * passes: installing new firmware keeps the disc away for a while.
 */
export async function reconnectDisc(timeoutMs: number, signal?: AbortSignal): Promise<DataDiscConnection> {
    const device = disc.connection?.device ?? lastDevice;
    if (!device) throw new Error('No disc to reconnect to.');
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    const wait = lastDisconnect + RECONNECT_DELAY_MS - Date.now();
    if (wait > 0) await sleep(wait);
    while (Date.now() < deadline) {
        signal?.throwIfAborted();
        try {
            const c = await DataDiscConnection.open(device, onDisconnect, 15_000);
            await adopt(c);
            return c;
        } catch (err) {
            lastError = err;
            await sleep(3000);
        }
    }
    throw new Error(`The disc did not come back after restarting: ${(lastError as Error)?.message ?? 'timed out'}`);
}
