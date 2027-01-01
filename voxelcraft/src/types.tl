/// Shared domain types, GADTs, and configuration defaults for VoxelCraft.

export type AppMode =
  | Title
  | Playing
  | Paused;

export type DebugTab =
  | Perf
  | WorldTab
  | CameraTab;

export type TerrainPreset =
  | RollingHills
  | Island
  | Flat;

export type CameraState = {
  mut x: number,
  mut y: number,
  mut z: number,
  mut yaw: number,
  mut pitch: number,
  mut fov: number,
  mut moveSpeed: number,
  mut sensitivity: number,
  mut flyMode: boolean,
  mut vy: number,
  mut onGround: boolean,
  mut stepTimer: number
};

export type RayHit = {
  hitX: number,
  hitY: number,
  hitZ: number,
  placeX: number,
  placeY: number,
  placeZ: number,
  faceId: number,
  blockId: number,
  dist: number
};

export type WorldConfig = {
  mut seed: number,
  mut presetIdx: number,
  mut chunkRadius: number,
  waterLevel: number
};

export type DebugSettings = {
  mut showOverlay: boolean,
  mut activeTab: number,
  mut sunElevation: number,
  mut fogDistance: number,
  mut renderDistance: number,
  mut wireframe: boolean,
  mut showAxes: boolean,
  mut showStatsHud: boolean,
  mut soundEnabled: boolean,
  mut saveStatus: string,
  mut saveStatusTimer: number,
  mut selectedSlot: number
};

export type FrameStats = {
  mut fps: number,
  mut frameMs: number,
  mut totalFaces: number,
  mut visibleFaces: number,
  mut culledFaces: number,
  mut drawnQuads: number,
  mut dirtyChunks: number,
  mut totalChunks: number
};

export function presetFromIdx(idx: number): TerrainPreset {
  return switch (idx) {
    case 1: Island
    case 2: Flat
    default: RollingHills
  };
}

export function presetName(preset: TerrainPreset): string {
  return match (preset) {
    RollingHills => "Rolling Hills"
    Island => "Island"
    Flat => "Flat"
  };
}

export function modeName(mode: AppMode): string {
  return match (mode) {
    Title => "Title"
    Playing => "Playing"
    Paused => "Paused"
  };
}

export function tabFromIdx(idx: number): DebugTab {
  return switch (idx) {
    case 1: WorldTab
    case 2: CameraTab
    default: Perf
  };
}

export function defaultWorldConfig(): WorldConfig {
  return {
    seed: 1337,
    presetIdx: 0,
    chunkRadius: 1,
    waterLevel: 6
  };
}

export function defaultDebugSettings(): DebugSettings {
  return {
    showOverlay: false,
    activeTab: 0,
    sunElevation: 0.88,
    fogDistance: 44.0,
    renderDistance: 36.0,
    wireframe: false,
    showAxes: true,
    showStatsHud: true,
    soundEnabled: true,
    saveStatus: "",
    saveStatusTimer: 0.0,
    selectedSlot: 0
  };
}

export function defaultFrameStats(): FrameStats {
  return {
    fps: 60,
    frameMs: 16.6,
    totalFaces: 0,
    visibleFaces: 0,
    culledFaces: 0,
    drawnQuads: 0,
    dirtyChunks: 0,
    totalChunks: 0
  };
}

export function defaultCamera(): CameraState {
  return {
    x: -10.5,
    y: 16.5,
    z: -10.5,
    yaw: 0.78,
    pitch: -0.34,
    fov: 68.0,
    moveSpeed: 9.5,
    sensitivity: 0.0055,
    flyMode: true,
    vy: 0.0,
    onGround: false,
    stepTimer: 0.0
  };
}
