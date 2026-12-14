#!/usr/bin/env python3
"""Make the MCUboot test images in src/lib/firmware/__fixtures__/.

Uses MCUboot's own imgtool (pip install imgtool), so DUI's image parser is
tested against real imgtool output. Each run makes a throwaway signing key;
only the images are kept. They are signed with that key, NOT the DataDisc
key, so a DataDisc's MCUboot would refuse them: they are for tests only.

    python3 scripts/make_firmware_fixtures.py [path/to/imgtool]

The images mimic the DataDisc build: 0x200-byte header, ECDSA P-256
signature, and --rom-fixed set to the app slot (0x14000), which the
DataDisc's MCUboot requires (CONFIG_MCUBOOT_CHECK_HEADER_LOAD_ADDRESS and
sysbuild/mcuboot_hooks in the DataDisc repository).
"""

import json
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "src/lib/firmware/__fixtures__"
APP_SLOT = 0x14000
SLOT_SIZE = 0x74000
NETCORE_ADDR = 0x01008800  # somewhere in the network core's flash


def payload(size: int, reset_vector: int) -> bytes:
    """A fake firmware body: a Cortex-M vector table, then filler."""
    body = bytearray(struct.pack("<II", 0x20040000, reset_vector | 1))
    body += bytes((i * 31) & 0xFF for i in range(size - len(body)))
    return bytes(body)


def main() -> None:
    imgtool = sys.argv[1] if len(sys.argv) > 1 else shutil.which("imgtool")
    if not imgtool:
        sys.exit("imgtool not found: pip install imgtool, or pass its path")
    OUT.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        key = tmp / "test-key.pem"
        subprocess.run([imgtool, "keygen", "-t", "ecdsa-p256", "-k", key], check=True)

        def sign(name: str, body: bytes, *args: str, signed: bool = True) -> Path:
            src = tmp / f"{name}.raw"
            src.write_bytes(body)
            out = OUT / name
            cmd = [imgtool, "sign", "--header-size", "0x200", "--pad-header", "--align", "4",
                   "--slot-size", hex(SLOT_SIZE), *args]
            if signed:
                cmd += ["-k", str(key)]
            subprocess.run([*cmd, str(src), str(out)], check=True)
            return out

        app = sign("app-1.2.3+4.bin", payload(6000, APP_SLOT + 0x200 + 0x100),
                   "--version", "1.2.3+4", "--rom-fixed", hex(APP_SLOT))
        sign("app-protected-tlv.bin", payload(3000, APP_SLOT + 0x300),
             "--version", "2.0.0", "--rom-fixed", hex(APP_SLOT), "--custom-tlv", "0xa0", "0x0102030405")
        sign("app-unsigned.bin", payload(3000, APP_SLOT + 0x300),
             "--version", "1.0.0", "--rom-fixed", hex(APP_SLOT), signed=False)
        sign("app-no-load-address.bin", payload(3000, APP_SLOT + 0x300), "--version", "1.0.0")
        net = sign("netcore.bin", payload(5000, NETCORE_ADDR + 0x300),
                   "--version", "1.0.0", "--rom-fixed", hex(NETCORE_ADDR))

        def package(name: str, files: list[tuple[Path, str, str]]) -> None:
            manifest = {"format-version": 0, "name": "datadisc", "files": [
                {"type": "application", "board": "datadisc_nrf5340", "soc": "nrf5340",
                 "image_index": index, "slot_index_primary": "1", "slot_index_secondary": "2",
                 "version_MCUBOOT": version, "size": path.stat().st_size, "file": f"datadisc_{index}.bin"}
                for path, index, version in files]}
            with zipfile.ZipFile(OUT / name, "w", zipfile.ZIP_DEFLATED) as z:
                z.writestr("manifest.json", json.dumps(manifest, indent=2))
                for path, index, _ in files:
                    z.write(path, f"datadisc_{index}.bin")

        package("dfu_application.zip", [(app, "0", "1.2.3+4")])
        package("dfu_netcore_only.zip", [(net, "1", "1.0.0")])

    # What imgtool itself reads from each image, for the tests to compare with
    expected = {}
    for f in sorted(OUT.glob("*.bin")):
        info = subprocess.run([imgtool, "dumpinfo", str(f)], check=True, capture_output=True, text=True).stdout
        sha = re.search(r"type: SHA256 \(0x10\)\s+len:\s+0x20\s+data:((?:\s+0x[0-9a-f]{2})+)", info)
        expected[f.name] = {
            "load_addr": int(re.search(r"load_addr:\s+(0x[0-9a-f]+)", info).group(1), 16),
            "version": re.search(r"version:\s+(\S+)", info).group(1),
            "sha256": "".join(b[2:] for b in sha.group(1).split()),
            "signed": "ECDSASIG" in info,
        }
    (OUT / "expected.json").write_text(json.dumps(expected, indent=2) + "\n")

    for f in sorted(OUT.iterdir()):
        print(f"{f.name:28} {f.stat().st_size:>6} bytes")


if __name__ == "__main__":
    main()
