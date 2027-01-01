/// Flat 1D chunk storage, safe voxel lookup/mutation, neighbor dirty
/// invalidation, and procedural terrain generation for VoxelCraft.
import Math;
import { floorNum, maxNum, minNum } from "@/vec";
import {
  BLOCK_AIR,
  BLOCK_GRASS,
  BLOCK_DIRT,
  BLOCK_STONE,
  BLOCK_SAND,
  BLOCK_WATER,
  BLOCK_WOOD,
  BLOCK_LEAVES,
  BLOCK_GLASS,
  BLOCK_COBBLE,
  BLOCK_BRICK,
  BLOCK_SNOW
} from "@/blocks";
import { fbm2D, hash2i } from "@/noise";
import { WorldConfig, presetFromIdx, RollingHills, Island, Flat } from "@/types";

export let CHUNK_SIZE = 16;
export let CHUNK_HEIGHT = 20;
export let CHUNK_VOLUME = 5120; // 16 * 20 * 16

/// A single 16x20x16 chunk holding flat 1D block IDs and cached visible faces.
/// Parallel arrays avoid per-face record allocation in native C11 hot loops.
export type Chunk = {
  cx: number,
  cz: number,
  blocks: number[],
  mut dirty: boolean,
  mut faceCount: number,
  mut totalExposedCheck: number,
  mut fX: number[],
  mut fY: number[],
  mut fZ: number[],
  mut fDir: number[],
  mut fBlock: number[]
};

export type World = {
  cfg: WorldConfig,
  chunks: Chunk[],
  chunkSpan: number,
  chunkOffset: number
};

export function localIndex(lx: number, ly: number, lz: number): number {
  return (ly * CHUNK_SIZE + lz) * CHUNK_SIZE + lx;
}

export function chunkArrayIndex(world: World, cx: number, cz: number): number {
  let gx = cx + world.chunkOffset;
  let gz = cz + world.chunkOffset;
  if (gx < 0 || gz < 0 || gx >= world.chunkSpan || gz >= world.chunkSpan) {
    return -1;
  }
  return gz * world.chunkSpan + gx;
}

export function worldToChunkCoord(n: number): number {
  return floorNum(n / CHUNK_SIZE);
}

export function worldMinX(world: World): number {
  return -world.chunkOffset * CHUNK_SIZE;
}

export function worldMaxX(world: World): number {
  return (world.chunkSpan - world.chunkOffset) * CHUNK_SIZE - 1;
}

export function worldMinZ(world: World): number {
  return -world.chunkOffset * CHUNK_SIZE;
}

export function worldMaxZ(world: World): number {
  return (world.chunkSpan - world.chunkOffset) * CHUNK_SIZE - 1;
}

export function isInWorldBounds(world: World, wx: number, wy: number, wz: number): boolean {
  if (wy < 0 || wy >= CHUNK_HEIGHT) { return false; }
  let cx = worldToChunkCoord(wx);
  let cz = worldToChunkCoord(wz);
  return chunkArrayIndex(world, cx, cz) >= 0;
}

/// Safe Option-returning voxel query across chunk boundaries.
export function getBlockSafe(world: World, wx: number, wy: number, wz: number): Option<number> {
  if (wy < 0 || wy >= CHUNK_HEIGHT) {
    return None;
  }
  let ix = floorNum(wx);
  let iy = floorNum(wy);
  let iz = floorNum(wz);
  let cx = worldToChunkCoord(ix);
  let cz = worldToChunkCoord(iz);
  let ci = chunkArrayIndex(world, cx, cz);
  if (ci < 0) {
    return None;
  }
  let lx = ix - cx * CHUNK_SIZE;
  let lz = iz - cz * CHUNK_SIZE;
  let chunk = world.chunks[ci];
  return Some(chunk.blocks[localIndex(lx, iy, lz)]);
}

/// Fast numeric voxel lookup returning BLOCK_AIR outside world bounds.
export function getBlockId(world: World, wx: number, wy: number, wz: number): number {
  return match (getBlockSafe(world, wx, wy, wz)) {
    Some(id) => id
    None => BLOCK_AIR
  };
}

function markChunkDirty(world: World, cx: number, cz: number): void {
  let ci = chunkArrayIndex(world, cx, cz);
  if (ci >= 0) {
    let ch = world.chunks[ci];
    ch.dirty = true;
  }
}

/// Mutate a voxel in world coordinates and invalidate neighboring chunk meshes
/// when editing along chunk edges. Returns true if the voxel changed.
export function setBlockId(world: World, wx: number, wy: number, wz: number, blockId: number): boolean {
  let ix = floorNum(wx);
  let iy = floorNum(wy);
  let iz = floorNum(wz);
  if (iy < 0 || iy >= CHUNK_HEIGHT) { return false; }
  let cx = worldToChunkCoord(ix);
  let cz = worldToChunkCoord(iz);
  let ci = chunkArrayIndex(world, cx, cz);
  if (ci < 0) { return false; }
  let lx = ix - cx * CHUNK_SIZE;
  let lz = iz - cz * CHUNK_SIZE;
  let idx = localIndex(lx, iy, lz);
  let ch = world.chunks[ci];
  if (ch.blocks[idx] == blockId) { return false; }
  ch.blocks[idx] = blockId;
  ch.dirty = true;

  if (lx == 0) { markChunkDirty(world, cx - 1, cz); }
  if (lx == CHUNK_SIZE - 1) { markChunkDirty(world, cx + 1, cz); }
  if (lz == 0) { markChunkDirty(world, cx, cz - 1); }
  if (lz == CHUNK_SIZE - 1) { markChunkDirty(world, cx, cz + 1); }
  return true;
}

function makeEmptyChunk(cx: number, cz: number): Chunk {
  let mut blocks: number[] = [];
  for (let mut i = 0; i < CHUNK_VOLUME; i = i + 1) {
    blocks.push(BLOCK_AIR);
  }
  return {
    cx: cx,
    cz: cz,
    blocks: blocks,
    dirty: true,
    faceCount: 0,
    totalExposedCheck: 0,
    fX: [],
    fY: [],
    fZ: [],
    fDir: [],
    fBlock: [],
  };
}

/// Terrain height query driven exhaustively by TerrainPreset GADT.
export function computeTerrainHeight(wx: number, wz: number, cfg: WorldConfig): number {
  let preset = presetFromIdx(cfg.presetIdx);
  return match (preset) {
    Flat => 8
    Island => computeIslandHeight(wx, wz, cfg)
    RollingHills => computeHillsHeight(wx, wz, cfg)
  };
}

function computeHillsHeight(wx: number, wz: number, cfg: WorldConfig): number {
  let n = fbm2D(wx * 0.055, wz * 0.055, cfg.seed);
  let ridge = fbm2D(wx * 0.025 + 11.3, wz * 0.025 - 7.1, cfg.seed + 91);
  let h = 4.0 + n * 8.5 + ridge * 4.0;
  let clamped = maxNum(2, minNum(CHUNK_HEIGHT - 5, floorNum(h)));
  return clamped;
}

function computeIslandHeight(wx: number, wz: number, cfg: WorldConfig): number {
  let span = maxNum(12, (cfg.chunkRadius + 0.5) * CHUNK_SIZE);
  let dx = wx / span;
  let dz = wz / span;
  let dist = Math.sqrt(dx * dx + dz * dz);
  let falloff = maxNum(0.0, 1.0 - dist * 1.12);
  let n = fbm2D(wx * 0.068, wz * 0.068, cfg.seed + 37);
  let h = 2.0 + (falloff * falloff) * 11.5 + n * 5.0 * falloff;
  return maxNum(2, minNum(CHUNK_HEIGHT - 5, floorNum(h)));
}

function placeTree(world: World, tx: number, baseY: number, tz: number, trunkH: number): void {
  // Trunk
  for (let mut y = 0; y < trunkH; y = y + 1) {
    setBlockId(world, tx, baseY + y, tz, BLOCK_WOOD);
  }
  // Layered leafy canopy
  let topY = baseY + trunkH - 1;
  for (let mut dy = -1; dy <= 2; dy = dy + 1) {
    let rad = if (dy >= 2) 1 else 2;
    for (let mut dz = -rad; dz <= rad; dz = dz + 1) {
      for (let mut dx = -rad; dx <= rad; dx = dx + 1) {
        if (dy == 2 && (dx == -2 || dx == 2)) { continue; }
        let distSum = (if (dx < 0) -dx else dx) + (if (dz < 0) -dz else dz);
        if (dy <= 0 && dx == 0 && dz == 0) { continue; }
        if (rad == 2 && distSum >= 4 && dy == 1) { continue; }
        let wy = topY + dy;
        if (getBlockId(world, tx + dx, wy, tz + dz) == BLOCK_AIR) {
          setBlockId(world, tx + dx, wy, tz + dz, BLOCK_LEAVES);
        }
      }
    }
  }
}

/// Build a charming starter voxel cottage so the world immediately feels alive.
function placeStarterCottage(world: World, ox: number, baseY: number, oz: number): void {
  // Flatten a clean cobble pad under the cottage
  for (let mut z = oz - 1; z <= oz + 5; z = z + 1) {
    for (let mut x = ox - 1; x <= ox + 5; x = x + 1) {
      setBlockId(world, x, baseY - 1, z, BLOCK_COBBLE);
      for (let mut y = baseY; y <= baseY + 6; y = y + 1) {
        setBlockId(world, x, y, z, BLOCK_AIR);
      }
    }
  }

  // Walls (5x5 footprint, brick with wood corner posts & glass windows)
  for (let mut y = 0; y <= 2; y = y + 1) {
    for (let mut z = 0; z <= 4; z = z + 1) {
      for (let mut x = 0; x <= 4; x = x + 1) {
        let onEdge = x == 0 || x == 4 || z == 0 || z == 4;
        if (!onEdge) { continue; }
        let isCorner = (x == 0 || x == 4) && (z == 0 || z == 4);
        let isDoor = x == 2 && z == 0 && y <= 1;
        let isWin = y == 1 && ((z == 2 && (x == 0 || x == 4)) || (x == 2 && z == 4));
        if (isDoor) {
          setBlockId(world, ox + x, baseY + y, oz + z, BLOCK_AIR);
        } else if (isWin) {
          setBlockId(world, ox + x, baseY + y, oz + z, BLOCK_GLASS);
        } else if (isCorner) {
          setBlockId(world, ox + x, baseY + y, oz + z, BLOCK_WOOD);
        } else {
          setBlockId(world, ox + x, baseY + y, oz + z, BLOCK_BRICK);
        }
      }
    }
  }

  // Stepped wood roof
  for (let mut z = -1; z <= 5; z = z + 1) {
    for (let mut x = -1; x <= 5; x = x + 1) {
      setBlockId(world, ox + x, baseY + 3, oz + z, BLOCK_WOOD);
    }
  }
  for (let mut z = 0; z <= 4; z = z + 1) {
    for (let mut x = 0; x <= 4; x = x + 1) {
      setBlockId(world, ox + x, baseY + 4, oz + z, BLOCK_WOOD);
    }
  }
  for (let mut z = 1; z <= 3; z = z + 1) {
    for (let mut x = 1; x <= 3; x = x + 1) {
      setBlockId(world, ox + x, baseY + 5, oz + z, BLOCK_BRICK);
    }
  }
}

/// Generate a fresh procedural voxel world using WorldConfig.
export function generateWorld(cfg: WorldConfig): World {
  let rad = maxNum(0, minNum(2, floorNum(cfg.chunkRadius)));
  let span = rad * 2 + 1;
  let mut chunks: Chunk[] = [];

  for (let mut cz = -rad; cz <= rad; cz = cz + 1) {
    for (let mut cx = -rad; cx <= rad; cx = cx + 1) {
      chunks.push(makeEmptyChunk(cx, cz));
    }
  }

  let world: World = {
    cfg: {
      seed: cfg.seed,
      presetIdx: cfg.presetIdx,
      chunkRadius: rad,
      waterLevel: cfg.waterLevel,
    },
    chunks: chunks,
    chunkSpan: span,
    chunkOffset: rad,
  };

  // Pass 1: Terrain strata & water
  for (let mut ci = 0; ci < world.chunks.length; ci = ci + 1) {
    let ch = world.chunks[ci];
    let baseX = ch.cx * CHUNK_SIZE;
    let baseZ = ch.cz * CHUNK_SIZE;

    for (let mut lz = 0; lz < CHUNK_SIZE; lz = lz + 1) {
      for (let mut lx = 0; lx < CHUNK_SIZE; lx = lx + 1) {
        let wx = baseX + lx;
        let wz = baseZ + lz;
        let h = computeTerrainHeight(wx, wz, world.cfg);

        for (let mut y = 0; y < CHUNK_HEIGHT; y = y + 1) {
          let mut b = BLOCK_AIR;
          if (y == 0) {
            b = BLOCK_COBBLE;
          } else if (y < h - 2) {
            b = BLOCK_STONE;
          } else if (y < h) {
            b = if (h <= world.cfg.waterLevel + 1) BLOCK_SAND else BLOCK_DIRT;
          } else if (y == h) {
            if (h <= world.cfg.waterLevel + 1 && cfg.presetIdx != 2) {
              b = BLOCK_SAND;
            } else if (h >= 13) {
              b = BLOCK_SNOW;
            } else {
              b = BLOCK_GRASS;
            }
          } else if (y <= world.cfg.waterLevel && cfg.presetIdx != 2) {
            b = BLOCK_WATER;
          }
          if (b != BLOCK_AIR) {
            ch.blocks[localIndex(lx, y, lz)] = b;
          }
        }
      }
    }
    ch.dirty = true;
  }

  // Pass 2: Starter cottage near origin
  let cotX = 3;
  let cotZ = 3;
  let cotY = computeTerrainHeight(cotX + 2, cotZ + 2, world.cfg) + 1;
  let safeCotY = maxNum(world.cfg.waterLevel + 2, minNum(CHUNK_HEIGHT - 8, cotY));
  placeStarterCottage(world, cotX, safeCotY, cotZ);

  // Pass 3: Procedural voxel trees (spaced cleanly away from cottage & water)
  let minX = worldMinX(world) + 2;
  let maxX = worldMaxX(world) - 2;
  let minZ = worldMinZ(world) + 2;
  let maxZ = worldMaxZ(world) - 2;
  for (let mut wz = minZ; wz <= maxZ; wz = wz + 3) {
    for (let mut wx = minX; wx <= maxX; wx = wx + 3) {
      if (wx >= cotX - 3 && wx <= cotX + 7 && wz >= cotZ - 3 && wz <= cotZ + 7) {
        continue;
      }
      let r = hash2i(wx, wz, cfg.seed + 211);
      let threshold = if (cfg.presetIdx == 2) 0.89 else 0.80;
      if (r > threshold) {
        let th = computeTerrainHeight(wx, wz, world.cfg);
        if (th > world.cfg.waterLevel + 1 && th < 12) {
          let trunkH = if (r > 0.92) 5 else 4;
          placeTree(world, wx, th + 1, wz, trunkH);
        }
      }
    }
  }

  // Ensure every chunk is marked dirty for initial meshing pass
  for (let mut ci = 0; ci < world.chunks.length; ci = ci + 1) {
    let ch = world.chunks[ci];
    ch.dirty = true;
  }

  return world;
}

/// Find the highest solid ground Y at (wx, wz) for safe camera spawn.
export function findSurfaceY(world: World, wx: number, wz: number): number {
  for (let mut y = CHUNK_HEIGHT - 1; y >= 1; y = y - 1) {
    let id = getBlockId(world, wx, y, wz);
    if (id != BLOCK_AIR && id != BLOCK_WATER) {
      return y;
    }
  }
  return world.cfg.waterLevel + 2;
}
