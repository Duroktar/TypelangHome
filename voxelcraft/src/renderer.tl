/// Pure TypeLang 3D software voxel rasterizer built on Raylib 2D primitives.
/// Uses camera basis projection, near-plane culling, backface culling,
/// directional sunlight shading, horizon distance fog, iterative quicksort
/// painter ordering, and two-triangle Raylib.drawTriangle submission.
import Raylib;
import Math;
import {
  Vec3,
  vec3,
  clamp,
  lerp,
  degToRad,
  shadeAndFogHex,
  colorToHex,
  tanNum
} from "@/vec";
import {
  FACE_POS_X,
  FACE_NEG_X,
  FACE_POS_Y,
  FACE_NEG_Y,
  FACE_POS_Z,
  FACE_NEG_Z,
  HOTBAR_COUNT,
  blockColorR,
  blockColorG,
  blockColorB,
  blockNameById,
  blockSwatchHex,
  hotbarBlockId
} from "@/blocks";
import { World } from "@/world";
import { CameraState, DebugSettings, FrameStats, RayHit, AppMode, Title, Playing, Paused } from "@/types";

export let NEAR_PLANE = 0.35;

/// Camera forward unit vector derived from yaw and pitch.
export function cameraForward(cam: CameraState): Vec3 {
  let cp = Math.cos(cam.pitch);
  return vec3(
    Math.sin(cam.yaw) * cp,
    Math.sin(cam.pitch),
    Math.cos(cam.yaw) * cp
  );
}

/// Camera right unit vector on the horizontal XZ plane.
export function cameraRight(cam: CameraState): Vec3 {
  return vec3(Math.cos(cam.yaw), 0.0, -Math.sin(cam.yaw));
}

/// Reusable parallel quad buffers so each frame avoids allocating quad records.
export type RenderBuffers = {
  qX0: number[],
  qY0: number[],
  qX1: number[],
  qY1: number[],
  qX2: number[],
  qY2: number[],
  qX3: number[],
  qY3: number[],
  qDepth: number[],
  qColor: string[],
  qOrder: number[],
  sLo: number[],
  sHi: number[]
};

export function createRenderBuffers(): RenderBuffers {
  return {
    qX0: [],
    qY0: [],
    qX1: [],
    qY1: [],
    qX2: [],
    qY2: [],
    qX3: [],
    qY3: [],
    qDepth: [],
    qColor: [],
    qOrder: [],
    sLo: [],
    sHi: [],
  };
}

/// Iterative back-to-front quicksort over `order[0..count-1]` using `depths`.
function sortQuadsBackToFront(order: number[], depths: number[], count: number, sLo: number[], sHi: number[]): void {
  if (count <= 1) { return; }
  let mut sp = 0;
  if (sLo.length == 0) {
    sLo.push(0);
    sHi.push(count - 1);
  } else {
    sLo[0] = 0;
    sHi[0] = count - 1;
  }
  sp = 1;

  while (sp > 0) {
    sp = sp - 1;
    let lo = sLo[sp];
    let hi = sHi[sp];
    if (lo >= hi) { continue; }

    // Small-slice insertion sort for crisp cache performance
    if (hi - lo <= 16) {
      for (let mut i = lo + 1; i <= hi; i = i + 1) {
        let keyIdx = order[i];
        let keyD = depths[keyIdx];
        let mut j = i - 1;
        while (j >= lo && depths[order[j]] < keyD) {
          order[j + 1] = order[j];
          j = j - 1;
        }
        order[j + 1] = keyIdx;
      }
      continue;
    }

    let mid = lo + Math.floor((hi - lo) * 0.5);
    let pivot = depths[order[mid]];
    let mut i = lo;
    let mut j = hi;

    while (i <= j) {
      while (depths[order[i]] > pivot) { i = i + 1; }
      while (depths[order[j]] < pivot) { j = j - 1; }
      if (i <= j) {
        let tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
        i = i + 1;
        j = j - 1;
      }
    }

    if (lo < j) {
      if (sp >= sLo.length) {
        sLo.push(lo);
        sHi.push(j);
      } else {
        sLo[sp] = lo;
        sHi[sp] = j;
      }
      sp = sp + 1;
    }
    if (i < hi) {
      if (sp >= sLo.length) {
        sLo.push(i);
        sHi.push(hi);
      } else {
        sLo[sp] = i;
        sHi[sp] = hi;
      }
      sp = sp + 1;
    }
  }
}

/// Face directional shading factor driven by sun elevation [0.15..1.0].
function faceShade(dir: number, sunElev: number): number {
  let e = clamp(sunElev, 0.15, 1.0);
  return switch (dir) {
    case 2: 0.78 + 0.24 * e  // +Y top (brightest)
    case 3: 0.42 + 0.08 * e  // -Y bottom
    case 0: 0.66 + 0.18 * e  // +X sun-kissed east
    case 1: 0.56 + 0.12 * e  // -X west
    case 4: 0.62 + 0.15 * e  // +Z south
    default: 0.52 + 0.11 * e // -Z north
  };
}

/// Render the 3D voxel world onto the current Raylib frame.
export function renderWorldScene(
  world: World,
  cam: CameraState,
  cfg: DebugSettings,
  hitOpt: Option<RayHit>,
  buf: RenderBuffers,
  screenW: number,
  screenH: number,
  stats: FrameStats
): void {
  let halfW = screenW * 0.5;
  let halfH = screenH * 0.5;
  let focal = halfH / tanNum(degToRad(clamp(cam.fov, 40.0, 105.0)) * 0.5);

  // Sky / horizon colors respond subtly to sun elevation
  let sunT = clamp((cfg.sunElevation - 0.15) / 0.85, 0.0, 1.0);
  let zenithR = lerp(24, 52, sunT);
  let zenithG = lerp(34, 128, sunT);
  let zenithB = lerp(68, 214, sunT);

  let fogR = lerp(110, 178, sunT);
  let fogG = lerp(104, 218, sunT);
  let fogB = lerp(132, 248, sunT);

  let zenithHex = colorToHex(zenithR, zenithG, zenithB);
  let horizonHex = colorToHex(fogR, fogG, fogB);
  let groundFogHex = colorToHex(lerp(28, 74, sunT), lerp(40, 108, sunT), lerp(52, 86, sunT));

  // Sky gradient + distant horizon fill
  let horizonY = clamp(halfH + tanNum(cam.pitch) * focal, 40.0, screenH - 20.0);
  Raylib.drawRectangleGradientV(0, 0, screenW, horizonY, zenithHex, horizonHex);
  Raylib.drawRectangleGradientV(0, horizonY, screenW, screenH - horizonY, horizonHex, groundFogHex);

  // Precompute camera orthonormal basis (right, up, forward)
  let sy = Math.sin(cam.yaw);
  let cy = Math.cos(cam.yaw);
  let sp = Math.sin(cam.pitch);
  let cp = Math.cos(cam.pitch);

  let fX = sy * cp;
  let fY = sp;
  let fZ = cy * cp;

  let rX = cy;
  let rY = 0.0;
  let rZ = -sy;

  // up = cross(forward, right) -> matches screen-up positive Y
  let uX = -sy * sp;
  let uY = cp;
  let uZ = -cy * sp;

  // Subtle sun disc in the sky
  let sunDirX = 0.52;
  let sunDirY = 0.25 + sunT * 0.65;
  let sunDirZ = 0.68;
  let sunCz = sunDirX * fX + sunDirY * fY + sunDirZ * fZ;
  if (sunCz > 0.2) {
    let sunCx = sunDirX * rX + sunDirY * rY + sunDirZ * rZ;
    let sunCy = sunDirX * uX + sunDirY * uY + sunDirZ * uZ;
    let sx = halfW + (sunCx / sunCz) * focal;
    let syP = halfH - (sunCy / sunCz) * focal;
    Raylib.drawCircleGradient(sx, syP, 58, Raylib.fade("#fff6cc", 0.42), Raylib.BLANK);
    Raylib.drawCircle(sx, syP, 20, "#fff8db");
  }

  // Clear quad list logically by resetting counter (arrays grow only once)
  let mut qCount = 0;
  let mut totalFaces = 0;
  let mut visibleFaces = 0;
  let maxDist = cfg.renderDistance;
  let maxDistSq = maxDist * maxDist;
  let fogStart = maxDist * 0.42;
  let fogRange = if (cfg.fogDistance - fogStart < 4.0) 4.0 else cfg.fogDistance - fogStart;

  for (let mut ci = 0; ci < world.chunks.length; ci = ci + 1) {
    let ch = world.chunks[ci];
    let fc = ch.faceCount;
    totalFaces = totalFaces + ch.totalExposedCheck;
    visibleFaces = visibleFaces + fc;

    // Coarse chunk bounding-sphere distance cull
    let chMidX = ch.cx * 16.0 + 8.0 - cam.x;
    let chMidZ = ch.cz * 16.0 + 8.0 - cam.z;
    let chunkRadiusPad = 14.0;
    if (chMidX * chMidX + chMidZ * chMidZ > (maxDist + chunkRadiusPad) * (maxDist + chunkRadiusPad)) {
      continue;
    }

    let cFX = ch.fX;
    let cFY = ch.fY;
    let cFZ = ch.fZ;
    let cDir = ch.fDir;
    let cBlock = ch.fBlock;

    for (let mut fi = 0; fi < fc; fi = fi + 1) {
      let bx = cFX[fi];
      let by = cFY[fi];
      let bz = cFZ[fi];
      let dir = cDir[fi];

      // Face center relative to camera for backface & distance culling
      let mut cx = bx + 0.5 - cam.x;
      let mut cyF = by + 0.5 - cam.y;
      let mut cz = bz + 0.5 - cam.z;

      // Exact face center offset + backface dot test
      if (dir == FACE_POS_X) {
        cx = cx + 0.5;
        if (cx >= 0.0) { continue; }
      } else if (dir == FACE_NEG_X) {
        cx = cx - 0.5;
        if (cx <= 0.0) { continue; }
      } else if (dir == FACE_POS_Y) {
        cyF = cyF + 0.5;
        if (cyF >= 0.0) { continue; }
      } else if (dir == FACE_NEG_Y) {
        cyF = cyF - 0.5;
        if (cyF <= 0.0) { continue; }
      } else if (dir == FACE_POS_Z) {
        cz = cz + 0.5;
        if (cz >= 0.0) { continue; }
      } else {
        cz = cz - 0.5;
        if (cz <= 0.0) { continue; }
      }

      let dSq = cx * cx + cyF * cyF + cz * cz;
      if (dSq > maxDistSq) { continue; }

      // Forward-hemisphere cull on face center
      let centerCamZ = cx * fX + cyF * fY + cz * fZ;
      if (centerCamZ < -0.5) { continue; }

      // Four quad corners in world coordinates relative to camera
      let x0 = bx - cam.x;
      let y0 = by - cam.y;
      let z0 = bz - cam.z;
      let x1 = x0 + 1.0;
      let y1 = y0 + 1.0;
      let z1 = z0 + 1.0;

      let mut v0x = x0; let mut v0y = y0; let mut v0z = z0;
      let mut v1x = x0; let mut v1y = y0; let mut v1z = z0;
      let mut v2x = x0; let mut v2y = y0; let mut v2z = z0;
      let mut v3x = x0; let mut v3y = y0; let mut v3z = z0;

      if (dir == FACE_POS_X) {
        v0x = x1; v0y = y0; v0z = z0;
        v1x = x1; v1y = y1; v1z = z0;
        v2x = x1; v2y = y1; v2z = z1;
        v3x = x1; v3y = y0; v3z = z1;
      } else if (dir == FACE_NEG_X) {
        v0x = x0; v0y = y0; v0z = z1;
        v1x = x0; v1y = y1; v1z = z1;
        v2x = x0; v2y = y1; v2z = z0;
        v3x = x0; v3y = y0; v3z = z0;
      } else if (dir == FACE_POS_Y) {
        v0x = x0; v0y = y1; v0z = z0;
        v1x = x0; v1y = y1; v1z = z1;
        v2x = x1; v2y = y1; v2z = z1;
        v3x = x1; v3y = y1; v3z = z0;
      } else if (dir == FACE_NEG_Y) {
        v0x = x0; v0y = y0; v0z = z1;
        v1x = x0; v1y = y0; v1z = z0;
        v2x = x1; v2y = y0; v2z = z0;
        v3x = x1; v3y = y0; v3z = z1;
      } else if (dir == FACE_POS_Z) {
        v0x = x0; v0y = y0; v0z = z1;
        v1x = x1; v1y = y0; v1z = z1;
        v2x = x1; v2y = y1; v2z = z1;
        v3x = x0; v3y = y1; v3z = z1;
      } else {
        v0x = x1; v0y = y0; v0z = z0;
        v1x = x0; v1y = y0; v1z = z0;
        v2x = x0; v2y = y1; v2z = z0;
        v3x = x1; v3y = y1; v3z = z0;
      }

      // Project all 4 vertices into camera space
      let zc0 = v0x * fX + v0y * fY + v0z * fZ;
      let zc1 = v1x * fX + v1y * fY + v1z * fZ;
      let zc2 = v2x * fX + v2y * fY + v2z * fZ;
      let zc3 = v3x * fX + v3y * fY + v3z * fZ;

      // Near-plane rejection (safe & prevents inverted triangles)
      if (zc0 < NEAR_PLANE || zc1 < NEAR_PLANE || zc2 < NEAR_PLANE || zc3 < NEAR_PLANE) {
        continue;
      }

      let s0x = halfW + ((v0x * rX + v0y * rY + v0z * rZ) / zc0) * focal;
      let s0y = halfH - ((v0x * uX + v0y * uY + v0z * uZ) / zc0) * focal;

      let s1x = halfW + ((v1x * rX + v1y * rY + v1z * rZ) / zc1) * focal;
      let s1y = halfH - ((v1x * uX + v1y * uY + v1z * uZ) / zc1) * focal;

      let s2x = halfW + ((v2x * rX + v2y * rY + v2z * rZ) / zc2) * focal;
      let s2y = halfH - ((v2x * uX + v2y * uY + v2z * uZ) / zc2) * focal;

      let s3x = halfW + ((v3x * rX + v3y * rY + v3z * rZ) / zc3) * focal;
      let s3y = halfH - ((v3x * uX + v3y * uY + v3z * uZ) / zc3) * focal;

      // Off-screen bounding-box cull
      let mut minSx = s0x;
      if (s1x < minSx) { minSx = s1x; }
      if (s2x < minSx) { minSx = s2x; }
      if (s3x < minSx) { minSx = s3x; }
      if (minSx > screenW + 20) { continue; }

      let mut maxSx = s0x;
      if (s1x > maxSx) { maxSx = s1x; }
      if (s2x > maxSx) { maxSx = s2x; }
      if (s3x > maxSx) { maxSx = s3x; }
      if (maxSx < -20) { continue; }

      let mut minSy = s0y;
      if (s1y < minSy) { minSy = s1y; }
      if (s2y < minSy) { minSy = s2y; }
      if (s3y < minSy) { minSy = s3y; }
      if (minSy > screenH + 20) { continue; }

      let mut maxSy = s0y;
      if (s1y > maxSy) { maxSy = s1y; }
      if (s2y > maxSy) { maxSy = s2y; }
      if (s3y > maxSy) { maxSy = s3y; }
      if (maxSy < -20) { continue; }

      let bId = cBlock[fi];
      let dist = Math.sqrt(dSq);
      let fogFactor = (dist - fogStart) / fogRange;
      // Slight pseudo-ambient darkening near world floor for visual depth
      let yAo = 0.86 + clamp(by / 18.0, 0.0, 1.0) * 0.14;
      let shade = faceShade(dir, cfg.sunElevation) * yAo;
      let hex = shadeAndFogHex(
        blockColorR(bId, dir),
        blockColorG(bId, dir),
        blockColorB(bId, dir),
        shade,
        fogR,
        fogG,
        fogB,
        fogFactor
      );

      if (qCount >= buf.qX0.length) {
        buf.qX0.push(s0x); buf.qY0.push(s0y);
        buf.qX1.push(s1x); buf.qY1.push(s1y);
        buf.qX2.push(s2x); buf.qY2.push(s2y);
        buf.qX3.push(s3x); buf.qY3.push(s3y);
        buf.qDepth.push(dSq);
        buf.qColor.push(hex);
        buf.qOrder.push(qCount);
      } else {
        buf.qX0[qCount] = s0x; buf.qY0[qCount] = s0y;
        buf.qX1[qCount] = s1x; buf.qY1[qCount] = s1y;
        buf.qX2[qCount] = s2x; buf.qY2[qCount] = s2y;
        buf.qX3[qCount] = s3x; buf.qY3[qCount] = s3y;
        buf.qDepth[qCount] = dSq;
        buf.qColor[qCount] = hex;
        buf.qOrder[qCount] = qCount;
      }
      qCount = qCount + 1;
    }
  }

  sortQuadsBackToFront(buf.qOrder, buf.qDepth, qCount, buf.sLo, buf.sHi);

  let wireCol = "rgba(15, 23, 42, 0.38)";
  for (let mut k = 0; k < qCount; k = k + 1) {
    let idx = buf.qOrder[k];
    let ax = buf.qX0[idx]; let ay = buf.qY0[idx];
    let bx = buf.qX1[idx]; let by = buf.qY1[idx];
    let cxP = buf.qX2[idx]; let cyP = buf.qY2[idx];
    let dxP = buf.qX3[idx]; let dyP = buf.qY3[idx];
    let col = buf.qColor[idx];

    Raylib.drawTriangle(ax, ay, bx, by, cxP, cyP, col);
    Raylib.drawTriangle(ax, ay, cxP, cyP, dxP, dyP, col);

    if (cfg.wireframe) {
      Raylib.drawLine(ax, ay, bx, by, wireCol);
      Raylib.drawLine(bx, by, cxP, cyP, wireCol);
      Raylib.drawLine(cxP, cyP, dxP, dyP, wireCol);
      Raylib.drawLine(dxP, dyP, ax, ay, wireCol);
    }
  }

  // Targeted block wireframe highlight
  match (hitOpt) {
    Some(hit) => drawBlockOutline(hit.hitX, hit.hitY, hit.hitZ, cam, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal)
    None => ()
  }

  stats.totalFaces = totalFaces;
  stats.visibleFaces = visibleFaces;
  stats.culledFaces = totalFaces - visibleFaces;
  stats.drawnQuads = qCount;
}

function projectAndDrawEdge(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  fX: number, fY: number, fZ: number,
  rX: number, rY: number, rZ: number,
  uX: number, uY: number, uZ: number,
  halfW: number, halfH: number, focal: number,
  col: string
): void {
  let za = ax * fX + ay * fY + az * fZ;
  let zb = bx * fX + by * fY + bz * fZ;
  if (za < NEAR_PLANE || zb < NEAR_PLANE) { return; }
  let sxA = halfW + ((ax * rX + ay * rY + az * rZ) / za) * focal;
  let syA = halfH - ((ax * uX + ay * uY + az * uZ) / za) * focal;
  let sxB = halfW + ((bx * rX + by * rY + bz * rZ) / zb) * focal;
  let syB = halfH - ((bx * uX + by * uY + bz * uZ) / zb) * focal;
  Raylib.drawLineEx(sxA, syA, sxB, syB, 2.0, col);
}

function drawBlockOutline(
  wx: number, wy: number, wz: number,
  cam: CameraState,
  fX: number, fY: number, fZ: number,
  rX: number, rY: number, rZ: number,
  uX: number, uY: number, uZ: number,
  halfW: number, halfH: number, focal: number
): void {
  let pad = 0.015;
  let x0 = wx - pad - cam.x;
  let y0 = wy - pad - cam.y;
  let z0 = wz - pad - cam.z;
  let x1 = wx + 1.0 + pad - cam.x;
  let y1 = wy + 1.0 + pad - cam.y;
  let z1 = wz + 1.0 + pad - cam.z;
  let col = "#fef08a";

  // Bottom ring
  projectAndDrawEdge(x0, y0, z0, x1, y0, z0, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  projectAndDrawEdge(x1, y0, z0, x1, y0, z1, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  projectAndDrawEdge(x1, y0, z1, x0, y0, z1, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  projectAndDrawEdge(x0, y0, z1, x0, y0, z0, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  // Top ring
  projectAndDrawEdge(x0, y1, z0, x1, y1, z0, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  projectAndDrawEdge(x1, y1, z0, x1, y1, z1, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  projectAndDrawEdge(x1, y1, z1, x0, y1, z1, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  projectAndDrawEdge(x0, y1, z1, x0, y1, z0, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  // Vertical pillars
  projectAndDrawEdge(x0, y0, z0, x0, y1, z0, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  projectAndDrawEdge(x1, y0, z0, x1, y1, z0, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  projectAndDrawEdge(x1, y0, z1, x1, y1, z1, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
  projectAndDrawEdge(x0, y0, z1, x0, y1, z1, fX, fY, fZ, rX, rY, rZ, uX, uY, uZ, halfW, halfH, focal, col);
}

/// Draw crisp crosshair, hotbar selector, and optional compact HUD readout.
export function renderHud(
  mode: AppMode,
  cfg: DebugSettings,
  stats: FrameStats,
  hitOpt: Option<RayHit>,
  screenW: number,
  screenH: number
): void {
  let showPlayHud = match (mode) {
    Playing => true
    Title => false
    Paused => false
  };
  if (!showPlayHud) { return; }

  // Center crosshair
  let cx = screenW * 0.5;
  let cy = screenH * 0.5;
  Raylib.drawLine(cx - 8, cy, cx + 8, cy, "rgba(255,255,255,0.85)");
  Raylib.drawLine(cx, cy - 8, cx, cy + 8, "rgba(255,255,255,0.85)");

  // Compact top-right FPS/quad pill
  if (cfg.showStatsHud) {
    let badge = concat(to_string(stats.fps), concat(" FPS  |  ", concat(to_string(stats.drawnQuads), " quads")));
    Raylib.drawRectangleRounded(screenW - 210, 12, 198, 28, 0.25, "rgba(15, 23, 42, 0.72)");
    Raylib.drawText(badge, screenW - 196, 19, 13, "#e2e8f0");

    // Bottom-left tiny control key hint
    Raylib.drawRectangleRounded(12, screenH - 36, 360, 24, 0.2, "rgba(15, 23, 42, 0.62)");
    Raylib.drawText("WASD Move | Drag/Arrows Look | L/R Click Edit | Q/E Block | Tab Debug", 20, screenH - 30, 11, "#cbd5e1");
  }

  // Transient Save/Load feedback toast
  if (cfg.saveStatusTimer > 0.0 && cfg.saveStatus != "") {
    let toastW = Raylib.measureText(cfg.saveStatus, 13) + 28;
    let toastX = (screenW - toastW) * 0.5;
    Raylib.drawRectangleRounded(toastX, 16, toastW, 30, 0.25, "rgba(16, 185, 129, 0.85)");
    Raylib.drawText(cfg.saveStatus, toastX + 14, 24, 13, "#f8fafc");
  }

  // Targeted block readout near crosshair
  match (hitOpt) {
    Some(hit) => {
      let label = concat("Target: ", blockNameById(hit.blockId));
      Raylib.drawText(label, cx + 14, cy + 12, 12, "#fef08a");
    }
    None => ()
  }

  // Hotbar at bottom center
  let slotSize = 42;
  let gap = 6;
  let barW = HOTBAR_COUNT * slotSize + (HOTBAR_COUNT - 1) * gap + 16;
  let barX = (screenW - barW) * 0.5;
  let barY = screenH - 64;

  Raylib.drawRectangleRounded(barX, barY, barW, slotSize + 14, 0.18, "rgba(15, 23, 42, 0.80)");
  Raylib.drawRectangleRoundedLines(barX, barY, barW, slotSize + 14, 0.18, 1.5, "rgba(148, 163, 184, 0.35)");

  for (let mut i = 0; i < HOTBAR_COUNT; i = i + 1) {
    let sx = barX + 8 + i * (slotSize + gap);
    let sy = barY + 7;
    let bId = hotbarBlockId(i);
    let selected = i == cfg.selectedSlot;

    let bg = if (selected) "rgba(56, 189, 248, 0.32)" else "rgba(30, 41, 59, 0.72)";
    Raylib.drawRectangle(sx, sy, slotSize, slotSize, bg);
    Raylib.drawRectangle(sx + 8, sy + 8, slotSize - 16, slotSize - 16, blockSwatchHex(bId));

    let border = if (selected) "#fef08a" else "rgba(148, 163, 184, 0.35)";
    Raylib.drawRectangleLines(sx, sy, slotSize, slotSize, border);
  }

  let selName = blockNameById(hotbarBlockId(cfg.selectedSlot));
  let nameW = Raylib.measureText(selName, 13);
  Raylib.drawText(selName, (screenW - nameW) * 0.5, barY - 22, 13, "#f8fafc");
}
