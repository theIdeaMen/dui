/**
 * Save a file for the user. In the browser this triggers a download. Inside a
 * Capacitor app this is the one place to switch to the Filesystem or Share
 * plugin.
 */
export function saveFile(data: BlobPart, name: string, type = 'application/octet-stream'): void {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
