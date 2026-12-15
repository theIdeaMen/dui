/**
 * Minimal client for SMP, the protocol of Zephyr's mcumgr.
 *
 * The DataDisc firmware already serves SMP over Bluetooth (for firmware
 * updates). mcumgr's file-system group (fs_mgmt) adds file download over the
 * same service, so DUI downloads logs with it instead of a custom protocol.
 *
 * Frame: an 8-byte header followed by a CBOR map.
 *
 *     byte 0   op (bits 0-2), protocol version (bits 3-4)
 *     byte 1   flags
 *     byte 2-3 payload length, big-endian
 *     byte 4-5 group, big-endian
 *     byte 6   sequence number
 *     byte 7   command id
 *
 * The transport is abstract (see SmpTransport) so this module runs anywhere and
 * is tested without a device.
 */
import { Decoder, Encoder } from 'cbor-x';

export const SMP_SERVICE = '8d53dc1d-1db7-4cd3-868b-8a527460aa84';
export const SMP_CHARACTERISTIC = 'da2e7828-fbce-4e01-ae9e-261174997c48';

export const Op = { Read: 0, ReadRsp: 1, Write: 2, WriteRsp: 3 } as const;
export type Op = (typeof Op)[keyof typeof Op];

export const Group = { Os: 0, Image: 1, Fs: 8 } as const;

export const FsCommand = { File: 0 } as const;
export const OsCommand = { Echo: 0, Reset: 1, McumgrParams: 6 } as const;
export const ImageCommand = { State: 0, Upload: 1 } as const;

const HEADER_SIZE = 8;

/** Sends whole SMP frames and reports received bytes, which may be fragments. */
export interface SmpTransport {
    send(frame: Uint8Array): Promise<void>;
    /** Register the receiver. Returns a function that unregisters it. */
    onReceive(listener: (bytes: Uint8Array) => void): () => void;
}

export interface SmpHeader {
    op: number;
    flags: number;
    length: number;
    group: number;
    seq: number;
    id: number;
}

const encoder = new Encoder({ useRecords: false, mapsAsObjects: true });
const decoder = new Decoder({ useRecords: false, mapsAsObjects: true });

export function encodeFrame(header: Omit<SmpHeader, 'length' | 'flags'>, body: object): Uint8Array {
    const payload = encoder.encode(body);
    const frame = new Uint8Array(HEADER_SIZE + payload.length);
    const view = new DataView(frame.buffer);
    view.setUint8(0, header.op & 0x07); // protocol version 0: every mcumgr version accepts it
    view.setUint8(1, 0);
    view.setUint16(2, payload.length);
    view.setUint16(4, header.group);
    view.setUint8(6, header.seq);
    view.setUint8(7, header.id);
    frame.set(payload, HEADER_SIZE);
    return frame;
}

export function decodeHeader(bytes: Uint8Array): SmpHeader {
    const view = new DataView(bytes.buffer, bytes.byteOffset, HEADER_SIZE);
    return {
        op: view.getUint8(0) & 0x07,
        flags: view.getUint8(1),
        length: view.getUint16(2),
        group: view.getUint16(4),
        seq: view.getUint8(6),
        id: view.getUint8(7),
    };
}

export function decodeBody(bytes: Uint8Array): Record<string, unknown> {
    const body = decoder.decode(bytes);
    if (typeof body !== 'object' || body === null) throw new SmpError('response is not a CBOR map');
    return body as Record<string, unknown>;
}

export class SmpError extends Error {
    constructor(
        message: string,
        readonly rc?: number,
        /** Set for SMP v2 errors ({err: {group, rc}}), whose rc means something per group. */
        readonly group?: number,
    ) {
        super(message);
    }
}

/** mcumgr's "busy" (MGMT_ERR_EBUSY). */
export const RC_BUSY = 10;

/** The device is busy: for logs, one is being written or closed. */
export function isBusy(err: unknown): boolean {
    return err instanceof SmpError && err.rc === RC_BUSY && (err.group === undefined || err.group === Group.Fs);
}

/** The file does not exist: rc 5 in SMP v1, file-system group rc 3 in SMP v2. */
export function isNoSuchFile(err: unknown): boolean {
    if (!(err instanceof SmpError)) return false;
    return err.group === undefined ? err.rc === 5 : err.group === Group.Fs && err.rc === 3;
}

/** mcumgr result codes (MGMT_ERR_*). */
const RC_TEXT: Record<number, string> = {
    1: 'unknown error',
    2: 'out of memory',
    3: 'invalid value',
    4: 'timed out',
    5: 'no such file or entry',
    6: 'wrong state',
    7: 'response too large',
    8: 'command not supported',
    9: 'corrupt data',
    10: 'busy',
    11: 'access denied',
};

/** Reassembles a byte stream into whole SMP frames. */
export class FrameAssembler {
    private buffer = new Uint8Array(0);

    push(bytes: Uint8Array): Uint8Array[] {
        const merged = new Uint8Array(this.buffer.length + bytes.length);
        merged.set(this.buffer);
        merged.set(bytes, this.buffer.length);
        this.buffer = merged;

        const frames: Uint8Array[] = [];
        while (this.buffer.length >= HEADER_SIZE) {
            const total = HEADER_SIZE + decodeHeader(this.buffer).length;
            if (this.buffer.length < total) break;
            frames.push(this.buffer.slice(0, total));
            this.buffer = this.buffer.slice(total);
        }
        return frames;
    }

    reset(): void {
        this.buffer = new Uint8Array(0);
    }
}

interface Pending {
    resolve: (body: Record<string, unknown>) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    group: number;
    id: number;
}

export interface DownloadProgress {
    received: number;
    /** Total size, once the device has reported it. */
    total: number | null;
    /** The device is busy (writing a log); the download waits and starts over. */
    waiting?: boolean;
}

export interface DownloadOptions {
    onProgress?: (progress: DownloadProgress) => void;
    signal?: AbortSignal;
    /** Wait this long before asking again after a "busy" answer. */
    busyRetryMs?: number;
    /** Give up after the device has been busy this long. */
    busyTimeoutMs?: number;
}

export class SmpClient {
    private seq = 0;
    private readonly assembler = new FrameAssembler();
    private readonly pending = new Map<number, Pending>();
    private readonly unsubscribe: () => void;

    constructor(
        private readonly transport: SmpTransport,
        private readonly timeoutMs = 5000,
    ) {
        this.unsubscribe = transport.onReceive(bytes => this.receive(bytes));
    }

    close(): void {
        this.unsubscribe();
        for (const [seq, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(new SmpError('connection closed'));
            this.pending.delete(seq);
        }
        this.assembler.reset();
    }

    /** Send one request and wait for its response. Throws SmpError on an error result. */
    async request(
        op: Op,
        group: number,
        id: number,
        body: object = {},
        { timeoutMs = this.timeoutMs }: { timeoutMs?: number } = {},
    ): Promise<Record<string, unknown>> {
        const seq = this.seq;
        this.seq = (this.seq + 1) & 0xff;

        const response = new Promise<Record<string, unknown>>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(seq);
                reject(new SmpError(`no response from the device (group ${group}, command ${id})`));
            }, timeoutMs);
            this.pending.set(seq, { resolve, reject, timer, group, id });
        });

        try {
            await this.transport.send(encodeFrame({ op, group, seq, id }, body));
        } catch (err) {
            const p = this.pending.get(seq);
            if (p) {
                clearTimeout(p.timer);
                this.pending.delete(seq);
            }
            throw err;
        }

        const result = await response;
        checkResult(result);
        return result;
    }

    /** Round-trip a string: a cheap way to check SMP works. */
    async echo(text: string): Promise<string> {
        const rsp = await this.request(Op.Write, Group.Os, OsCommand.Echo, { d: text });
        return String(rsp.r);
    }

    /**
     * Download a file from the device with fs_mgmt. The device chooses the
     * chunk size, and reports the total size in its first response.
     *
     * "Busy" (rc 10) means the file is being written or about to change: a
     * log started, or one is still closing. The download waits and then
     * starts over from the beginning, because the file has changed.
     */
    async downloadFile(path: string, opts: DownloadOptions = {}): Promise<Uint8Array> {
        const { onProgress, signal, busyRetryMs = 2000, busyTimeoutMs = 90_000 } = opts;
        let chunks: Uint8Array[] = [];
        let received = 0;
        let total: number | null = null;
        let busySince: number | null = null;

        for (;;) {
            signal?.throwIfAborted();
            let rsp: Record<string, unknown>;
            try {
                rsp = await this.request(Op.Read, Group.Fs, FsCommand.File, { off: received, name: path });
            } catch (err) {
                if (!isBusy(err)) throw err;
                busySince ??= Date.now();
                if (Date.now() - busySince > busyTimeoutMs) throw err;
                chunks = [];
                received = 0;
                total = null;
                onProgress?.({ received, total, waiting: true });
                await abortableSleep(busyRetryMs, signal);
                continue;
            }
            busySince = null;

            if (rsp.off !== received) {
                throw new SmpError(`device sent offset ${String(rsp.off)}, expected ${received}`);
            }
            if (typeof rsp.len === 'number') total = rsp.len;
            const data = rsp.data;
            if (!(data instanceof Uint8Array)) throw new SmpError('download response has no data');

            if (data.length) {
                chunks.push(new Uint8Array(data));
                received += data.length;
            }
            onProgress?.({ received, total });

            if (total === null) throw new SmpError('device did not report the file size');
            if (received >= total) break;
            if (!data.length) throw new SmpError(`download stalled at ${received} of ${total} bytes`);
        }

        const file = new Uint8Array(received);
        let pos = 0;
        for (const c of chunks) {
            file.set(c, pos);
            pos += c.length;
        }
        return file;
    }

    private receive(bytes: Uint8Array): void {
        for (const frame of this.assembler.push(bytes)) {
            const header = decodeHeader(frame);
            const p = this.pending.get(header.seq);
            if (!p || header.group !== p.group || header.id !== p.id) continue; // stale or unsolicited
            clearTimeout(p.timer);
            this.pending.delete(header.seq);
            try {
                p.resolve(decodeBody(frame.subarray(HEADER_SIZE)));
            } catch (err) {
                p.reject(err as Error);
            }
        }
    }
}

/** Throw for an error result, in either the SMP v1 ({rc}) or v2 ({err: {group, rc}}) form. */
function checkResult(body: Record<string, unknown>): void {
    const rc = body.rc;
    if (typeof rc === 'number' && rc !== 0) {
        throw new SmpError(`device returned "${RC_TEXT[rc] ?? `error ${rc}`}" (rc ${rc})`, rc);
    }
    const err = body.err as { group?: unknown; rc?: unknown } | undefined;
    if (typeof err === 'object' && err !== null && typeof err.rc === 'number' && err.rc !== 0) {
        const group = Number(err.group);
        throw new SmpError(`device returned error ${err.rc} of command group ${group}`, err.rc, group);
    }
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(signal.reason);
        }, { once: true });
    });
}
