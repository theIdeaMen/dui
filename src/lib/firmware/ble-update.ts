/**
 * Firmware update over Bluetooth, the same steps as smpmgr's `upgrade`:
 *
 * 1. read the images on the disc,
 * 2. upload the new one to the update slot (slot 1),
 * 3. mark it for test (confirm = false) and reset the disc,
 * 4. wait while MCUboot swaps the images, reconnect,
 * 5. check that the new image is running and has confirmed itself.
 *
 * If the new app never confirms itself, MCUboot goes back to the old one at
 * the next reset; DUI reports that as "rolled back", not success.
 *
 * The connection is passed in, so this runs against a fake disc in tests.
 */
import { listImages, readParams, resetDevice, testImage, uploadChunkSize, uploadImage, type SlotImage } from '../smp/img';
import type { SmpClient } from '../smp/smp';
import { type FirmwareImage, normalizeDeviceVersion, sameBytes } from './image';

export type BleStep = 'checking' | 'uploading' | 'installing' | 'restarting' | 'verifying';

export type BleResult =
    /** The new firmware is running and confirmed. */
    | { kind: 'updated'; version: string }
    /** The new firmware is running but did not confirm itself: the next reset rolls it back. */
    | { kind: 'not-confirmed'; version: string }
    /** The disc is running the old firmware: MCUboot refused or rolled back the new one. */
    | { kind: 'rolled-back'; running: string };

export class UpdateError extends Error {}

export interface BleUpdateDeps {
    /** The SMP client of the current connection; it changes after a reconnect. */
    smp(): SmpClient;
    /** Learn the largest Bluetooth packet the link carries, before uploading. Optional. */
    prepareUpload?(): Promise<void>;
    /** After the reset: wait for the disc to come back and reconnect to it. */
    reconnect(signal?: AbortSignal): Promise<void>;
    sleep(ms: number): Promise<void>;
}

export interface BleUpdateEvents {
    onStep?(step: BleStep): void;
    onProgress?(sent: number, total: number): void;
}

/** The image the disc is running now. */
export function runningImage(images: SlotImage[]): SlotImage | undefined {
    return images.find(i => i.image === 0 && i.active) ?? images.find(i => i.image === 0 && i.slot === 0);
}

/**
 * Run the whole update. `signal` cancels the upload only: once the image is
 * marked for test and the disc resets, the update can no longer be stopped.
 */
export async function bleUpdate(
    firmware: FirmwareImage,
    deps: BleUpdateDeps,
    events: BleUpdateEvents = {},
    signal?: AbortSignal,
): Promise<BleResult> {
    events.onStep?.('checking');
    const before = await listImages(deps.smp());
    if (sameBytes(runningImage(before)?.hash, firmware.hash)) {
        throw new UpdateError('The disc is already running this firmware.');
    }

    events.onStep?.('uploading');
    await deps.prepareUpload?.();
    const params = await readParams(deps.smp());
    const chunkSize = uploadChunkSize(params.bufSize, firmware.bytes.length);
    events.onProgress?.(0, firmware.bytes.length);
    await uploadImage(deps.smp(), firmware.bytes, {
        chunkSize,
        signal,
        onProgress: p => events.onProgress?.(p.sent, p.total),
    });

    events.onStep?.('installing');
    const uploaded = (await listImages(deps.smp())).find(i => i.image === 0 && i.slot === 1);
    if (!sameBytes(uploaded?.hash, firmware.hash)) {
        throw new UpdateError('The image did not arrive intact in the update slot. Try again.');
    }
    const marked = (await testImage(deps.smp(), firmware.hash)).find(i => sameBytes(i.hash, firmware.hash));
    if (!marked?.pending) throw new UpdateError('The disc did not accept the new image for installing.');
    signal?.throwIfAborted();

    events.onStep?.('restarting');
    await resetDevice(deps.smp());
    await deps.reconnect();

    events.onStep?.('verifying');
    // The new app confirms itself shortly after it starts.
    for (let attempt = 0; ; attempt++) {
        const running = runningImage(await listImages(deps.smp()));
        const version = normalizeDeviceVersion(running?.version ?? '?');
        if (!sameBytes(running?.hash, firmware.hash)) return { kind: 'rolled-back', running: version };
        if (running?.confirmed) return { kind: 'updated', version };
        if (attempt >= 10) return { kind: 'not-confirmed', version };
        await deps.sleep(2000);
    }
}
