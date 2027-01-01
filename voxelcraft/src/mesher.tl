/// Dirty-chunk voxel mesher with 6-neighbor hidden-face culling.
/// Emits exposed faces into flat parallel numeric arrays on each Chunk so
/// frame rendering avoids allocating per-face records.
import {
  BLOCK_AIR,
  BLOCK_WATER,
  FACE_POS_X,
  FACE_NEG_X,
  FACE_POS_Y,
  FACE_NEG_Y,
  FACE_POS_Z,
  FACE_NEG_Z,
  isBlockOpaqueId
} from "@/blocks";
import {
  World,
  Chunk,
  CHUNK_SIZE,
  CHUNK_HEIGHT,
  localIndex,
  getBlockId
} from "@/world";

/// Decide whether a face between block `selfId` and neighbor `neighborId` is visible.
function shouldEmitFace(selfId: number, neighborId: number): boolean {
  if (neighborId == BLOCK_AIR) { return true; }
  if (selfId == BLOCK_WATER) {
    return neighborId != BLOCK_WATER && !isBlockOpaqueId(neighborId);
  }
  return !isBlockOpaqueId(neighborId);
}

/// Rebuild the cached exposed-face arrays for a single chunk.
export function meshChunk(world: World, chunk: Chunk): void {
  let mut fX: number[] = [];
  let mut fY: number[] = [];
  let mut fZ: number[] = [];
  let mut fDir: number[] = [];
  let mut fBlock: number[] = [];

  let baseX = chunk.cx * CHUNK_SIZE;
  let baseZ = chunk.cz * CHUNK_SIZE;
  let mut checked = 0;

  for (let mut ly = 0; ly < CHUNK_HEIGHT; ly = ly + 1) {
    for (let mut lz = 0; lz < CHUNK_SIZE; lz = lz + 1) {
      for (let mut lx = 0; lx < CHUNK_SIZE; lx = lx + 1) {
        let id = chunk.blocks[localIndex(lx, ly, lz)];
        if (id == BLOCK_AIR) { continue; }

        let wx = baseX + lx;
        let wz = baseZ + lz;
        checked = checked + 6;

        // +X neighbor
        let nPx = if (lx + 1 < CHUNK_SIZE) chunk.blocks[localIndex(lx + 1, ly, lz)] else getBlockId(world, wx + 1, ly, wz);
        if (shouldEmitFace(id, nPx)) {
          fX.push(wx);
          fY.push(ly);
          fZ.push(wz);
          fDir.push(FACE_POS_X);
          fBlock.push(id);
        }

        // -X neighbor
        let nNx = if (lx - 1 >= 0) chunk.blocks[localIndex(lx - 1, ly, lz)] else getBlockId(world, wx - 1, ly, wz);
        if (shouldEmitFace(id, nNx)) {
          fX.push(wx);
          fY.push(ly);
          fZ.push(wz);
          fDir.push(FACE_NEG_X);
          fBlock.push(id);
        }

        // +Y neighbor
        let nPy = if (ly + 1 < CHUNK_HEIGHT) chunk.blocks[localIndex(lx, ly + 1, lz)] else BLOCK_AIR;
        if (shouldEmitFace(id, nPy)) {
          fX.push(wx);
          fY.push(ly);
          fZ.push(wz);
          fDir.push(FACE_POS_Y);
          fBlock.push(id);
        }

        // -Y neighbor (skip bottom world floor faces since camera stays above y=0)
        if (ly > 0) {
          let nNy = chunk.blocks[localIndex(lx, ly - 1, lz)];
          if (shouldEmitFace(id, nNy)) {
            fX.push(wx);
            fY.push(ly);
            fZ.push(wz);
            fDir.push(FACE_NEG_Y);
            fBlock.push(id);
          }
        }

        // +Z neighbor
        let nPz = if (lz + 1 < CHUNK_SIZE) chunk.blocks[localIndex(lx, ly, lz + 1)] else getBlockId(world, wx, ly, wz + 1);
        if (shouldEmitFace(id, nPz)) {
          fX.push(wx);
          fY.push(ly);
          fZ.push(wz);
          fDir.push(FACE_POS_Z);
          fBlock.push(id);
        }

        // -Z neighbor
        let nNz = if (lz - 1 >= 0) chunk.blocks[localIndex(lx, ly, lz - 1)] else getBlockId(world, wx, ly, wz - 1);
        if (shouldEmitFace(id, nNz)) {
          fX.push(wx);
          fY.push(ly);
          fZ.push(wz);
          fDir.push(FACE_NEG_Z);
          fBlock.push(id);
        }
      }
    }
  }

  chunk.fX = fX;
  chunk.fY = fY;
  chunk.fZ = fZ;
  chunk.fDir = fDir;
  chunk.fBlock = fBlock;
  chunk.faceCount = fX.length;
  chunk.totalExposedCheck = checked;
  chunk.dirty = false;
}

/// Remesh up to `maxChunks` dirty chunks. Returns how many chunks were rebuilt.
export function remeshDirtyChunks(world: World, maxChunks: number): number {
  let mut rebuilt = 0;
  for (let mut i = 0; i < world.chunks.length; i = i + 1) {
    if (rebuilt >= maxChunks) { break; }
    let ch = world.chunks[i];
    if (ch.dirty) {
      meshChunk(world, ch);
      rebuilt = rebuilt + 1;
    }
  }
  return rebuilt;
}

/// Count dirty chunks remaining in the world.
export function countDirtyChunks(world: World): number {
  let mut n = 0;
  for (let mut i = 0; i < world.chunks.length; i = i + 1) {
    let ch = world.chunks[i];
    if (ch.dirty) { n = n + 1; }
  }
  return n;
}
