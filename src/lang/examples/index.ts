export * from "./types";
import { ExampleProgram } from "./types";

import { example01GadtEval } from "./01_gadt_eval";
import { example02ExistentialPack } from "./02_existential_pack";
import { example03HigherRank } from "./03_higher_rank";
import { example04RecordsMethods } from "./04_records_methods";
import { example05NestedModules } from "./05_nested_modules";
import { example06PatternMatching } from "./06_pattern_matching";
import { example07BetaShowcase } from "./07_beta_showcase";
import { example08WebDomVdom } from "./08_web_dom_vdom";
import { example09NodeServerApi } from "./09_node_server_api";
import { example10InteractiveTodoApp } from "./10_interactive_todo_app";
import { example11InteractiveCanvasSwarm } from "./11_interactive_canvas_swarm";
import { example12ScientificCalculator } from "./12_scientific_calculator";
import { example13MultiFileModules } from "./13_multi_file_modules";
import { example14RoyalBlackjackGadt } from "./14_royal_blackjack_gadt";
import { example15FfiConfetti } from "./15_ffi_confetti";
import { example16FfiLodash } from "./16_ffi_lodash";
import { example17FfiZod } from "./17_ffi_zod";
import { example18InteractiveGameOfLife } from "./18_interactive_game_of_life";
import { example19TrafficFsmNetwork } from "./19_traffic_fsm_network";
import { example20RayMarching3dSdf } from "./20_ray_marching_3d_sdf";
import { example21RetroChiptuneSynth } from "./21_retro_chiptune_synth";
import { example22StockTickerTechnicalIndicators } from "./22_stock_ticker_technical_indicators";
import { example23PathfindingDungeonMaze } from "./23_pathfinding_dungeon_maze";
import { example24BoidsFlockingEngine } from "./24_boids_flocking_engine";
import { example25RegexAutomataEngine } from "./25_regex_automata_engine";
import { example26LosslessDataCompression } from "./26_lossless_data_compression";
import { example27CryptographyEnigma } from "./27_cryptography_enigma";
import { example28SudokuGeneratorSolver } from "./28_sudoku_generator_solver";
import { example29LoopControlPrimeLab } from "./29_loop_control_prime_lab";
import { example30Chip8CpuEmulator } from "./30_chip8_cpu_emulator";
import { example31GTA3LibertyCity } from "./31_gta3_liberty_city";
import { example32Solitaire } from "./32_solitaire";
import { example33SwitchAndListComp } from "./33_switch_and_list_comp";
import { example34AriadneDiagnosticsShowcase } from "./34_ariadne_diagnostics_showcase";
import { example35SelfHostedCompiler } from "./35_self_hosted_compiler";
import { example36SchemeR5RS } from "./36_scheme_r5rs_continuations";
import { example37Minesweeper } from "./37_interactive_minesweeper";
import { example38Chess } from "./38_interactive_chess";
import { example39Pacman } from "./39_interactive_pacman";
import { example40Tetris } from "./40_interactive_tetris";
import { example41OutrunSynthwave } from "./41_interactive_outrun";
import { example42VideoPoker } from "./42_interactive_video_poker";
import { example43HigherOrderTypes } from "./43_higher_order_types";
import { example44MonadsDoWhere } from "./44_monads_do_where";
import { example45TypecheckerStressTest } from "./45_typechecker_stress_test";
import { example46MonadicStdlibSuite } from "./46_monadic_stdlib_suite";
import { example47AlgebraicGroupTypes } from "./47_algebraic_group_types";
import { example48UltimateLanguageTour } from "./48_ultimate_language_tour";
import { example49DocumentationComments } from "./49_documentation_comments";
import { example50InteractiveSpreadsheet } from "./50_interactive_spreadsheet";
import { example51ManifestAliasesAndGist } from "./51_manifest_aliases_and_gist";
import { example52ExportPrivacyAndModules } from "./52_export_privacy_and_modules";
import { example53PureSwitchLoopsRanges } from "./53_pure_switch_loops_ranges";
import { example54CoreIrLlvmParity } from "./54_core_ir_llvm_parity";
import { example55ExternFfiAndDomPreview } from "./55_extern_ffi_and_dom_preview";
import { example56RaylibBouncePlayground } from "./56_raylib_bounce_playground";
import { example57ImguiControlStudio } from "./57_imgui_control_studio";
import { example58RaylibImguiSceneEditor } from "./58_raylib_imgui_scene_editor";
import { example59AsyncFuturesFanout } from "./59_async_futures_fanout";
import { example60ParallelThreadsMapreduce } from "./60_parallel_threads_mapreduce";
import { example61ChannelProducerConsumer } from "./61_channel_producer_consumer";
import { example62SyncMutexAndAtomics } from "./62_sync_mutex_and_atomics";
import { example63ConcurrentWorkerPool } from "./63_concurrent_worker_pool";

export const EXAMPLES: ExampleProgram[] = [
  example01GadtEval,
  example02ExistentialPack,
  example03HigherRank,
  example04RecordsMethods,
  example05NestedModules,
  example06PatternMatching,
  example07BetaShowcase,
  example08WebDomVdom,
  example09NodeServerApi,
  example10InteractiveTodoApp,
  example11InteractiveCanvasSwarm,
  example12ScientificCalculator,
  example13MultiFileModules,
  example14RoyalBlackjackGadt,
  example15FfiConfetti,
  example16FfiLodash,
  example17FfiZod,
  example18InteractiveGameOfLife,
  example19TrafficFsmNetwork,
  example20RayMarching3dSdf,
  example21RetroChiptuneSynth,
  example22StockTickerTechnicalIndicators,
  example23PathfindingDungeonMaze,
  example24BoidsFlockingEngine,
  example25RegexAutomataEngine,
  example26LosslessDataCompression,
  example27CryptographyEnigma,
  example28SudokuGeneratorSolver,
  example29LoopControlPrimeLab,
  example30Chip8CpuEmulator,
  example31GTA3LibertyCity,
  example32Solitaire,
  example33SwitchAndListComp,
  example34AriadneDiagnosticsShowcase,
  example35SelfHostedCompiler,
  example36SchemeR5RS,
  example37Minesweeper,
  example38Chess,
  example39Pacman,
  example40Tetris,
  example41OutrunSynthwave,
  example42VideoPoker,
  example43HigherOrderTypes,
  example44MonadsDoWhere,
  example45TypecheckerStressTest,
  example46MonadicStdlibSuite,
  example47AlgebraicGroupTypes,
  example48UltimateLanguageTour,
  example49DocumentationComments,
  example50InteractiveSpreadsheet,
  example51ManifestAliasesAndGist,
  example52ExportPrivacyAndModules,
  example53PureSwitchLoopsRanges,
  example54CoreIrLlvmParity,
  example55ExternFfiAndDomPreview,
  example56RaylibBouncePlayground,
  example57ImguiControlStudio,
  example58RaylibImguiSceneEditor,
  example59AsyncFuturesFanout,
  example60ParallelThreadsMapreduce,
  example61ChannelProducerConsumer,
  example62SyncMutexAndAtomics,
  example63ConcurrentWorkerPool,
];

export {
  example01GadtEval,
  example02ExistentialPack,
  example03HigherRank,
  example04RecordsMethods,
  example05NestedModules,
  example06PatternMatching,
  example07BetaShowcase,
  example08WebDomVdom,
  example09NodeServerApi,
  example10InteractiveTodoApp,
  example11InteractiveCanvasSwarm,
  example12ScientificCalculator,
  example13MultiFileModules,
  example14RoyalBlackjackGadt,
  example15FfiConfetti,
  example16FfiLodash,
  example17FfiZod,
  example18InteractiveGameOfLife,
  example19TrafficFsmNetwork,
  example20RayMarching3dSdf,
  example21RetroChiptuneSynth,
  example22StockTickerTechnicalIndicators,
  example23PathfindingDungeonMaze,
  example24BoidsFlockingEngine,
  example25RegexAutomataEngine,
  example26LosslessDataCompression,
  example27CryptographyEnigma,
  example28SudokuGeneratorSolver,
  example29LoopControlPrimeLab,
  example30Chip8CpuEmulator,
  example31GTA3LibertyCity,
  example32Solitaire,
  example33SwitchAndListComp,
  example34AriadneDiagnosticsShowcase,
  example35SelfHostedCompiler,
  example36SchemeR5RS,
  example37Minesweeper,
  example38Chess,
  example39Pacman,
  example40Tetris,
  example41OutrunSynthwave,
  example42VideoPoker,
  example43HigherOrderTypes,
  example44MonadsDoWhere,
  example45TypecheckerStressTest,
  example46MonadicStdlibSuite,
  example47AlgebraicGroupTypes,
  example48UltimateLanguageTour,
  example49DocumentationComments,
  example50InteractiveSpreadsheet,
  example51ManifestAliasesAndGist,
  example52ExportPrivacyAndModules,
  example53PureSwitchLoopsRanges,
  example54CoreIrLlvmParity,
  example55ExternFfiAndDomPreview,
  example56RaylibBouncePlayground,
  example57ImguiControlStudio,
  example58RaylibImguiSceneEditor,
  example59AsyncFuturesFanout,
  example60ParallelThreadsMapreduce,
  example61ChannelProducerConsumer,
  example62SyncMutexAndAtomics,
  example63ConcurrentWorkerPool,
};
