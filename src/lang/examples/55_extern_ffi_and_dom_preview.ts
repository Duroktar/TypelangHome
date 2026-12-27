import { ExampleProgram } from './types';

export const example55ExternFfiAndDomPreview: ExampleProgram = {
  id: 'extern_ffi_and_dom_preview',
  name: '55. Extern FFI & Live DOM Telemetry',
  category: 'Web & FFI',
  description: 'Combines typed extern host module declarations with algebraic UI state machines rendered cleanly via VDOM.',
  verificationKind: 'dom',
  code: `// 55. Extern FFI & Live DOM Telemetry
import DOM.{ h, mount }

extern module "performance-host" as PerfHost {
  function now(): number
}

type BuildPhase =
  | Idle: BuildPhase
  | Running(step: number, label: string): BuildPhase
  | Ready(modules: number, elapsedMs: number): BuildPhase

let mut currentPhase: BuildPhase = Idle;
let mut runCount: number = 0;

function phaseLabel(phase: BuildPhase): string {
  match (phase) {
    Idle => "Idle"
    Running(step, lbl) => concat("Step ", concat(to_string(step), concat(": ", lbl)))
    Ready(mods, ms) => concat("Ready (", concat(to_string(mods), concat(" modules, ", concat(to_string(ms), " ms)"))))
  }
}

function advanceBuild() {
  runCount += 1;
  currentPhase = match (currentPhase) {
    Idle => Running(1, "Type-checking multi-file graph")
    Running(1, _) => Running(2, "Lowering to Core IR & LLVM SSA")
    Running(_, _) => Ready(4, 12 + runCount)
    Ready(_, _) => Idle
  };
  renderUI();
}

function renderUI() {
  let card = h("div", { className: "p-6 bg-slate-900 border border-slate-800 rounded-2xl max-w-lg mx-auto space-y-4 text-slate-200" }, [
    h("div", { className: "space-y-1" }, [
      h("h2", { className: "text-lg font-bold text-indigo-300" }, "Extern FFI & Compiler Pipeline"),
      h("p", { className: "text-xs text-slate-400" }, "Typed GADT state machine paired with VDOM live updates.")
    ]),
    h("div", { className: "p-4 bg-slate-950 border border-slate-800 rounded-xl flex items-center justify-between" }, [
      h("span", { className: "text-xs font-mono text-slate-400" }, "Current Stage"),
      h("span", { className: "text-sm font-mono font-semibold text-emerald-300" }, phaseLabel(currentPhase))
    ]),
    h("button", {
      onClick: fn(_e: any) { advanceBuild(); },
      className: "w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer transition"
    }, "Advance Build Stage")
  ]);
  mount("app-root", card);
}

renderUI();
println("Extern FFI & DOM telemetry initialized.");
`,
};
