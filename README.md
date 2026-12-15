# DUI: DataDisc UI

A web app for [DataDisc](https://github.com/theIdeaMen/DataDisc), the
sensor logger that rides on a disc golf disc. It downloads throw logs from the
disc over Bluetooth, or opens `.ddl` files from the disc's USB drive, and shows
the accelerometer and magnetometer data. It also updates the disc's firmware,
over Bluetooth or a USB cable.

It is a web app (Svelte, TypeScript, Vite) that installs to a phone's home
screen and works offline. Its Bluetooth code is written against
[`@capacitor-community/bluetooth-le`](https://github.com/capacitor-community/bluetooth-le),
so the same code runs in the browser and, later, in native Android and iOS apps
built with [Capacitor](https://capacitorjs.com).

## Running it

Needs Node.js 22 or later.

```bash
npm install
npm run dev        # development server at http://localhost:5173
npm test           # unit tests
npm run check      # type check
npm run build      # production build in dist/
```

Bluetooth (Web Bluetooth) and USB (WebUSB) work in Chrome and Edge, on
computers and Android, from `localhost` or an HTTPS site. Safari and Firefox
support neither; there, open a log file instead.

### Hosting on GitHub Pages

`.github/workflows/pages.yml` builds `main` and publishes it to
<https://theideamen.github.io/dui/> on every push. In the repository's
Settings → Pages, set "Source" to "GitHub Actions" once. Pages serves HTTPS,
so Bluetooth works there, including on Android phones, and the app can be
installed from the browser.

### Trying it without a DataDisc

With the development server running, open
<http://localhost:5173/?mock> to use pretend Bluetooth and USB devices: a disc
with a battery, pairing and firmware updates, and MCUboot's USB updater. Options
go in the value as JSON, for example `?mock={"afterReset":"refuse"}` for an
update that rolls back, or `?mock={"usbAccessDenied":true}` for a missing
Windows driver (see `MockOptions` in `src/lib/testing/browser-mocks.ts`). The
mocks are only in development builds.

## How it is organised

| Path | What it is |
| --- | --- |
| `src/lib/ddl/decode.ts` | `.ddl` decoder, a port of DataDisc's `tools/ddl_decode.py` |
| `src/lib/ddl/analysis.ts` | Per-sensor series, sample rates and peaks |
| `src/lib/smp/smp.ts` | Client for mcumgr's SMP protocol: file download, echo |
| `src/lib/smp/img.ts` | mcumgr image management: list, upload, test, reset |
| `src/lib/device/ble.ts` | Bluetooth connection to a disc: SMP transport, pairing, battery level |
| `src/lib/device/session.svelte.ts` | The connection shared by the log and firmware pages |
| `src/lib/firmware/image.ts` | Reads and checks firmware files (MCUboot images, `dfu_application.zip`) |
| `src/lib/firmware/ble-update.ts` | Firmware update over Bluetooth |
| `src/lib/firmware/dfu.ts`, `usb.ts` | Firmware update over USB: DFU protocol, WebUSB |
| `src/lib/testing/` | A fake disc for tests, and the `?mock` devices |
| `src/components/` | The UI |
| `public/sample-throw.ddl` | A synthetic log, made by `scripts/make_sample_ddl.py` |
| `src/lib/firmware/__fixtures__/` | Test images, made with imgtool by `scripts/make_firmware_fixtures.py` |

Everything under `src/lib/ddl`, `src/lib/smp` and `src/lib/firmware` (apart
from `usb.ts`) is plain TypeScript with no
browser APIs, so it is tested in Node and will run unchanged in a native app.

## The log format and the Python decoder

`decode.test.ts` checks that the TypeScript decoder writes exactly the CSV that
`ddl_decode.py` writes for `public/sample-throw.ddl`. If the format changes,
change both decoders, then regenerate the sample and its CSV as described at the
top of `scripts/make_sample_ddl.py`.

Logs from some firmware count time in ticks of the 32768 Hz system clock
rather than microseconds (the timestamp column is the same raw number). DUI
tells them apart by how close together the samples are (`detectClockHz` in
`decode.ts`) and says so in the log's warnings; `ddl_decode.py` does not yet,
so its `time_s` for such logs is about 30 times too short. Real logs used by
the spin tests are in `src/lib/motion/__fixtures__/`.

## Bluetooth log download

DUI downloads `/NAND:/latest.ddl` and `/NAND:/oldest.ddl` with mcumgr's
file-system commands, over the SMP service the firmware uses for firmware
updates. That needs DataDisc firmware from `main` (commit `ddcbc70` or later),
and a paired device: the system asks for the passkey from `PAIRING.TXT` the
first time. Downloads run at about 7 KB/s, so a 20-second log takes a minute
or more. If a log starts meanwhile, DUI waits for it to end and starts over.
Details are in [docs/firmware.md](docs/firmware.md).

## Firmware updates

The Firmware page sends a signed app image (`zephyr.signed.bin`, or
`dfu_application.zip`) to the disc, following the DataDisc README ("Firmware
update over USB", "Firmware update over Bluetooth"). DUI checks the file first:
an MCUboot image, built for the app slot (`0x14000`, which rules out the
network core image), small enough, not damaged and signed. It never signs
anything, and it cannot check the signature itself: MCUboot does.

- **Bluetooth** (mcumgr SMP, like smpmgr's `upgrade`): upload to the update
  slot, mark it for test, reset, wait while MCUboot swaps the images,
  reconnect, and check that the new image is running and confirmed.
  Otherwise DUI reports a rollback. The disc keeps its old firmware until the
  new one has started.
- **USB** (MCUboot USB DFU, like `dfu-util -w -E 1 -d 2fe3:0101 -a 1`): DUI
  waits for the updater, which is only there for 5 seconds after the disc
  restarts, switches it to update mode and writes the image. The first time,
  the browser asks which device DUI may use. There is no old copy to go back
  to; if the update fails, the disc waits for firmware, and DUI notices and
  offers to send an image again. On Windows, the updater needs the WinUSB
  driver once (Zadig); on Linux, a udev rule. DUI explains both.

What DUI expects from the firmware, and what is still missing, is in
[docs/firmware.md](docs/firmware.md).

## Native apps (later)

```bash
npm install @capacitor/cli
npx cap init DataDisc <your.app.id> --web-dir dist
npx cap add android      # needs Android Studio
npx cap add ios          # needs a Mac with Xcode
npm run build && npx cap sync
```

The native apps also need Bluetooth permission text (Android manifest, iOS
`Info.plist`), and `src/lib/save.ts` should switch to Capacitor's Filesystem or
Share plugin, since a browser-style download does not work inside an app.
WebUSB is not available inside the apps, so they would offer firmware updates
over Bluetooth only.
