/**
 * Where the sensors sit on the DataDisc v2 board.
 *
 * Board frame, as on the silkscreen: x toward the antenna, y to the left seen
 * from the component side, z out of the component side. The origin is the
 * centre of the coin cell, which is taped over the centre of the disc. The
 * sensors' own axes are assumed to match the board's (both accelerometers
 * read gravity on the same axes with the same signs, which fits).
 *
 * Positions, from the PCB layout (all 15.6 mm from the centre, at 45°):
 *   U12, accelerometer: up-right   (+x, -y)
 *   U10, accelerometer: down-left  (-x, +y), opposite U12
 *   U9,  magnetometer:  up-left    (+x, +y)
 * Alpha is U12, as the throw of 2026-12-15 shows (spin.ts still checks each
 * log, and falls back on this when a log has too little spin to tell).
 */

export const SENSOR_RADIUS_M = 0.0156;

/** Board position of accelerometer alpha (sensor id 0x1A). */
export const ALPHA_AT: 'U12' | 'U10' = 'U12';

/** Distance between the two accelerometers. */
export const ACCEL_SEPARATION_M = 2 * SENSOR_RADIUS_M;

/** Unit vector (x, y) from U10 to U12. */
export const BASELINE: readonly [number, number] = [Math.SQRT1_2, -Math.SQRT1_2];

/** BASELINE turned 90° counterclockwise about z: the tangential direction. */
export const TANGENT: readonly [number, number] = [Math.SQRT1_2, Math.SQRT1_2];

export const G = 9.80665;

/**
 * +1 if the board's +z points up out of the top of the disc, -1 if down. The
 * components face the bottom of the disc, so -1: in the throw of 2026-12-15
 * the disc reads -1 g on z in the hand and after it lands, and its right-hand
 * backhand spin turns counterclockwise about +z, clockwise seen from above.
 * It flips the direction of spin shown.
 */
export const Z_UP: 1 | -1 = -1;
