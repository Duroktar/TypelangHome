import { ExampleProgram } from './types';

export const example56RaylibBouncePlayground: ExampleProgram = {
  id: 'raylib_bounce_playground',
  name: '56. Raylib 2D Physics & Bounce Lab',
  category: 'Interactive Web Apps',
  description: 'Interactive 2D physics sandbox using the Raylib stdlib module with glowing orbs, click-to-spawn impulses, WASD/Arrow gravity control, paddle deflection, and bounce audio.',
  verificationKind: 'dom',
  code: `// 56. Raylib 2D Physics & Bounce Lab
// Click anywhere to spawn a glowing orb! Move the paddle with A/D or Left/Right.
import Raylib
import Math

let W = 680
let H = 400
Raylib.initWindow(W, H, "Raylib 2D Physics Lab")
Raylib.setTargetFPS(60)

let palette = [Raylib.CYAN, Raylib.INDIGO, Raylib.PINK, Raylib.EMERALD, Raylib.GOLD, Raylib.ORANGE]
let mut balls: { mut x: number, mut y: number, mut vx: number, mut vy: number, r: number, col: string }[] = []
let mut paddleX = W / 2 - 60
let paddleW = 120
let paddleH = 14
let paddleY = H - 36
let mut bounces = 0
let mut soundOn = true

function spawnBall(x: number, y: number) {
  let idx = Math.floor(Math.random() * palette.length)
  let angle = Math.random() * Math.PI * 2
  let speed = 150 + Math.random() * 170
  balls.push({
    x: x,
    y: y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed - 90,
    r: 10 + Math.random() * 10,
    col: palette[idx]
  })
  if (balls.length > 26) {
    balls.splice(0, 1)
  }
}

for (let mut i = 0; i < 8; i = i + 1) {
  spawnBall(120 + i * 62, 90 + (i % 3) * 38)
}

Raylib.runLoop(fn() {
  let dt = Raylib.getFrameTime()

  // Paddle movement
  let moveSpeed = 380
  if (Raylib.isKeyDown(Raylib.KEY_LEFT) || Raylib.isKeyDown(Raylib.KEY_A)) {
    paddleX = Math.max(8, paddleX - moveSpeed * dt)
  }
  if (Raylib.isKeyDown(Raylib.KEY_RIGHT) || Raylib.isKeyDown(Raylib.KEY_D)) {
    paddleX = Math.min(W - paddleW - 8, paddleX + moveSpeed * dt)
  }
  if (Raylib.isKeyPressed(Raylib.KEY_SPACE)) {
    spawnBall(Raylib.getMouseX(), Raylib.getMouseY())
  }
  if (Raylib.isKeyPressed(Raylib.KEY_R)) {
    balls = []
    bounces = 0
    for (let mut i = 0; i < 8; i = i + 1) {
      spawnBall(120 + i * 62, 90 + (i % 3) * 38)
    }
  }
  if (Raylib.isMouseButtonPressed(Raylib.MOUSE_LEFT)) {
    spawnBall(Raylib.getMouseX(), Raylib.getMouseY())
  }

  let gravity = 460
  let mx = Raylib.getMouseX()
  let my = Raylib.getMouseY()
  let attracting = Raylib.isMouseButtonDown(Raylib.MOUSE_RIGHT)

  for (let mut i = 0; i < balls.length; i = i + 1) {
    let b = balls[i]
    b.vy = b.vy + gravity * dt

    if (attracting) {
      let dx = mx - b.x
      let dy = my - b.y
      let dist = Math.sqrt(dx * dx + dy * dy) + 12
      b.vx = b.vx + (dx / dist) * 900 * dt
      b.vy = b.vy + (dy / dist) * 900 * dt
    }

    b.x = b.x + b.vx * dt
    b.y = b.y + b.vy * dt

    if (b.x - b.r < 0) {
      b.x = b.r
      b.vx = Math.abs(b.vx) * 0.96
    }
    if (b.x + b.r > W) {
      b.x = W - b.r
      b.vx = -Math.abs(b.vx) * 0.96
    }
    if (b.y - b.r < 0) {
      b.y = b.r
      b.vy = Math.abs(b.vy) * 0.96
    }
    if (b.y + b.r > H) {
      b.y = H - b.r
      b.vy = -Math.abs(b.vy) * 0.92
      bounces = bounces + 1
      if (soundOn && Math.abs(b.vy) > 90) {
        Raylib.playSound(220 + (b.r * 14), 0.05, "sine", 0.025)
      }
    }

    if (Raylib.checkCollisionCircleRec(b.x, b.y, b.r, paddleX, paddleY, paddleW, paddleH) && b.vy > 0) {
      b.y = paddleY - b.r
      b.vy = -Math.max(260, Math.abs(b.vy) * 1.03)
      let hitOffset = (b.x - (paddleX + paddleW / 2)) / (paddleW / 2)
      b.vx = b.vx + hitOffset * 140
      bounces = bounces + 1
      if (soundOn) {
        Raylib.playSound(520, 0.06, "triangle", 0.04)
      }
    }
  }

  Raylib.beginDrawing()
  Raylib.drawRectangleGradientV(0, 0, W, H, "#090f20", "#111b36")
  Raylib.drawGrid(20, 34, "rgba(99, 102, 241, 0.11)")

  if (attracting) {
    Raylib.drawCircleGradient(mx, my, 76, Raylib.fade(Raylib.CYAN, 0.25), Raylib.BLANK)
    Raylib.drawCircleLines(mx, my, 48, Raylib.fade(Raylib.CYAN, 0.5))
  }

  for (let mut i = 0; i < balls.length; i = i + 1) {
    let b = balls[i]
    Raylib.drawCircleGradient(b.x, b.y, b.r * 2.1, Raylib.fade(b.col, 0.32), Raylib.BLANK)
    Raylib.drawCircle(b.x, b.y, b.r, b.col)
    Raylib.drawCircle(b.x - b.r * 0.28, b.y - b.r * 0.28, b.r * 0.32, Raylib.fade(Raylib.WHITE, 0.55))
  }

  // Paddle
  Raylib.drawRectangleRounded(paddleX, paddleY, paddleW, paddleH, 0.6, Raylib.INDIGO)
  Raylib.drawRectangleRoundedLines(paddleX, paddleY, paddleW, paddleH, 0.6, 1.5, Raylib.CYAN)

  // HUD
  Raylib.drawRectangleRounded(12, 12, 238, 66, 0.2, "rgba(15, 23, 42, 0.78)")
  Raylib.drawFPS(24, 22)
  Raylib.drawText(concat("Orbs: ", to_string(balls.length)), 120, 22, 13, Raylib.RAYWHITE)
  Raylib.drawText(concat("Bounces: ", to_string(bounces)), 24, 42, 13, Raylib.CYAN)
  Raylib.drawText("Click: spawn | A/D: paddle | R: reset", 24, 60, 10, "#94a3b8")
  Raylib.endDrawing()
})
`,
};
