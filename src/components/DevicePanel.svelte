<script lang="ts">
    import { LOG_FILES, PairingError, bluetoothSupported } from '../lib/device/ble';
    import { connectDisc, disc, disconnectDisc } from '../lib/device/session.svelte';
    import { SmpError, type DownloadProgress } from '../lib/smp/smp';
    import { showLog } from '../lib/state.svelte';
    import PairingHelp from './PairingHelp.svelte';

    const supported = bluetoothSupported();

    let progress = $state<DownloadProgress | null>(null);
    let message = $state<string | null>(null);
    let abort: AbortController | null = null;

    async function download(path: string) {
        if (!disc.connection) return;
        disc.busy = 'download';
        message = null;
        progress = { received: 0, total: null };
        abort = new AbortController();
        try {
            const bytes = await disc.connection.downloadLog(path, p => (progress = p), abort.signal);
            showLog(path.split('/').pop() ?? 'log.ddl', 'bluetooth', bytes);
        } catch (err) {
            message = describeError(err as Error);
        } finally {
            disc.busy = null;
            progress = null;
            abort = null;
        }
    }

    function describeError(err: Error): string {
        if (err.name === 'AbortError') return 'Download cancelled.';
        if (err instanceof PairingError) return err.message;
        if (err instanceof SmpError && err.rc === 8) {
            return 'This disc’s firmware cannot send logs over Bluetooth yet (mcumgr file download is not enabled).';
        }
        if (err instanceof SmpError && err.rc === 5) return 'That log does not exist on the disc yet.';
        if (err instanceof SmpError && err.rc === 10) return 'The disc is busy, probably logging. Try again when the log ends.';
        return `Download failed: ${err.message}`;
    }

    const percent = $derived(progress?.total ? Math.round((100 * progress.received) / progress.total) : null);
</script>

<div class="panel">
    <h2>Disc</h2>

    {#if !supported}
        <p class="muted">
            Bluetooth needs Chrome or Edge on a computer or Android phone. Safari and Firefox do not support
            it; open a log file instead.
        </p>
    {:else if !disc.connection}
        <button class="primary" onclick={connectDisc} disabled={disc.connecting || disc.busy !== null}>
            {disc.connecting ? 'Connecting…' : 'Connect to disc'}
        </button>
    {:else}
        <p class="connected">
            <strong>{disc.connection.name}</strong>
            {#if disc.battery !== null}<span class="muted">· battery {disc.battery}%</span>{/if}
        </p>
        <div class="actions">
            {#each LOG_FILES as file}
                <button class="primary" onclick={() => download(file.path)} disabled={disc.busy !== null}>
                    Download {file.label.toLowerCase()}
                </button>
            {/each}
            <button onclick={disconnectDisc} disabled={disc.busy === 'firmware'}>Disconnect</button>
        </div>
        {#if disc.busy === 'firmware'}<p class="muted">A firmware update is using the connection.</p>{/if}
    {/if}

    {#if progress}
        <div class="progress">
            <progress max={progress.total ?? undefined} value={progress.total ? progress.received : undefined}
            ></progress>
            <span class="muted">
                {(progress.received / 1024).toFixed(1)} KB{percent !== null ? ` · ${percent}%` : ''}
            </span>
            <button onclick={() => abort?.abort()}>Cancel</button>
        </div>
    {/if}

    {#if message ?? disc.message}
        <p class="message" role="status">{message ?? disc.message}</p>
    {/if}

    {#if supported}<PairingHelp />{/if}
</div>

<style>
    .connected {
        margin: 0 0 0.75rem;
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
    }
    .progress {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        margin-top: 0.75rem;
    }
    progress {
        flex: 1;
        accent-color: var(--accent);
    }
    .message {
        margin: 0.75rem 0 0;
    }
</style>
