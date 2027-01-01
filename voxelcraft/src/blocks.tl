/// Voxel block registry, face direction GADT, and exhaustive helpers.
/// Uses numeric IDs in hot loops (chunk storage & meshing) and GADTs for
/// safe, exhaustive domain logic.

export type BlockKind =
  | Air
  | Grass
  | Dirt
  | Stone
  | Sand
  | Water
  | Wood
  | Leaves
  | Glass
  | Cobble
  | Brick
  | Snow;

export type FaceDir =
  | PosX
  | NegX
  | PosY
  | NegY
  | PosZ
  | NegZ;

// Canonical numeric IDs for compact flat chunk arrays
export let BLOCK_AIR = 0;
export let BLOCK_GRASS = 1;
export let BLOCK_DIRT = 2;
export let BLOCK_STONE = 3;
export let BLOCK_SAND = 4;
export let BLOCK_WATER = 5;
export let BLOCK_WOOD = 6;
export let BLOCK_LEAVES = 7;
export let BLOCK_GLASS = 8;
export let BLOCK_COBBLE = 9;
export let BLOCK_BRICK = 10;
export let BLOCK_SNOW = 11;

export let FACE_POS_X = 0;
export let FACE_NEG_X = 1;
export let FACE_POS_Y = 2;
export let FACE_NEG_Y = 3;
export let FACE_POS_Z = 4;
export let FACE_NEG_Z = 5;

export let HOTBAR_COUNT = 9;

export function blockFromId(id: number): BlockKind {
  return switch (id) {
    case 1: Grass
    case 2: Dirt
    case 3: Stone
    case 4: Sand
    case 5: Water
    case 6: Wood
    case 7: Leaves
    case 8: Glass
    case 9: Cobble
    case 10: Brick
    case 11: Snow
    default: Air
  };
}

export function blockToId(kind: BlockKind): number {
  return match (kind) {
    Air => BLOCK_AIR
    Grass => BLOCK_GRASS
    Dirt => BLOCK_DIRT
    Stone => BLOCK_STONE
    Sand => BLOCK_SAND
    Water => BLOCK_WATER
    Wood => BLOCK_WOOD
    Leaves => BLOCK_LEAVES
    Glass => BLOCK_GLASS
    Cobble => BLOCK_COBBLE
    Brick => BLOCK_BRICK
    Snow => BLOCK_SNOW
  };
}

export function faceFromId(id: number): FaceDir {
  return switch (id) {
    case 0: PosX
    case 1: NegX
    case 2: PosY
    case 3: NegY
    case 4: PosZ
    default: NegZ
  };
}

export function faceToId(dir: FaceDir): number {
  return match (dir) {
    PosX => FACE_POS_X
    NegX => FACE_NEG_X
    PosY => FACE_POS_Y
    NegY => FACE_NEG_Y
    PosZ => FACE_POS_Z
    NegZ => FACE_NEG_Z
  };
}

export function blockName(kind: BlockKind): string {
  return match (kind) {
    Air => "Air"
    Grass => "Grass"
    Dirt => "Dirt"
    Stone => "Stone"
    Sand => "Sand"
    Water => "Water"
    Wood => "Oak Log"
    Leaves => "Leaves"
    Glass => "Glass"
    Cobble => "Cobblestone"
    Brick => "Brick"
    Snow => "Snow"
  };
}

export function blockNameById(id: number): string {
  return blockName(blockFromId(id));
}

export function isBlockSolidId(id: number): boolean {
  return id != BLOCK_AIR && id != BLOCK_WATER;
}

export function isBlockOpaqueId(id: number): boolean {
  return id != BLOCK_AIR && id != BLOCK_WATER && id != BLOCK_GLASS && id != BLOCK_LEAVES;
}

export function isBlockTransparentId(id: number): boolean {
  return id == BLOCK_AIR || id == BLOCK_WATER || id == BLOCK_GLASS || id == BLOCK_LEAVES;
}

export function hotbarBlockId(slot: number): number {
  return switch (slot) {
    case 0: BLOCK_GRASS
    case 1: BLOCK_DIRT
    case 2: BLOCK_STONE
    case 3: BLOCK_COBBLE
    case 4: BLOCK_WOOD
    case 5: BLOCK_LEAVES
    case 6: BLOCK_SAND
    case 7: BLOCK_BRICK
    case 8: BLOCK_GLASS
    default: BLOCK_GRASS
  };
}

/// Base RGB channels (0..255) for a block face without lighting or fog.
export function blockColorR(id: number, faceId: number): number {
  return switch (id) {
    case 1: if (faceId == FACE_POS_Y) 98 else if (faceId == FACE_NEG_Y) 118 else 128
    case 2: 134
    case 3: 136
    case 4: 222
    case 5: 48
    case 6: if (faceId == FACE_POS_Y || faceId == FACE_NEG_Y) 158 else 112
    case 7: 64
    case 8: 170
    case 9: 118
    case 10: 178
    case 11: 236
    default: 255
  };
}

export function blockColorG(id: number, faceId: number): number {
  return switch (id) {
    case 1: if (faceId == FACE_POS_Y) 186 else if (faceId == FACE_NEG_Y) 88 else 112
    case 2: 96
    case 3: 142
    case 4: 204
    case 5: 126
    case 6: if (faceId == FACE_POS_Y || faceId == FACE_NEG_Y) 120 else 78
    case 7: 148
    case 8: 226
    case 9: 122
    case 10: 84
    case 11: 244
    default: 255
  };
}

export function blockColorB(id: number, faceId: number): number {
  return switch (id) {
    case 1: if (faceId == FACE_POS_Y) 76 else if (faceId == FACE_NEG_Y) 56 else 64
    case 2: 62
    case 3: 152
    case 4: 142
    case 5: 214
    case 6: if (faceId == FACE_POS_Y || faceId == FACE_NEG_Y) 74 else 48
    case 7: 66
    case 8: 248
    case 9: 130
    case 10: 70
    case 11: 252
    default: 255
  };
}

/// UI swatch hex string for hotbar icons.
export function blockSwatchHex(id: number): string {
  return switch (id) {
    case 1: "#62ba4c"
    case 2: "#86603e"
    case 3: "#888e98"
    case 4: "#decc8e"
    case 5: "#307ed6"
    case 6: "#704e30"
    case 7: "#409442"
    case 8: "#aae2f8"
    case 9: "#767a82"
    case 10: "#b25446"
    case 11: "#ecf4fc"
    default: "#ffffff"
  };
}
