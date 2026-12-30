import { ExampleProgram } from './types';

export const example58RaylibImguiSceneEditor: ExampleProgram = {
  id: 'raylib_imgui_scene_editor',
  name: '58. Raylib + ImGui Orbit & Particle Lab',
  category: 'Interactive Web Apps',
  description: 'Combines a live Raylib 2D orbital particle simulation with a floating ImGui inspector panel to tweak emitters, symmetry, trail fade, speed, and color palettes in real time.',
  verificationKind: 'dom',
  code: `// 58. Raylib + ImGui Orbit & Particle Lab
// Combine Raylib rendering with a live floating ImGui inspector overlay!
import Raylib
import ImGui
import Math

let W = 740
let H = 440
Raylib.initWindow(W, H, "Raylib + ImGui Orbit Lab")
Raylib.setTargetFPS(60)

let mut count = 18
let mut arms = 3
let mut radius = 128
let mut spinSpeed = 1.25
let mut orbSize = 7.5
let mut showLinks = true
let mut showAxes = true
let mut paused = false
let mut coreColor = "#22d3ee"
let mut ringColor = "#818cf8"
let mut paletteIdx = 0
let palettes = ["Neon Cyber", "Solar Flare", "Emerald Pulse"]
let mut angle = 0.0
let mut fpsHistory: number[] = []

Raylib.runLoop(fn() {
  let dt = Raylib.getFrameTime()
  if (!paused) {
    angle = angle + dt * spinSpeed
  }

  let curFps = Raylib.getFPS()
  fpsHistory.push(curFps)
  if (fpsHistory.length > 48) {
    fpsHistory.splice(0, 1)
  }

  if (paletteIdx == 0) {
    coreColor = "#22d3ee"
    ringColor = "#818cf8"
  } else if (paletteIdx == 1) {
    coreColor = "#fbbf24"
    ringColor = "#f43f5e"
  } else {
    coreColor = "#34d399"
    ringColor = "#38bdf8"
  }

  let cx = W * 0.62
  let cy = H * 0.50

  Raylib.beginDrawing()
  Raylib.drawRectangleGradientV(0, 0, W, H, "#050914", "#0f172a")

  if (showAxes) {
    Raylib.drawGrid(24, 36, "rgba(148, 163, 184, 0.08)")
    Raylib.drawCircleLines(cx, cy, radius, Raylib.fade(ringColor, 0.28))
    Raylib.drawCircleLines(cx, cy, radius * 0.55, Raylib.fade(coreColor, 0.22))
  }

  // Central glowing star
  Raylib.drawCircleGradient(cx, cy, 48 + Math.sin(angle * 2) * 8, Raylib.fade(coreColor, 0.45), Raylib.BLANK)
  Raylib.drawPoly(cx, cy, Math.max(3, arms + 2), 18, angle * 32, coreColor)

  // Compute and draw orbital nodes
  let mut ptsX: number[] = []
  let mut ptsY: number[] = []
  for (let mut i = 0; i < count; i = i + 1) {
    let frac = i / Math.max(1, count)
    let a = angle * (1 + (i % arms) * 0.22) + frac * Math.PI * 2
    let wobble = Math.sin(angle * 2.5 + i * 0.85) * 28
    let r = radius * (0.45 + 0.55 * frac) + wobble
    let px = cx + Math.cos(a) * r
    let py = cy + Math.sin(a) * r
    ptsX.push(px)
    ptsY.push(py)
  }

  if (showLinks) {
    for (let mut i = 0; i < ptsX.length; i = i + 1) {
      let next = (i + 1) % ptsX.length
      Raylib.drawLineEx(ptsX[i], ptsY[i], ptsX[next], ptsY[next], 1.2, Raylib.fade(ringColor, 0.35))
      Raylib.drawLineEx(cx, cy, ptsX[i], ptsY[i], 0.8, Raylib.fade(coreColor, 0.14))
    }
  }

  for (let mut i = 0; i < ptsX.length; i = i + 1) {
    let col = i % 2 == 0 ? coreColor : ringColor
    Raylib.drawCircleGradient(ptsX[i], ptsY[i], orbSize * 2.8, Raylib.fade(col, 0.34), Raylib.BLANK)
    Raylib.drawCircle(ptsX[i], ptsY[i], orbSize, col)
    Raylib.drawCircle(ptsX[i] - orbSize * 0.25, ptsY[i] - orbSize * 0.25, orbSize * 0.3, Raylib.fade(Raylib.WHITE, 0.65))
  }

  // ImGui floating inspector overlay
  ImGui.newFrame()
  if (ImGui.begin("Scene Inspector", 18, 18, 250, 380)) {
    ImGui.textColored("Orbital Generator", coreColor)
    ImGui.separator()
    paletteIdx = ImGui.combo("Palette", paletteIdx, palettes)
    count = ImGui.sliderInt("Nodes", count, 4, 42)
    arms = ImGui.sliderInt("Symmetry", arms, 1, 8)
    radius = ImGui.sliderInt("Radius", radius, 40, 175)
    spinSpeed = ImGui.dragFloat("Spin Speed", spinSpeed, 0.04, -4.0, 4.0)
    orbSize = ImGui.sliderFloat("Orb Size", orbSize, 3.0, 16.0)
    showLinks = ImGui.checkbox("Draw Links", showLinks)
    showAxes = ImGui.checkbox("Show Guides", showAxes)
    ImGui.spacing(4)
    let btnLabel = paused ? "Resume" : "Pause"
    if (ImGui.button(btnLabel)) {
      paused = !paused
    }
    ImGui.sameLine(8)
    if (ImGui.smallButton("Reset")) {
      angle = 0.0
      count = 18
      radius = 128
      spinSpeed = 1.25
    }
    ImGui.separator()
    ImGui.plotLines("FPS History", fpsHistory, 0, 75, 44)
    ImGui.textDisabled(concat("Hovering UI: ", to_string(ImGui.wantCaptureMouse())))
  }
  ImGui.end()
  ImGui.render()

  Raylib.endDrawing()
})
`,
};
