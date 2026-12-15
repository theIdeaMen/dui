/**
 * Pretend Web Bluetooth and WebUSB devices, for trying the UI in a browser
 * without a DataDisc (open the dev server with ?mock, see README). Never part of the app.
 *
 * - Bluetooth: a DataDisc running FakeDisc behind the SMP characteristic, with
 *   pairing, the battery level, request reassembly and a restart that takes a
 *   while (MCUboot swapping images).
 * - USB: MCUboot's updater, 2FE3:0101: there for 5 s after each restart,
 *   switches to DFU mode on DFU_DETACH, takes a download, restarts, and stays
 *   ("waiting for firmware") if the image is not a DataDisc app.
 */
import { readFirmwareFile, APP_SLOT_ADDRESS } from '../firmware/image';
import { SMP_CHARACTERISTIC, SMP_SERVICE, FrameAssembler } from '../smp/smp';
import { FakeDisc } from './fake-disc';

export interface MockOptions {
    /** Bluetooth: fail pairing (as if the passkey was wrong). */
    pairingFails?: boolean;
    /** Bluetooth: what MCUboot does with the new image. */
    afterReset?: 'confirm' | 'no-confirm' | 'refuse';
    /** Bluetooth: seconds the disc is away while it restarts. */
    restartSeconds?: number;
    /** Bluetooth: a log starts when a download reaches this many bytes, and runs for logSeconds. */
    logStartsAt?: number;
    logSeconds?: number;
    /** Bluetooth: the disc is logging for this many seconds once an update asks it to restart. */
    loggingAtRestart?: number;
    /** Bluetooth: download speed in KB/s (the DataDisc manages about 7). */
    downloadKBps?: number;
    /** USB: the updater cannot be opened (no WinUSB driver). */
    usbAccessDenied?: boolean;
    /** USB: MCUboot refuses whatever is downloaded. */
    usbRefuses?: boolean;
    /** USB: seconds of MCUboot's window. */
    windowSeconds?: number;
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const lower = (u: string) => u.toLowerCase();

export async function install(opts: MockOptions = {}) {
    const old = await readFirmwareFile('old', new Uint8Array(await (await fetch('/src/lib/firmware/__fixtures__/app-protected-tlv.bin')).arrayBuffer()));
    const log: string[] = [];
    // Logs on the disc: the sample throw, and a copy whose end is damaged
    const sample = new Uint8Array(await (await fetch('/sample-throw.ddl')).arrayBuffer());
    const damaged = new Uint8Array(sample.length - 4 + 50);
    damaged.set(sample.subarray(0, sample.length - 4));
    damaged.fill(0xff, sample.length - 4);
    let loggingUntil = 0;
    let restartRefusedUntil = 0;
    (window as unknown as { __mockLog: string[] }).__mockLog = log;

    // ---------------- Bluetooth ----------------
    let paired = false;
    let awayUntil = 0;
    const disc = new FakeDisc(
        { version: '2.0.0', hash: old.hash, confirmed: true, pending: false },
        {
            bufSize: 2475,
            packetSize: 244,
            files: { '/nand:/latest.ddl': sample, '/nand:/oldest.ddl': damaged },
            busy: (group, id) => {
                if (group !== 0 || id !== 1 || !opts.loggingAtRestart) return false;
                restartRefusedUntil ||= Date.now() + opts.loggingAtRestart * 1000;
                return Date.now() < restartRefusedUntil;
            },
            fileChunk: 2048,
            replyDelayMs: Math.round(2048 / ((opts.downloadKBps ?? 7) * 1024) * 1000),
            fileBusy: off => {
                if (opts.logStartsAt !== undefined && off >= opts.logStartsAt && loggingUntil === 0) {
                    loggingUntil = Date.now() + (opts.logSeconds ?? 5) * 1000;
                    log.push('log started');
                }
                return Date.now() < loggingUntil;
            },
            afterReset: opts.afterReset ?? 'confirm',
            hashOf: async b => (await readFirmwareFile('x', b)).hash,
            versionOf: b => {
                const v = new DataView(b.buffer, b.byteOffset);
                return `${v.getUint8(20)}.${v.getUint8(21)}.${v.getUint16(22, true)}.${v.getUint32(24, true)}`;
            },
            onReset: () => {
                awayUntil = Date.now() + (opts.restartSeconds ?? 4) * 1000;
                setTimeout(() => device.drop(), 50);
            },
        },
    );

    class Characteristic extends EventTarget {
        value: DataView | null = null;
        constructor(
            readonly service: Service,
            readonly uuid: string,
        ) {
            super();
        }
        private assembler = new FrameAssembler();
        private transport: ReturnType<FakeDisc['connect']> | null = null;
        async startNotifications() {
            if (this.uuid === lower(SMP_CHARACTERISTIC)) {
                if (!paired) {
                    if (opts.pairingFails) throw new DOMException('Authentication failed.', 'NetworkError');
                    paired = true;
                    log.push('paired');
                }
                this.transport = disc.connect();
                this.transport.onReceive(bytes => {
                    this.value = new DataView(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
                    this.dispatchEvent(new Event('characteristicvaluechanged'));
                });
            }
            return this;
        }
        async stopNotifications() {
            return this;
        }
        async readValue() {
            return new DataView(new Uint8Array([87]).buffer);
        }
        async writeValueWithoutResponse(value: DataView) {
            if (!device.gatt.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError');
            if (value.byteLength > 244) throw new DOMException('Value is longer than the MTU.', 'NotSupportedError');
            // Requests may be split over several writes: the disc reassembles them.
            const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
            for (const frame of this.assembler.push(bytes)) void this.transport?.send(frame);
        }
    }

    class Service {
        private chars = new Map<string, Characteristic>();
        constructor(
            readonly device: Device,
            readonly uuid: string,
        ) {}
        async getCharacteristic(uuid: string) {
            if (!this.chars.has(uuid)) this.chars.set(uuid, new Characteristic(this, uuid));
            return this.chars.get(uuid)!;
        }
    }

    class Device extends EventTarget {
        id = 'mock-datadisc';
        name = 'DataDisc v2';
        private services = new Map<string, Service>();
        gatt = {
            connected: false,
            device: this,
            connect: async () => {
                if (Date.now() < awayUntil) {
                    await sleep(500);
                    throw new DOMException('Connection attempt failed.', 'NetworkError');
                }
                await sleep(100);
                this.gatt.connected = true;
                this.services.clear();
                log.push('connected');
                return this.gatt;
            },
            disconnect: () => this.drop(),
            getPrimaryService: async (uuid: string) => {
                if (!this.gatt.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError');
                if (!this.services.has(uuid)) this.services.set(uuid, new Service(this, uuid));
                return this.services.get(uuid)!;
            },
        };
        drop() {
            if (!this.gatt.connected) return;
            this.gatt.connected = false;
            log.push('disconnected');
            this.dispatchEvent(new Event('gattserverdisconnected'));
        }
    }
    const device = new Device();

    Object.assign((navigator as unknown as { bluetooth: object }).bluetooth, {
        getAvailability: async () => true,
        requestDevice: async (o: { filters?: { services?: string[] }[] }) => {
            if (!o.filters?.some(f => f.services?.map(lower).includes(lower(SMP_SERVICE)))) {
                throw new DOMException('No device matches.', 'NotFoundError');
            }
            return device;
        },
        getDevices: async () => [device],
        addEventListener() {},
        removeEventListener() {},
    });

    // ---------------- USB ----------------
    const usb = new EventTarget();
    let granted = false;
    let current: UsbMockDevice | null = null;
    let stuck = false;
    let windowTimer: ReturnType<typeof setTimeout> | undefined;

    function enumerate(mode: 'runtime' | 'dfu') {
        current = new UsbMockDevice(mode);
        log.push(`usb ${mode}`);
        usb.dispatchEvent(Object.assign(new Event('connect'), { device: current }));
        clearTimeout(windowTimer);
        if (mode === 'runtime' && !stuck) {
            // MCUboot's window: then it starts the app (the log drive, not ours).
            windowTimer = setTimeout(() => vanish(), (opts.windowSeconds ?? 5) * 1000);
        }
    }
    function vanish() {
        if (!current) return;
        const d = current;
        current = null;
        log.push('usb gone');
        usb.dispatchEvent(Object.assign(new Event('disconnect'), { device: d }));
    }

    class UsbMockDevice {
        vendorId = 0x2fe3;
        productId = 0x0101;
        serialNumber = 'MOCK0001';
        productName = 'DataDisc Updater';
        opened = false;
        configuration: object | null = null;
        configurations: object[];
        private state = 2; // dfuIDLE
        private received: number[] = [];
        constructor(readonly mode: 'runtime' | 'dfu') {
            const protocol = mode === 'runtime' ? 1 : 2;
            const alternates = mode === 'runtime' ? [0] : [0, 1];
            this.configurations = [
                {
                    configurationValue: 1,
                    interfaces: [
                        {
                            interfaceNumber: 0,
                            alternates: alternates.map(a => ({
                                alternateSetting: a,
                                interfaceClass: 0xfe,
                                interfaceSubclass: 1,
                                interfaceProtocol: protocol,
                                interfaceName: `image-${a}`,
                            })),
                        },
                    ],
                },
            ];
        }
        private alive() {
            if (current !== this) throw new DOMException('The device was disconnected.', 'NotFoundError');
        }
        async open() {
            this.alive();
            if (opts.usbAccessDenied) throw new DOMException('Access denied.', 'SecurityError');
            this.opened = true;
        }
        async close() {
            this.opened = false;
        }
        async selectConfiguration() {
            this.configuration = this.configurations[0];
        }
        async claimInterface() {
            this.alive();
        }
        async selectAlternateInterface(_i: number, alt: number) {
            this.alive();
            if (this.mode !== 'dfu' || alt !== 1) throw new DOMException('Unable to set alternate.', 'NetworkError');
        }
        async reset() {}
        async controlTransferIn(setup: { requestType: string; request: number }, length: number) {
            this.alive();
            if (setup.requestType === 'standard' && setup.request === 6) {
                const config = [9, 2, 27, 0, 1, 1, 0, 0x80, 50, 9, 4, 0, 0, 0, 0xfe, 1, this.mode === 'runtime' ? 1 : 2, 0,
                    9, 0x21, 0x0d, 0xe8, 0x03, 0x00, 0x02, 0x10, 0x01];
                return { status: 'ok', data: new DataView(new Uint8Array(config.slice(0, length)).buffer) };
            }
            if (setup.request === 3) {
                if (this.state === 4) this.state = 5; // busy -> idle
                else if (this.state === 6) {
                    this.state = 7; // manifesting: then restart (CONFIG_USB_DFU_REBOOT)
                    setTimeout(() => void restartAfterDownload(new Uint8Array(this.received)), 100);
                }
                return { status: 'ok', data: new DataView(new Uint8Array([0, 20, 0, 0, this.state, 0]).buffer) };
            }
            return { status: 'stall' };
        }
        async controlTransferOut(setup: { request: number; value: number }, data?: BufferSource) {
            this.alive();
            const bytes = data ? new Uint8Array(data as ArrayBuffer) : new Uint8Array(0);
            if (setup.request === 0 && this.mode === 'runtime') {
                log.push('usb detach');
                setTimeout(() => {
                    vanish();
                    setTimeout(() => enumerate('dfu'), 400);
                }, 50);
            } else if (setup.request === 1) {
                if (bytes.length === 0) this.state = 6;
                else {
                    this.received.push(...bytes);
                    this.state = 4;
                }
            } else if (setup.request === 6 || setup.request === 4) {
                this.state = 2;
            }
            return { status: 'ok', bytesWritten: bytes.length };
        }
    }

    async function restartAfterDownload(image: Uint8Array) {
        let good = !opts.usbRefuses;
        try {
            good &&= (await readFirmwareFile('x', image)).loadAddress === APP_SLOT_ADDRESS;
        } catch {
            good = false;
        }
        log.push(`usb downloaded ${image.length} bytes, ${good ? 'starting app' : 'refused'}`);
        stuck = !good;
        vanish();
        setTimeout(() => enumerate('runtime'), 600);
    }

    Object.assign((navigator as unknown as { usb: object }).usb, {
        getDevices: async () => (granted && current ? [current] : []),
        requestDevice: async () => {
            // The "user" picks the updater as soon as it shows up in the list.
            while (!current) await sleep(100);
            granted = true;
            return current;
        },
        addEventListener: usb.addEventListener.bind(usb),
        removeEventListener: usb.removeEventListener.bind(usb),
    });

    const mock = {
        plugIn: () => enumerate('runtime'),
        unplug: () => vanish(),
        grantUsb: () => (granted = true),
        disc,
        log,
    };
    (window as unknown as { __mock: typeof mock }).__mock = mock;
    return mock;
}
