# Firmware changes for Bluetooth log download

DUI downloads logs over Bluetooth with mcumgr's file-system group (fs_mgmt),
over the SMP service the DataDisc firmware already advertises for firmware
updates. The firmware does not enable fs_mgmt yet. Until it does, DUI shows
"This disc's firmware cannot send logs over Bluetooth yet" (mcumgr answers
`rc 8`, not supported).

## What to add to `prj.conf`

The firmware is on an nRF Connect SDK release from 2022, which still uses the
older mcumgr option names. Check them against the SDK version in use:

```
# File download over SMP (mcumgr fs_mgmt)
CONFIG_MCUMGR_CMD_FS_MGMT=y
# Bytes of file data per response. Larger is faster; it must fit the buffer below.
CONFIG_FS_MGMT_DL_CHUNK_SIZE=384
CONFIG_MCUMGR_BUF_SIZE=512
```

On newer SDKs (Zephyr 3.2 and later) the options are named
`CONFIG_MCUMGR_GRP_FS`, `CONFIG_MCUMGR_GRP_FS_DL_CHUNK_SIZE` and
`CONFIG_MCUMGR_TRANSPORT_NETBUF_SIZE` instead, and the BLE transport needs
`CONFIG_MCUMGR_TRANSPORT_BT`.

## Things to decide in the firmware

- **Paths.** DUI asks for `/NAND:/latest.ddl` and `/NAND:/oldest.ddl`, which is
  where `mount_app_fs()` mounts the FAT volume and `spi_flash_thread()` writes.
  If that changes, update `LOG_FILES` in `src/lib/device/ble.ts`.
- **Do not serve a file while it is being written.** Reject downloads (or make
  them wait) while `datadisc_state` is `LOG`. Likewise, the FAT volume should not
  be changed by the firmware while a computer has it mounted over USB.
- **Security.** fs_mgmt can also upload (write) files. Consider restricting it
  to reads, and turning on `CONFIG_MCUMGR_SMP_BT_AUTHEN` with pairing before
  release, since any nearby phone can connect today.
- **Speed.** A 15-second log is a few hundred KB. Throughput is roughly one
  chunk per connection interval, so a larger chunk size, a short connection
  interval and 2M PHY all help.
- **Later: listing logs.** Once the disc keeps more than two logs, the firmware
  needs a way to list them, for example an mcumgr shell command or a small
  index file DUI downloads first.
