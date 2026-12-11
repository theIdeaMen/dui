<script lang="ts">
    import { onDestroy } from 'svelte';

    import { DataDiscConnection, LOG_FILES, bluetoothSupported } from '../lib/device/ble';
    import { SmpError, type DownloadProgress } from '../lib/smp/smp';
    import { showLog } from '../lib/state.svelte';

    const supported = bluetoothSupported();

    let connection = $state<DataDiscConnection | null>(null);
    let battery = $state<number | null>(null);
    let status = $state<'idle' | 'connecting' | 'downloading'>('idle');
    let progress = $state<DownloadProgress | null>(null);
    let message = $state<string | null>(null);
    let abort: AbortController | null = null;

    async function connect() {
        status = 'connecting';
        message = null;
        try {
            const c = await DataDiscConnection.connect(() => {
                connection = null;
                battery = null;
                message = 'The disc disconnected.';
            });
            connection = c;
            battery = await c.watchBattery(level => (battery = level));
        } catch (err) {
            // Closing the browser's device chooser is not an error worth showing.
            const text = (err as Error).message ?? String(err);
            if (!/cancel/i.test(text)) message = `Could not connect: ${text}`;
        } finally {
            status = 'idle';
        }
    }

    async function disconnect() {
        abort?.abort();
        await connection?.disconnect().catch(() => {});
        connection = null;
        battery = null;
    }

    async function download(path: string) {
        if (!connection) return;
        status = 'downloading';
        message = null;
        progress = { received: 0, total: null };
        abort = new AbortController();
        try {
            const bytes = await connection.downloadLog(path, p => (progress = p), abort.signal);
            const name = path.split('/').pop() ?? 'log.ddl';
            showLog(name, 'bluetooth', bytes);
        } catch (err) {
            message = describeError(err as Error);
        } finally {
            status = 'idle';
            progress = null;
            abort = null;
        }
    }

    function describeError(err: Error): string {
        if (err.name === 'AbortError') return 'Download cancelled.';
        if (err instanceof SmpError && err.rc === 8) {
            return 'This disc’s firmware cannot send logs over Bluetooth yet (mcumgr file download is not enabled).';
        }
        if (err instanceof SmpError && err.rc === 5) return 'That log does not exist on the disc yet.';
        return `Download failed: ${err.message}`;
    }

    const percent = $derived(
        progress?.total ? Math.round((100 * progress.received) / progress.total) : null,
    );

    onDestroy(() => void disconnect());
</script>

<div class="panel">
    <h2>Disc</h2>

    {#if !supported}
        <p class="muted">
            Bluetooth needs Chrome or Edge on a computer or Android phone. Safari and Firefox do not support
            it; open a log file instead.
        </p>
    {:else if !connection}
        <button class="primary" onclick={connect} disabled={status === 'connecting'}>
            {status === 'connecting' ? 'Connecting…' : 'Connect to disc'}
        </button>
    {:else}
        <p class="connected">
            <strong>{connection.name}</strong>
            {#if battery !== null}<span class="muted">· battery {battery}%</span>{/if}
        </p>
        <div class="actions">
            {#each LOG_FILES as file}
                <button
                    class="primary"
                    onclick={() => download(file.path)}
                    disabled={status === 'downloading'}
                >
                    Download {file.label.toLowerCase()}
                </button>
            {/each}
            <button onclick={disconnect}>Disconnect</button>
        </div>
    {/if}

    {#if status === 'downloading' && progress}
        <div class="progress">
            <progress max={progress.total ?? undefined} value={progress.total ? progress.received : undefined}
            ></progress>
            <span class="muted">
                {(progress.received / 1024).toFixed(1)} KB{percent !== null ? ` · ${percent}%` : ''}
            </span>
            <button onclick={() => abort?.abort()}>Cancel</button>
        </div>
    {/if}

    {#if message}
        <p class="message" role="status">{message}</p>
    {/if}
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
