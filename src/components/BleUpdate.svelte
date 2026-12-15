<script lang="ts">
    import { onDestroy } from 'svelte';

    import { PairingError, bluetoothSupported } from '../lib/device/ble';
    import { connectDisc, disc, expectDisconnect, reconnectDisc, waitForDisconnect } from '../lib/device/session.svelte';
    import { type BleResult, type BleStep, UpdateError, bleUpdate, runningImage } from '../lib/firmware/ble-update';
    import { type FirmwareImage, formatVersion, normalizeDeviceVersion } from '../lib/firmware/image';
    import { listImages } from '../lib/smp/img';
    import { SmpError } from '../lib/smp/smp';
    import Steps from './Steps.svelte';

    let { firmware, running = $bindable(false) }: { firmware: FirmwareImage; running?: boolean } = $props();

    const supported = bluetoothSupported();
    const STEPS: { id: BleStep; label: string }[] = [
        { id: 'checking', label: 'Check the disc' },
        { id: 'uploading', label: 'Send the image' },
        { id: 'installing', label: 'Mark it for install' },
        { id: 'restarting', label: 'Restart and install' },
        { id: 'verifying', label: 'Check the new version' },
    ];

    let step = $state<BleStep | null>(null);
    let sent = $state(0);
    let total = $state(0);
    let current = $state<string | null>(null);
    let result = $state<BleResult | null>(null);
    let error = $state<string | null>(null);
    let restartStarted = $state(0);
    /** The disc answers "busy" (logging) and DUI asks again every few seconds. */
    let waiting = $state(false);
    let now = $state(Date.now());
    let abort: AbortController | null = null;
    const clock = setInterval(() => (now = Date.now()), 1000);
    onDestroy(() => clearInterval(clock));

    const cancellable = $derived(step === 'checking' || step === 'uploading' || waiting);
    const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

    function smp() {
        if (!disc.connection) throw new UpdateError('The disc disconnected.');
        return disc.connection.smp;
    }

    async function readCurrent() {
        error = null;
        try {
            const r = runningImage(await listImages(smp()));
            current = r ? normalizeDeviceVersion(r.version) : 'unknown';
        } catch (err) {
            error = describe(err);
        }
    }

    async function start() {
        running = true;
        disc.busy = 'firmware';
        result = error = null;
        sent = 0;
        abort = new AbortController();
        try {
            result = await bleUpdate(
                firmware,
                {
                    smp,
                    prepareUpload: async () => void (await disc.connection?.measurePacketSize()),
                    reconnect: async () => {
                        await waitForDisconnect(20_000);
                        await reconnectDisc(180_000);
                    },
                    sleep,
                },
                {
                    onStep: s => {
                        step = s;
                        if (s === 'restarting') {
                            expectDisconnect(true);
                            restartStarted = Date.now();
                        }
                    },
                    onProgress: (s, t) => {
                        sent = s;
                        total = t;
                    },
                    onWaiting: w => (waiting = w),
                },
                abort.signal,
            );
            if (result.kind === 'rolled-back') current = result.running;
            else if (result.kind !== 'pending') current = result.version;
        } catch (err) {
            error = describe(err);
        } finally {
            waiting = false;
            expectDisconnect(false);
            disc.busy = null;
            running = false;
            abort = null;
            if (!error) step = null;
        }
    }

    function describe(err: unknown): string {
        const e = err as Error;
        if (e.name === 'AbortError') return 'Update cancelled. Nothing was installed; the disc keeps its current firmware.';
        if (e instanceof PairingError) return e.message;
        if (e instanceof UpdateError) return e.message;
        if (e instanceof SmpError && e.rc === 10) {
            return 'The disc is busy, probably logging. Wait until the log ends, then try again.';
        }
        if (step === 'uploading' && !disc.connection) {
            return 'The transfer was interrupted: the disc disconnected. Nothing was installed. Move closer and try again.';
        }
        return `${step === 'uploading' ? 'The transfer was interrupted' : 'The update failed'}: ${e.message}`;
    }
</script>

{#if !supported}
    <p class="muted">
        Bluetooth updates need Chrome or Edge on a computer or Android phone. Use the USB cable instead, or the
        nRF Connect Device Manager app with <code>dfu_application.zip</code>.
    </p>
{:else}
    <ul class="notes muted">
        <li>Stay within Bluetooth range until the update finishes.</li>
        <li>Don’t plug or unplug USB during the update: that restarts the disc.</li>
        <li>
            The disc keeps its current firmware until the new one is installed. If the new one doesn’t start
            properly, the disc goes back to the old one.
        </li>
    </ul>

    {#if !disc.connection && !running}
        <button class="primary" onclick={connectDisc} disabled={disc.connecting}>
            {disc.connecting ? 'Connecting…' : 'Connect to disc'}
        </button>
        {#if disc.message}<p class="muted">{disc.message}</p>{/if}
    {:else}
        <p>
            {#if disc.connection}<strong>{disc.connection.name}</strong>{/if}
            {#if current}· running version <strong>{current}</strong>{/if}
            {#if disc.battery !== null}· battery {disc.battery}%{/if}
        </p>
        {#if disc.battery !== null && disc.battery < 20 && !running}
            <p class="warning">The battery is low. Charge the disc before updating.</p>
        {/if}
        <div class="actions">
            <button class="primary" onclick={start} disabled={running || disc.busy !== null || result?.kind === 'updated'}>
                {result?.kind === 'updated' ? 'Installed' : `Install ${formatVersion(firmware.version)} over Bluetooth`}
            </button>
            {#if !running && !current}<button onclick={readCurrent} disabled={disc.busy !== null}>Read current version</button>{/if}
            {#if running && cancellable}
                <button onclick={() => abort?.abort()}>{waiting ? 'Stop waiting' : 'Cancel'}</button>
            {/if}
        </div>
    {/if}

    {#if step}
        <Steps steps={STEPS} current={step} failed={!!error} />
    {/if}

    {#if step === 'uploading' && total}
        <div class="progress">
            <progress max={total} value={sent}></progress>
            <span class="muted">{Math.round((100 * sent) / total)}%</span>
        </div>
        {#if sent === 0}<p class="muted">The disc erases flash as the image arrives, so the start is slow.</p>{/if}
    {/if}
    {#if waiting}
        <p class="warning" role="status">
            {#if step === 'restarting'}
                The disc is logging, so it won’t restart yet. The new firmware is ready and marked for install: DUI
                restarts the disc as soon as the log ends. If you stop waiting, it installs at the disc’s next
                restart instead.
            {:else}
                The disc is logging, so it won’t accept the new firmware for installing yet. DUI tries again as soon
                as the log ends.
            {/if}
        </p>
    {:else if step === 'restarting' && !error}
        <p class="muted" role="status">
            The disc is restarting and installing the new firmware ({Math.round((now - restartStarted) / 1000)} s). This
            takes a while; it can’t be reached meanwhile. Keep it nearby.
        </p>
    {/if}

    {#if result?.kind === 'updated'}
        <p class="success" role="status">Updated: the disc is running {result.version} and has confirmed it.</p>
    {:else if result?.kind === 'not-confirmed'}
        <p class="warning" role="status">
            The disc started {result.version}, but the new firmware hasn’t confirmed itself, so the disc will go back
            to the old firmware at its next restart.
        </p>
    {:else if result?.kind === 'pending'}
        <p class="warning" role="status">
            {result.version} is on the disc and marked for install, but the disc hasn’t restarted yet. It installs
            the next time the disc restarts: for example, plug in USB while the disc isn’t logging. Then connect
            and read the current version to check.
        </p>
    {:else if result?.kind === 'rolled-back'}
        <p class="warning" role="status">
            Update rolled back: the disc is still running {result.running}. The new firmware didn’t start properly,
            or the disc refused it (for example, signed with a different key).
        </p>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
{/if}

<style>
    .notes {
        margin: 0 0 0.75rem;
        padding-left: 1.2rem;
    }
    p {
        margin: 0.5rem 0;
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
    }
    progress {
        flex: 1;
        accent-color: var(--accent);
    }
    .success,
    .warning,
    .error {
        padding: 0.75rem 1rem;
        border-radius: var(--radius);
    }
    .success {
        background: var(--success-bg);
        color: var(--success);
    }
    .warning {
        background: var(--warning-bg);
        color: var(--warning);
    }
    .error {
        background: var(--error-bg);
        color: var(--error);
    }
</style>
