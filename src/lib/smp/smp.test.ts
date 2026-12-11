import { Decoder, Encoder } from 'cbor-x';
import { describe, expect, it } from 'vitest';

import { FrameAssembler, Group, Op, SmpClient, SmpError, type SmpTransport, decodeHeader, encodeFrame } from './smp';

const cbor = {
    enc: new Encoder({ useRecords: false, mapsAsObjects: true }),
    dec: new Decoder({ useRecords: false, mapsAsObjects: true }),
};

interface FakeOptions {
    files?: Record<string, Uint8Array>;
    /** Bytes per notification, like a Bluetooth link with a small MTU. */
    packetSize?: number;
    /** Bytes of file data per response, like CONFIG_MCUMGR_BUF_SIZE limits it. */
    chunkSize?: number;
    /** Report errors the SMP v2 way: {err: {group, rc}}. */
    v2Errors?: boolean;
    /** Drop the response with this sequence number. */
    dropSeq?: number;
}

/** A fake DataDisc that answers fs_mgmt and os echo requests. */
function fakeDevice(opts: FakeOptions = {}) {
    const { files = {}, packetSize = 20, chunkSize = 100 } = opts;
    let listener: ((bytes: Uint8Array) => void) | undefined;
    const requests: Record<string, unknown>[] = [];

    const reply = (req: ReturnType<typeof decodeHeader>, body: object) => {
        const frame = encodeFrame({ op: req.op + 1, group: req.group, seq: req.seq, id: req.id }, body);
        // Deliver asynchronously and in fragments, as notifications arrive.
        setTimeout(() => {
            for (let pos = 0; pos < frame.length; pos += packetSize) listener?.(frame.slice(pos, pos + packetSize));
        }, 0);
    };

    const transport: SmpTransport = {
        async send(frame) {
            const header = decodeHeader(frame);
            const body = cbor.dec.decode(frame.subarray(8)) as Record<string, unknown>;
            requests.push(body);
            if (header.seq === opts.dropSeq) return;
            const error = (rc: number) => reply(header, opts.v2Errors ? { err: { group: header.group, rc } } : { rc });

            if (header.group === Group.Os && header.id === 0) return reply(header, { r: body.d });
            if (header.group === Group.Fs && header.id === 0 && header.op === Op.Read) {
                const file = files[body.name as string];
                if (!file) return error(5);
                const off = body.off as number;
                const data = file.subarray(off, off + chunkSize);
                return reply(header, off === 0 ? { off, data, len: file.length } : { off, data });
            }
            return error(8);
        },
        onReceive(l) {
            listener = l;
            return () => (listener = undefined);
        },
    };
    return { transport, requests };
}

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7) & 0xff);

describe('encodeFrame', () => {
    it('writes the SMP header big-endian', () => {
        const frame = encodeFrame({ op: Op.Read, group: Group.Fs, seq: 42, id: 0 }, { off: 0, name: '/a' });
        expect([...frame.subarray(0, 8)]).toEqual([0, 0, 0, frame.length - 8, 0, 8, 42, 0]);
        expect(cbor.dec.decode(frame.subarray(8))).toEqual({ off: 0, name: '/a' });
    });
});

describe('FrameAssembler', () => {
    it('joins fragments and splits back-to-back frames', () => {
        const a = encodeFrame({ op: 1, group: 0, seq: 1, id: 0 }, { r: 'hello' });
        const b = encodeFrame({ op: 1, group: 0, seq: 2, id: 0 }, { r: 'world' });
        const stream = new Uint8Array([...a, ...b]);
        const asm = new FrameAssembler();
        const frames = [...asm.push(stream.subarray(0, 5)), ...asm.push(stream.subarray(5, 17)), ...asm.push(stream.subarray(17))];
        expect(frames).toEqual([a, b]);
    });
});

describe('SmpClient', () => {
    it('echoes', async () => {
        const client = new SmpClient(fakeDevice().transport);
        expect(await client.echo('ping')).toBe('ping');
    });

    it('downloads a file in chunks, reassembling fragmented responses', async () => {
        const file = bytes(1234);
        const { transport, requests } = fakeDevice({ files: { '/NAND:/latest.ddl': file } });
        const progress: [number, number | null][] = [];
        const client = new SmpClient(transport);

        const got = await client.downloadFile('/NAND:/latest.ddl', p => progress.push([p.received, p.total]));

        expect(got).toEqual(file);
        expect(requests.map(r => r.off)).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200]);
        expect(progress.at(-1)).toEqual([1234, 1234]);
    });

    it('downloads an empty file', async () => {
        const client = new SmpClient(fakeDevice({ files: { '/e': new Uint8Array(0) } }).transport);
        expect(await client.downloadFile('/e')).toEqual(new Uint8Array(0));
    });

    it.each([false, true])('reports a missing file (v2 errors: %s)', async v2Errors => {
        const client = new SmpClient(fakeDevice({ v2Errors }).transport);
        await expect(client.downloadFile('/nope')).rejects.toThrow(/no such file/);
    });

    it('reports an unsupported command, as when fs_mgmt is not enabled', async () => {
        const client = new SmpClient(fakeDevice().transport);
        const err = await client.request(Op.Read, Group.Image, 0).catch(e => e);
        expect(err).toBeInstanceOf(SmpError);
        expect(err.rc).toBe(8);
    });

    it('times out when the device does not answer', async () => {
        const client = new SmpClient(fakeDevice({ dropSeq: 0 }).transport, 20);
        await expect(client.echo('x')).rejects.toThrow(/no response/);
        expect(await client.echo('y')).toBe('y'); // the next request still works
    });

    it('stops when aborted', async () => {
        const controller = new AbortController();
        const client = new SmpClient(fakeDevice({ files: { '/f': bytes(500) } }).transport);
        const download = client.downloadFile('/f', () => controller.abort(), controller.signal);
        await expect(download).rejects.toThrow(/abort/i);
    });

    it('fails pending requests when closed', async () => {
        const client = new SmpClient(fakeDevice({ dropSeq: 0 }).transport);
        const pending = client.echo('x');
        client.close();
        await expect(pending).rejects.toThrow(/closed/);
    });
});
