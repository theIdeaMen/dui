<script lang="ts">
    import { onDestroy } from 'svelte';

    import { type FirmwareImage, formatVersion } from '../lib/firmware/image';
    import {
        UPDATER,
        UpdaterWatcher,
        type UsbOutcome,
        type UsbStep,
        UsbUpdateError,
        chooseUpdater,
        knownUpdaters,
        platform,
        usbUpdate,
        waitForUpdater,
        webUsbSupported,
    } from '../lib/firmware/usb';
    import Steps from './Steps.svelte';

    let { firmware, running = $bindable(false) }: { firmware: FirmwareImage; running?: boolean } = $props();

    const supported = webUsbSupported();
    const os = platform();
    const STEPS: { id: 'waiting' | UsbStep; label: string }[] = [
        { id: 'waiting', label: 'Plug in the disc' },
        { id: 'connecting', label: 'Open the updater' },
        { id: 'switching', label: 'Switch to update mode' },
        { id: 'writing', label: 'Write the firmware' },
        { id: 'restarting', label: 'Restart' },
    ];

    let step = $state<'waiting' | UsbStep | null>(null);
    let choosing = $state(false);
    let sent = $state(0);
    let total = $state(0);
    let outcome = $state<UsbOutcome | null>(null);
    let error = $state<string | null>(null);
    let errorKind = $state<UsbUpdateError['kind'] | 'not-found' | null>(null);
    /** The disc sits in the updater, waiting for firmware (seen while idle). */
    let stuck = $state(false);
    let abort: AbortController | null = null;

    // While idle, notice a disc that is waiting for firmware.
    const watcher = new UpdaterWatcher();
    const idleWatch = supported
        ? setInterval(async () => {
              if (running) return;
              const present = (await knownUpdaters()).length > 0;
              const seen = watcher.update(Date.now(), present);
              if (seen) stuck = seen === 'waiting-for-firmware';
          }, 1000)
        : undefined;
    onDestroy(() => {
        clearInterval(idleWatch);
        abort?.abort();
    });

    /**
     * WebUSB only lists devices that are plugged in, so remember that the
     * user allowed the updater once: then DUI waits for it instead of opening
     * the browser's device list each time.
     */
    const ALLOWED_KEY = 'dui.usb-updater-allowed';
    let allowedBefore = $state(localStorage.getItem(ALLOWED_KEY) === 'yes');

    let currentRun = 0;

    async function start(useList = !allowedBefore) {
        const run = ++currentRun;
        running = true;
        outcome = error = errorKind = null;
        sent = 0;
        abort?.abort();
        abort = new AbortController();
        const signal = abort.signal;
        step = 'waiting';
        try {
            let device: USBDevice | null = null;
            if (useList) {
                // The browser's list shows the updater as soon as it appears,
                // so the user opens it first and then plugs in.
                choosing = true;
                try {
                    device = await chooseUpdater();
                } finally {
                    choosing = false;
                }
                localStorage.setItem(ALLOWED_KEY, 'yes');
                allowedBefore = true;
            } else {
                // Wait for the updater before the user plugs in: the window is 5 s.
                device = await waitForUpdater(60_000, signal);
            }
            if (!device) {
                errorKind = 'not-found';
                throw new Error('The DataDisc updater did not appear within a minute.');
            }
            outcome = await usbUpdate(device, firmware, {
                onStep: s => (step = s),
                onProgress: (s, t) => {
                    sent = s;
                    total = t;
                },
            });
            stuck = outcome === 'waiting-for-firmware';
            step = null;
        } catch (err) {
            const e = err as Error;
            if (run !== currentRun) return; // replaced by a newer run
            if (e.name === 'AbortError' && signal.aborted) {
                step = null;
            } else if (e.name === 'NotFoundError') {
                // The browser's list was closed without picking the updater.
                errorKind = 'not-found';
                error = 'No updater was chosen.';
            } else {
                if (e instanceof UsbUpdateError) errorKind = e.kind;
                error =
                    e.message +
                    (errorKind === 'missed-window' || errorKind === 'other'
                        ? ' Unplug the disc and start again; DUI now finds it by itself.'
                        : '');
            }
        } finally {
            if (run === currentRun) running = false;
        }
    }

    /** While waiting, switch to the browser's list (if the disc was not found). */
    function useList() {
        abort?.abort();
        void start(true);
    }

    const cancellable = $derived(step === 'waiting' && !choosing);
    const id = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');
</script>

{#if !supported}
    <p class="muted">
        USB updates need Chrome or Edge on a computer or Android device (WebUSB). Safari, Firefox and iPhone don’t
        support it. Use Bluetooth instead, or <code>dfu-util</code>.
    </p>
{:else}
    <ul class="notes muted">
        <li>
            A USB update writes straight over the disc’s firmware: there is no copy of the old one to go back to.
            If it is cut short, the disc waits for firmware until a good image is sent.
        </li>
        <li>Don’t unplug the cable until the update has finished.</li>
        <li>Plugging in or unplugging USB restarts the disc. It can’t be updated while it is logging.</li>
    </ul>

    {#if stuck && !running && !outcome}
        <p class="warning" role="status">
            The DataDisc is waiting for firmware: its last update didn’t finish, or the image was refused. Send a
            good image to get it going again.
        </p>
    {/if}

    <div class="actions">
        <button class="primary" onclick={() => start()} disabled={running}>
            {stuck ? 'Send' : 'Install'} {formatVersion(firmware.version)} over USB
        </button>
        {#if running && cancellable}
            <button onclick={() => abort?.abort()}>Cancel</button>
            <button onclick={useList}>Not found? Choose it from a list…</button>
        {/if}
    </div>

    {#if step === 'waiting'}
        <p class="status" role="status">
            {#if choosing}
                A list opened. Now plug in the DataDisc (if it is already plugged in, unplug it and plug it in
                again), and choose <strong>DataDisc Updater</strong> as soon as it appears: it is only there for 5
                seconds. If you miss it, start again: from then on DUI finds it by itself.
            {:else}
                Plug in the DataDisc now. If it is already plugged in, unplug it and plug it in again. DUI starts
                as soon as the updater appears.
            {/if}
        </p>
    {/if}

    {#if step}
        <Steps steps={STEPS} current={step} failed={!!error} />
    {/if}

    {#if step === 'writing' && total}
        <div class="progress">
            <progress max={total} value={sent}></progress>
            <span class="muted">{Math.round((100 * sent) / total)}%</span>
        </div>
        <p class="muted">Don’t unplug the disc.</p>
    {/if}
    {#if step === 'restarting'}
        <p class="muted" role="status">The disc is restarting and checking the new firmware…</p>
    {/if}

    {#if outcome === 'started'}
        <p class="success" role="status">
            Done: the disc accepted {formatVersion(firmware.version)} and started it. Its log drive comes back in
            about 5 seconds. To see the version it reports, connect over Bluetooth and read the current version.
        </p>
    {:else if outcome === 'waiting-for-firmware'}
        <p class="warning" role="status">
            The disc refused the image and is waiting for firmware. Check that it is a DataDisc app signed with your
            key, then send it again.
        </p>
    {:else if outcome === 'unknown'}
        <p class="warning" role="status">
            DUI couldn’t tell whether the disc started the new firmware. If its log drive appears, it did.
        </p>
    {/if}

    {#if error}
        <div class="error" role="alert">
            <p>{error}</p>
            {#if errorKind === 'not-found' || errorKind === 'missed-window'}
                <ul>
                    <li>If the disc is logging, it doesn’t restart when plugged in: wait until the log ends.</li>
                    <li>If it was already plugged in, unplug it and plug it in again.</li>
                    <li>Use a data cable: some cables only charge.</li>
                    {#if os === 'windows'}<li>Windows needs the WinUSB driver for the updater (see below).</li>{/if}
                </ul>
            {/if}
        </div>
    {/if}

    {#if os === 'windows'}
        <details class="help" open={errorKind === 'driver' || errorKind === 'not-found'}>
            <summary>Windows: install the updater’s driver once</summary>
            <ol>
                <li>Download <a href="https://zadig.akeo.ie/" target="_blank" rel="noreferrer">Zadig</a> and run it.</li>
                <li>Choose <em>Device → Create New Device</em>.</li>
                <li>
                    Name it <em>DataDisc Updater</em> and enter the USB ID <code>{id(UPDATER.vendorId)}</code>
                    <code>{id(UPDATER.productId)}</code>.
                </li>
                <li>Select <em>WinUSB</em> and click <em>Install Driver</em>.</li>
            </ol>
            <p class="muted">
                Only for <code>{id(UPDATER.vendorId)}:{id(UPDATER.productId)}</code>. Leave the log drive
                (<code>2FE3:0100</code>) alone. DUI never installs drivers itself.
            </p>
        </details>
    {:else if os === 'linux'}
        <details class="help" open={errorKind === 'permission'}>
            <summary>Linux: allow access to the updater once</summary>
            <p>Add a udev rule, then unplug and plug in the disc:</p>
            <pre>echo 'SUBSYSTEM=="usb", ATTR&#123;idVendor&#125;=="2fe3", ATTR&#123;idProduct&#125;=="0101", TAG+="uaccess"' | sudo tee /etc/udev/rules.d/70-datadisc-updater.rules
sudo udevadm control --reload-rules</pre>
        </details>
    {/if}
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
    .status {
        padding: 0.75rem 1rem;
        border-radius: var(--radius);
        border: 1px dashed var(--accent);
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
        margin: 0.5rem 0;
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
    .error p {
        margin: 0;
    }
    .error ul {
        margin: 0.5rem 0 0;
        padding-left: 1.2rem;
    }
    .help {
        margin-top: 0.75rem;
    }
    pre {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-size: 0.8rem;
        background: var(--bg);
        padding: 0.5rem;
        border-radius: 6px;
    }
</style>
