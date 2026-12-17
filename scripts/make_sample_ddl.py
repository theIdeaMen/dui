#!/usr/bin/env python3
"""Write a synthetic DataDisc log for demos and tests.

It is NOT recorded data: the numbers come from a toy model of a disc spun up
over 0.3 s and released at about 15 rev/s. It also exercises the decoder's
corner cases: the clock wraps around during the log, some records arrive
slightly out of order, and the rangefinder sometimes hears no echo (NaN).

    python3 scripts/make_sample_ddl.py public/sample-throw.ddl

Then regenerate the expected CSV with the DataDisc repository's decoder:

    python3 <DataDisc>/tools/ddl_decode.py public/sample-throw.ddl \\
        -o src/lib/ddl/__fixtures__/sample-throw.csv
"""

import math
import struct
import sys

ACCEL_ALPHA, ACCEL_BETA, MAGN, RANGE = 0x1A, 0x2B, 0x3C, 0x4D
RADIUS = {ACCEL_ALPHA: 0.05, ACCEL_BETA: 0.03}  # metres from the disc's centre
START_US = 2**32 - 400_000  # the 32-bit clock wraps 0.4 s into the log
DURATION_S = 1.0
G = 9.81


def record(sensor_id: int, ts: int, x: float, y: float, z: float) -> bytes:
    return struct.pack("<BBI3f", 18, sensor_id, ts % 2**32, x, y, z)


def spin(t: float) -> float:
    """Angular velocity in rad/s: ramps up until release, then decays slowly."""
    release = 0.3
    peak = 2 * math.pi * 15
    if t < release:
        return peak * (t / release) ** 2
    return peak * math.exp(-0.15 * (t - release))


def main(path: str) -> None:
    events = []
    for sensor, rate in ((ACCEL_ALPHA, 800), (ACCEL_BETA, 800), (MAGN, 100), (RANGE, 20)):
        for i in range(int(DURATION_S * rate)):
            events.append((i / rate, sensor))
    events.sort()

    # Angle is the integral of spin; precompute on a fine grid.
    dt = 1e-4
    theta = [0.0]
    for i in range(int(DURATION_S / dt) + 2):
        theta.append(theta[-1] + spin(i * dt) * dt)

    out = bytearray(b"DDL\n")
    pending = None
    for n, (t, sensor) in enumerate(events):
        w = spin(t)
        a = theta[int(t / dt)]
        if sensor == MAGN:
            # In microtesla, like the BM1422 driver reports
            x, y, z = 22 * math.cos(a), -22 * math.sin(a), 41
            # A tiny drift term keeps very small numbers in the file.
            z += 1.5e-3 * math.sin(t * 7)
        elif sensor == RANGE:
            # Held at hip height, then climbing after release; in 17.5 mm steps
            height = 950 + (1200 * (t - 0.3) if t > 0.3 else 0)
            x = 17.5 * round(height / 17.5)
            if int(t * 20) in (7, 15):
                x = math.nan  # no echo
            # Amplitude falls off with distance; time of flight is about 7.3 per mm
            y = 0.0 if math.isnan(x) else round(9000 * 950 / height)
            z = 65535.0 if math.isnan(x) else round(7.3 * x)
        else:
            r = RADIUS[sensor]
            wobble = 0.4 * math.sin(t * 40)
            x = w * w * r + wobble
            y = 0.02 * w * w * r * math.sin(t * 3)
            z = -G + (8.0 * math.sin(t * 25) if t > 0.3 else 0.0)
        rec = record(sensor, START_US + round(t * 1e6), x, y, z)

        # Swap every 97th pair of records, like the firmware's queues sometimes do.
        if pending is not None:
            out += rec + pending
            pending = None
        elif n % 97 == 50:
            pending = rec
        else:
            out += rec
    if pending is not None:
        out += pending
    out += b"EOF\n"

    with open(path, "wb") as f:
        f.write(out)
    print(f"wrote {path} ({len(out)} bytes, {len(events)} records)", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "sample-throw.ddl")
