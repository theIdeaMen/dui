/**
 * mcumgr image management (group 1) and the OS commands a firmware update
 * needs: the same steps as smpmgr's `upgrade` and the nRF Connect Device
 * Manager app.
 */
import { Group, ImageCommand, Op, OsCommand, SmpError, type SmpClient, encodeFrame } from './smp';

export interface SlotImage {
    image: number;
    slot: number;
    version: string;
    hash?: Uint8Array;
    bootable: boolean;
    pending: boolean;
    confirmed: boolean;
    active: boolean;
    permanent: boolean;
}

export interface McumgrParams {
    bufSize: number;
    bufCount: number;
}

/** Without MCUmgr Parameters, assume Zephyr's default SMP buffer size. */
const DEFAULT_PARAMS: McumgrParams = { bufSize: 384, bufCount: 4 };

/** The first chunks are slow: the update slot is erased as the image arrives. */
const UPLOAD_TIMEOUT_MS = 30_000;

export function parseImageList(body: Record<string, unknown>): SlotImage[] {
    const images = Array.isArray(body.images) ? body.images : [];
    return images.map((raw: Record<string, unknown>) => ({
        image: typeof raw.image === 'number' ? raw.image : 0,
        slot: Number(raw.slot ?? 0),
        version: String(raw.version ?? '?'),
        hash: raw.hash instanceof Uint8Array ? new Uint8Array(raw.hash) : undefined,
        // Zephyr leaves out flags that are false
        bootable: raw.bootable === true,
        pending: raw.pending === true,
        confirmed: raw.confirmed === true,
        active: raw.active === true,
        permanent: raw.permanent === true,
    }));
}

export async function listImages(smp: SmpClient): Promise<SlotImage[]> {
    return parseImageList(await smp.request(Op.Read, Group.Image, ImageCommand.State));
}

export async function readParams(smp: SmpClient): Promise<McumgrParams> {
    try {
        const rsp = await smp.request(Op.Read, Group.Os, OsCommand.McumgrParams);
        const bufSize = Number(rsp.buf_size);
        if (!bufSize) return DEFAULT_PARAMS;
        return { bufSize, bufCount: Number(rsp.buf_count ?? 1) };
    } catch (err) {
        if (err instanceof SmpError && err.rc === 8) return DEFAULT_PARAMS; // not supported
        throw err;
    }
}

/**
 * The largest chunk of image data whose upload request fits the device's
 * SMP buffer, worked out from the encoded size of the biggest request.
 */
export function uploadChunkSize(bufSize: number, imageSize: number): number {
    const largest = {
        image: 0,
        len: imageSize,
        off: imageSize,
        sha: new Uint8Array(32),
        upgrade: false,
        data: new Uint8Array(0),
    };
    const overhead = encodeFrame({ op: Op.Write, group: Group.Image, seq: 0, id: ImageCommand.Upload }, largest).length;
    // The data length header grows from 1 to 3 bytes, and leave some margin.
    const size = bufSize - overhead - 2 - 16;
    if (size < 32) throw new SmpError(`the device's buffer (${bufSize} bytes) is too small for uploads`);
    return size & ~3; // whole words, for flash writes
}

export interface UploadProgress {
    sent: number;
    total: number;
}

/** Upload an image to the update slot (slot 1 of image 0). */
export async function uploadImage(
    smp: SmpClient,
    image: Uint8Array,
    {
        chunkSize,
        onProgress,
        signal,
    }: { chunkSize: number; onProgress?: (p: UploadProgress) => void; signal?: AbortSignal },
): Promise<void> {
    // The SHA-256 of the whole file lets the device spot a resumed upload
    // and check the result.
    const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', image.slice()));
    let off = 0;
    let stalls = 0;

    while (off < image.length) {
        signal?.throwIfAborted();
        const data = image.subarray(off, off + chunkSize);
        const body =
            off === 0
                ? { image: 0, len: image.length, off, sha, upgrade: false, data }
                : { off, data };
        const rsp = await smp.request(Op.Write, Group.Image, ImageCommand.Upload, body, {
            timeoutMs: UPLOAD_TIMEOUT_MS,
        });

        if (rsp.match === false) throw new SmpError('the image was damaged on the way (hash mismatch)');
        const next = Number(rsp.off);
        if (!Number.isFinite(next) || next > image.length) throw new SmpError(`device sent offset ${String(rsp.off)}`);
        // The device says where to continue: normally off + chunk, but it may
        // ask for a resend, or skip ahead when resuming an earlier upload.
        stalls = next <= off ? stalls + 1 : 0;
        if (stalls > 3) throw new SmpError(`upload stuck at byte ${off}`);
        off = next;
        onProgress?.({ sent: off, total: image.length });
    }
}

/** Mark an image to be tried once at the next reset (confirm = false). */
export async function testImage(smp: SmpClient, hash: Uint8Array): Promise<SlotImage[]> {
    const rsp = await smp.request(Op.Write, Group.Image, ImageCommand.State, { hash, confirm: false });
    return parseImageList(rsp);
}

/**
 * Ask the device to restart. It may restart before it answers, so a missing
 * answer is not an error.
 */
export async function resetDevice(smp: SmpClient): Promise<void> {
    try {
        await smp.request(Op.Write, Group.Os, OsCommand.Reset, {}, { timeoutMs: 3000 });
    } catch (err) {
        if (err instanceof SmpError && err.rc !== undefined) throw err; // the device refused
    }
}
