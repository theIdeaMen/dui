/**
 * USB DFU 1.1 download, as dfu-util does it, over an abstract transport so it
 * is testable without a device. The WebUSB side is in usb.ts.
 */

export const DfuRequest = { Detach: 0, Dnload: 1, Upload: 2, GetStatus: 3, ClrStatus: 4, GetState: 5, Abort: 6 } as const;

export const DfuState = {
    AppIdle: 0,
    AppDetach: 1,
    DfuIdle: 2,
    DnloadSync: 3,
    DnBusy: 4,
    DnloadIdle: 5,
    ManifestSync: 6,
    Manifest: 7,
    ManifestWaitReset: 8,
    UploadIdle: 9,
    Error: 10,
} as const;

const STATUS_TEXT = [
    'OK',
    'the device cannot handle this file',
    'the file was rejected',
    'writing flash failed',
    'erasing flash failed',
    'erase check failed',
    'programming failed',
    'verification failed',
    'address out of range',
    'the download ended too early',
    'the firmware is corrupt',
    'vendor-specific error',
    'unexpected USB reset',
    'unexpected power-on reset',
    'unknown error',
    'the device stalled a request',
];

/** Functional descriptor bmAttributes. */
export const DfuAttr = { CanDnload: 1, CanUpload: 2, ManifestationTolerant: 4, WillDetach: 8 } as const;

export interface DfuTransport {
    controlOut(request: number, value: number, data?: Uint8Array): Promise<void>;
    controlIn(request: number, value: number, length: number): Promise<Uint8Array>;
}

export interface DfuStatus {
    status: number;
    pollTimeoutMs: number;
    state: number;
}

export class DfuError extends Error {
    constructor(
        message: string,
        readonly status?: number,
    ) {
        super(message);
    }
}

export interface FunctionalDescriptor {
    attributes: number;
    detachTimeoutMs: number;
    transferSize: number;
}

/**
 * Find the DFU functional descriptor (type 0x21) of an interface in a raw
 * configuration descriptor. WebUSB does not expose class descriptors.
 */
export function findFunctionalDescriptor(config: Uint8Array, interfaceNumber: number): FunctionalDescriptor | null {
    let pos = 0;
    let inInterface = false;
    while (pos + 2 <= config.length) {
        const len = config[pos];
        const type = config[pos + 1];
        if (len < 2) break;
        if (type === 0x04) inInterface = config[pos + 2] === interfaceNumber;
        if (type === 0x21 && inInterface && len >= 7) {
            return {
                attributes: config[pos + 2],
                detachTimeoutMs: config[pos + 3] | (config[pos + 4] << 8),
                transferSize: config[pos + 5] | (config[pos + 6] << 8),
            };
        }
        pos += len;
    }
    return null;
}

export async function getStatus(t: DfuTransport): Promise<DfuStatus> {
    const d = await t.controlIn(DfuRequest.GetStatus, 0, 6);
    if (d.length < 6) throw new DfuError('short status reply from the device');
    return { status: d[0], pollTimeoutMs: d[1] | (d[2] << 8) | (d[3] << 16), state: d[4] };
}

function statusError(s: DfuStatus, doing: string): DfuError {
    return new DfuError(`${doing}: ${STATUS_TEXT[s.status] ?? `status ${s.status}`}`, s.status);
}

/** Bring the device to dfuIDLE, clearing an earlier error or download. */
export async function toIdle(t: DfuTransport): Promise<void> {
    let s = await getStatus(t);
    if (s.state === DfuState.Error) {
        await t.controlOut(DfuRequest.ClrStatus, 0);
        s = await getStatus(t);
    }
    if (s.state !== DfuState.DfuIdle) {
        await t.controlOut(DfuRequest.Abort, 0);
        s = await getStatus(t);
    }
    if (s.state !== DfuState.DfuIdle) throw new DfuError(`the updater is not ready (state ${s.state})`);
}

export interface DownloadOptions {
    transferSize: number;
    onProgress?(sent: number, total: number): void;
    sleep(ms: number): Promise<void>;
    /** Longest wait for one block to be written; erasing flash can take seconds. */
    blockTimeoutMs?: number;
}

/** Wait while the device is busy, until it leaves the given busy states. */
async function pollWhile(t: DfuTransport, busy: number[], opts: DownloadOptions, doing: string): Promise<DfuStatus> {
    const deadline = Date.now() + (opts.blockTimeoutMs ?? 60_000);
    for (;;) {
        const s = await getStatus(t);
        if (s.status !== 0) throw statusError(s, doing);
        if (!busy.includes(s.state)) return s;
        if (Date.now() > deadline) throw new DfuError(`${doing}: the device stopped responding`);
        await opts.sleep(Math.max(s.pollTimeoutMs, 5));
    }
}

/**
 * Send a file with DFU_DNLOAD, block by block, then end the download with
 * an empty block. With CONFIG_USB_DFU_REBOOT the device restarts while it
 * manifests, so losing it at the end is expected and not an error.
 */
export async function download(t: DfuTransport, data: Uint8Array, opts: DownloadOptions): Promise<void> {
    const size = opts.transferSize;
    if (!size) throw new DfuError('the updater did not report a transfer size');

    let block = 0;
    for (let pos = 0; pos < data.length; pos += size, block++) {
        const chunk = data.subarray(pos, pos + size);
        await t.controlOut(DfuRequest.Dnload, block & 0xffff, chunk);
        const s = await pollWhile(t, [DfuState.DnloadSync, DfuState.DnBusy], opts, `Writing block ${block}`);
        if (s.state !== DfuState.DnloadIdle) throw new DfuError(`unexpected updater state ${s.state} during the download`);
        opts.onProgress?.(pos + chunk.length, data.length);
    }

    // An empty block ends the download; the device then installs ("manifests").
    await t.controlOut(DfuRequest.Dnload, block & 0xffff, new Uint8Array(0));
    try {
        await pollWhile(t, [DfuState.ManifestSync, DfuState.Manifest], opts, 'Finishing the download');
    } catch (err) {
        if (err instanceof DfuError && err.status !== undefined) throw err; // the device reported a failure
        // Otherwise the device went away: it is restarting, as expected.
    }
}
