import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { uploadChunkSize } from '../smp/img';
import { Group, ImageCommand, SmpClient, encodeFrame, Op } from '../smp/smp';
import { FakeDisc, type FakeDiscOptions } from '../testing/fake-disc';
import { bleUpdate, type BleStep } from './ble-update';
import { type FirmwareImage, formatVersion, readFirmwareFile } from './image';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url)));
const newFirmware = await readFirmwareFile('app.bin', fixture('app-1.2.3+4.bin'));
const oldFirmware = await readFirmwareFile('old.bin', fixture('app-protected-tlv.bin'));

function setup(opts: Partial<FakeDiscOptions> = {}) {
    const disc = new FakeDisc(
        { version: '2.0.0', hash: oldFirmware.hash, confirmed: true, pending: false },
        {
            bufSize: 2475,
            packetSize: 244,
            hashOf: async b => (await readFirmwareFile('x', b)).hash,
            versionOf: b => {
                const v = new DataView(b.buffer, b.byteOffset);
                return `${v.getUint8(20)}.${v.getUint8(21)}.${v.getUint16(22, true)}.${v.getUint32(24, true)}`;
            },
            ...opts,
        },
    );
    let smp = new SmpClient(disc.connect());
    const steps: BleStep[] = [];
    const waiting: boolean[] = [];
    const progress: number[] = [];
    let reconnects = 0;
    const run = (firmware: FirmwareImage = newFirmware, signal?: AbortSignal) =>
        bleUpdate(
            firmware,
            {
                smp: () => smp,
                reconnect: async () => {
                    reconnects++;
                    smp.close();
                    smp = new SmpClient(disc.connect());
                },
                sleep: async () => {},
            },
            { onStep: s => steps.push(s), onProgress: sent => progress.push(sent), onWaiting: w => waiting.push(w) },
            signal,
        );
    return { disc, run, steps, progress, waiting, reconnects: () => reconnects };
}

describe('bleUpdate', () => {
    it('uploads, installs and verifies a new image', async () => {
        const { disc, run, steps, progress, reconnects } = setup();

        expect(await run()).toEqual({ kind: 'updated', version: '1.2.3+4' });

        expect(steps).toEqual(['checking', 'uploading', 'installing', 'restarting', 'verifying']);
        expect(disc.slots[0]?.bytes).toEqual(newFirmware.bytes);
        expect(disc.resets).toBe(1);
        expect(reconnects()).toBe(1);
        expect(progress.at(-1)).toBe(newFirmware.bytes.length);
        // Every request fitted the device's buffer
        expect(Math.max(...disc.requests.map(r => r.size))).toBeLessThanOrEqual(2475);
        // The image was marked for test, not confirmed
        expect(disc.requests.find(r => r.group === Group.Image && r.op === Op.Write && r.id === ImageCommand.State)?.body.confirm).toBe(false);
    });

    it('reports a rollback when MCUboot keeps the old image', async () => {
        const { run } = setup({ afterReset: 'refuse' });
        expect(await run()).toEqual({ kind: 'rolled-back', running: '2.0.0' });
    });

    it('reports an image that started but never confirmed itself', async () => {
        const { run } = setup({ afterReset: 'no-confirm' });
        expect(await run()).toEqual({ kind: 'not-confirmed', version: '1.2.3+4' });
    });

    it('refuses to send the firmware the disc is already running', async () => {
        const { run, disc } = setup();
        await expect(run(oldFirmware)).rejects.toThrow(/already running/);
        expect(disc.requests.some(r => r.id === ImageCommand.Upload && r.group === Group.Image)).toBe(false);
    });

    it('works with small buffers when MCUmgr Parameters is not supported', async () => {
        const { run, disc } = setup({ bufSize: undefined, packetSize: 20 });
        expect((await run()).kind).toBe('updated');
        const uploads = disc.requests.filter(r => r.group === Group.Image && r.id === ImageCommand.Upload);
        expect(Math.max(...uploads.map(r => r.size))).toBeLessThanOrEqual(384);
    });

    it('passes on a busy disc', async () => {
        const { run } = setup({ uploadRc: 10 });
        await expect(run()).rejects.toThrow(/busy/);
    });

    it('can be cancelled during the upload, before anything is installed', async () => {
        const controller = new AbortController();
        const { run, disc, steps } = setup();
        const update = run(newFirmware, controller.signal);
        setTimeout(() => controller.abort(), 0);
        await expect(update).rejects.toThrow(/abort/i);
        expect(steps).not.toContain('restarting');
        expect(disc.slots[0]?.hash).toEqual(oldFirmware.hash);
        expect(disc.resets).toBe(0);
    });
});

describe('bleUpdate while the disc is logging', () => {
    const isReset = (g: number, id: number) => g === Group.Os && id === 1;
    const isTest = (g: number, id: number, op: number) => g === Group.Image && id === 0 && op === Op.Write;

    it('waits for a refused restart, then installs', async () => {
        let refusals = 3;
        const { run, waiting, disc } = setup({ busy: (g, id) => isReset(g, id) && refusals-- > 0 });
        expect(await run()).toEqual({ kind: 'updated', version: '1.2.3+4' });
        expect(waiting).toEqual([true, false]);
        expect(disc.resets).toBe(1);
    });

    it('waits when marking the image for install is refused', async () => {
        let refusals = 2;
        const { run } = setup({ busy: (g, id, op) => isTest(g, id, op) && refusals-- > 0 });
        expect((await run()).kind).toBe('updated');
    });

    it('reports the image as ready when the disc keeps logging', async () => {
        const { run, disc, waiting } = setup({ busy: isReset });
        expect(await run()).toEqual({ kind: 'pending', version: '1.2.3+4' });
        expect(disc.slots[1]?.pending).toBe(true);
        expect(disc.resets).toBe(0);
        expect(waiting.at(-1)).toBe(false);
    });

    it('reports the image as ready when the user stops waiting', async () => {
        const controller = new AbortController();
        const { run, disc } = setup({
            busy: (g, id) => {
                if (isReset(g, id)) controller.abort(); // the user clicks "Stop waiting"
                return isReset(g, id);
            },
        });
        expect(await run(newFirmware, controller.signal)).toEqual({ kind: 'pending', version: '1.2.3+4' });
        expect(disc.slots[1]?.pending).toBe(true);
    });

    it('fails, with nothing marked, when the user stops waiting to mark the image', async () => {
        const controller = new AbortController();
        const { run, disc } = setup({
            busy: (g, id, op) => {
                if (isTest(g, id, op)) controller.abort();
                return isTest(g, id, op);
            },
        });
        await expect(run(newFirmware, controller.signal)).rejects.toThrow(/abort/i);
        expect(disc.slots[1]?.pending).toBe(false);
    });
});

describe('uploadChunkSize', () => {
    it.each([384, 512, 2475])('makes requests that fit a %i-byte buffer', size => {
        const total = 475_136;
        const chunk = uploadChunkSize(size, total);
        const frame = encodeFrame(
            { op: Op.Write, group: Group.Image, seq: 255, id: ImageCommand.Upload },
            { image: 0, len: total, off: total - chunk, sha: new Uint8Array(32), upgrade: false, data: new Uint8Array(chunk) },
        );
        expect(frame.length).toBeLessThanOrEqual(size);
        expect(chunk).toBeGreaterThan(size - 128);
    });
});

it('shows the fixture versions', () => {
    expect(formatVersion(newFirmware.version)).toBe('1.2.3+4');
});
