import { describe, expect, it } from 'vitest';

import { DfuRequest, DfuState, type DfuTransport, download, findFunctionalDescriptor, toIdle } from './dfu';

/** A fake USB DFU updater with Zephyr's state machine. */
function fakeUpdater({ busyPolls = 1, failAtBlock = -1, startState = DfuState.DfuIdle as number, vanishAtEnd = true } = {}) {
    let state = startState;
    let status = 0;
    let busyLeft = 0;
    const received: Uint8Array[] = [];
    let gone = false;
    const requests: string[] = [];

    const t: DfuTransport = {
        async controlOut(request, value, data) {
            if (gone) throw new Error('NetworkError: device disconnected');
            requests.push(`out ${request}:${value}`);
            if (request === DfuRequest.ClrStatus) {
                state = DfuState.DfuIdle;
                status = 0;
            } else if (request === DfuRequest.Abort) {
                state = DfuState.DfuIdle;
            } else if (request === DfuRequest.Dnload) {
                if (data!.length === 0) {
                    state = DfuState.ManifestSync;
                    return;
                }
                if (value !== received.length) throw new Error('block out of order');
                if (value === failAtBlock) {
                    state = DfuState.Error;
                    status = 3;
                    return;
                }
                received.push(data!.slice());
                state = DfuState.DnBusy;
                busyLeft = busyPolls;
            }
        },
        async controlIn(request) {
            if (gone) throw new Error('NetworkError: device disconnected');
            if (request !== DfuRequest.GetStatus) throw new Error('unexpected request');
            if (state === DfuState.DnBusy && busyLeft-- <= 0) state = DfuState.DnloadIdle;
            else if (state === DfuState.ManifestSync) {
                state = DfuState.Manifest;
            } else if (state === DfuState.Manifest && vanishAtEnd) {
                gone = true; // CONFIG_USB_DFU_REBOOT: restarts while manifesting
                throw new Error('NetworkError: device disconnected');
            } else if (state === DfuState.Manifest) state = DfuState.DfuIdle;
            return new Uint8Array([status, 10, 0, 0, state, 0]);
        },
    };
    return { t, received, requests };
}

const opts = { transferSize: 64, sleep: async () => {} };
const data = Uint8Array.from({ length: 1000 }, (_, i) => i & 0xff);

describe('download', () => {
    it('sends every block and ends with an empty one', async () => {
        const { t, received } = fakeUpdater();
        const progress: number[] = [];
        await toIdle(t);
        await download(t, data, { ...opts, onProgress: s => progress.push(s) });
        expect(received).toHaveLength(16);
        expect(new Uint8Array(received.flatMap(b => [...b]))).toEqual(data);
        expect(progress.at(-1)).toBe(1000);
    });

    it('also accepts a device that stays connected after manifesting', async () => {
        const { t } = fakeUpdater({ vanishAtEnd: false });
        await download(t, data, opts);
    });

    it('reports a write failure', async () => {
        const { t } = fakeUpdater({ failAtBlock: 3 });
        await expect(download(t, data, opts)).rejects.toThrow(/block 3: writing flash failed/);
    });

    it('clears an earlier error before starting', async () => {
        const { t, requests } = fakeUpdater({ startState: DfuState.Error });
        await toIdle(t);
        expect(requests).toContain(`out ${DfuRequest.ClrStatus}:0`);
    });
});

describe('findFunctionalDescriptor', () => {
    it('reads the DFU functional descriptor of the right interface', () => {
        // config (9), interface 0 alt 0 (9), interface 0 alt 1 (9), DFU functional (9)
        const config = new Uint8Array([
            9, 2, 36, 0, 1, 1, 0, 0x80, 50,
            9, 4, 0, 0, 0, 0xfe, 1, 2, 4,
            9, 4, 0, 1, 0, 0xfe, 1, 2, 5,
            9, 0x21, 0x0b, 0xe8, 0x03, 0x00, 0x04, 0x10, 0x01,
        ]);
        expect(findFunctionalDescriptor(config, 0)).toEqual({ attributes: 0x0b, detachTimeoutMs: 1000, transferSize: 1024 });
        expect(findFunctionalDescriptor(config, 1)).toBeNull();
    });
});
