# What DUI needs from the DataDisc firmware

Written against the DataDisc firmware on `main` as of commit `77003a1`
(nRF Connect SDK v3.4.3, Zephyr 4.4), which keeps the LED solid until a log
has a still start, and so shows when a log has one. Griffin checked this page
against that commit on 2026-12-20. Its README is the source of truth for
how the disc behaves; this page lists what DUI relies on and what is still
missing.

## What DUI relies on

**Bluetooth (mcumgr SMP)**

- The standard SMP service `8d53dc1d-1db7-4cd3-868b-8a527460aa84`,
  characteristic `da2e7828-fbce-4e01-ae9e-261174997c48`, on an authenticated,
  bonded link (`CONFIG_MCUMGR_TRANSPORT_BT_PERM_RW_AUTHEN`). The system pairs
  with the passkey from `PAIRING.TXT` the first time DUI uses it; the battery
  level is read without pairing.
- Request reassembly (`CONFIG_MCUMGR_TRANSPORT_BT_REASSEMBLY`) and MCUmgr
  Parameters (`CONFIG_MCUMGR_GRP_OS_MCUMGR_PARAMS`): DUI sizes upload chunks
  from the reported buffer (2475 bytes) and splits each request over packets
  that fit the link.
- OS echo (on by default with `CONFIG_MCUMGR_GRP_OS`): in a browser, DUI sends
  one long echo to learn the packet size, because Web Bluetooth does not report
  the MTU. Without echo, it falls back to 20-byte packets, which works but is
  slow.
- Image list, upload, test and OS reset, then the app confirming itself at
  boot (`boot_write_img_confirmed()` in `main()`). DUI reads the image list
  after the restart and reports "updated" only when the new image is running
  and confirmed.

**Log download (mcumgr file system group)**

- Only `/NAND:/latest.ddl` and `/NAND:/oldest.ddl` (any case); every other
  path, upload or write gets rc 11. Answers carry 2 KB of file, and the first
  one gives the total size (`len`).
- A missing log (for example after an erase) is rc 5 in SMP v1, or
  `{"err": {"group": 8, "rc": 3}}` in SMP v2. DUI sends SMP v1 frames but
  treats both as "no log yet".
- "Busy" (rc 10) while a log is written or the storage erased, and for up to
  about 1.5 s after a log closes. A log that starts mid-download makes the next
  request busy, and the file has changed by then. So on busy, DUI waits 2 s,
  asks again, and starts over from offset 0. It gives up after 90 s of busy.
- Speed: about 7 KB/s, so a 20-second log (0.5–0.65 MB) takes 1–1.5 minutes.
  DUI shows progress, speed and time left, and can cancel.
- The disc sends a log exactly as stored. A log cut off by power loss (up to
  about 1 s missing) or damaged by plugging in USB while logging arrives that
  way. DUI shows what it can read, says what is wrong, and can save the raw
  file.
- Connecting again within about 3 s of a disconnect often times out (cause not
  investigated). DUI waits 4 s after a disconnect, and retries once.

**Log contents**

- Records as `tools/ddl_decode.py` documents them: accelerometers in m/s²,
  the magnetometer in µT (the BM1422 driver reports µT, not gauss), and the
  downward-facing CH201 as sensor id `0x4D`: x = distance in mm (NaN with no
  echo), y = echo amplitude, z = raw time of flight, about every 50 ms. DUI
  charts the distance as the disc reports it; the firmware's bench fit
  (true ≈ 1.032 × reading − 67 mm) is not applied.
- Timestamps in microseconds of uptime (uint32, wrapping after about 71
  minutes). Some older builds wrote 32768 Hz ticks; current firmware always
  writes microseconds. DUI tells them apart from the accelerometers and
  magnetometer only; the rangefinder is too slow to tell.
- A log ends after 9 s of stillness (`CONFIG_DATADISC_IDLE_TIMEOUT_MS`), so a
  log usually ends with the disc lying still: DUI's spin and flight analysis
  use that still stretch. The accelerometer chip's own detector stays on as a
  backup and ends a log after 20.5 s or more of stillness if the firmware's
  check ever fails.
- A log usually begins with a still start: after a double tap the LED stays
  solid until both accelerometers have been held steady for 1 s
  (`CONFIG_DATADISC_START_STILL_MS`), then shows the logging pattern. The
  firmware does not mark it in the file,
  so `src/lib/motion/still-start.ts` runs the firmware's rule (0.5 s windows,
  steady at ≤ 1.2 m/s² per axis and ≤ 0.4 m/s² between window means; still at
  0.35 and 0.3; both accelerometers, 1 s in all) on the logged samples. The
  flight estimate sets its orientation from the last steady stretch before
  the throw, not the first after the tap. Keep the thresholds
  in step with `still_update()` in `src/main.c`.
- `tools/ddl_calibrate.py` writes a per-board calibration JSON (version 1):
  accelerometer bias and scale, magnetometer offset and matrix, and rotations
  into accel alpha's axes. A throw log can't fit these: accelerometer scale
  errors (up to 3% on the test board) need gravity both ways along every
  axis, the magnetometer's correction needs turning through every direction,
  and a throw spins about roughly one axis. So DUI applies the file before
  any attitude or spin analysis. DUI keeps one calibration at a time, so
  switching discs means loading that disc's file (from its drive, see below).
  `tools/ddl_calibrate.py`'s output can be loaded as is;
  `src/lib/ddl/calibrate.ts` is a port of it, checked against its output for
  the synthetic log in `tools/test_ddl_calibrate.py`.
  DUI applies it like `ddl_decode.py --calibration`, and also applies
  `beta_to_alpha` and `magn_to_alpha`, because its motion code takes all
  three sensors to share the board's axes. CSV export stays raw.

**USB (MCUboot USB DFU)**

- "DataDisc Updater", `2FE3:0101`, in both runtime and DFU mode, for 5
  seconds after each reset; staying there when there is no app
  (`CONFIG_BOOT_USB_DFU_NO_APPLICATION`); restarting after a download
  (`CONFIG_USB_DFU_REBOOT`); the image going to alternate setting 1.
- A USB serial number on the updater: the nRF5340's unique device ID (16 hex
  digits, e.g. `ABD70D0C3B670C56`), the same in runtime and DFU mode, so
  Chrome keeps the user's permission across the switch. Confirmed on a disc
  (Windows lists it as `USB\VID_2FE3&PID_0101\ABD70D0C3B670C56`); it is not
  Zephyr's placeholder `0123456789ABCDEF`, so it differs between discs.

**Both**

- The app slot at `0x14000` and images signed with `--rom-fixed 0x14000`: DUI
  refuses any image whose header load address is not `0x14000`, by the same
  rule as `sysbuild/mcuboot_hooks/`. That is how it refuses the network core
  image.

## Still missing

1. **The calibration over Bluetooth.** DUI's Calibrate page fits a board's
   calibration (a port of `tools/ddl_calibrate.py`) and, from Chrome or Edge
   on a computer, writes it to the disc's USB drive as `CALIB.TXT` (JSON,
   next to `PAIRING.TXT`; an 8.3 name because the firmware's FAT has no long
   names). Phones can't write to the drive. If `src/log_download.c` let SMP
   clients read `/NAND:/CALIB.TXT` and also upload that one path (a few KB,
   refused with rc 10 while logging, like the logs), DUI could save it over
   Bluetooth and fetch it with each log, so every phone and computer would
   use the disc's own calibration. Everything else stays rc 11.
2. **The drive while plugged in.** A file the computer writes to the drive
   while the firmware has the same FAT mounted could be lost if the firmware
   writes from a stale view of it (for example `PAIRING.TXT` at boot, or a
   log). Worth checking that the firmware doesn't write to FAT while USB is
   connected, or remounts after.

## Done in the firmware

- **Refusing firmware updates while logging** (PR #4): image uploads, image
  test and OS reset get busy (rc 10) while the disc logs. DUI stops an upload
  with "The disc is busy, probably logging", and waits up to 90 s for a busy
  test or reset.
- **Advertising while a connection is open** (PR #6), so Chrome can find a
  disc that Windows has reconnected to.

## Nice to have

- **No Zadig on Windows.** If MCUboot's USB updater served Microsoft OS 2.0
  descriptors naming WinUSB, Windows would install the driver by itself.
  MCUboot uses Zephyr's older USB stack, so check how much work that is.
