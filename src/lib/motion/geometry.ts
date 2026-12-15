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
 * Which of U10 and U12 is "alpha" is worked out from the data (spin.ts).
 */

export const SENSOR_RADIUS_M = 0.0156;

/** Distance between the two accelerometers. */
export const ACCEL_SEPARATION_M = 2 * SENSOR_RADIUS_M;

/** Unit vector (x, y) from U10 to U12. */
export const BASELINE: readonly [number, number] = [Math.SQRT1_2, -Math.SQRT1_2];

/** BASELINE turned 90° counterclockwise about z: the tangential direction. */
export const TANGENT: readonly [number, number] = [Math.SQRT1_2, Math.SQRT1_2];

export const G = 9.80665;

/**
 * +1 if the board's +z points up out of the top of the disc, -1 if down. The
 * first real log reads +1 g on z lying still, which fits +1 if the disc was
 * lying top up: not yet confirmed. It flips the direction of spin shown.
 */
export const Z_UP: 1 | -1 = 1;
