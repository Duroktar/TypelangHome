# VoxelCraft — Progress & Roadmap

Pure TypeLang 3D software voxel engine using `Raylib` 2D primitives and `ImGui` overlays.
Scaffolded directly by dogfooding `typelang init --yes --name voxelcraft`.

## Checkpoints

- [x] **Phase 0 — `typelang init` Agent Docs**
  - Added browser-safe `src/lang/agent_reference.ts` generating concise `AGENTS.md` and complete `docs/TYPELANG_REFERENCE.md` sourced from `STDLIB_MODULES` & `stdlibRegistry.ts`.
  - Wired into both Node CLI (`src/cli/commands/init.ts`) and Browser CLI (`src/lang/browser_cli.ts`) with `--no-agent-docs` opt-out.
  - Added 4 real-world gotchas uncovered while dogfooding VoxelCraft (no trailing commas in imports/record types, expression `switch`, `mut` record fields, avoid shadowing stdlib filenames like `math.tl`).
  - Verified with `npm run lint`, `npm run build:cli`, and `npx tsx scripts/test_runner.ts --suite=cli --filter=init`.
- [x] **Phase 1 — Project Scaffold**
  - Generated `voxelcraft/` via `node ../bin/typelang.js init --yes --name voxelcraft`.
  - Removed starter `src/greet.tl`.
- [x] **Compiler Bug Caught & Fixed While Dogfooding**
  - Fixed `src/lang/core_lower.ts`: nullary GADT constructors referenced inside modules (e.g., `Island`, `Flat`, `RollingHills`, `Title`, `Playing`, `Paused`) were wrongly emitted as mangled module globals instead of `e_con`.
  - Added regression test `core-nullary-gadt-in-module` in `scripts/test_core.ts`.
- [x] **Milestone 1 — Vertical Slice (Complete & Verified)**
  - Clean modular architecture under `src/` using `@/*` path aliases and `///` doc comments:
    - `vec.tl`: 3D vector math, scalar helpers, `tanNum`, RGB/hex shading + distance fog blend.
    - `blocks.tl`: `BlockKind` & `FaceDir` GADTs, exhaustive `match`, numeric ID <-> GADT, colors, hotbar.
    - `noise.tl`: Deterministic seeded hash, value noise, 3-octave fBM.
    - `types.tl`: `AppMode`, `DebugTab`, `TerrainPreset` GADTs, camera/world/debug/stats records with explicit `mut` fields.
    - `world.tl`: Flat 1D chunk storage (`16x20x16`), `Option<number>` safe lookup, neighbor dirty invalidation, `RollingHills`/`Island`/`Flat` presets, starter cottage, procedural trees.
    - `mesher.tl`: 6-neighbor hidden-face culling emitting cached parallel numeric face arrays.
    - `raycast.tl`: Exact 3D DDA voxel raycaster returning `Option<RayHit>`.
    - `renderer.tl`: Camera basis projection, backface & near-plane culling, directional sunlight shading, horizon fog, iterative quicksort painter sort, `Raylib.drawTriangle`, target wireframe highlight, crosshair + hotbar HUD.
    - `ui.tl`: `ImGui` Title overlay, Pause menu, tabbed Debug/Inspector (`Perf`, `World`, `Camera`).
    - `main.tl`: App loop, controls (`WASD`, `Space`/`Shift`, `Arrows`, mouse drag look, L/R click & `X`/`C` edit, wheel/`Q`/`E` hotbar, `Tab` debug, `P`/`Esc` pause, `R` reset).
  - Verified:
    - `node ../bin/typelang.js check --strict` — 0 errors, 0 warnings.
    - `node ../bin/typelang.js run` — initializes cleanly in headless eval mode.
    - `node ../bin/typelang.js build --target native --backend c` — compiles cleanly with `gcc`.
    - Headless native run (`TL_HEADLESS=1 TL_HEADLESS_FRAMES=3 TL_SAVE_FRAME=...`) — rendered valid 960x540 P6 PPM visually inspected (rolling hills, grass/dirt/stone/brick/wood/glass/leaves, starter cottage, horizon fog, unclipped ImGui title menu).
- [x] **Stdlib `Math` Expansion & C11 Header Fix (`v0.12.0`)**
  - Added `Math.tan`, `asin`, `acos`, `atan`, `hypot`, `clamp`, `lerp`, `sign`, `trunc`, `fract`, `degToRad`, `radToDeg`, and `TAU` (plus fixed `Math.E` across backends) in checker, evaluator, JS codegen, LLVM IR codegen/interpreter, Core C11 codegen, `runtime/tl_llvm_runtime.c`, `runtime/tl_llvm_runtime.h`, and docs.
  - Caught and fixed missing prototypes in `runtime/tl_llvm_runtime.h` that caused implicit `int` return ABI corruption in C11 native builds. Verified 3-way parity (`JS === LLVM === C`) across all 18 checks.
- [x] **Milestone 2 — Gameplay & Feel (Complete & Verified)**
  - Added `src/physics.tl`: axis-separated (`X -> Z -> Y`) AABB collision, gravity, jumping, safety floor guard, and footstep timer; toggled via Free Fly / Gravity in the Inspector.
  - Added `src/audio.tl`: procedural sound cues via `Raylib.playSound` for breaking, placing, jumping, footsteps, and saving/loading (toggleable in Inspector).
  - Refactored `src/vec.tl` and `src/noise.tl` to delegate directly to the new `Math.*` stdlib APIs.
- [x] **Milestone 3 — World Persistence (Complete & Verified)**
  - Added `src/storage.tl`: `FS` + `JSON` save/load storing world config, player pose, and deduplicated block edit deltas (`voxelcraft_save.json` with `.tmp` backup write).
  - Wired `Load Save`, `Save World`, `Load World`, edit counts, and transient HUD toast feedback across `src/ui.tl`, `src/renderer.tl`, and `src/main.tl`.
  - Tightened Title ImGui window height to `252px` for balanced spacing and zero clipping.
  - Verified:
    - `env -C voxelcraft node ../bin/typelang.js check --strict` — 0 errors (13 files).
    - `env -C voxelcraft node ../bin/typelang.js build --target native --backend c` — compiled cleanly with `gcc` (`7.33s`).
    - Headless native 3-frame `TL_SAVE_FRAME` screenshot visually inspected (crisp sky gradient, fog, cottage, hills, trees, balanced ImGui title panel).
    - `storage.tl` save/load round-trip verified in both evaluator and native C11 (`saved=true`, `exists=true`, `dedupCount=2`, `seed=4242`, `preset=1`, `b_air=0`, `b_brick=10`, `log2=2`).
    - Known upstream note: `typelang run` (LLVM VM default) returned `null` for `a.length` on an array bound inside `match (Some(a))` (`Array.len(a)` and `--engine=js` and native C11 all return the true length).

## Module Contracts

| Module | Responsibility | Key Exports |
| --- | --- | --- |
| `@/vec` | Vectors, scalars (`Math.*` wrappers), color hex & fog | `Vec3`, `shadeAndFogHex`, `clamp`, `lerp`, `degToRad`, `tanNum` |
| `@/blocks` | Block & face GADTs + numeric IDs | `BlockKind`, `FaceDir`, `blockFromId`, `blockToId`, `hotbarBlockId` |
| `@/noise` | Seeded noise / fBM (`Math.fract`) | `hash2i`, `valueNoise2D`, `fbm2D` |
| `@/types` | Domain GADTs & state records | `AppMode`, `TerrainPreset`, `CameraState`, `WorldConfig`, `DebugSettings`, `FrameStats`, `RayHit` |
| `@/world` | Flat chunks & terrain generation | `Chunk`, `World`, `getBlockSafe`, `getBlockId`, `setBlockId`, `generateWorld`, `findSurfaceY` |
| `@/mesher` | Hidden-face culling | `meshChunk`, `remeshDirtyChunks`, `countDirtyChunks` |
| `@/raycast` | 3D DDA raycast | `raycastVoxel` |
| `@/physics` | AABB collision, gravity, jumping, footsteps | `aabbOverlapsSolid`, `stepPlayerPhysics` |
| `@/audio` | Procedural `Raylib.playSound` cues | `playBreakSound`, `playPlaceSound`, `playJumpSound`, `playStepSound`, `playSaveSound` |
| `@/storage` | `FS` + `JSON` save/load & deduplicated edit log | `SAVE_PATH`, `EditLog`, `SavePayload`, `saveWorldToDisk`, `loadWorldFromDisk`, `applySavedEdits` |
| `@/renderer` | Software 3D rasterizer, HUD & save/load toast | `renderWorldScene`, `renderHud`, `cameraForward`, `cameraRight`, `createRenderBuffers` |
| `@/ui` | ImGui menus & inspector | `renderImGuiOverlays`, `UIActions` |

## Future Milestones (Post-M3 Roadmap)

- **Milestone 4 — Visuals & Performance**: Per-vertex ambient occlusion, greedy face merging, dynamic day/night sun cycle, multi-biome terrain blending, block-break crack animation.
- **Milestone 5 — Gameplay Depth**: Crafting/inventory slots, day/night lighting mood presets, named save slots, optional minimap overlay.

## Resume Instructions

1. Read `AGENTS.md` and `docs/TYPELANG_REFERENCE.md`.
2. Run `typelang check --strict` and `typelang build --target native --backend c -o voxelcraft_app`.
3. Pick up Milestone 4 from the roadmap above.
