// TypeLang Standard Library — ImGui Module
// Immediate-mode GUI (Dear ImGui inspired) rendered directly onto a Raylib canvas
// or standalone via ImGui.init(). Value-returning API for clean TypeLang code.

module ImGui {
  export function init(width: number, height: number, title: string): void { ImGui.init(width, height, title) }
  export function newFrame(): void { ImGui.newFrame() }
  export function begin(title: string, x: number, y: number, w: number, h: number): boolean { ImGui.begin(title, x, y, w, h) }
  export function end(): void { ImGui.end() }
  export function render(): void { ImGui.render() }
  export function runLoop(drawFn: () => void): void { ImGui.runLoop(drawFn) }
  export function setTheme(name: string): void { ImGui.setTheme(name) }
  export function getTheme(): string { ImGui.getTheme() }
  export function wantCaptureMouse(): boolean { ImGui.wantCaptureMouse() }
  export function wantCaptureKeyboard(): boolean { ImGui.wantCaptureKeyboard() }
  export function isItemHovered(): boolean { ImGui.isItemHovered() }

  export function sameLine(gap: number): void { ImGui.sameLine(gap) }
  export function spacing(px: number): void { ImGui.spacing(px) }
  export function indent(px: number): void { ImGui.indent(px) }
  export function unindent(px: number): void { ImGui.unindent(px) }
  export function columns(count: number): void { ImGui.columns(count) }
  export function nextColumn(): void { ImGui.nextColumn() }
  export function separator(): void { ImGui.separator() }

  export function text(label: string): void { ImGui.text(label) }
  export function textColored(label: string, col: string): void { ImGui.textColored(label, col) }
  export function textDisabled(label: string): void { ImGui.textDisabled(label) }
  export function textWrapped(label: string): void { ImGui.textWrapped(label) }
  export function bulletText(label: string): void { ImGui.bulletText(label) }
  export function labelText(label: string, value: string): void { ImGui.labelText(label, value) }
  export function progressBar(fraction: number, label: string): void { ImGui.progressBar(fraction, label) }

  export function button(label: string): boolean { ImGui.button(label) }
  export function smallButton(label: string): boolean { ImGui.smallButton(label) }
  export function coloredButton(label: string, col: string): boolean { ImGui.coloredButton(label, col) }
  export function checkbox(label: string, checked: boolean): boolean { ImGui.checkbox(label, checked) }
  export function radioButton(label: string, active: boolean): boolean { ImGui.radioButton(label, active) }
  export function sliderFloat(label: string, value: number, min: number, max: number): number { ImGui.sliderFloat(label, value, min, max) }
  export function sliderInt(label: string, value: number, min: number, max: number): number { ImGui.sliderInt(label, value, min, max) }
  export function dragFloat(label: string, value: number, speed: number, min: number, max: number): number { ImGui.dragFloat(label, value, speed, min, max) }
  export function inputText(label: string, text: string): string { ImGui.inputText(label, text) }
  export function combo(label: string, currentIdx: number, items: string[]): number { ImGui.combo(label, currentIdx, items) }
  export function colorEdit(label: string, colorHex: string): string { ImGui.colorEdit(label, colorHex) }
  export function collapsingHeader(label: string, defaultOpen: boolean): boolean { ImGui.collapsingHeader(label, defaultOpen) }
  export function tabBar(id: string, tabs: string[], activeIdx: number): number { ImGui.tabBar(id, tabs, activeIdx) }
  export function plotLines(label: string, values: number[], min: number, max: number, height: number): void { ImGui.plotLines(label, values, min, max, height) }
  export function plotHistogram(label: string, values: number[], min: number, max: number, height: number): void { ImGui.plotHistogram(label, values, min, max, height) }
}
