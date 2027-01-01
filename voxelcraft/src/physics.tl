/// Player AABB collision detection, gravity, jumping, and footstep timing.
/// Supports seamless switching between Free-Fly and Walk/Physics modes.
import Math;
import { isBlockSolidId } from "@/blocks";
import { World, getBlockId, findSurfaceY } from "@/world";
import { CameraState } from "@/types";
import { playJumpSound, playStepSound } from "@/audio";

export let PLAYER_HALF_W = 0.28;
export let PLAYER_HEIGHT = 1.72;
export let PLAYER_EYE = 1.50;
export let GRAVITY = 24.0;
export let JUMP_VELOCITY = 8.4;

/// Check whether an axis-aligned player box anchored at (x, feetY, z) overlaps a solid voxel.
export function aabbOverlapsSolid(world: World, x: number, feetY: number, z: number): boolean {
  let minX = Math.floor(x - PLAYER_HALF_W);
  let maxX = Math.floor(x + PLAYER_HALF_W);
  let minY = Math.floor(feetY + 0.02);
  let maxY = Math.floor(feetY + PLAYER_HEIGHT - 0.02);
  let minZ = Math.floor(z - PLAYER_HALF_W);
  let maxZ = Math.floor(z + PLAYER_HALF_W);

  for (let mut y = minY; y <= maxY; y = y + 1) {
    for (let mut zc = minZ; zc <= maxZ; zc = zc + 1) {
      for (let mut xc = minX; xc <= maxX; xc = xc + 1) {
        if (isBlockSolidId(getBlockId(world, xc, y, zc))) {
          return true;
        }
      }
    }
  }
  return false;
}

/// Move player in Walk/Physics mode using axis-separated X -> Z -> Y collision resolution.
export function stepPlayerPhysics(
  world: World,
  cam: CameraState,
  moveX: number,
  moveZ: number,
  jumpPressed: boolean,
  dt: number,
  soundEnabled: boolean
): void {
  let speed = cam.moveSpeed * 0.72;
  let dx = moveX * speed * dt;
  let dz = moveZ * speed * dt;

  // Feet position relative to camera eye height
  let feetY = cam.y - PLAYER_EYE;

  // Horizontal X sweep
  let tryX = cam.x + dx;
  if (!aabbOverlapsSolid(world, tryX, feetY, cam.z)) {
    cam.x = tryX;
  }

  // Horizontal Z sweep
  let tryZ = cam.z + dz;
  if (!aabbOverlapsSolid(world, cam.x, feetY, tryZ)) {
    cam.z = tryZ;
  }

  // Jump trigger when grounded
  if (jumpPressed && cam.onGround) {
    cam.vy = JUMP_VELOCITY;
    cam.onGround = false;
    playJumpSound(soundEnabled);
  }

  // Gravity integration & vertical sweep
  cam.vy = Math.clamp(cam.vy - GRAVITY * dt, -28.0, 14.0);
  let nextFeetY = feetY + cam.vy * dt;

  if (aabbOverlapsSolid(world, cam.x, nextFeetY, cam.z)) {
    if (cam.vy < 0.0) {
      // Landed cleanly on top of the voxel directly beneath feet
      let groundBlockY = Math.floor(nextFeetY) + 1.0;
      cam.y = groundBlockY + PLAYER_EYE;
      cam.onGround = true;
    } else {
      // Bonked head on ceiling
      cam.vy = 0.0;
    }
    cam.vy = 0.0;
  } else {
    cam.y = nextFeetY + PLAYER_EYE;
    cam.onGround = false;
  }

  // Safety floor guard if player ever falls out of world bounds
  if (cam.y < 1.5) {
    let sy = findSurfaceY(world, cam.x, cam.z);
    cam.y = sy + 1.0 + PLAYER_EYE;
    cam.vy = 0.0;
    cam.onGround = true;
  }

  // Rhythmic soft footsteps while walking on ground
  let moveMag = Math.hypot(moveX, moveZ);
  if (cam.onGround && moveMag > 0.15) {
    cam.stepTimer = cam.stepTimer - dt;
    if (cam.stepTimer <= 0.0) {
      playStepSound(soundEnabled);
      cam.stepTimer = 0.38;
    }
  } else {
    cam.stepTimer = 0.12;
  }
}
