// ============================================================================
// TypeLang Standard Library — Raylib & ImGui Type Definitions & Headless Eval
// Keeps checker.ts and evaluator.ts changes minimal and strictly aligned.
// ============================================================================

import {
  Type,
  PRIM_NUMBER,
  PRIM_STRING,
  PRIM_BOOLEAN,
  PRIM_VOID,
  freshTypeVar,
} from './types';
import type { TypeEnv } from './checker';
import type { RuntimeEnv } from './evaluator';

const fnType = (params: Array<[string, Type]>, returnType: Type): Type => ({
  kind: 'fun',
  params: params.map(([name, type]) => ({ name, type })),
  returnType,
});

const NUM_ARRAY: Type = { kind: 'tup', elements: [PRIM_NUMBER] };
const STR_ARRAY: Type = { kind: 'tup', elements: [PRIM_STRING] };

const mkEmptyTypeEnv = (): TypeEnv => ({
  vars: new Map(),
  mutVars: new Set(),
  gadts: new Map(),
  typeAliases: new Map(),
  modules: new Map(),
  exports: new Set(),
});

const mkEmptyRuntimeEnv = (): RuntimeEnv => ({
  vars: new Map(),
  modules: new Map(),
  exports: new Set(),
});

export function registerRaylibAndImGuiTypes(
  registerStdModule: (name: string, modEnv: TypeEnv) => void
): void {
  // ── Raylib ─────────────────────────────────────────────────────────────────
  const rl = mkEmptyTypeEnv();

  // Named color constants
  const colors = [
    'RAYWHITE', 'WHITE', 'BLACK', 'BLANK', 'RED', 'MAROON', 'ORANGE', 'GOLD',
    'YELLOW', 'LIME', 'GREEN', 'DARKGREEN', 'SKYBLUE', 'BLUE', 'DARKBLUE',
    'PURPLE', 'VIOLET', 'DARKPURPLE', 'PINK', 'MAGENTA', 'LIGHTGRAY', 'GRAY',
    'DARKGRAY', 'BROWN', 'BEIGE', 'SLATE', 'DARKSLATE', 'INDIGO', 'CYAN', 'EMERALD',
  ];
  for (const c of colors) rl.vars.set(c, PRIM_STRING);

  // Key & mouse constants
  const keyConsts = [
    'KEY_SPACE', 'KEY_ENTER', 'KEY_ESCAPE', 'KEY_BACKSPACE', 'KEY_TAB',
    'KEY_RIGHT', 'KEY_LEFT', 'KEY_DOWN', 'KEY_UP', 'KEY_SHIFT', 'KEY_CTRL',
    'KEY_W', 'KEY_A', 'KEY_S', 'KEY_D', 'KEY_Q', 'KEY_E', 'KEY_R',
    'KEY_Z', 'KEY_X', 'KEY_C', 'KEY_P',
    'MOUSE_LEFT', 'MOUSE_RIGHT', 'MOUSE_MIDDLE',
  ];
  for (const k of keyConsts) rl.vars.set(k, PRIM_NUMBER);

  // Color helpers
  rl.vars.set('color', fnType([['r', PRIM_NUMBER], ['g', PRIM_NUMBER], ['b', PRIM_NUMBER], ['a', PRIM_NUMBER]], PRIM_STRING));
  rl.vars.set('rgb', fnType([['r', PRIM_NUMBER], ['g', PRIM_NUMBER], ['b', PRIM_NUMBER]], PRIM_STRING));
  rl.vars.set('hexColor', fnType([['hex', PRIM_STRING]], PRIM_STRING));
  rl.vars.set('fade', fnType([['col', PRIM_STRING], ['alpha', PRIM_NUMBER]], PRIM_STRING));

  // Window & loop lifecycle
  rl.vars.set('initWindow', fnType([['width', PRIM_NUMBER], ['height', PRIM_NUMBER], ['title', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('closeWindow', fnType([], PRIM_VOID));
  rl.vars.set('isWindowReady', fnType([], PRIM_BOOLEAN));
  rl.vars.set('windowShouldClose', fnType([], PRIM_BOOLEAN));
  rl.vars.set('setTargetFPS', fnType([['fps', PRIM_NUMBER]], PRIM_VOID));
  rl.vars.set('getScreenWidth', fnType([], PRIM_NUMBER));
  rl.vars.set('getScreenHeight', fnType([], PRIM_NUMBER));
  rl.vars.set('getFrameTime', fnType([], PRIM_NUMBER));
  rl.vars.set('getFPS', fnType([], PRIM_NUMBER));
  rl.vars.set('getTime', fnType([], PRIM_NUMBER));
  rl.vars.set('getCanvas', { kind: 'poly', quantifiers: ['a'], type: fnType([], freshTypeVar('a')) });
  rl.vars.set('getContext', { kind: 'poly', quantifiers: ['a'], type: fnType([], freshTypeVar('a')) });
  rl.vars.set('beginDrawing', fnType([], PRIM_VOID));
  rl.vars.set('endDrawing', fnType([], PRIM_VOID));
  rl.vars.set('clearBackground', fnType([['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('runLoop', fnType([['updateFn', fnType([], PRIM_VOID)]], PRIM_VOID));

  // 2D camera
  rl.vars.set('beginMode2D', fnType([
    ['offsetX', PRIM_NUMBER], ['offsetY', PRIM_NUMBER],
    ['targetX', PRIM_NUMBER], ['targetY', PRIM_NUMBER],
    ['rotation', PRIM_NUMBER], ['zoom', PRIM_NUMBER],
  ], PRIM_VOID));
  rl.vars.set('endMode2D', fnType([], PRIM_VOID));

  // Shapes
  rl.vars.set('drawPixel', fnType([['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawLine', fnType([['x1', PRIM_NUMBER], ['y1', PRIM_NUMBER], ['x2', PRIM_NUMBER], ['y2', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawLineEx', fnType([['x1', PRIM_NUMBER], ['y1', PRIM_NUMBER], ['x2', PRIM_NUMBER], ['y2', PRIM_NUMBER], ['thick', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawRectangle', fnType([['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['w', PRIM_NUMBER], ['h', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawRectangleLines', fnType([['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['w', PRIM_NUMBER], ['h', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawRectangleRounded', fnType([['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['w', PRIM_NUMBER], ['h', PRIM_NUMBER], ['roundness', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawRectangleRoundedLines', fnType([['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['w', PRIM_NUMBER], ['h', PRIM_NUMBER], ['roundness', PRIM_NUMBER], ['thick', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawRectangleGradientV', fnType([['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['w', PRIM_NUMBER], ['h', PRIM_NUMBER], ['topCol', PRIM_STRING], ['bottomCol', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawRectangleGradientH', fnType([['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['w', PRIM_NUMBER], ['h', PRIM_NUMBER], ['leftCol', PRIM_STRING], ['rightCol', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawCircle', fnType([['cx', PRIM_NUMBER], ['cy', PRIM_NUMBER], ['r', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawCircleLines', fnType([['cx', PRIM_NUMBER], ['cy', PRIM_NUMBER], ['r', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawCircleGradient', fnType([['cx', PRIM_NUMBER], ['cy', PRIM_NUMBER], ['r', PRIM_NUMBER], ['innerCol', PRIM_STRING], ['outerCol', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawEllipse', fnType([['cx', PRIM_NUMBER], ['cy', PRIM_NUMBER], ['rx', PRIM_NUMBER], ['ry', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawRing', fnType([['cx', PRIM_NUMBER], ['cy', PRIM_NUMBER], ['innerR', PRIM_NUMBER], ['outerR', PRIM_NUMBER], ['startDeg', PRIM_NUMBER], ['endDeg', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawTriangle', fnType([['x1', PRIM_NUMBER], ['y1', PRIM_NUMBER], ['x2', PRIM_NUMBER], ['y2', PRIM_NUMBER], ['x3', PRIM_NUMBER], ['y3', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawTriangleLines', fnType([['x1', PRIM_NUMBER], ['y1', PRIM_NUMBER], ['x2', PRIM_NUMBER], ['y2', PRIM_NUMBER], ['x3', PRIM_NUMBER], ['y3', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawPoly', fnType([['cx', PRIM_NUMBER], ['cy', PRIM_NUMBER], ['sides', PRIM_NUMBER], ['r', PRIM_NUMBER], ['rotDeg', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawPolyLines', fnType([['cx', PRIM_NUMBER], ['cy', PRIM_NUMBER], ['sides', PRIM_NUMBER], ['r', PRIM_NUMBER], ['rotDeg', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawGrid', fnType([['slices', PRIM_NUMBER], ['spacing', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));

  // Text
  rl.vars.set('drawText', fnType([['text', PRIM_STRING], ['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['fontSize', PRIM_NUMBER], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('drawTextEx', fnType([['text', PRIM_STRING], ['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['fontSize', PRIM_NUMBER], ['fontFamily', PRIM_STRING], ['col', PRIM_STRING]], PRIM_VOID));
  rl.vars.set('measureText', fnType([['text', PRIM_STRING], ['fontSize', PRIM_NUMBER]], PRIM_NUMBER));
  rl.vars.set('drawFPS', fnType([['x', PRIM_NUMBER], ['y', PRIM_NUMBER]], PRIM_VOID));

  // Input
  rl.vars.set('isKeyDown', fnType([['key', PRIM_NUMBER]], PRIM_BOOLEAN));
  rl.vars.set('isKeyPressed', fnType([['key', PRIM_NUMBER]], PRIM_BOOLEAN));
  rl.vars.set('isKeyReleased', fnType([['key', PRIM_NUMBER]], PRIM_BOOLEAN));
  rl.vars.set('getKeyPressed', fnType([], PRIM_NUMBER));
  rl.vars.set('getCharPressed', fnType([], PRIM_STRING));
  rl.vars.set('isMouseButtonDown', fnType([['button', PRIM_NUMBER]], PRIM_BOOLEAN));
  rl.vars.set('isMouseButtonPressed', fnType([['button', PRIM_NUMBER]], PRIM_BOOLEAN));
  rl.vars.set('isMouseButtonReleased', fnType([['button', PRIM_NUMBER]], PRIM_BOOLEAN));
  rl.vars.set('getMouseX', fnType([], PRIM_NUMBER));
  rl.vars.set('getMouseY', fnType([], PRIM_NUMBER));
  rl.vars.set('getMouseDeltaX', fnType([], PRIM_NUMBER));
  rl.vars.set('getMouseDeltaY', fnType([], PRIM_NUMBER));
  rl.vars.set('getMouseWheelMove', fnType([], PRIM_NUMBER));

  // Collisions
  rl.vars.set('checkCollisionRecs', fnType([
    ['x1', PRIM_NUMBER], ['y1', PRIM_NUMBER], ['w1', PRIM_NUMBER], ['h1', PRIM_NUMBER],
    ['x2', PRIM_NUMBER], ['y2', PRIM_NUMBER], ['w2', PRIM_NUMBER], ['h2', PRIM_NUMBER],
  ], PRIM_BOOLEAN));
  rl.vars.set('checkCollisionCircles', fnType([
    ['x1', PRIM_NUMBER], ['y1', PRIM_NUMBER], ['r1', PRIM_NUMBER],
    ['x2', PRIM_NUMBER], ['y2', PRIM_NUMBER], ['r2', PRIM_NUMBER],
  ], PRIM_BOOLEAN));
  rl.vars.set('checkCollisionCircleRec', fnType([
    ['cx', PRIM_NUMBER], ['cy', PRIM_NUMBER], ['r', PRIM_NUMBER],
    ['rx', PRIM_NUMBER], ['ry', PRIM_NUMBER], ['rw', PRIM_NUMBER], ['rh', PRIM_NUMBER],
  ], PRIM_BOOLEAN));
  rl.vars.set('checkCollisionPointRec', fnType([
    ['px', PRIM_NUMBER], ['py', PRIM_NUMBER],
    ['rx', PRIM_NUMBER], ['ry', PRIM_NUMBER], ['rw', PRIM_NUMBER], ['rh', PRIM_NUMBER],
  ], PRIM_BOOLEAN));
  rl.vars.set('checkCollisionPointCircle', fnType([
    ['px', PRIM_NUMBER], ['py', PRIM_NUMBER],
    ['cx', PRIM_NUMBER], ['cy', PRIM_NUMBER], ['r', PRIM_NUMBER],
  ], PRIM_BOOLEAN));

  // Audio
  rl.vars.set('playSound', fnType([['freq', PRIM_NUMBER], ['duration', PRIM_NUMBER], ['waveType', PRIM_STRING], ['volume', PRIM_NUMBER]], PRIM_VOID));

  for (const name of rl.vars.keys()) rl.exports.add(name);
  registerStdModule('Raylib', rl);

  // ── ImGui ──────────────────────────────────────────────────────────────────
  const ig = mkEmptyTypeEnv();
  ig.vars.set('init', fnType([['width', PRIM_NUMBER], ['height', PRIM_NUMBER], ['title', PRIM_STRING]], PRIM_VOID));
  ig.vars.set('newFrame', fnType([], PRIM_VOID));
  ig.vars.set('begin', fnType([['title', PRIM_STRING], ['x', PRIM_NUMBER], ['y', PRIM_NUMBER], ['w', PRIM_NUMBER], ['h', PRIM_NUMBER]], PRIM_BOOLEAN));
  ig.vars.set('end', fnType([], PRIM_VOID));
  ig.vars.set('render', fnType([], PRIM_VOID));
  ig.vars.set('runLoop', fnType([['drawFn', fnType([], PRIM_VOID)]], PRIM_VOID));
  ig.vars.set('setTheme', fnType([['name', PRIM_STRING]], PRIM_VOID));
  ig.vars.set('getTheme', fnType([], PRIM_STRING));
  ig.vars.set('wantCaptureMouse', fnType([], PRIM_BOOLEAN));
  ig.vars.set('wantCaptureKeyboard', fnType([], PRIM_BOOLEAN));
  ig.vars.set('isItemHovered', fnType([], PRIM_BOOLEAN));

  // Layout
  ig.vars.set('sameLine', fnType([['gap', PRIM_NUMBER]], PRIM_VOID));
  ig.vars.set('spacing', fnType([['px', PRIM_NUMBER]], PRIM_VOID));
  ig.vars.set('indent', fnType([['px', PRIM_NUMBER]], PRIM_VOID));
  ig.vars.set('unindent', fnType([['px', PRIM_NUMBER]], PRIM_VOID));
  ig.vars.set('columns', fnType([['count', PRIM_NUMBER]], PRIM_VOID));
  ig.vars.set('nextColumn', fnType([], PRIM_VOID));
  ig.vars.set('separator', fnType([], PRIM_VOID));

  // Display
  ig.vars.set('text', fnType([['label', PRIM_STRING]], PRIM_VOID));
  ig.vars.set('textColored', fnType([['label', PRIM_STRING], ['col', PRIM_STRING]], PRIM_VOID));
  ig.vars.set('textDisabled', fnType([['label', PRIM_STRING]], PRIM_VOID));
  ig.vars.set('textWrapped', fnType([['label', PRIM_STRING]], PRIM_VOID));
  ig.vars.set('bulletText', fnType([['label', PRIM_STRING]], PRIM_VOID));
  ig.vars.set('labelText', fnType([['label', PRIM_STRING], ['value', PRIM_STRING]], PRIM_VOID));
  ig.vars.set('progressBar', fnType([['fraction', PRIM_NUMBER], ['label', PRIM_STRING]], PRIM_VOID));

  // Widgets
  ig.vars.set('button', fnType([['label', PRIM_STRING]], PRIM_BOOLEAN));
  ig.vars.set('smallButton', fnType([['label', PRIM_STRING]], PRIM_BOOLEAN));
  ig.vars.set('coloredButton', fnType([['label', PRIM_STRING], ['col', PRIM_STRING]], PRIM_BOOLEAN));
  ig.vars.set('checkbox', fnType([['label', PRIM_STRING], ['checked', PRIM_BOOLEAN]], PRIM_BOOLEAN));
  ig.vars.set('radioButton', fnType([['label', PRIM_STRING], ['active', PRIM_BOOLEAN]], PRIM_BOOLEAN));
  ig.vars.set('sliderFloat', fnType([['label', PRIM_STRING], ['value', PRIM_NUMBER], ['min', PRIM_NUMBER], ['max', PRIM_NUMBER]], PRIM_NUMBER));
  ig.vars.set('sliderInt', fnType([['label', PRIM_STRING], ['value', PRIM_NUMBER], ['min', PRIM_NUMBER], ['max', PRIM_NUMBER]], PRIM_NUMBER));
  ig.vars.set('dragFloat', fnType([['label', PRIM_STRING], ['value', PRIM_NUMBER], ['speed', PRIM_NUMBER], ['min', PRIM_NUMBER], ['max', PRIM_NUMBER]], PRIM_NUMBER));
  ig.vars.set('inputText', fnType([['label', PRIM_STRING], ['text', PRIM_STRING]], PRIM_STRING));
  ig.vars.set('combo', fnType([['label', PRIM_STRING], ['currentIdx', PRIM_NUMBER], ['items', STR_ARRAY]], PRIM_NUMBER));
  ig.vars.set('colorEdit', fnType([['label', PRIM_STRING], ['colorHex', PRIM_STRING]], PRIM_STRING));
  ig.vars.set('collapsingHeader', fnType([['label', PRIM_STRING], ['defaultOpen', PRIM_BOOLEAN]], PRIM_BOOLEAN));
  ig.vars.set('tabBar', fnType([['id', PRIM_STRING], ['tabs', STR_ARRAY], ['activeIdx', PRIM_NUMBER]], PRIM_NUMBER));
  ig.vars.set('plotLines', fnType([['label', PRIM_STRING], ['values', NUM_ARRAY], ['min', PRIM_NUMBER], ['max', PRIM_NUMBER], ['height', PRIM_NUMBER]], PRIM_VOID));
  ig.vars.set('plotHistogram', fnType([['label', PRIM_STRING], ['values', NUM_ARRAY], ['min', PRIM_NUMBER], ['max', PRIM_NUMBER], ['height', PRIM_NUMBER]], PRIM_VOID));

  for (const name of ig.vars.keys()) ig.exports.add(name);
  registerStdModule('ImGui', ig);
}

export const RAYLIB_COLORS: Record<string, string> = {
  RAYWHITE: '#f5f5f5', WHITE: '#ffffff', BLACK: '#000000', BLANK: 'rgba(0,0,0,0)',
  RED: '#e62937', MAROON: '#be2137', ORANGE: '#ffa100', GOLD: '#ffcc00',
  YELLOW: '#fdf900', LIME: '#00e430', GREEN: '#009e2f', DARKGREEN: '#00752c',
  SKYBLUE: '#66bfff', BLUE: '#0079f1', DARKBLUE: '#0052ac', PURPLE: '#c87aff',
  VIOLET: '#873cbe', DARKPURPLE: '#701f7e', PINK: '#ff6dc2', MAGENTA: '#ff00ff',
  LIGHTGRAY: '#c8c8c8', GRAY: '#828282', DARKGRAY: '#505050', BROWN: '#7f6a4f',
  BEIGE: '#d3b083', SLATE: '#1e293b', DARKSLATE: '#0f172a', INDIGO: '#6366f1',
  CYAN: '#22d3ee', EMERALD: '#34d399',
};

export const RAYLIB_KEYS: Record<string, number> = {
  KEY_SPACE: 32, KEY_ENTER: 257, KEY_ESCAPE: 256, KEY_BACKSPACE: 259, KEY_TAB: 258,
  KEY_RIGHT: 262, KEY_LEFT: 263, KEY_DOWN: 264, KEY_UP: 265, KEY_SHIFT: 340, KEY_CTRL: 341,
  KEY_W: 87, KEY_A: 65, KEY_S: 83, KEY_D: 68, KEY_Q: 81, KEY_E: 69, KEY_R: 82,
  KEY_Z: 90, KEY_X: 88, KEY_C: 67, KEY_P: 80,
  MOUSE_LEFT: 0, MOUSE_RIGHT: 2, MOUSE_MIDDLE: 1,
};

export const RAYLIB_COLOR_CONSTANTS: Record<string, string> = Object.fromEntries(
  Object.entries(RAYLIB_COLORS).map(([k, v]) => [`Raylib_${k}`, v])
);

export const RAYLIB_KEY_CONSTANTS: Record<string, number> = Object.fromEntries(
  Object.entries(RAYLIB_KEYS).map(([k, v]) => [`Raylib_${k}`, v])
);

export function registerRaylibAndImGuiRuntime(
  registerStdModule: (name: string, modEnv: RuntimeEnv) => void,
  stdout: string[]
): void {
  let width = 800;
  let height = 450;
  let ready = false;
  let themeName = 'indigo';

  const clampByte = (v: any) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
  const mkColor = (r: any, g: any, b: any, a: any = 255) => {
    const al = Math.max(0, Math.min(1, Number(a) / 255));
    return al >= 0.999
      ? `rgb(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)})`
      : `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${al.toFixed(3)})`;
  };

  const rl = mkEmptyRuntimeEnv();
  for (const [k, v] of Object.entries(RAYLIB_COLORS)) rl.vars.set(k, v);
  for (const [k, v] of Object.entries(RAYLIB_KEYS)) rl.vars.set(k, v);

  const noop = () => null;
  rl.vars.set('color', (r: any, g: any, b: any, a: any = 255) => mkColor(r, g, b, a));
  rl.vars.set('rgb', (r: any, g: any, b: any) => mkColor(r, g, b, 255));
  rl.vars.set('hexColor', (h: any) => String(h || '#ffffff'));
  rl.vars.set('fade', (c: any, _a: any) => String(c || '#ffffff'));
  rl.vars.set('initWindow', (w: any, h: any, title: any) => {
    width = Number(w) || 800;
    height = Number(h) || 450;
    ready = true;
    stdout.push(`[Raylib] initWindow(${width}, ${height}, "${String(title ?? 'TypeLang')}")\n`);
    return null;
  });
  rl.vars.set('closeWindow', () => { ready = false; return null; });
  rl.vars.set('isWindowReady', () => ready);
  rl.vars.set('windowShouldClose', () => true);
  rl.vars.set('setTargetFPS', noop);
  rl.vars.set('getScreenWidth', () => width);
  rl.vars.set('getScreenHeight', () => height);
  rl.vars.set('getFrameTime', () => 1 / 60);
  rl.vars.set('getFPS', () => 60);
  rl.vars.set('getTime', () => 0);
  rl.vars.set('getCanvas', noop);
  rl.vars.set('getContext', noop);
  rl.vars.set('beginDrawing', noop);
  rl.vars.set('endDrawing', noop);
  rl.vars.set('clearBackground', noop);
  rl.vars.set('runLoop', (fn: any) => {
    if (typeof fn === 'function') fn();
    return null;
  });
  rl.vars.set('beginMode2D', noop);
  rl.vars.set('endMode2D', noop);
  for (const fnName of [
    'drawPixel', 'drawLine', 'drawLineEx', 'drawRectangle', 'drawRectangleLines',
    'drawRectangleRounded', 'drawRectangleRoundedLines', 'drawRectangleGradientV',
    'drawRectangleGradientH', 'drawCircle', 'drawCircleLines', 'drawCircleGradient',
    'drawEllipse', 'drawRing', 'drawTriangle', 'drawTriangleLines', 'drawPoly',
    'drawPolyLines', 'drawGrid', 'drawText', 'drawTextEx', 'drawFPS', 'playSound',
  ]) {
    rl.vars.set(fnName, noop);
  }
  rl.vars.set('measureText', (s: any, sz: any) => String(s || '').length * (Number(sz) || 14) * 0.6);
  for (const fnName of [
    'isKeyDown', 'isKeyPressed', 'isKeyReleased',
    'isMouseButtonDown', 'isMouseButtonPressed', 'isMouseButtonReleased',
  ]) {
    rl.vars.set(fnName, () => false);
  }
  rl.vars.set('getKeyPressed', () => 0);
  rl.vars.set('getCharPressed', () => '');
  rl.vars.set('getMouseX', () => 0);
  rl.vars.set('getMouseY', () => 0);
  rl.vars.set('getMouseDeltaX', () => 0);
  rl.vars.set('getMouseDeltaY', () => 0);
  rl.vars.set('getMouseWheelMove', () => 0);
  rl.vars.set('checkCollisionRecs', (x1: number, y1: number, w1: number, h1: number, x2: number, y2: number, w2: number, h2: number) =>
    x1 < x2 + w2 && x1 + w1 > x2 && y1 < y2 + h2 && y1 + h1 > y2);
  rl.vars.set('checkCollisionCircles', (x1: number, y1: number, r1: number, x2: number, y2: number, r2: number) => {
    const dx = x2 - x1; const dy = y2 - y1;
    return dx * dx + dy * dy <= (r1 + r2) * (r1 + r2);
  });
  rl.vars.set('checkCollisionCircleRec', (cx: number, cy: number, r: number, rx: number, ry: number, rw: number, rh: number) => {
    const nx = Math.max(rx, Math.min(cx, rx + rw));
    const ny = Math.max(ry, Math.min(cy, ry + rh));
    const dx = cx - nx; const dy = cy - ny;
    return dx * dx + dy * dy <= r * r;
  });
  rl.vars.set('checkCollisionPointRec', (px: number, py: number, rx: number, ry: number, rw: number, rh: number) =>
    px >= rx && px <= rx + rw && py >= ry && py <= ry + rh);
  rl.vars.set('checkCollisionPointCircle', (px: number, py: number, cx: number, cy: number, r: number) => {
    const dx = px - cx; const dy = py - cy;
    return dx * dx + dy * dy <= r * r;
  });

  for (const name of rl.vars.keys()) rl.exports.add(name);
  registerStdModule('Raylib', rl);

  const ig = mkEmptyRuntimeEnv();
  ig.vars.set('init', (w: any, h: any, title: any) => {
    width = Number(w) || 800;
    height = Number(h) || 500;
    ready = true;
    stdout.push(`[ImGui] init(${width}, ${height}, "${String(title ?? 'TypeLang ImGui')}")\n`);
    return null;
  });
  ig.vars.set('newFrame', noop);
  ig.vars.set('begin', () => true);
  ig.vars.set('end', noop);
  ig.vars.set('render', noop);
  ig.vars.set('runLoop', (fn: any) => { if (typeof fn === 'function') fn(); return null; });
  ig.vars.set('setTheme', (t: any) => { themeName = String(t || 'indigo'); return null; });
  ig.vars.set('getTheme', () => themeName);
  ig.vars.set('wantCaptureMouse', () => false);
  ig.vars.set('wantCaptureKeyboard', () => false);
  ig.vars.set('isItemHovered', () => false);
  for (const fnName of [
    'sameLine', 'spacing', 'indent', 'unindent', 'columns', 'nextColumn', 'separator',
    'text', 'textColored', 'textDisabled', 'textWrapped', 'bulletText', 'labelText',
    'progressBar', 'plotLines', 'plotHistogram',
  ]) {
    ig.vars.set(fnName, noop);
  }
  ig.vars.set('button', () => false);
  ig.vars.set('smallButton', () => false);
  ig.vars.set('coloredButton', () => false);
  ig.vars.set('checkbox', (_l: any, checked: any) => Boolean(checked));
  ig.vars.set('radioButton', () => false);
  ig.vars.set('sliderFloat', (_l: any, v: any) => Number(v) || 0);
  ig.vars.set('sliderInt', (_l: any, v: any) => Math.round(Number(v) || 0));
  ig.vars.set('dragFloat', (_l: any, v: any) => Number(v) || 0);
  ig.vars.set('inputText', (_l: any, t: any) => String(t ?? ''));
  ig.vars.set('combo', (_l: any, idx: any) => Math.round(Number(idx) || 0));
  ig.vars.set('colorEdit', (_l: any, c: any) => String(c ?? '#6366f1'));
  ig.vars.set('collapsingHeader', (_l: any, defOpen: any) => Boolean(defOpen));
  ig.vars.set('tabBar', (_id: any, _tabs: any, idx: any) => Math.round(Number(idx) || 0));

  for (const name of ig.vars.keys()) ig.exports.add(name);
  registerStdModule('ImGui', ig);
}
