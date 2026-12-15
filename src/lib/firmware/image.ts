/**
 * Reading and checking DataDisc firmware update files (MCUboot images).
 *
 * The DataDisc's MCUboot (NCS v3.4.3) only starts app images that are signed
 * with the owner's key and whose header load address is the app slot. DUI
 * checks what it can before sending anything, so a wrong file is refused
 * here instead of leaving the disc waiting for firmware:
 *
 * - the MCUboot magic 0x96f3b83d,
 * - the load address is the app slot (0x14000), which is how the network
 *   core image (signed_by_mcuboot_and_b0_ipc_radio.bin) is told apart: it is
 *   signed with the same key, and MCUboot's hook in the DataDisc repository
 *   refuses it by the same rule,
 * - it fits the app slot,
 * - its SHA-256 TLV matches the file (it is not damaged), and
 * - it has a signature TLV. DUI cannot check the signature itself (it does
 *   not have the public key); MCUboot does.
 *
 * DUI never signs anything. Plain TypeScript apart from Web Crypto, which
 * browsers and Node both have.
 */
import { unzipSync, strFromU8 } from 'fflate';

export const IMAGE_MAGIC = 0x96f3b83d;
/** The DataDisc app slot (slot 0): 0x14000-0x88000. */
export const APP_SLOT_ADDRESS = 0x14000;
export const APP_SLOT_SIZE = 0x74000; // 475,136 bytes
/** The nRF5340 network core's flash. */
const NETCORE_FLASH = { start: 0x01000000, end: 0x01040000 };

const HEADER_SIZE = 32;
const TLV_INFO_MAGIC = 0x6907;
const TLV_PROT_INFO_MAGIC = 0x6908;
const TLV_SHA256 = 0x10;
/** Signature TLV types: RSA2048, ECDSA224 (old), ECDSA_SIG/ECDSA256, RSA3072, ED25519. */
const SIGNATURE_TLVS = new Set([0x20, 0x21, 0x22, 0x23, 0x24]);

export interface ImageVersion {
    major: number;
    minor: number;
    revision: number;
    build: number;
}

export interface FirmwareImage {
    /** The file name it came from; for a .zip, the image inside it. */
    name: string;
    bytes: Uint8Array;
    version: ImageVersion;
    loadAddress: number;
    /** SHA-256 from the image's TLVs: what mcumgr reports as the image hash. */
    hash: Uint8Array;
}

export class ImageError extends Error {}

export function formatVersion(v: ImageVersion): string {
    return `${v.major}.${v.minor}.${v.revision}${v.build ? `+${v.build}` : ''}`;
}

/** mcumgr reports "1.2.3.4" for 1.2.3+4; show it the way imgtool writes it. */
export function normalizeDeviceVersion(text: string): string {
    const parts = text.split('.');
    return parts.length === 4 ? `${parts.slice(0, 3).join('.')}+${parts[3]}` : text;
}

export function toHex(bytes: Uint8Array): string {
    return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
    return !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Read a firmware file: a signed app image (zephyr.signed.bin), or the
 * dfu_application.zip package that holds one. Throws ImageError with a
 * message for the user if it is not something DUI may send.
 */
export async function readFirmwareFile(name: string, data: Uint8Array): Promise<FirmwareImage> {
    if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 3 && data[3] === 4) {
        return readPackage(name, data);
    }
    return checkImage(name, data);
}

async function readPackage(zipName: string, data: Uint8Array): Promise<FirmwareImage> {
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(data);
    } catch {
        throw new ImageError(`${zipName} is not a readable .zip file.`);
    }
    const manifestBytes = files['manifest.json'];
    if (!manifestBytes) throw new ImageError(`${zipName} has no manifest.json: it is not a firmware package.`);

    let entries: { file?: string; image_index?: string | number }[];
    try {
        entries = JSON.parse(strFromU8(manifestBytes)).files ?? [];
    } catch {
        throw new ImageError(`The manifest.json in ${zipName} cannot be read.`);
    }

    // The app is image 0; anything else (the network core) is never sent.
    const app = entries.filter(e => String(e.image_index ?? '0') === '0' && e.file);
    if (app.length !== 1) {
        throw new ImageError(
            `${zipName} has no app image for the DataDisc. Only app updates can be sent; ` +
                'the network core is updated with a programmer.',
        );
    }
    const file = app[0].file!;
    const bytes = files[file];
    if (!bytes) throw new ImageError(`${zipName} names ${file} in its manifest, but does not contain it.`);
    return checkImage(`${file} (from ${zipName})`, bytes);
}

async function checkImage(name: string, data: Uint8Array): Promise<FirmwareImage> {
    if (data.length < HEADER_SIZE) throw new ImageError(`${name} is too small to be a firmware image.`);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

    if (view.getUint32(0, true) !== IMAGE_MAGIC) {
        throw new ImageError(
            `${name} is not a signed firmware image (no MCUboot header). ` +
                'Use zephyr.signed.bin or dfu_application.zip from the build.',
        );
    }

    const loadAddress = view.getUint32(4, true);
    const hdrSize = view.getUint16(8, true);
    const protectedTlvSize = view.getUint16(10, true);
    const imgSize = view.getUint32(12, true);
    const version: ImageVersion = {
        major: view.getUint8(20),
        minor: view.getUint8(21),
        revision: view.getUint16(22, true),
        build: view.getUint32(24, true),
    };

    if (loadAddress >= NETCORE_FLASH.start && loadAddress < NETCORE_FLASH.end) {
        throw new ImageError(
            `${name} is a network core image (Bluetooth controller). It cannot be sent over USB or ` +
                'Bluetooth: the network core is updated with a programmer. Use zephyr.signed.bin.',
        );
    }
    if (loadAddress !== APP_SLOT_ADDRESS) {
        throw new ImageError(
            `${name} is built for address 0x${loadAddress.toString(16)}, not the DataDisc app slot ` +
                `(0x${APP_SLOT_ADDRESS.toString(16)}). The DataDisc would refuse it.`,
        );
    }
    if (data.length > APP_SLOT_SIZE) {
        throw new ImageError(
            `${name} is ${data.length.toLocaleString('en-US')} bytes; the largest app that fits is ` +
                `${APP_SLOT_SIZE.toLocaleString('en-US')} bytes.`,
        );
    }

    // TLVs follow the header and the image: first the optional protected
    // area, then the main area with the hash and the signature.
    const tlvs = new Map<number, Uint8Array>();
    let pos = hdrSize + imgSize;
    const damaged = () => new ImageError(`${name} is damaged or cut short (its TLV area is missing).`);
    if (protectedTlvSize) {
        if (pos + 4 > data.length || view.getUint16(pos, true) !== TLV_PROT_INFO_MAGIC) throw damaged();
        readTlvArea(view, pos, tlvs);
        pos += protectedTlvSize;
    }
    if (pos + 4 > data.length || view.getUint16(pos, true) !== TLV_INFO_MAGIC) throw damaged();
    readTlvArea(view, pos, tlvs);

    const hash = tlvs.get(TLV_SHA256);
    if (!hash || hash.length !== 32) throw new ImageError(`${name} has no SHA-256 hash, so it is not a valid image.`);

    // MCUboot hashes the header, the image and the protected TLVs.
    const covered = data.slice(0, hdrSize + imgSize + protectedTlvSize);
    const actual = new Uint8Array(await crypto.subtle.digest('SHA-256', covered));
    if (!sameBytes(actual, hash)) throw new ImageError(`${name} is damaged: its contents do not match its hash.`);

    if (![...tlvs.keys()].some(t => SIGNATURE_TLVS.has(t))) {
        throw new ImageError(
            `${name} is not signed. Build it with the DataDisc signing key: MCUboot only starts signed images.`,
        );
    }

    return { name, bytes: data, version, loadAddress, hash };
}

function readTlvArea(view: DataView, start: number, into: Map<number, Uint8Array>): void {
    const total = view.getUint16(start + 2, true);
    const end = start + total;
    if (end > view.byteLength) throw new ImageError('The image is damaged or cut short (bad TLV area).');
    let pos = start + 4;
    while (pos + 4 <= end) {
        const type = view.getUint16(pos, true);
        const len = view.getUint16(pos + 2, true);
        if (pos + 4 + len > end) throw new ImageError('The image is damaged (a TLV runs past its area).');
        into.set(type, new Uint8Array(view.buffer, view.byteOffset + pos + 4, len).slice());
        pos += 4 + len;
    }
}
