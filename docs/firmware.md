# What DUI needs from the DataDisc firmware

Written against the DataDisc firmware on its `ncs-v3.4.3-port` branch
(nRF Connect SDK v3.4.3, Zephyr 4.4). Its README is the source of truth for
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

1. **Refuse uploads while logging.** Over Bluetooth, DUI cannot tell that the
   disc is logging, and the firmware accepts an upload anyway, which competes
   with logging for flash and CPU time. Reject image uploads (and log
   downloads) while `datadisc_state == LOG` with `MGMT_ERR_EBUSY` (rc 10).
   One way is an upload check hook (`CONFIG_MCUMGR_GRP_IMG_UPLOAD_CHECK_HOOK`
   with `CONFIG_MCUMGR_MGMT_NOTIFICATION_HOOKS`). DUI already shows rc 10 as
   "The disc is busy, probably logging".

2. **Log download over Bluetooth.** DUI downloads `/NAND:/latest.ddl` and
   `/NAND:/oldest.ddl` with mcumgr's file-system group, which is not enabled.
   On Zephyr 4.x:

   ```
   CONFIG_MCUMGR_GRP_FS=y
   # Bigger chunks are faster; they must fit CONFIG_MCUMGR_TRANSPORT_NETBUF_SIZE.
   CONFIG_MCUMGR_GRP_FS_DL_CHUNK_SIZE=2048
   ```

   Check the option names in the SDK. Make it read-only if the SDK allows,
   with a file access hook (`CONFIG_MCUMGR_GRP_FS_FILE_ACCESS_HOOK`), which can
   also refuse downloads while logging.

## Nice to have

- **No Zadig on Windows.** If MCUboot's USB updater served Microsoft OS 2.0
  descriptors naming WinUSB, Windows would install the driver by itself.
  MCUboot uses Zephyr's older USB stack, so check how much work that is.
- **Finding the disc from a browser on Windows.** A paired Windows PC
  reconnects to the disc by itself, and then the disc stops advertising, so
  Chrome's device list cannot find it. Advertising while one connection is
  open (`CONFIG_BT_MAX_CONN=2` allows a second) would avoid having to
  disconnect it in Windows' settings first.
