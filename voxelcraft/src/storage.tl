/// World persistence via FS + JSON stdlib modules (Milestone 3).
/// Stores world config, player pose, and a compact deduplicated delta list
/// of player block edits so save files stay tiny, fast, and human-readable.
import FS;
import JSON;
import Math;
import { WorldConfig, CameraState } from "@/types";
import { World, setBlockId } from "@/world";

export let SAVE_PATH = "voxelcraft_save.json";

export type EditLog = {
  mut eX: number[],
  mut eY: number[],
  mut eZ: number[],
  mut eBlock: number[]
};

export type SavePayload = {
  version: number,
  seed: number,
  presetIdx: number,
  chunkRadius: number,
  camX: number,
  camY: number,
  camZ: number,
  camYaw: number,
  camPitch: number,
  edits: number[]
};

export function createEditLog(): EditLog {
  return {
    eX: [],
    eY: [],
    eZ: [],
    eBlock: []
  };
}

export function clearEditLog(log: EditLog): void {
  log.eX = [];
  log.eY = [];
  log.eZ = [];
  log.eBlock = [];
}

/// Record a block edit (deduplicating repeated edits at the same coordinate).
export function recordBlockEdit(log: EditLog, wx: number, wy: number, wz: number, blockId: number): void {
  let ix = Math.floor(wx);
  let iy = Math.floor(wy);
  let iz = Math.floor(wz);
  for (let mut i = 0; i < log.eX.length; i = i + 1) {
    if (log.eX[i] == ix && log.eY[i] == iy && log.eZ[i] == iz) {
      log.eBlock[i] = blockId;
      return;
    }
  }
  log.eX.push(ix);
  log.eY.push(iy);
  log.eZ.push(iz);
  log.eBlock.push(blockId);
}

/// Check if a saved world file exists on disk.
export function hasSavedWorld(path: string): boolean {
  return FS.exists(path);
}

/// Serialize and write world config, player pose, and block edits cleanly.
export function saveWorldToDisk(path: string, wCfg: WorldConfig, cam: CameraState, log: EditLog): boolean {
  let mut flatEdits: number[] = [];
  for (let mut i = 0; i < log.eX.length; i = i + 1) {
    flatEdits.push(log.eX[i]);
    flatEdits.push(log.eY[i]);
    flatEdits.push(log.eZ[i]);
    flatEdits.push(log.eBlock[i]);
  }

  let payload: SavePayload = {
    version: 1,
    seed: wCfg.seed,
    presetIdx: wCfg.presetIdx,
    chunkRadius: wCfg.chunkRadius,
    camX: Math.round(cam.x * 100.0) / 100.0,
    camY: Math.round(cam.y * 100.0) / 100.0,
    camZ: Math.round(cam.z * 100.0) / 100.0,
    camYaw: Math.round(cam.yaw * 1000.0) / 1000.0,
    camPitch: Math.round(cam.pitch * 1000.0) / 1000.0,
    edits: flatEdits
  };

  let serialized = JSON.stringify(payload);
  // Write a backup temp copy first, then commit to the primary save path.
  let tmpPath = concat(path, ".tmp");
  FS.writeFile(tmpPath, serialized);
  FS.writeFile(path, serialized);
  return FS.exists(path);
}

/// Load a previously saved world payload if present and valid.
export function loadWorldFromDisk(path: string): Option<SavePayload> {
  if (!FS.exists(path)) {
    return None;
  }
  let raw = FS.readFile(path);
  if (raw == "") {
    return None;
  }
  let parsed: SavePayload = JSON.parse(raw);
  return Some(parsed);
}

/// Apply saved edit deltas onto a freshly generated World and repopulate EditLog.
export function applySavedEdits(world: World, payload: SavePayload, log: EditLog): void {
  clearEditLog(log);
  let edits = payload.edits;
  let mut i = 0;
  while (i + 3 < edits.length) {
    let bx = edits[i];
    let by = edits[i + 1];
    let bz = edits[i + 2];
    let bId = edits[i + 3];
    setBlockId(world, bx, by, bz, bId);
    log.eX.push(bx);
    log.eY.push(by);
    log.eZ.push(bz);
    log.eBlock.push(bId);
    i = i + 4;
  }
}
