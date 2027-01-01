/// VoxelCraft — Pure TypeLang 3D Software Voxel Engine
/// Combines Raylib 2D primitive rasterization with ImGui menus, live inspector,
/// AABB walk/gravity physics, procedural audio cues, and FS+JSON world save/load.
import Raylib;
import ImGui;
import Math;
import { BLOCK_AIR, HOTBAR_COUNT, hotbarBlockId } from "@/blocks";
import {
  AppMode,
  Title,
  Playing,
  Paused,
  CameraState,
  defaultCamera,
  defaultDebugSettings,
  defaultFrameStats,
  defaultWorldConfig
} from "@/types";
import {
  World,
  findSurfaceY,
  generateWorld,
  setBlockId
} from "@/world";
import { countDirtyChunks, remeshDirtyChunks } from "@/mesher";
import { raycastVoxel } from "@/raycast";
import {
  cameraForward,
  cameraRight,
  createRenderBuffers,
  renderHud,
  renderWorldScene
} from "@/renderer";
import { renderImGuiOverlays } from "@/ui";
import { playBreakSound, playPlaceSound, playSaveSound } from "@/audio";
import { stepPlayerPhysics } from "@/physics";
import {
  SAVE_PATH,
  applySavedEdits,
  clearEditLog,
  createEditLog,
  hasSavedWorld,
  loadWorldFromDisk,
  recordBlockEdit,
  saveWorldToDisk
} from "@/storage";

let SCREEN_W = 960;
let SCREEN_H = 540;
let REACH_DIST = 9.0;

Raylib.initWindow(SCREEN_W, SCREEN_H, "VoxelCraft — Pure TypeLang");
Raylib.setTargetFPS(60);

let mut mode: AppMode = Title;
let mut wCfg = defaultWorldConfig();
let mut dbg = defaultDebugSettings();
let mut stats = defaultFrameStats();
let mut cam: CameraState = defaultCamera();
let mut world: World = generateWorld(wCfg);
let mut buffers = createRenderBuffers();
let mut editLog = createEditLog();
let mut fpsHistory: number[] = [];

// Initial full chunk mesh build so Frame 1 is complete
remeshDirtyChunks(world, 64);

let mut orbitAngle = 0.72;
let mut isDragging = false;
let mut dragMoved = 0.0;
let mut prevClickDown = false;
let mut prevRightDown = false;

function placeCameraAtScenicSpawn(w: World, c: CameraState): void {
  let sx = -5.5;
  let sz = -5.5;
  let groundY = findSurfaceY(w, sx, sz);
  c.x = sx;
  c.y = groundY + 4.8;
  c.z = sz;
  c.yaw = 0.78;
  c.pitch = -0.26;
  c.vy = 0.0;
  c.onGround = false;
}

function showToast(msg: string): void {
  dbg.saveStatus = msg;
  dbg.saveStatusTimer = 2.2;
}

placeCameraAtScenicSpawn(world, cam);

Raylib.runLoop(fn() {
  let rawDt = Raylib.getFrameTime();
  let dt = Math.clamp(if (rawDt <= 0.0001) 0.016 else rawDt, 0.001, 0.08);
  let curFps = Raylib.getFPS();

  if (dbg.saveStatusTimer > 0.0) {
    dbg.saveStatusTimer = Math.max(0.0, dbg.saveStatusTimer - dt);
  }

  stats.fps = curFps;
  stats.frameMs = dt * 1000.0;
  fpsHistory.push(curFps);
  if (fpsHistory.length > 48) {
    fpsHistory.splice(0, 1);
  }

  let uiCapturesMouse = ImGui.wantCaptureMouse();
  let uiCapturesKbd = ImGui.wantCaptureKeyboard();

  // Mode-specific camera & input update
  match (mode) {
    Title => {
      // Gentle scenic aerial orbit over the sunlit cottage, hills, and trees
      orbitAngle = orbitAngle + dt * 0.16;
      let targetX = 5.5;
      let targetZ = 5.5;
      let dist = 16.5;
      cam.x = targetX - Math.sin(orbitAngle) * dist;
      cam.z = targetZ - Math.cos(orbitAngle) * dist;
      let groundHere = findSurfaceY(world, cam.x, cam.z);
      cam.y = if (groundHere + 9.0 > 20.5) groundHere + 9.0 else 20.5;
      cam.yaw = orbitAngle;
      cam.pitch = -0.44;
    }
    Paused => {
      if (!uiCapturesKbd && (Raylib.isKeyPressed(Raylib.KEY_ESCAPE) || Raylib.isKeyPressed(Raylib.KEY_P))) {
        mode = Playing;
      }
    }
    Playing => {
      if (!uiCapturesKbd) {
        if (Raylib.isKeyPressed(Raylib.KEY_ESCAPE) || Raylib.isKeyPressed(Raylib.KEY_P)) {
          mode = Paused;
        }
        if (Raylib.isKeyPressed(Raylib.KEY_TAB)) {
          dbg.showOverlay = !dbg.showOverlay;
        }
        if (Raylib.isKeyPressed(Raylib.KEY_R)) {
          placeCameraAtScenicSpawn(world, cam);
        }

        // Hotbar cycling (Q / E or mouse wheel)
        if (Raylib.isKeyPressed(Raylib.KEY_Q)) {
          dbg.selectedSlot = (dbg.selectedSlot + HOTBAR_COUNT - 1) % HOTBAR_COUNT;
        }
        if (Raylib.isKeyPressed(Raylib.KEY_E)) {
          dbg.selectedSlot = (dbg.selectedSlot + 1) % HOTBAR_COUNT;
        }

        // Arrow-key look (always responsive even without mouse drag)
        let arrowTurn = 1.9 * dt;
        if (Raylib.isKeyDown(Raylib.KEY_LEFT)) { cam.yaw = cam.yaw - arrowTurn; }
        if (Raylib.isKeyDown(Raylib.KEY_RIGHT)) { cam.yaw = cam.yaw + arrowTurn; }
        if (Raylib.isKeyDown(Raylib.KEY_UP)) { cam.pitch = Math.clamp(cam.pitch + arrowTurn * 0.75, -1.35, 1.35); }
        if (Raylib.isKeyDown(Raylib.KEY_DOWN)) { cam.pitch = Math.clamp(cam.pitch - arrowTurn * 0.75, -1.35, 1.35); }

        // WASD horizontal movement + Free-Fly or AABB Gravity/Jump physics
        let fwd = cameraForward(cam);
        let right = cameraRight(cam);
        let mut mx = 0.0;
        let mut my = 0.0;
        let mut mz = 0.0;

        if (Raylib.isKeyDown(Raylib.KEY_W)) {
          mx = mx + fwd.x;
          mz = mz + fwd.z;
          if (cam.flyMode) { my = my + fwd.y * 0.35; }
        }
        if (Raylib.isKeyDown(Raylib.KEY_S)) {
          mx = mx - fwd.x;
          mz = mz - fwd.z;
          if (cam.flyMode) { my = my - fwd.y * 0.35; }
        }
        if (Raylib.isKeyDown(Raylib.KEY_D)) {
          mx = mx + right.x;
          mz = mz + right.z;
        }
        if (Raylib.isKeyDown(Raylib.KEY_A)) {
          mx = mx - right.x;
          mz = mz - right.z;
        }

        if (cam.flyMode) {
          if (Raylib.isKeyDown(Raylib.KEY_SPACE)) { my = my + 1.0; }
          if (Raylib.isKeyDown(Raylib.KEY_SHIFT)) { my = my - 1.0; }
          let moveStep = cam.moveSpeed * dt;
          cam.x = cam.x + mx * moveStep;
          cam.y = Math.clamp(cam.y + my * moveStep, 2.0, 34.0);
          cam.z = cam.z + mz * moveStep;
          cam.vy = 0.0;
          cam.onGround = false;
        } else {
          let jumpPressed = Raylib.isKeyPressed(Raylib.KEY_SPACE) || Raylib.isKeyDown(Raylib.KEY_SPACE);
          stepPlayerPhysics(world, cam, mx, mz, jumpPressed, dt, dbg.soundEnabled);
        }
      }

      if (!uiCapturesMouse) {
        let wheel = Raylib.getMouseWheelMove();
        if (wheel > 0.1) {
          dbg.selectedSlot = (dbg.selectedSlot + HOTBAR_COUNT - 1) % HOTBAR_COUNT;
        } else if (wheel < -0.1) {
          dbg.selectedSlot = (dbg.selectedSlot + 1) % HOTBAR_COUNT;
        }

        let leftDown = Raylib.isMouseButtonDown(Raylib.MOUSE_LEFT);
        let rightDown = Raylib.isMouseButtonDown(Raylib.MOUSE_RIGHT);
        let midDown = Raylib.isMouseButtonDown(Raylib.MOUSE_MIDDLE);

        if (leftDown || midDown) {
          let mdx = Raylib.getMouseDeltaX();
          let mdy = Raylib.getMouseDeltaY();
          if (isDragging) {
            cam.yaw = cam.yaw + mdx * cam.sensitivity;
            cam.pitch = Math.clamp(cam.pitch - mdy * cam.sensitivity, -1.35, 1.35);
            dragMoved = dragMoved + Math.abs(mdx) + Math.abs(mdy);
          } else {
            isDragging = true;
            dragMoved = 0.0;
          }
        } else {
          // Released left mouse button with minimal drag -> break targeted voxel
          if (prevClickDown && dragMoved < 6.0) {
            let fwdL = cameraForward(cam);
            match (raycastVoxel(world, cam.x, cam.y, cam.z, fwdL.x, fwdL.y, fwdL.z, REACH_DIST)) {
              Some(hit) => {
                if (setBlockId(world, hit.hitX, hit.hitY, hit.hitZ, BLOCK_AIR)) {
                  recordBlockEdit(editLog, hit.hitX, hit.hitY, hit.hitZ, BLOCK_AIR);
                  playBreakSound(dbg.soundEnabled, hit.blockId);
                }
              }
              None => ()
            }
          }
          isDragging = false;
          dragMoved = 0.0;
        }

        // Right click press -> place selected block adjacent to hit face
        if (rightDown && !prevRightDown) {
          let fwdR = cameraForward(cam);
          match (raycastVoxel(world, cam.x, cam.y, cam.z, fwdR.x, fwdR.y, fwdR.z, REACH_DIST)) {
            Some(hit) => {
              let placeId = hotbarBlockId(dbg.selectedSlot);
              if (setBlockId(world, hit.placeX, hit.placeY, hit.placeZ, placeId)) {
                recordBlockEdit(editLog, hit.placeX, hit.placeY, hit.placeZ, placeId);
                playPlaceSound(dbg.soundEnabled, placeId);
              }
            }
            None => ()
          }
        }

        // Keyboard fallback for breaking (X) and placing (C)
        if (!uiCapturesKbd && Raylib.isKeyPressed(Raylib.KEY_X)) {
          let fwdX = cameraForward(cam);
          match (raycastVoxel(world, cam.x, cam.y, cam.z, fwdX.x, fwdX.y, fwdX.z, REACH_DIST)) {
            Some(hit) => {
              if (setBlockId(world, hit.hitX, hit.hitY, hit.hitZ, BLOCK_AIR)) {
                recordBlockEdit(editLog, hit.hitX, hit.hitY, hit.hitZ, BLOCK_AIR);
                playBreakSound(dbg.soundEnabled, hit.blockId);
              }
            }
            None => ()
          }
        }
        if (!uiCapturesKbd && Raylib.isKeyPressed(Raylib.KEY_C)) {
          let fwdC = cameraForward(cam);
          match (raycastVoxel(world, cam.x, cam.y, cam.z, fwdC.x, fwdC.y, fwdC.z, REACH_DIST)) {
            Some(hit) => {
              let placeId = hotbarBlockId(dbg.selectedSlot);
              if (setBlockId(world, hit.placeX, hit.placeY, hit.placeZ, placeId)) {
                recordBlockEdit(editLog, hit.placeX, hit.placeY, hit.placeZ, placeId);
                playPlaceSound(dbg.soundEnabled, placeId);
              }
            }
            None => ()
          }
        }

        prevClickDown = leftDown;
        prevRightDown = rightDown;
      } else {
        isDragging = false;
        prevClickDown = false;
        prevRightDown = false;
      }
    }
  }

  // Incrementally remesh dirty chunks (fast response on block edits)
  remeshDirtyChunks(world, 6);
  stats.dirtyChunks = countDirtyChunks(world);
  stats.totalChunks = world.chunks.length;

  // Raycast target voxel while playing
  let fwdNow = cameraForward(cam);
  let hitOpt = match (mode) {
    Playing => raycastVoxel(world, cam.x, cam.y, cam.z, fwdNow.x, fwdNow.y, fwdNow.z, REACH_DIST)
    Title => None
    Paused => None
  };

  // ── Draw frame ──────────────────────────────────────────────────────────
  Raylib.beginDrawing();
  renderWorldScene(world, cam, dbg, hitOpt, buffers, SCREEN_W, SCREEN_H, stats);
  renderHud(mode, dbg, stats, hitOpt, SCREEN_W, SCREEN_H);

  let uiAct = renderImGuiOverlays(
    mode,
    wCfg,
    dbg,
    cam,
    stats,
    fpsHistory,
    editLog.eX.length,
    hasSavedWorld(SAVE_PATH),
    SCREEN_W,
    SCREEN_H
  );
  Raylib.endDrawing();

  // Apply UI-requested state transitions cleanly after rendering
  if (uiAct.saveWorld) {
    if (saveWorldToDisk(SAVE_PATH, wCfg, cam, editLog)) {
      playSaveSound(dbg.soundEnabled);
      showToast(concat("Saved ", SAVE_PATH));
    } else {
      showToast("Save failed");
    }
  }
  if (uiAct.loadWorld) {
    match (loadWorldFromDisk(SAVE_PATH)) {
      Some(payload) => {
        wCfg.seed = payload.seed;
        wCfg.presetIdx = payload.presetIdx;
        wCfg.chunkRadius = payload.chunkRadius;
        world = generateWorld(wCfg);
        applySavedEdits(world, payload, editLog);
        remeshDirtyChunks(world, 64);
        cam.x = payload.camX;
        cam.y = payload.camY;
        cam.z = payload.camZ;
        cam.yaw = payload.camYaw;
        cam.pitch = payload.camPitch;
        cam.vy = 0.0;
        playSaveSound(dbg.soundEnabled);
        showToast(concat("Loaded ", concat(to_string(editLog.eX.length), " edits")));
        mode = Playing;
      }
      None => {
        showToast("No save found");
      }
    }
  }
  if (uiAct.regenerateWorld) {
    clearEditLog(editLog);
    world = generateWorld(wCfg);
    remeshDirtyChunks(world, 64);
    placeCameraAtScenicSpawn(world, cam);
  }
  if (uiAct.resetCamera) {
    placeCameraAtScenicSpawn(world, cam);
  }
  if (uiAct.startPlay) {
    clearEditLog(editLog);
    world = generateWorld(wCfg);
    remeshDirtyChunks(world, 64);
    placeCameraAtScenicSpawn(world, cam);
    mode = Playing;
  }
  if (uiAct.resumePlay) {
    mode = Playing;
  }
  if (uiAct.goTitle) {
    mode = Title;
  }
});

Raylib.closeWindow();
