// TypeLang Standard Library — Raylib Module
// 2D graphics, input, collisions, camera, colors, and Web Audio helpers.
// Renders on an interactive HiDPI canvas in browser/preview builds and ships
// headless stubs for CLI / interpreter checks.

module Raylib {
  export function initWindow(width: number, height: number, title: string): void { Raylib.initWindow(width, height, title) }
  export function closeWindow(): void { Raylib.closeWindow() }
  export function isWindowReady(): boolean { Raylib.isWindowReady() }
  export function windowShouldClose(): boolean { Raylib.windowShouldClose() }
  export function setTargetFPS(fps: number): void { Raylib.setTargetFPS(fps) }
  export function getScreenWidth(): number { Raylib.getScreenWidth() }
  export function getScreenHeight(): number { Raylib.getScreenHeight() }
  export function getFrameTime(): number { Raylib.getFrameTime() }
  export function getFPS(): number { Raylib.getFPS() }
  export function getTime(): number { Raylib.getTime() }
  export function beginDrawing(): void { Raylib.beginDrawing() }
  export function endDrawing(): void { Raylib.endDrawing() }
  export function clearBackground(col: string): void { Raylib.clearBackground(col) }
  export function runLoop(updateFn: () => void): void { Raylib.runLoop(updateFn) }

  export function color(r: number, g: number, b: number, a: number): string { Raylib.color(r, g, b, a) }
  export function rgb(r: number, g: number, b: number): string { Raylib.rgb(r, g, b) }
  export function hexColor(hex: string): string { Raylib.hexColor(hex) }
  export function fade(col: string, alpha: number): string { Raylib.fade(col, alpha) }

  export function beginMode2D(offsetX: number, offsetY: number, targetX: number, targetY: number, rotation: number, zoom: number): void {
    Raylib.beginMode2D(offsetX, offsetY, targetX, targetY, rotation, zoom)
  }
  export function endMode2D(): void { Raylib.endMode2D() }

  export function drawPixel(x: number, y: number, col: string): void { Raylib.drawPixel(x, y, col) }
  export function drawLine(x1: number, y1: number, x2: number, y2: number, col: string): void { Raylib.drawLine(x1, y1, x2, y2, col) }
  export function drawLineEx(x1: number, y1: number, x2: number, y2: number, thick: number, col: string): void { Raylib.drawLineEx(x1, y1, x2, y2, thick, col) }
  export function drawRectangle(x: number, y: number, w: number, h: number, col: string): void { Raylib.drawRectangle(x, y, w, h, col) }
  export function drawRectangleLines(x: number, y: number, w: number, h: number, col: string): void { Raylib.drawRectangleLines(x, y, w, h, col) }
  export function drawRectangleRounded(x: number, y: number, w: number, h: number, roundness: number, col: string): void { Raylib.drawRectangleRounded(x, y, w, h, roundness, col) }
  export function drawRectangleRoundedLines(x: number, y: number, w: number, h: number, roundness: number, thick: number, col: string): void { Raylib.drawRectangleRoundedLines(x, y, w, h, roundness, thick, col) }
  export function drawRectangleGradientV(x: number, y: number, w: number, h: number, topCol: string, bottomCol: string): void { Raylib.drawRectangleGradientV(x, y, w, h, topCol, bottomCol) }
  export function drawRectangleGradientH(x: number, y: number, w: number, h: number, leftCol: string, rightCol: string): void { Raylib.drawRectangleGradientH(x, y, w, h, leftCol, rightCol) }
  export function drawCircle(cx: number, cy: number, r: number, col: string): void { Raylib.drawCircle(cx, cy, r, col) }
  export function drawCircleLines(cx: number, cy: number, r: number, col: string): void { Raylib.drawCircleLines(cx, cy, r, col) }
  export function drawCircleGradient(cx: number, cy: number, r: number, innerCol: string, outerCol: string): void { Raylib.drawCircleGradient(cx, cy, r, innerCol, outerCol) }
  export function drawEllipse(cx: number, cy: number, rx: number, ry: number, col: string): void { Raylib.drawEllipse(cx, cy, rx, ry, col) }
  export function drawRing(cx: number, cy: number, innerR: number, outerR: number, startDeg: number, endDeg: number, col: string): void { Raylib.drawRing(cx, cy, innerR, outerR, startDeg, endDeg, col) }
  export function drawTriangle(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, col: string): void { Raylib.drawTriangle(x1, y1, x2, y2, x3, y3, col) }
  export function drawTriangleLines(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, col: string): void { Raylib.drawTriangleLines(x1, y1, x2, y2, x3, y3, col) }
  export function drawPoly(cx: number, cy: number, sides: number, r: number, rotDeg: number, col: string): void { Raylib.drawPoly(cx, cy, sides, r, rotDeg, col) }
  export function drawPolyLines(cx: number, cy: number, sides: number, r: number, rotDeg: number, col: string): void { Raylib.drawPolyLines(cx, cy, sides, r, rotDeg, col) }
  export function drawGrid(slices: number, spacing: number, col: string): void { Raylib.drawGrid(slices, spacing, col) }

  export function drawText(text: string, x: number, y: number, fontSize: number, col: string): void { Raylib.drawText(text, x, y, fontSize, col) }
  export function drawTextEx(text: string, x: number, y: number, fontSize: number, fontFamily: string, col: string): void { Raylib.drawTextEx(text, x, y, fontSize, fontFamily, col) }
  export function measureText(text: string, fontSize: number): number { Raylib.measureText(text, fontSize) }
  export function drawFPS(x: number, y: number): void { Raylib.drawFPS(x, y) }

  export function isKeyDown(key: number): boolean { Raylib.isKeyDown(key) }
  export function isKeyPressed(key: number): boolean { Raylib.isKeyPressed(key) }
  export function isKeyReleased(key: number): boolean { Raylib.isKeyReleased(key) }
  export function getKeyPressed(): number { Raylib.getKeyPressed() }
  export function getCharPressed(): string { Raylib.getCharPressed() }
  export function isMouseButtonDown(button: number): boolean { Raylib.isMouseButtonDown(button) }
  export function isMouseButtonPressed(button: number): boolean { Raylib.isMouseButtonPressed(button) }
  export function isMouseButtonReleased(button: number): boolean { Raylib.isMouseButtonReleased(button) }
  export function getMouseX(): number { Raylib.getMouseX() }
  export function getMouseY(): number { Raylib.getMouseY() }
  export function getMouseDeltaX(): number { Raylib.getMouseDeltaX() }
  export function getMouseDeltaY(): number { Raylib.getMouseDeltaY() }
  export function getMouseWheelMove(): number { Raylib.getMouseWheelMove() }

  export function checkCollisionRecs(x1: number, y1: number, w1: number, h1: number, x2: number, y2: number, w2: number, h2: number): boolean {
    Raylib.checkCollisionRecs(x1, y1, w1, h1, x2, y2, w2, h2)
  }
  export function checkCollisionCircles(x1: number, y1: number, r1: number, x2: number, y2: number, r2: number): boolean {
    Raylib.checkCollisionCircles(x1, y1, r1, x2, y2, r2)
  }
  export function checkCollisionCircleRec(cx: number, cy: number, r: number, rx: number, ry: number, rw: number, rh: number): boolean {
    Raylib.checkCollisionCircleRec(cx, cy, r, rx, ry, rw, rh)
  }
  export function checkCollisionPointRec(px: number, py: number, rx: number, ry: number, rw: number, rh: number): boolean {
    Raylib.checkCollisionPointRec(px, py, rx, ry, rw, rh)
  }
  export function checkCollisionPointCircle(px: number, py: number, cx: number, cy: number, r: number): boolean {
    Raylib.checkCollisionPointCircle(px, py, cx, cy, r)
  }

  export function playSound(freq: number, duration: number, waveType: string, volume: number): void {
    Raylib.playSound(freq, duration, waveType, volume)
  }
}
