/**
 * A fake DataDisc for tests: answers SMP requests the way Zephyr's mcumgr
 * does (os, image and fs groups) and keeps its slots across reconnects.
 * Only for tests; not part of the app.
 */
import { Decoder } from 'cbor-x';

import { Group, ImageCommand, Op, OsCommand, type SmpTransport, decodeHeader, encodeFrame } from '../smp/smp';

const cbor = new Decoder({ useRecords: false, mapsAsObjects: true });

export interface FakeSlot {
    version: string;
    hash: Uint8Array;
    bytes?: Uint8Array;
    confirmed: boolean;
    pending: boolean;
}

export interface FakeDiscOptions {
    /** SMP buffer size reported by MCUmgr Parameters; undefined = command not supported. */
    bufSize?: number;
    /** Bytes per notification, as with a Bluetooth link's MTU. */
    packetSize?: number;
    /** What happens to a pending image at reset. */
    afterReset?: 'confirm' | 'no-confirm' | 'refuse';
    /** Answer image uploads with this rc, e.g. 10 (busy). */
    uploadRc?: number;
    files?: Record<string, Uint8Array>;
    /** Bytes of file per download answer (the DataDisc sends 2048). */
    fileChunk?: number;
    /** Answer a download request with "busy" (rc 10) when this returns true. */
    fileBusy?: (off: number) => boolean;
    /** Delay before each answer, to mimic a slow link. */
    replyDelayMs?: number;
    /** Works out an image's hash from its bytes, as the device reads its TLV. */
    hashOf: (bytes: Uint8Array) => Promise<Uint8Array>;
    versionOf: (bytes: Uint8Array) => string;
    /** Answer this request with "busy" (rc 10) when it returns true, as while logging. */
    busy?: (group: number, id: number, op: number) => boolean;
    /** Called after a reset request was answered. */
    onReset?: () => void;
}

export class FakeDisc {
    slots: (FakeSlot | null)[];
    requests: { group: number; id: number; op: number; body: Record<string, unknown>; size: number }[] = [];
    resets = 0;
    private upload: { len: number; data: Uint8Array; received: number } | null = null;
    private listener?: (bytes: Uint8Array) => void;

    constructor(
        running: FakeSlot,
        readonly opts: FakeDiscOptions,
    ) {
        this.slots = [running, null];
    }

    /** A transport to this disc, as after connecting. */
    connect(): SmpTransport {
        return {
            send: frame => this.handle(frame),
            onReceive: l => {
                this.listener = l;
                return () => (this.listener = undefined);
            },
        };
    }

    private reply(frame: Uint8Array, body: object) {
        const h = decodeHeader(frame);
        const out = encodeFrame({ op: h.op + 1, group: h.group, seq: h.seq, id: h.id }, body);
        const size = this.opts.packetSize ?? 20;
        const listener = this.listener;
        setTimeout(() => {
            for (let pos = 0; pos < out.length; pos += size) listener?.(out.slice(pos, pos + size));
        }, this.opts.replyDelayMs ?? 0);
    }

    private async handle(frame: Uint8Array): Promise<void> {
        const h = decodeHeader(frame);
        const body = cbor.decode(frame.subarray(8)) as Record<string, unknown>;
        this.requests.push({ group: h.group, id: h.id, op: h.op, body, size: frame.length });
        const rc = (n: number) => this.reply(frame, { rc: n });

        if (this.opts.bufSize && frame.length > this.opts.bufSize) return rc(7); // too large
        if (this.opts.busy?.(h.group, h.id, h.op)) return rc(10);

        if (h.group === Group.Os) {
            if (h.id === OsCommand.Echo) return this.reply(frame, { r: body.d });
            if (h.id === OsCommand.McumgrParams) {
                return this.opts.bufSize ? this.reply(frame, { buf_size: this.opts.bufSize, buf_count: 4 }) : rc(8);
            }
            if (h.id === OsCommand.Reset) {
                this.reply(frame, {});
                this.resets++;
                await this.mcubootReset();
                this.opts.onReset?.();
                return;
            }
        }

        if (h.group === Group.Image && h.id === ImageCommand.State) {
            if (h.op === Op.Write) {
                const slot = this.slots.find(s => s && equal(s.hash, body.hash as Uint8Array));
                if (!slot) return rc(3);
                if (body.confirm) slot.confirmed = true;
                else slot.pending = true;
            }
            return this.reply(frame, { images: this.imageList() });
        }

        if (h.group === Group.Image && h.id === ImageCommand.Upload) {
            if (this.opts.uploadRc) return rc(this.opts.uploadRc);
            const off = body.off as number;
            const data = body.data as Uint8Array;
            if (off === 0) {
                this.upload = { len: body.len as number, data: new Uint8Array(body.len as number), received: 0 };
                this.slots[1] = null;
            }
            if (!this.upload || off !== this.upload.received) return this.reply(frame, { rc: 0, off: this.upload?.received ?? 0 });
            this.upload.data.set(data, off);
            this.upload.received += data.length;
            if (this.upload.received >= this.upload.len) {
                const bytes = this.upload.data;
                this.slots[1] = {
                    bytes,
                    hash: await this.opts.hashOf(bytes),
                    version: this.opts.versionOf(bytes),
                    confirmed: false,
                    pending: false,
                };
                this.upload = null;
            }
            return this.reply(frame, { rc: 0, off: off + data.length });
        }

        if (h.group === Group.Fs && h.id === 0 && h.op === Op.Read) {
            const off = body.off as number;
            if (this.opts.fileBusy?.(off)) return rc(10);
            const file = this.opts.files?.[(body.name as string).toLowerCase()];
            if (!file) return rc(5);
            const data = file.subarray(off, off + (this.opts.fileChunk ?? 100));
            return this.reply(frame, off === 0 ? { off, data, len: file.length } : { off, data });
        }

        return rc(8);
    }

    /** What MCUboot and the new app do at a reset. */
    private async mcubootReset() {
        const [running, update] = this.slots;
        if (!update?.pending) return;
        update.pending = false;
        if (this.opts.afterReset === 'refuse') {
            this.slots[1] = null; // MCUboot erases an image it will not start
            return;
        }
        this.slots = [update, running]; // swapped
        if (this.opts.afterReset !== 'no-confirm') update.confirmed = true;
    }

    private imageList() {
        return this.slots.flatMap((s, slot) =>
            s
                ? [
                      {
                          image: 0,
                          slot,
                          version: s.version,
                          hash: s.hash,
                          bootable: true,
                          ...(s.pending ? { pending: true } : {}),
                          ...(s.confirmed ? { confirmed: true } : {}),
                          ...(slot === 0 ? { active: true } : {}),
                      },
                  ]
                : [],
        );
    }
}

function equal(a: Uint8Array, b: Uint8Array) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
}
