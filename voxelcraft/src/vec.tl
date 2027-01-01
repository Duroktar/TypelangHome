/// Core 3D math, scalar utilities, and color shading helpers for VoxelCraft.
/// Kept dependency-free (only Math) for fast native C11 compilation.
import Math;

export type Vec3 = {
  x: number,
  y: number,
  z: number
};

export type ColorRGB = {
  r: number,
  g: number,
  b: number
};

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x: x, y: y, z: z };
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale3(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function length3(v: Vec3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

export function normalize3(v: Vec3): Vec3 {
  let len = length3(v);
  if (len <= 0.000001) {
    return { x: 0.0, y: 0.0, z: 0.0 };
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.clamp(v, lo, hi);
}

export function lerp(a: number, b: number, t: number): number {
  return Math.lerp(a, b, t);
}

export function absNum(v: number): number {
  return Math.abs(v);
}

export function minNum(a: number, b: number): number {
  return Math.min(a, b);
}

export function maxNum(a: number, b: number): number {
  return Math.max(a, b);
}

export function floorNum(v: number): number {
  return Math.floor(v);
}

export function clampByte(v: number): number {
  let n = Math.floor(v + 0.5);
  if (n < 0) { return 0; }
  if (n > 255) { return 255; }
  return n;
}

export function rgb(r: number, g: number, b: number): ColorRGB {
  return { r: r, g: g, b: b };
}

/// Pack shade multiplier + fog blend directly into a Raylib-compatible hex string.
function hexDigit(n: number): string {
  return switch (n) {
    case 0: "0"
    case 1: "1"
    case 2: "2"
    case 3: "3"
    case 4: "4"
    case 5: "5"
    case 6: "6"
    case 7: "7"
    case 8: "8"
    case 9: "9"
    case 10: "a"
    case 11: "b"
    case 12: "c"
    case 13: "d"
    case 14: "e"
    default: "f"
  };
}

export function byteToHex(v: number): string {
  let b = clampByte(v);
  let hi = Math.floor(b / 16);
  let lo = b - hi * 16;
  return concat(hexDigit(hi), hexDigit(lo));
}

export function colorToHex(r: number, g: number, b: number): string {
  return concat(
    concat("#", byteToHex(r)),
    concat(byteToHex(g), byteToHex(b))
  );
}

/// Blend a shaded RGB surface color toward fog RGB using fogFactor in [0, 1].
export function shadeAndFogHex(
  baseR: number,
  baseG: number,
  baseB: number,
  shade: number,
  fogR: number,
  fogG: number,
  fogB: number,
  fogFactor: number
): string {
  let t = Math.clamp(fogFactor, 0.0, 1.0);
  let sr = baseR * shade;
  let sg = baseG * shade;
  let sb = baseB * shade;
  let r = Math.lerp(sr, fogR, t);
  let g = Math.lerp(sg, fogG, t);
  let b = Math.lerp(sb, fogB, t);
  return colorToHex(r, g, b);
}

export function degToRad(deg: number): number {
  return Math.degToRad(deg);
}

export function tanNum(rad: number): number {
  return Math.tan(rad);
}
