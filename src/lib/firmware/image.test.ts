import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';

import { ImageError, formatVersion, normalizeDeviceVersion, readFirmwareFile, toHex } from './image';

const dir = new URL('./__fixtures__/', import.meta.url);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(name, dir)));
/** What imgtool dumpinfo reports for each image (see scripts/make_firmware_fixtures.py). */
const expected: Record<string, { load_addr: number; version: string; sha256: string }> = JSON.parse(
    readFileSync(new URL('expected.json', dir), 'utf8'),
);
const imgtoolVersion = (v: string) => v.replace(/\+0$/, '');

describe('readFirmwareFile', () => {
    it.each(['app-1.2.3+4.bin', 'app-protected-tlv.bin'])('reads %s the way imgtool does', async name => {
        const image = await readFirmwareFile(name, fixture(name));
        expect(image.loadAddress).toBe(expected[name].load_addr);
        expect(formatVersion(image.version)).toBe(imgtoolVersion(expected[name].version));
        expect(toHex(image.hash)).toBe(expected[name].sha256);
    });

    it('reads the app image out of dfu_application.zip', async () => {
        const image = await readFirmwareFile('dfu_application.zip', fixture('dfu_application.zip'));
        expect(image.name).toBe('datadisc_0.bin (from dfu_application.zip)');
        expect(image.bytes).toEqual(fixture('app-1.2.3+4.bin'));
        expect(formatVersion(image.version)).toBe('1.2.3+4');
    });

    it.each([
        ['netcore.bin', /network core image/],
        ['dfu_netcore_only.zip', /no app image/],
        ['app-unsigned.bin', /not signed/],
        ['app-no-load-address.bin', /built for address 0x0, not the DataDisc app slot/],
    ])('refuses %s', async (name, message) => {
        await expect(readFirmwareFile(name, fixture(name))).rejects.toThrow(message);
    });

    it('refuses a file without the MCUboot header', async () => {
        await expect(readFirmwareFile('zephyr.bin', new Uint8Array(4096))).rejects.toThrow(/no MCUboot header/);
    });

    it('refuses a damaged image', async () => {
        const data = fixture('app-1.2.3+4.bin');
        data[0x400] ^= 0xff;
        await expect(readFirmwareFile('x.bin', data)).rejects.toThrow(/do not match its hash/);
    });

    it('refuses a truncated image', async () => {
        const data = fixture('app-1.2.3+4.bin');
        await expect(readFirmwareFile('x.bin', data.subarray(0, data.length - 200))).rejects.toThrow(ImageError);
    });

    it('refuses an image too large for the app slot', async () => {
        const data = new Uint8Array(0x74001);
        data.set(fixture('app-1.2.3+4.bin'));
        await expect(readFirmwareFile('big.bin', data)).rejects.toThrow(/largest app that fits is 475,136 bytes/);
    });

    it('refuses a zip without a manifest', async () => {
        const zip = zipSync({ 'zephyr.signed.bin': fixture('app-1.2.3+4.bin') });
        await expect(readFirmwareFile('x.zip', zip)).rejects.toThrow(/no manifest.json/);
    });

    it('refuses a zip whose manifest names a missing file', async () => {
        const manifest = { files: [{ image_index: '0', file: 'app.bin' }] };
        const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)) });
        await expect(readFirmwareFile('x.zip', zip)).rejects.toThrow(/does not contain it/);
    });
});

describe('versions', () => {
    it('shows device versions the way imgtool writes them', () => {
        expect(normalizeDeviceVersion('1.2.3.4')).toBe('1.2.3+4');
        expect(normalizeDeviceVersion('1.2.3')).toBe('1.2.3');
    });
});
