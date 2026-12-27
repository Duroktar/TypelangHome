import { ExampleProgram } from './types';
import { VirtualSystemHost } from '../vfs';
import { stringifyLockfile } from '../manifest';

const GIST_LIB_CODE = `// Remote GitHub Gist module: gist.github.com/typelang-demos/vec2-utils
export type Vec2 = { x: number, y: number }

export function vec2(x: number, y: number): Vec2 {
  { x: x, y: y }
}

export function scale(v: Vec2, factor: number): Vec2 {
  { x: v.x * factor, y: v.y * factor }
}

export function dot(a: Vec2, b: Vec2): number {
  a.x * b.x + a.y * b.y
}
`;

const GIST_MANIFEST = `# Manifest inside Gist repository
name = "vec2-utils"
version = "1.0.0"
entry = "lib.tl"
`;

function computeGistLockfile(): string {
  const host = new VirtualSystemHost({}, null);
  host.writeFile('/pkg/typelang.toml', GIST_MANIFEST);
  host.writeFile('/pkg/lib.tl', GIST_LIB_CODE);
  const integrity = host.computeDirectorySha256('/pkg');
  return stringifyLockfile({
    version: 1,
    packages: {
      'gist.github.com/typelang-demos/vec2-utils': {
        canonical: 'gist.github.com/typelang-demos/vec2-utils',
        url: 'https://gist.github.com/typelang-demos/vec2-utils.git',
        requestedRef: 'main',
        commit: '9f8e7d6c5b4a32109f8e7d6c5b4a32109f8e7d6c',
        integrity,
      },
    },
  });
}

const JSONC_MANIFEST = `// TypeLang JSONC Project Manifest (comments and trailing commas supported)
{
  "name": "manifest-gist-showcase",
  "version": "0.1.0",
  "entry": "src/main.tl",
  "vendor": true,
  "paths": {
    "@/*": "src/*", // Clean root-relative path alias
  },
  "dependencies": {
    // Pre-vendored demo Gist snapshot (replace with a real public GitHub repo or Gist URL to pull remote updates)
    "VecGist": "gist.github.com/typelang-demos/vec2-utils@main",
  },
}
`;

const PHYSICS_CODE = `import { Vec2, vec2, scale, dot } from "VecGist";

export function impulseEnergy(velocity: Vec2, mass: number): number {
  let momentum = scale(velocity, mass);
  dot(momentum, velocity)
}

export function launchVector(dx: number, dy: number): Vec2 {
  vec2(dx, dy)
}
`;

const MAIN_CODE = `import { Vec2, vec2, dot } from "VecGist";
import { launchVector, impulseEnergy } from "@/models/physics";

let v1 = launchVector(3, 4);
let v2: Vec2 = vec2(2, 5);

println("=== Manifest, @/ Aliases & Vendored Gist ===");
println(concat("Dot product = ", to_string(dot(v1, v2))));
println(concat("Impulse energy = ", to_string(impulseEnergy(v1, 2))));
`;

export const example51ManifestAliasesAndGist: ExampleProgram = {
  id: 'manifest_aliases_and_gist',
  name: '51. Manifest, @/* Aliases & Vendored Gist',
  category: 'Advanced Modules',
  description: 'Multi-file TypeLang project using a commented typelang.jsonc manifest, @/* path aliases, typelang.lock SHA-256 verification, and a vendored GitHub Gist module.',
  verificationKind: 'console',
  expectedStdout: [
    '=== Manifest, @/ Aliases & Vendored Gist ===',
    'Dot product = 26',
    'Impulse energy = 50',
  ],
  files: [
    { name: 'typelang.jsonc', content: JSONC_MANIFEST },
    { name: 'typelang.lock', content: computeGistLockfile() },
    { name: 'vendor/gist.github.com/typelang-demos/vec2-utils/typelang.toml', content: GIST_MANIFEST },
    { name: 'vendor/gist.github.com/typelang-demos/vec2-utils/lib.tl', content: GIST_LIB_CODE },
    { name: 'src/models/physics.tl', content: PHYSICS_CODE },
    { name: 'src/main.tl', content: MAIN_CODE },
  ],
  code: MAIN_CODE,
};
