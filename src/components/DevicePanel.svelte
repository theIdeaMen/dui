<script lang="ts">
    import { LOG_FILES, PairingError, bluetoothSupported } from '../lib/device/ble';
    import { connectDisc, disc, disconnectDisc } from '../lib/device/session.svelte';
    import { SmpError, type DownloadProgress, isBusy, isNoSuchFile } from '../lib/smp/smp';
    import { showLog } from '../lib/state.svelte';
    import PairingHelp from './PairingHelp.svelte';

    const supported = bluetoothSupported();

    let progress = $state<DownloadProgress | null>(null);
    let message = $state<string | null>(null);
    let abort: AbortController | null = null;
    /** When the current attempt started, for the speed. It starts over after "busy". */
    let startedAt = $state(0);
    let now = $state(Date.now());

    function onProgress(p: DownloadProgress) {
        if (p.received === 0) startedAt = Date.now();
        now = Date.now();
        progress = p;
    }

    async function download(path: string) {
        if (!disc.connection) return;
        disc.busy = 'download';
        message = null;
        onProgress({ received: 0, total: null });
        abort = new AbortController();
        try {
            const bytes = await disc.connection.downloadLog(path, { onProgress, signal: abort.signal });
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
        if (isNoSuchFile(err)) return 'There is no log there yet (for example, the disc was erased).';
        if (isBusy(err)) return 'The disc kept logging for too long. Try again when the log has ended.';
        if (err instanceof SmpError && err.group === undefined && err.rc === 8) {
            return 'This disc’s firmware can’t send logs over Bluetooth. Firmware from the DataDisc main branch can.';
        }
        if (err instanceof SmpError && err.rc === 11) return 'The disc refused to send that file.';
        if (!disc.connection) return 'The download was interrupted: the disc disconnected. Move closer and try again.';
        return `Download failed: ${err.message}`;
    }

    const percent = $derived(progress?.total ? Math.round((100 * progress.received) / progress.total) : null);
    /** KB/s over the current attempt, once there is enough to measure. */
    const speed = $derived.by(() => {
        const seconds = (now - startedAt) / 1000;
        return progress && progress.received > 8192 && seconds > 1 ? progress.received / 1024 / seconds : null;
    });
    const remaining = $derived(
        speed && progress?.total ? Math.ceil((progress.total - progress.received) / 1024 / speed) : null,
    );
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
                {(progress.received / 1024).toFixed(0)}{progress.total ? ` of ${(progress.total / 1024).toFixed(0)}` : ''} KB
                {#if speed}· {speed.toFixed(1)} KB/s{/if}
                {#if remaining !== null}· about {remaining} s left{/if}
            </span>
            <button onclick={() => abort?.abort()}>Cancel</button>
        </div>
        {#if progress.waiting}
            <p class="muted" role="status">
                The disc is writing a log. The download starts over from the beginning once the log has ended.
            </p>
        {:else if progress.received === 0}
            <p class="muted" role="status">Logs are large: a 20-second throw takes about a minute and a half.</p>
        {/if}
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
