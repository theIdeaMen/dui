/**
 * Bluetooth connection to a DataDisc.
 *
 * Written against @capacitor-community/bluetooth-le, which uses Web Bluetooth
 * in the browser and native Bluetooth inside a Capacitor app on Android and
 * iOS, so this code is shared by all three.
 */
import { Capacitor } from '@capacitor/core';
import { BleClient, numberToUUID } from '@capacitor-community/bluetooth-le';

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

let initialized = false;

export function bluetoothSupported(): boolean {
    return Capacitor.isNativePlatform() || (typeof navigator !== 'undefined' && 'bluetooth' in navigator);
}

export class DataDiscConnection {
    readonly smp: SmpClient;
    private batteryListeners = new Set<(percent: number) => void>();

    private constructor(
        readonly deviceId: string,
        readonly name: string,
        /** null when the platform does not report it (Web Bluetooth). */
        private readonly mtu: number | null,
        transport: SmpTransport,
    ) {
        this.smp = new SmpClient(transport);
    }

    /** Ask the user to pick a DataDisc, then connect to it. */
    static async connect(onDisconnect: () => void): Promise<DataDiscConnection> {
        if (!initialized) {
            await BleClient.initialize({ androidNeverForLocation: true });
            initialized = true;
        }

        const device = await BleClient.requestDevice({
            services: [SMP_SERVICE],
            optionalServices: [BATTERY_SERVICE],
        });

        let connection: DataDiscConnection | undefined;
        await BleClient.connect(device.deviceId, () => {
            connection?.smp.close();
            onDisconnect();
        });

        try {
            let mtu: number | null = null;
            try {
                mtu = await BleClient.getMtu(device.deviceId);
            } catch {
                // Web Bluetooth does not report the MTU.
            }

            const listeners = new Set<(bytes: Uint8Array) => void>();
            const transport: SmpTransport = {
                send: frame => connection!.write(frame),
                onReceive: listener => {
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                },
            };
            connection = new DataDiscConnection(device.deviceId, device.name ?? 'DataDisc', mtu, transport);

            await BleClient.startNotifications(device.deviceId, SMP_SERVICE, SMP_CHARACTERISTIC, value => {
                const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
                for (const l of listeners) l(bytes);
            });
            return connection;
        } catch (err) {
            await BleClient.disconnect(device.deviceId).catch(() => {});
            throw err;
        }
    }

    async disconnect(): Promise<void> {
        this.smp.close();
        await BleClient.disconnect(this.deviceId);
    }

    /** Read the battery level, and keep reporting changes to the listener. */
    async watchBattery(listener: (percent: number) => void): Promise<number | null> {
        try {
            const value = await BleClient.read(this.deviceId, BATTERY_SERVICE, BATTERY_LEVEL);
            if (this.batteryListeners.size === 0) {
                await BleClient.startNotifications(this.deviceId, BATTERY_SERVICE, BATTERY_LEVEL, v => {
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
     * Write one SMP frame. Requests are small, so they normally go in one
     * packet; the firmware negotiates a large MTU. A frame is split only when
     * the MTU is known to be too small, because mcumgr reassembles split
     * requests only when CONFIG_MCUMGR_SMP_REASSEMBLY_BT is enabled.
     */
    private async write(frame: Uint8Array): Promise<void> {
        const size = this.mtu ? this.mtu - ATT_OVERHEAD : frame.length;
        for (let pos = 0; pos < frame.length; pos += size) {
            const chunk = frame.slice(pos, pos + size);
            await BleClient.writeWithoutResponse(
                this.deviceId,
                SMP_SERVICE,
                SMP_CHARACTERISTIC,
                new DataView(chunk.buffer),
            );
        }
    }
}
