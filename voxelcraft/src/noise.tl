/// Deterministic seeded procedural noise for terrain heightmaps and foliage.
import Math;
import { floorNum, lerp } from "@/vec";

function fract(x: number): number {
  return x - floorNum(x);
}

function absVal(x: number): number {
  if (x < 0) { return -x; }
  return x;
}

/// Seeded hash returning a deterministic pseudo-random value in [0, 1).
export function hash2i(ix: number, iz: number, seed: number): number {
  let n = ix * 374761393.0 + iz * 668265263.0 + seed * 1442695041.0;
  let s = Math.sin(n * 0.0001731 + seed * 0.137) * 43758.5453123;
  return Math.fract(Math.abs(s));
}

function smoothstep(t: number): number {
  return t * t * (3.0 - 2.0 * t);
}

/// Smooth 2D value noise in [0, 1].
export function valueNoise2D(x: number, z: number, seed: number): number {
  let ix = floorNum(x);
  let iz = floorNum(z);
  let fx = smoothstep(x - ix);
  let fz = smoothstep(z - iz);

  let a = hash2i(ix, iz, seed);
  let b = hash2i(ix + 1, iz, seed);
  let c = hash2i(ix, iz + 1, seed);
  let d = hash2i(ix + 1, iz + 1, seed);

  let ab = lerp(a, b, fx);
  let cd = lerp(c, d, fx);
  return lerp(ab, cd, fz);
}

/// 3-octave fractal Brownian motion in [0, 1].
export function fbm2D(x: number, z: number, seed: number): number {
  return total;
} where {
  let o1 = valueNoise2D(x, z, seed) * 0.57;
  let o2 = valueNoise2D(x * 2.07 + 13.7, z * 2.07 + 5.3, seed + 17) * 0.29;
  let o3 = valueNoise2D(x * 4.13 + 31.1, z * 4.13 + 19.9, seed + 53) * 0.14;
  let total = o1 + o2 + o3;
}
