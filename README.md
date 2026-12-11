# DUI: DataDisc UI

A web app for [DataDisc](https://github.com/theIdeaMen/DataDisc), the
sensor logger that rides on a disc golf disc. It downloads throw logs from the
disc over Bluetooth, or opens `.ddl` files from the disc's USB drive, and shows
the accelerometer and magnetometer data.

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

Bluetooth works in Chrome and Edge, on computers and Android, from `localhost`
or an HTTPS site. Safari and Firefox do not support Web Bluetooth; there, open a
log file instead.

## How it is organised

| Path | What it is |
| --- | --- |
| `src/lib/ddl/decode.ts` | `.ddl` decoder, a port of DataDisc's `tools/ddl_decode.py` |
| `src/lib/ddl/analysis.ts` | Per-sensor series, sample rates and peaks |
| `src/lib/smp/smp.ts` | Client for mcumgr's SMP protocol: file download, echo |
| `src/lib/device/ble.ts` | Bluetooth connection to a disc: SMP transport and battery level |
| `src/components/` | The UI |
| `public/sample-throw.ddl` | A synthetic log, made by `scripts/make_sample_ddl.py` |

Everything under `src/lib/ddl` and `src/lib/smp` is plain TypeScript with no
browser APIs, so it is tested in Node and will run unchanged in a native app.

## The log format and the Python decoder

`decode.test.ts` checks that the TypeScript decoder writes exactly the CSV that
`ddl_decode.py` writes for `public/sample-throw.ddl`. If the format changes,
change both decoders, then regenerate the sample and its CSV as described at the
top of `scripts/make_sample_ddl.py`.

## Bluetooth log download

DUI downloads `/NAND:/latest.ddl` and `/NAND:/oldest.ddl` with mcumgr's
file-system commands, over the SMP service the firmware already uses for
firmware updates. The firmware needs a few options turned on first: see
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
