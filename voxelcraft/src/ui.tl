/// ImGui menus (Title, Pause) and tabbed live Debug/Inspector overlay.
/// Communicates requested state transitions via UIActions record so game
/// loop ownership stays cleanly in main.tl.
import ImGui;
import Math;
import {
  AppMode,
  CameraState,
  DebugSettings,
  FrameStats,
  WorldConfig,
  presetFromIdx,
  presetName,
  Title,
  Playing,
  Paused
} from "@/types";
import { blockNameById, hotbarBlockId } from "@/blocks";

export type UIActions = {
  mut startPlay: boolean,
  mut resumePlay: boolean,
  mut goTitle: boolean,
  mut regenerateWorld: boolean,
  mut resetCamera: boolean,
  mut saveWorld: boolean,
  mut loadWorld: boolean
};

export function emptyUIActions(): UIActions {
  return {
    startPlay: false,
    resumePlay: false,
    goTitle: false,
    regenerateWorld: false,
    resetCamera: false,
    saveWorld: false,
    loadWorld: false
  };
}

/// Draw ImGui overlays for the active AppMode.
export function renderImGuiOverlays(
  mode: AppMode,
  wCfg: WorldConfig,
  dbg: DebugSettings,
  cam: CameraState,
  stats: FrameStats,
  fpsHistory: number[],
  editCount: number,
  saveExists: boolean,
  screenW: number,
  screenH: number
): UIActions {
  let mut actions = emptyUIActions();
  let presets = ["Rolling Hills", "Island", "Flat"];
  let tabs = ["Perf", "World", "Camera"];

  ImGui.newFrame();

  match (mode) {
    Title => {
      let winW = 332;
      let winH = 252;
      let winX = 24;
      let winY = (screenH - winH) * 0.5;
      if (ImGui.begin("VOXELCRAFT", winX, winY, winW, winH)) {
        ImGui.textColored("Pure TypeLang Voxel Engine", "#38bdf8");
        ImGui.textDisabled("Software 3D Raylib + ImGui");
        ImGui.separator();
        wCfg.presetIdx = ImGui.combo("Terrain", wCfg.presetIdx, presets);
        wCfg.seed = ImGui.sliderInt("Seed", wCfg.seed, 1, 9999);
        wCfg.chunkRadius = ImGui.sliderInt("Chunks", wCfg.chunkRadius, 0, 2);
        ImGui.spacing(6);
        if (ImGui.coloredButton("Play World", "#0ea5e9")) {
          actions.startPlay = true;
        }
        ImGui.sameLine(8);
        if (ImGui.smallButton("New Seed")) {
          wCfg.seed = ((wCfg.seed * 17 + 131) % 9990) + 1;
          actions.regenerateWorld = true;
        }
        if (saveExists) {
          ImGui.sameLine(8);
          if (ImGui.smallButton("Load Save")) {
            actions.loadWorld = true;
          }
        }
        ImGui.separator();
        ImGui.textDisabled("WASD Move | Space/Shift Fly/Jump");
        ImGui.textDisabled("Drag/Arrows Look | Click Edit");
        ImGui.textDisabled("Q/E Block | Tab Inspector");
      }
      ImGui.end();
    }
    Paused => {
      let winW = 286;
      let winH = 270;
      let winX = (screenW - winW) * 0.5;
      let winY = (screenH - winH) * 0.5;
      if (ImGui.begin("Paused", winX, winY, winW, winH)) {
        ImGui.textColored(concat("Preset: ", presetName(presetFromIdx(wCfg.presetIdx))), "#94a3b8");
        ImGui.textDisabled(concat("Edits recorded: ", to_string(editCount)));
        ImGui.separator();
        if (ImGui.coloredButton("Resume Game", "#10b981")) {
          actions.resumePlay = true;
        }
        ImGui.spacing(4);
        if (ImGui.button("Save World")) {
          actions.saveWorld = true;
        }
        ImGui.sameLine(8);
        if (ImGui.button("Load World")) {
          actions.loadWorld = true;
        }
        ImGui.spacing(4);
        if (ImGui.button("Regenerate World")) {
          actions.regenerateWorld = true;
          actions.resumePlay = true;
        }
        ImGui.spacing(4);
        if (ImGui.smallButton("Reset Camera")) {
          actions.resetCamera = true;
        }
        ImGui.sameLine(8);
        if (ImGui.smallButton("Title Screen")) {
          actions.goTitle = true;
        }
      }
      ImGui.end();
    }
    Playing => {
      if (dbg.showOverlay) {
        if (ImGui.begin("VoxelCraft Inspector", 14, 14, 286, 404)) {
          dbg.activeTab = ImGui.tabBar("dbg_tabs", tabs, dbg.activeTab);
          ImGui.separator();

          if (dbg.activeTab == 0) {
            ImGui.labelText("FPS", to_string(stats.fps));
            ImGui.labelText("Frame ms", to_string(Math.floor(stats.frameMs * 10) / 10));
            ImGui.plotLines("FPS History", fpsHistory, 0, 75, 46);
            ImGui.separator();
            ImGui.labelText("Drawn Quads", to_string(stats.drawnQuads));
            ImGui.labelText("Visible Faces", to_string(stats.visibleFaces));
            ImGui.labelText("Culled Faces", to_string(stats.culledFaces));
            ImGui.labelText("Block Edits", to_string(editCount));
            ImGui.labelText("Chunks", concat(to_string(stats.totalChunks), concat(" (", concat(to_string(stats.dirtyChunks), " dirty)"))));
            let px = Math.floor(cam.x * 10) / 10;
            let py = Math.floor(cam.y * 10) / 10;
            let pz = Math.floor(cam.z * 10) / 10;
            ImGui.separator();
            ImGui.textDisabled(concat("Pos: ", concat(to_string(px), concat(", ", concat(to_string(py), concat(", ", to_string(pz)))))));
            ImGui.textDisabled(concat("Holding: ", blockNameById(hotbarBlockId(dbg.selectedSlot))));
          } else if (dbg.activeTab == 1) {
            wCfg.presetIdx = ImGui.combo("Preset", wCfg.presetIdx, presets);
            wCfg.seed = ImGui.sliderInt("Seed", wCfg.seed, 1, 9999);
            wCfg.chunkRadius = ImGui.sliderInt("Chunk Rad", wCfg.chunkRadius, 0, 2);
            dbg.sunElevation = ImGui.sliderFloat("Sun Elev", dbg.sunElevation, 0.15, 1.0);
            dbg.fogDistance = ImGui.sliderFloat("Fog Dist", dbg.fogDistance, 14.0, 56.0);
            dbg.renderDistance = ImGui.sliderFloat("Render Dist", dbg.renderDistance, 14.0, 48.0);
            dbg.wireframe = ImGui.checkbox("Wireframe", dbg.wireframe);
            dbg.showStatsHud = ImGui.checkbox("Stats HUD", dbg.showStatsHud);
            dbg.soundEnabled = ImGui.checkbox("Sound FX", dbg.soundEnabled);
            ImGui.spacing(4);
            if (ImGui.coloredButton("Save", "#10b981")) {
              actions.saveWorld = true;
            }
            ImGui.sameLine(8);
            if (ImGui.button("Load")) {
              actions.loadWorld = true;
            }
            ImGui.sameLine(8);
            if (ImGui.smallButton("Regen")) {
              actions.regenerateWorld = true;
            }
          } else {
            cam.fov = ImGui.sliderFloat("FOV", cam.fov, 45.0, 95.0);
            cam.moveSpeed = ImGui.sliderFloat("Move Speed", cam.moveSpeed, 3.0, 22.0);
            cam.sensitivity = ImGui.sliderFloat("Look Sens", cam.sensitivity, 0.002, 0.014);
            cam.flyMode = ImGui.checkbox("Free Fly (off = Gravity)", cam.flyMode);
            dbg.soundEnabled = ImGui.checkbox("Sound FX", dbg.soundEnabled);
            ImGui.labelText("Mode", if (cam.flyMode) "Creative Fly" else if (cam.onGround) "Walk (Ground)" else "Walk (Air)");
            ImGui.spacing(6);
            if (ImGui.button("Reset Spawn")) {
              actions.resetCamera = true;
            }
            ImGui.sameLine(8);
            if (ImGui.smallButton("Title")) {
              actions.goTitle = true;
            }
          }
        }
        ImGui.end();
      }
    }
  }

  ImGui.render();
  return actions;
}
