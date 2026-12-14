/**
 * Bluetooth connection to a DataDisc.
 *
 * Written against @capacitor-community/bluetooth-le, which uses Web Bluetooth
 * in the browser and native Bluetooth inside a Capacitor app on Android and
 * iOS, so this code is shared by all three.
 *
 * The battery level can be read without pairing. The SMP characteristic
 * (logs, firmware updates) needs an authenticated, bonded link, so the
 * system asks for the passkey from PAIRING.TXT the first time DUI uses it.
 */
import { Capacitor } from '@capacitor/core';
import { BleClient, type BleDevice, numberToUUID } from '@capacitor-community/bluetooth-le';

import { SMP_CHARACTERISTIC, SMP_SERVICE, SmpClient, type SmpTransport } from '../smp/smp';

const BATTERY_SERVICE = numberToUUID(0x180f);
const BATTERY_LEVEL = numberToUUID(0x2a19);

/** Where the firmware keeps its logs. It mounts its FAT volume at "/NAND:". */
export const LOG_FILES = [
    { path: '/NAND:/latest.ddl', label: 'Latest throw' },
    { path: '/NAND:/oldest.ddl', label: 'Previous throw' },
] as const;

/** ATT header bytes taken from each packet. */
const ATT_OVERHEAD = 3;
/** Payload of the smallest Bluetooth LE packet (MTU 23). */
const MIN_PACKET = 20;

let initialized = false;

export function bluetoothSupported(): boolean {
    return Capacitor.isNativePlatform() || (typeof navigator !== 'undefined' && 'bluetooth' in navigator);
}

/** Pairing did not happen, failed, or the disc no longer knows this device. */
export class PairingError extends Error {}

function looksLikeSecurityError(err: unknown): boolean {
    const text = `${(err as Error)?.name ?? ''} ${(err as Error)?.message ?? err}`;
    return /authenticat|encrypt|insufficient|security|bond|pair/i.test(text);
}

export class DataDiscConnection {
    readonly smp: SmpClient;
    private batteryListeners = new Set<(percent: number) => void>();
    private smpListeners = new Set<(bytes: Uint8Array) => void>();
    private smpReady: Promise<void> | null = null;
    /** Largest notification seen: the link carries packets at least this big. */
    private largestReceived = 0;

    private constructor(
        readonly device: BleDevice,
        /** null when the platform does not report it (Web Bluetooth). */
        private readonly mtu: number | null,
    ) {
        const transport: SmpTransport = {
            send: frame => this.send(frame),
            onReceive: listener => {
                this.smpListeners.add(listener);
                return () => this.smpListeners.delete(listener);
            },
        };
        this.smp = new SmpClient(transport);
    }

    get name(): string {
        return this.device.name ?? 'DataDisc';
    }

    /** Ask the user to pick a DataDisc, then connect to it. */
    static async connect(onDisconnect: () => void): Promise<DataDiscConnection> {
        await init();
        const device = await BleClient.requestDevice({
            services: [SMP_SERVICE],
            optionalServices: [BATTERY_SERVICE],
        });
        return DataDiscConnection.open(device, onDisconnect);
    }

    /** Connect to a disc picked before, for example after it restarted. */
    static async open(device: BleDevice, onDisconnect: () => void, timeoutMs = 10_000): Promise<DataDiscConnection> {
        await init();
        let connection: DataDiscConnection | undefined;
        await BleClient.connect(
            device.deviceId,
            () => {
                connection?.smp.close();
                onDisconnect();
            },
            { timeout: timeoutMs },
        );
        let mtu: number | null = null;
        try {
            mtu = await BleClient.getMtu(device.deviceId);
        } catch {
            // Web Bluetooth does not report the MTU.
        }
        connection = new DataDiscConnection(device, mtu);
        return connection;
    }

    async disconnect(): Promise<void> {
        this.smp.close();
        await BleClient.disconnect(this.device.deviceId);
    }

    /** Read the battery level, and keep reporting changes to the listener. Needs no pairing. */
    async watchBattery(listener: (percent: number) => void): Promise<number | null> {
        try {
            const value = await BleClient.read(this.device.deviceId, BATTERY_SERVICE, BATTERY_LEVEL);
            if (this.batteryListeners.size === 0) {
                await BleClient.startNotifications(this.device.deviceId, BATTERY_SERVICE, BATTERY_LEVEL, v => {
                    for (const l of this.batteryListeners) l(v.getUint8(0));
                }).catch(() => {});
            }
            this.batteryListeners.add(listener);
            return value.getUint8(0);
        } catch {
            return null; // no battery service
        }
    }

    downloadLog(path: string, onProgress?: Parameters<SmpClient['downloadFile']>[1], signal?: AbortSignal) {
        return this.smp.downloadFile(path, onProgress, signal);
    }

    /**
     * Find the largest packet the link carries before a big transfer. Web
     * Bluetooth does not report the MTU, but the disc splits its answers to
     * fit it, so a long echo reply shows it.
     */
    async measurePacketSize(): Promise<number> {
        if (!this.mtu) {
            try {
                await this.smp.echo('x'.repeat(300));
            } catch {
                // Echo may be turned off; fall back to what has been seen so far.
            }
        }
        return this.packetSize();
    }

    private packetSize(): number {
        if (this.mtu) return this.mtu - ATT_OVERHEAD;
        return Math.max(MIN_PACKET, this.largestReceived);
    }

    /** Subscribe to SMP answers the first time they are needed: this is when pairing happens. */
    private ensureSmp(): Promise<void> {
        this.smpReady ??= BleClient.startNotifications(
            this.device.deviceId,
            SMP_SERVICE,
            SMP_CHARACTERISTIC,
            value => {
                const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
                this.largestReceived = Math.max(this.largestReceived, bytes.length);
                for (const l of this.smpListeners) l(bytes);
            },
        ).catch(err => {
            this.smpReady = null;
            throw pairingOrOriginal(err);
        });
        return this.smpReady;
    }

    /**
     * Write one SMP frame, split into packets that fit the link. The disc
     * reassembles split requests (CONFIG_MCUMGR_TRANSPORT_BT_REASSEMBLY).
     */
    private async send(frame: Uint8Array): Promise<void> {
        await this.ensureSmp();
        const size = this.packetSize();
        try {
            for (let pos = 0; pos < frame.length; pos += size) {
                const chunk = frame.slice(pos, pos + size);
                await BleClient.writeWithoutResponse(
                    this.device.deviceId,
                    SMP_SERVICE,
                    SMP_CHARACTERISTIC,
                    new DataView(chunk.buffer),
                );
            }
        } catch (err) {
            throw pairingOrOriginal(err);
        }
    }
}

function pairingOrOriginal(err: unknown): Error {
    if (looksLikeSecurityError(err)) {
        return new PairingError(
            'Pairing with the DataDisc did not complete, so it refused the request. ' +
                'Enter the passkey from PAIRING.TXT on its USB drive when asked.',
        );
    }
    return err as Error;
}

async function init() {
    if (!initialized) {
        await BleClient.initialize({ androidNeverForLocation: true });
        initialized = true;
    }
}
