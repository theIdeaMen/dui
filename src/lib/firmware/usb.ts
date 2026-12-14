/**
 * Firmware update over USB with WebUSB: what
 * `dfu-util -w -E 1 -d 2fe3:0101 -a 1 -D zephyr.signed.bin` does.
 *
 * After every reset, MCUboot shows up as "DataDisc Updater" (2FE3:0101) for
 * 5 seconds. DUI opens it, sends DFU_DETACH, finds it again in DFU mode
 * (same USB ID) as fast as it can, and downloads the image to alternate
 * setting 1. The disc then restarts and MCUboot checks the image.
 *
 * The log drive is a different device (2FE3:0100). DUI never asks for it.
 */
import { DfuAttr, DfuError, type DfuTransport, download, findFunctionalDescriptor, toIdle } from './dfu';
import type { FirmwareImage } from './image';

export const UPDATER = { vendorId: 0x2fe3, productId: 0x0101 } as const;
const DFU_ALTERNATE = 1;
const DFU_CLASS = 0xfe;
const DFU_SUBCLASS = 1;
const PROTOCOL_RUNTIME = 1;
const PROTOCOL_DFU = 2;

export type UsbErrorKind = 'driver' | 'permission' | 'missed-window' | 'transfer' | 'other';

export class UsbUpdateError extends Error {
    constructor(
        readonly kind: UsbErrorKind,
        message: string,
    ) {
        super(message);
    }
}

export type UsbStep = 'connecting' | 'switching' | 'writing' | 'restarting';

/** How the update ended, judged by what the updater did after the download. */
export type UsbOutcome = 'started' | 'waiting-for-firmware' | 'unknown';

export function webUsbSupported(): boolean {
    return typeof navigator !== 'undefined' && 'usb' in navigator;
}

export function platform(): 'windows' | 'linux' | 'mac' | 'android' | 'other' {
    const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
    if (/Android/i.test(ua)) return 'android';
    if (/Windows/i.test(ua)) return 'windows';
    if (/Mac OS X|Macintosh/i.test(ua)) return 'mac';
    if (/Linux|CrOS/i.test(ua)) return 'linux';
    return 'other';
}

function isUpdater(d: USBDevice): boolean {
    return d.vendorId === UPDATER.vendorId && d.productId === UPDATER.productId;
}

/** Updaters this site may use: ones the user picked before (WebUSB remembers them). */
export async function knownUpdaters(): Promise<USBDevice[]> {
    return (await navigator.usb.getDevices()).filter(isUpdater);
}

/** Show the browser's device list, filtered to the updater. Needs a click. */
export function chooseUpdater(): Promise<USBDevice> {
    return navigator.usb.requestDevice({ filters: [UPDATER] });
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** Wait for a known updater to appear: start this before the user plugs in. */
export async function waitForUpdater(timeoutMs: number, signal?: AbortSignal): Promise<USBDevice | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        signal?.throwIfAborted();
        const [device] = await knownUpdaters();
        if (device) return device;
        await sleep(100);
    }
    return null;
}

function dfuInterface(d: USBDevice): { number: number; protocol: number } | null {
    const config = d.configuration ?? d.configurations[0];
    for (const iface of config?.interfaces ?? []) {
        const alt = iface.alternates[0];
        if (alt.interfaceClass === DFU_CLASS && alt.interfaceSubclass === DFU_SUBCLASS) {
            return { number: iface.interfaceNumber, protocol: alt.interfaceProtocol };
        }
    }
    return null;
}

async function openDevice(d: USBDevice): Promise<void> {
    try {
        if (!d.opened) await d.open();
        if (!d.configuration) await d.selectConfiguration(1);
    } catch (err) {
        const e = err as Error;
        if (e.name === 'SecurityError' || /access denied|permission/i.test(e.message)) {
            const os = platform();
            if (os === 'windows') {
                throw new UsbUpdateError('driver', 'Windows has not given the browser access to the updater: it needs the WinUSB driver.');
            }
            if (os === 'linux') {
                throw new UsbUpdateError('permission', 'Linux does not let the browser open the updater: it needs a udev rule.');
            }
        }
        throw new UsbUpdateError('other', `Could not open the updater: ${e.message}`);
    }
}

async function readConfigDescriptor(d: USBDevice): Promise<Uint8Array> {
    const setup = { requestType: 'standard', recipient: 'device', request: 6, value: 0x0200, index: 0 } as const;
    const head = await d.controlTransferIn(setup, 9);
    if (!head.data || head.data.byteLength < 4) return new Uint8Array(0);
    const total = head.data.getUint16(2, true);
    const full = await d.controlTransferIn(setup, total);
    return full.data ? new Uint8Array(full.data.buffer, full.data.byteOffset, full.data.byteLength) : new Uint8Array(0);
}

function transport(d: USBDevice, interfaceNumber: number): DfuTransport {
    const setup = (request: number, value: number) =>
        ({ requestType: 'class', recipient: 'interface', request, value, index: interfaceNumber }) as const;
    return {
        async controlOut(request, value, data) {
            const r = await d.controlTransferOut(setup(request, value), (data ?? new Uint8Array(0)).slice());
            if (r.status !== 'ok') throw new Error(`request ${request} ${r.status}`);
        },
        async controlIn(request, value, length) {
            const r = await d.controlTransferIn(setup(request, value), length);
            if (r.status !== 'ok' || !r.data) throw new Error(`request ${request} ${r.status}`);
            return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
        },
    };
}

/** After DFU_DETACH the updater comes back in DFU mode with the same USB ID. */
async function waitForDfuMode(serial: string | undefined, timeoutMs: number): Promise<USBDevice> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        for (const d of await knownUpdaters()) {
            if (dfuInterface(d)?.protocol === PROTOCOL_DFU && (!serial || d.serialNumber === serial)) return d;
        }
        await sleep(50);
    }
    throw new UsbUpdateError(
        'missed-window',
        'The updater did not come back in update mode in time, so MCUboot’s 5-second window was missed.',
    );
}

export interface UsbUpdateEvents {
    onStep?(step: UsbStep): void;
    onProgress?(sent: number, total: number): void;
}

/**
 * Send an app image to the updater. Call it as soon as the updater appears:
 * MCUboot's window is 5 seconds. Once the download starts it must not be
 * stopped: it writes straight over the app.
 */
export async function usbUpdate(device: USBDevice, firmware: FirmwareImage, events: UsbUpdateEvents = {}): Promise<UsbOutcome> {
    events.onStep?.('connecting');
    await openDevice(device);
    let iface = dfuInterface(device);
    if (!iface) throw new UsbUpdateError('other', 'This USB device is not a DataDisc updater.');

    if (iface.protocol === PROTOCOL_RUNTIME) {
        // Switch the updater to DFU mode, like dfu-util with -E 1.
        events.onStep?.('switching');
        const serial = device.serialNumber ?? undefined;
        await device.claimInterface(iface.number);
        const fd = findFunctionalDescriptor(await readConfigDescriptor(device), iface.number);
        try {
            await transport(device, iface.number).controlOut(0 /* DFU_DETACH */, fd?.detachTimeoutMs || 1000);
        } catch {
            // The device may drop off before it acknowledges.
        }
        if (!fd || !(fd.attributes & DfuAttr.WillDetach)) await device.reset().catch(() => {});
        await device.close().catch(() => {});
        device = await waitForDfuMode(serial, 4000);
        await openDevice(device);
        iface = dfuInterface(device);
        if (!iface) throw new UsbUpdateError('other', 'The updater came back without its update interface.');
    }

    let fd;
    try {
        await device.claimInterface(iface.number);
        await device.selectAlternateInterface(iface.number, DFU_ALTERNATE);
        fd = findFunctionalDescriptor(await readConfigDescriptor(device), iface.number);
        await toIdle(transport(device, iface.number));
    } catch (err) {
        throw new UsbUpdateError('other', `The updater is not ready: ${(err as Error).message}`);
    }

    events.onStep?.('writing');
    try {
        await download(transport(device, iface.number), firmware.bytes, {
            transferSize: fd?.transferSize ?? 0,
            sleep,
            onProgress: events.onProgress,
        });
    } catch (err) {
        const detail = err instanceof DfuError ? err.message : `the connection was lost (${(err as Error).message})`;
        throw new UsbUpdateError('transfer', `The update was interrupted: ${detail}.`);
    }
    await device.close().catch(() => {});

    events.onStep?.('restarting');
    return watchOutcome();
}

/** Thresholds, from MCUboot's 5-second window plus USB enumeration time. */
export const STUCK_AFTER_MS = 8000;
export const STARTED_AFTER_MS = 7000;

/**
 * Judges what MCUboot did from whether the updater is present:
 * - present for longer than its 5 s window: no app to start, so MCUboot is
 *   waiting for firmware (the image was refused or the update was cut short);
 * - gone for several seconds: MCUboot started the app.
 */
export class UpdaterWatcher {
    private presentSince: number | null = null;
    private goneSince: number | null = null;

    update(now: number, present: boolean): UsbOutcome | null {
        if (present) {
            this.goneSince = null;
            this.presentSince ??= now;
            if (now - this.presentSince >= STUCK_AFTER_MS) return 'waiting-for-firmware';
        } else {
            this.presentSince = null;
            this.goneSince ??= now;
            if (now - this.goneSince >= STARTED_AFTER_MS) return 'started';
        }
        return null;
    }
}

async function watchOutcome(timeoutMs = 45_000): Promise<UsbOutcome> {
    const watcher = new UpdaterWatcher();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const result = watcher.update(Date.now(), (await knownUpdaters()).length > 0);
        if (result) return result;
        await sleep(250);
    }
    return 'unknown';
}
