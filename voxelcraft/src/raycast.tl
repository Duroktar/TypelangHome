/// Exact 3D DDA voxel raycaster returning Option<RayHit> for precise
/// block targeting, breaking, and adjacent face placement.
import { absNum, floorNum } from "@/vec";
import {
  BLOCK_AIR,
  BLOCK_WATER,
  FACE_POS_X,
  FACE_NEG_X,
  FACE_POS_Y,
  FACE_NEG_Y,
  FACE_POS_Z,
  FACE_NEG_Z
} from "@/blocks";
import { World, getBlockId } from "@/world";
import { RayHit } from "@/types";

/// Cast a ray from (ox, oy, oz) along unit direction (dx, dy, dz) up to `maxDist`.
export function raycastVoxel(
  world: World,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number
): Option<RayHit> {
  let mut x = floorNum(ox);
  let mut y = floorNum(oy);
  let mut z = floorNum(oz);

  let stepX = if (dx >= 0) 1 else -1;
  let stepY = if (dy >= 0) 1 else -1;
  let stepZ = if (dz >= 0) 1 else -1;

  let invDx = if (absNum(dx) < 0.000001) 1000000.0 else absNum(1.0 / dx);
  let invDy = if (absNum(dy) < 0.000001) 1000000.0 else absNum(1.0 / dy);
  let invDz = if (absNum(dz) < 0.000001) 1000000.0 else absNum(1.0 / dz);

  let mut tMaxX = if (dx >= 0) (x + 1.0 - ox) * invDx else (ox - x) * invDx;
  let mut tMaxY = if (dy >= 0) (y + 1.0 - oy) * invDy else (oy - y) * invDy;
  let mut tMaxZ = if (dz >= 0) (z + 1.0 - oz) * invDz else (oz - z) * invDz;

  let mut lastX = x;
  let mut lastY = y;
  let mut lastZ = z;
  let mut lastFace = FACE_POS_Y;
  let mut dist = 0.0;

  let maxSteps = 96;
  for (let mut i = 0; i < maxSteps; i = i + 1) {
    if (dist > maxDist) { return None; }

    let id = getBlockId(world, x, y, z);
    if (id != BLOCK_AIR && id != BLOCK_WATER && i > 0) {
      let hit: RayHit = {
        hitX: x,
        hitY: y,
        hitZ: z,
        placeX: lastX,
        placeY: lastY,
        placeZ: lastZ,
        faceId: lastFace,
        blockId: id,
        dist: dist,
      };
      return Some(hit);
    }

    lastX = x;
    lastY = y;
    lastZ = z;

    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        dist = tMaxX;
        tMaxX = tMaxX + invDx;
        x = x + stepX;
        lastFace = if (stepX > 0) FACE_NEG_X else FACE_POS_X;
      } else {
        dist = tMaxZ;
        tMaxZ = tMaxZ + invDz;
        z = z + stepZ;
        lastFace = if (stepZ > 0) FACE_NEG_Z else FACE_POS_Z;
      }
    } else {
      if (tMaxY < tMaxZ) {
        dist = tMaxY;
        tMaxY = tMaxY + invDy;
        y = y + stepY;
        lastFace = if (stepY > 0) FACE_NEG_Y else FACE_POS_Y;
      } else {
        dist = tMaxZ;
        tMaxZ = tMaxZ + invDz;
        z = z + stepZ;
        lastFace = if (stepZ > 0) FACE_NEG_Z else FACE_POS_Z;
      }
    }
  }

  return None;
}
