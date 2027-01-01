/// Procedural sound effects for VoxelCraft using Raylib.playSound.
/// Every cue respects the user's mute toggle and runs cleanly headless.
import Raylib;
import {
  BLOCK_GRASS,
  BLOCK_DIRT,
  BLOCK_STONE,
  BLOCK_SAND,
  BLOCK_WOOD,
  BLOCK_LEAVES,
  BLOCK_GLASS,
  BLOCK_COBBLE,
  BLOCK_BRICK
} from "@/blocks";

function breakPitchForBlock(blockId: number): number {
  return switch (blockId) {
    case 3: 118.0   // Stone
    case 9: 112.0   // Cobble
    case 10: 132.0  // Brick
    case 6: 165.0   // Wood
    case 2: 148.0   // Dirt
    case 1: 175.0   // Grass
    case 4: 245.0   // Sand
    case 7: 280.0   // Leaves
    case 8: 520.0   // Glass
    default: 190.0
  };
}

function placePitchForBlock(blockId: number): number {
  if (blockId == BLOCK_STONE || blockId == BLOCK_COBBLE || blockId == BLOCK_BRICK) {
    return 185.0;
  }
  if (blockId == BLOCK_GLASS) {
    return 620.0;
  }
  if (blockId == BLOCK_WOOD) {
    return 240.0;
  }
  if (blockId == BLOCK_LEAVES || blockId == BLOCK_SAND) {
    return 320.0;
  }
  if (blockId == BLOCK_GRASS || blockId == BLOCK_DIRT) {
    return 225.0;
  }
  return 260.0;
}

export function playBreakSound(enabled: boolean, blockId: number): void {
  if (!enabled) { return; }
  let wave = if (blockId == BLOCK_GLASS) "sine" else "square";
  Raylib.playSound(breakPitchForBlock(blockId), 0.075, wave, 0.09);
}

export function playPlaceSound(enabled: boolean, blockId: number): void {
  if (!enabled) { return; }
  Raylib.playSound(placePitchForBlock(blockId), 0.055, "triangle", 0.08);
}

export function playJumpSound(enabled: boolean): void {
  if (!enabled) { return; }
  Raylib.playSound(240.0, 0.06, "sine", 0.06);
}

export function playStepSound(enabled: boolean): void {
  if (!enabled) { return; }
  Raylib.playSound(126.0, 0.032, "triangle", 0.045);
}

export function playSaveSound(enabled: boolean): void {
  if (!enabled) { return; }
  Raylib.playSound(523.25, 0.07, "sine", 0.08);
}
