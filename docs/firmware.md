# What DUI needs from the DataDisc firmware

Written against the DataDisc firmware on `main` as of commit `ddcbc70`
(nRF Connect SDK v3.4.3, Zephyr 4.4), which added log download over
Bluetooth. Its README is the source of truth for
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

**USB (MCUboot USB DFU)**

- "DataDisc Updater", `2FE3:0101`, in both runtime and DFU mode, for 5
  seconds after each reset; staying there when there is no app
  (`CONFIG_BOOT_USB_DFU_NO_APPLICATION`); restarting after a download
  (`CONFIG_USB_DFU_REBOOT`); the image going to alternate setting 1.
- A USB serial number on the updater. Chrome only remembers the user's
  permission for a device with a serial number. Without one, DUI would lose the
  updater when it switches to DFU mode. Check this on a real disc.

**Both**

- The app slot at `0x14000` and images signed with `--rom-fixed 0x14000`: DUI
  refuses any image whose header load address is not `0x14000`, by the same
  rule as `sysbuild/mcuboot_hooks/`. That is how it refuses the network core
  image.

## Still missing

1. **Refuse firmware updates while logging.** `src/log_download.c` answers
   busy for the file system group only. Image uploads are still accepted
   while the disc logs, which competes with logging for flash and CPU time,
   and DUI cannot tell the disc is logging. Rejecting image uploads, image
   test and OS reset with `MGMT_ERR_EBUSY` (rc 10) while
   `datadisc_state == LOG`, for example from the same notification hook
   (`MGMT_EVT_OP_CMD_RECV` for groups 0 and 1), would let DUI say "The disc is
   busy, probably logging".

   DUI is ready for this. A busy upload stops the update with that message.
   A busy image test or OS reset (the image is already on the disc) makes DUI
   wait and ask again every 2 s for up to 90 s, so the disc restarts as soon
   as the log ends. If the user stops waiting, or 90 s pass during the reset,
   DUI reports the new version as marked for install: it installs at the
   disc's next restart.

## Nice to have

- **No Zadig on Windows.** If MCUboot's USB updater served Microsoft OS 2.0
  descriptors naming WinUSB, Windows would install the driver by itself.
  MCUboot uses Zephyr's older USB stack, so check how much work that is.
- **Finding the disc from a browser on Windows.** A paired Windows PC
  reconnects to the disc by itself, and then the disc stops advertising, so
  Chrome's device list cannot find it. Advertising while one connection is
  open (`CONFIG_BT_MAX_CONN=2` allows a second) would avoid having to
  disconnect it in Windows' settings first.
