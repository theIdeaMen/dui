<script lang="ts">
    // Shows the passkey from a PAIRING.TXT the user picks, on this page only:
    // it is not stored or sent anywhere.
    let passkey = $state<string | null>(null);
    let error = $state<string | null>(null);
    let input: HTMLInputElement;

    async function read(file: File | undefined) {
        passkey = error = null;
        if (!file) return;
        const match = (await file.text()).match(/\b(\d{6})\b/);
        if (match) passkey = match[1];
        else error = `No passkey found in ${file.name}.`;
    }
</script>

<details class="help">
    <summary>Pairing: where is the passkey?</summary>
    <p>
        The DataDisc only accepts log downloads and firmware updates from a paired device. When your system
        asks for a PIN or passkey, type the 6-digit number from <code>PAIRING.TXT</code> on the disc’s USB
        drive. Each disc has its own.
    </p>
    <p>
        <button onclick={() => input.click()}>Show the passkey from PAIRING.TXT…</button>
        <input
            bind:this={input}
            type="file"
            accept=".txt,text/plain"
            hidden
            onchange={e => {
                void read(e.currentTarget.files?.[0]);
                e.currentTarget.value = '';
            }}
        />
        {#if passkey}<span class="passkey" aria-label="Passkey">{passkey}</span>{/if}
        {#if error}<span class="muted">{error}</span>{/if}
    </p>
    <p class="muted">
        The disc remembers its two most recent paired devices; pairing a third replaces the oldest. If pairing
        fails, remove the DataDisc in your system’s Bluetooth settings and connect again.
    </p>
</details>

<details class="help">
    <summary>Can’t find the disc?</summary>
    <ul class="muted">
        <li>
            The DataDisc takes two connections at once and stops advertising while both are in use, so nothing else
            can find it then. A paired PC that reconnects to it by itself (Windows does) uses one of them.
        </li>
        <li>On firmware from before 2026-12-15, one connection is enough to hide it: disconnect the disc there.</li>
        <li>Close other apps that may be connected to it, such as nRF Connect Device Manager.</li>
    </ul>
</details>

<style>
    .help {
        margin-top: 0.75rem;
    }
    .help p,
    .help ul {
        margin: 0.5rem 0;
    }
    .passkey {
        font-size: 1.4rem;
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.15em;
        margin-left: 0.75rem;
        vertical-align: middle;
    }
</style>
