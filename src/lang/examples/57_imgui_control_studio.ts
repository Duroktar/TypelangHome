import { ExampleProgram } from './types';

export const example57ImguiControlStudio: ExampleProgram = {
  id: 'imgui_control_studio',
  name: '57. ImGui Immediate-Mode UI Studio',
  category: 'Interactive Web Apps',
  description: 'Draggable floating Dear ImGui-style windows rendered onto a canvas featuring tabs, sliders, drag floats, text input, combo boxes, color picker, checkboxes, progress bars, and live sparkline plots.',
  verificationKind: 'dom',
  code: `// 57. ImGui Immediate-Mode UI Studio
// Drag window title bars to move panels, click triangles to collapse, and tweak widgets!
import ImGui
import Raylib
import Math

ImGui.init(720, 440, "ImGui Immediate-Mode Studio")

let mut activeTab = 0
let mut themeIdx = 1
let themes = ["dark", "indigo", "classic", "light"]
let mut projectName = "TypeLang Engine"
let mut gain = 0.72
let mut freq = 2.4
let mut sampleCount = 36
let mut animate = true
let mut showGrid = true
let mut accentCol = "#6366f1"
let mut clicks = 0
let mut modeIdx = 0
let modes = ["Sine Wave", "Harmonics", "Sawtooth"]
let mut phase = 0.0
let mut samples: number[] = []
let mut hist: number[] = [0.3, 0.5, 0.8, 0.6, 0.9, 0.4, 0.7, 0.85, 0.5, 0.65, 0.95, 0.45]

ImGui.runLoop(fn() {
  if (animate) {
    phase = phase + Raylib.getFrameTime() * freq * 2.2
  }

  // Recompute waveform preview data
  samples = []
  for (let mut i = 0; i < sampleCount; i = i + 1) {
    let t = (i / Math.max(1, sampleCount - 1)) * Math.PI * 2 + phase
    let mut v = 0.0
    if (modeIdx == 0) {
      v = Math.sin(t) * gain
    } else if (modeIdx == 1) {
      v = (Math.sin(t) + 0.45 * Math.sin(t * 3)) * 0.68 * gain
    } else {
      let cyc = (t / (Math.PI * 2)) % 1
      let norm = cyc < 0 ? cyc + 1 : cyc
      v = (norm * 2 - 1) * gain
    }
    samples.push(v)
  }

  // Window 1: Main Controls
  if (ImGui.begin("Studio Controls", 22, 22, 315, 360)) {
    activeTab = ImGui.tabBar("main_tabs", ["Widgets", "Style", "About"], activeTab)
    ImGui.spacing(4)

    if (activeTab == 0) {
      projectName = ImGui.inputText("Title", projectName)
      modeIdx = ImGui.combo("Waveform", modeIdx, modes)
      gain = ImGui.sliderFloat("Gain", gain, 0.05, 1.0)
      freq = ImGui.dragFloat("Speed", freq, 0.05, 0.2, 8.0)
      sampleCount = ImGui.sliderInt("Samples", sampleCount, 12, 72)
      animate = ImGui.checkbox("Animate Phase", animate)
      ImGui.sameLine(12)
      showGrid = ImGui.checkbox("Show Grid", showGrid)
      ImGui.separator()
      if (ImGui.button("Trigger Pulse")) {
        clicks = clicks + 1
        Raylib.playSound(440 + clicks * 40, 0.08, "triangle", 0.05)
      }
      ImGui.sameLine(8)
      if (ImGui.coloredButton("Reset", "#e11d48")) {
        gain = 0.72
        freq = 2.4
        sampleCount = 36
        clicks = 0
      }
      ImGui.labelText("Pulses Sent", to_string(clicks))
    } else if (activeTab == 1) {
      let nextTheme = ImGui.combo("Theme", themeIdx, themes)
      if (nextTheme != themeIdx) {
        themeIdx = nextTheme
        ImGui.setTheme(themes[themeIdx])
      }
      accentCol = ImGui.colorEdit("Highlight", accentCol)
      ImGui.separator()
      ImGui.textWrapped("ImGui widgets render directly to the canvas with immediate-mode value-returning ergonomics.")
      ImGui.bulletText("Draggable floating title bars")
      ImGui.bulletText("Collapsible panels & headers")
      ImGui.bulletText("Live plots, combos, and text input")
    } else {
      ImGui.textColored(projectName, accentCol)
      ImGui.textDisabled("TypeLang Immediate-Mode GUI v1.0")
      ImGui.separator()
      ImGui.textWrapped("Built as a first-class stdlib module alongside Raylib so graphical tools and debug HUDs take only a few lines.")
    }
  }
  ImGui.end()

  // Window 2: Live Telemetry & Plots
  if (ImGui.begin("Telemetry & Plots", 360, 22, 336, 320)) {
    ImGui.labelText("Active Mode", modes[modeIdx])
    ImGui.labelText("FPS", to_string(Raylib.getFPS()))
    ImGui.progressBar(gain, concat("Signal ", concat(to_string(Math.round(gain * 100)), "%")))
    ImGui.separator()
    if (ImGui.collapsingHeader("Signal Waveform", true)) {
      ImGui.plotLines("Oscilloscope", samples, -1.0, 1.0, 68)
    }
    if (ImGui.collapsingHeader("Spectrum Bins", true)) {
      let mut bars: number[] = []
      for (let mut i = 0; i < hist.length; i = i + 1) {
        let wave = Math.abs(Math.sin(phase * 0.7 + i * 0.55))
        bars.push((0.25 + 0.75 * wave) * gain * hist[i] + 0.08)
      }
      ImGui.plotHistogram("FFT Energy", bars, 0.0, 1.0, 62)
    }
  }
  ImGui.end()

  if (showGrid) {
    Raylib.drawText(concat("ImGui Studio  •  ", projectName), 360, 396, 12, accentCol)
  }
})
`,
};
