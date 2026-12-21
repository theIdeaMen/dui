/**
 * The disc's USB drive: its NAND flash, shown as a USB stick while the disc is
 * plugged in. The firmware writes PAIRING.TXT there; DUI keeps the board's
 * calibration next to it as CALIB.TXT (JSON inside, as ddl_calibrate.py
 * writes it).
 *
 * The firmware's FAT has no long names, so the name is 8.3: firmware that
 * later reads it, or sends it over Bluetooth, can find it by this name.
 *
 * Writing to a folder needs the File System Access API: Chrome and Edge on a
 * computer. Elsewhere DUI offers a download instead.
 */

export const CAL_FILE = 'CALIB.TXT';
export const PAIRING_FILE = 'PAIRING.TXT';

type DirectoryPicker = (opts?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;

export function driveSupported(): boolean {
    return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

export class DriveError extends Error {}

/** Case-insensitive, as FAT is. */
async function find(dir: FileSystemDirectoryHandle, name: string): Promise<FileSystemFileHandle | null> {
    for await (const [entry, handle] of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>) {
        if (handle.kind === 'file' && entry.toUpperCase() === name.toUpperCase()) return handle as FileSystemFileHandle;
    }
    return null;
}

async function pickDrive(mode: 'read' | 'readwrite'): Promise<FileSystemDirectoryHandle> {
    const pick = (window as unknown as { showDirectoryPicker: DirectoryPicker }).showDirectoryPicker;
    const dir = await pick({ id: 'datadisc-drive', mode });
    if (!(await find(dir, PAIRING_FILE))) {
        throw new DriveError(
            `That folder has no ${PAIRING_FILE}, so it isn’t the disc’s drive. Plug the disc in by USB and choose ` +
                'the drive itself (on Windows usually “USB Drive”).',
        );
    }
    return dir;
}

/** Ask for the disc's drive and write the calibration there. Returns the file name written. */
export async function saveCalibrationToDrive(text: string): Promise<string> {
    const dir = await pickDrive('readwrite');
    const handle = (await find(dir, CAL_FILE)) ?? (await dir.getFileHandle(CAL_FILE, { create: true }));
    const out = await handle.createWritable();
    await out.write(text);
    await out.close();
    return handle.name;
}

/** Ask for the disc's drive and read its calibration, or null if it has none. */
export async function loadCalibrationFromDrive(): Promise<{ name: string; text: string } | null> {
    const dir = await pickDrive('read');
    const handle = await find(dir, CAL_FILE);
    if (!handle) return null;
    return { name: handle.name, text: await (await handle.getFile()).text() };
}

/** The user closed the picker: not an error to show. */
export const isCancel = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';
