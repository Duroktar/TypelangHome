import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from 'vscode-languageclient/node.js';

let client: LanguageClient;

const MANIFEST_NAMES = ['typelang.toml', 'typelang.jsonc', 'typelang.json'];

function hasProjectManifest(folderPath: string): boolean {
  return MANIFEST_NAMES.some(name => fs.existsSync(path.join(folderPath, name)));
}

class TypeLangDebugConfigurationProvider implements vscode.DebugConfigurationProvider {
  provideDebugConfigurations(folder: vscode.WorkspaceFolder | undefined): vscode.DebugConfiguration[] {
    const configs: vscode.DebugConfiguration[] = [
      {
        type: 'typelang',
        request: 'launch',
        name: 'TypeLang: Debug Active File',
        program: '${file}',
        cwd: folder ? '${workspaceFolder}' : undefined,
        stopOnEntry: false,
      },
    ];
    if (folder) {
      configs.push({
        type: 'typelang',
        request: 'launch',
        name: 'TypeLang: Debug Project Entry',
        projectRoot: '${workspaceFolder}',
        cwd: '${workspaceFolder}',
        stopOnEntry: false,
      });
    }
    return configs;
  }

  resolveDebugConfiguration(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration
  ): vscode.ProviderResult<vscode.DebugConfiguration> {
    const editor = vscode.window.activeTextEditor;
    const isActiveTypeLang = editor && editor.document.languageId === 'typelang';

    // Handle F5 with no launch.json or an empty launch configuration
    if (!config.type && !config.request && !config.name) {
      if (isActiveTypeLang) {
        config.type = 'typelang';
        config.request = 'launch';
        config.name = 'TypeLang: Debug Active File';
        config.program = editor.document.uri.fsPath;
        config.cwd = folder?.uri.fsPath ?? path.dirname(editor.document.uri.fsPath);
        config.stopOnEntry = false;
      } else if (folder && hasProjectManifest(folder.uri.fsPath)) {
        config.type = 'typelang';
        config.request = 'launch';
        config.name = 'TypeLang: Debug Project Entry';
        config.projectRoot = folder.uri.fsPath;
        config.cwd = folder.uri.fsPath;
        config.stopOnEntry = false;
      }
    }

    if (!config.program && !config.projectRoot) {
      if (isActiveTypeLang) {
        config.program = editor.document.uri.fsPath;
      } else if (folder && hasProjectManifest(folder.uri.fsPath)) {
        config.projectRoot = folder.uri.fsPath;
      } else {
        return vscode.window
          .showInformationMessage('Open a TypeLang (.tl) file or project to start debugging.')
          .then(() => undefined);
      }
    }

    if (!config.cwd) {
      config.cwd =
        folder?.uri.fsPath ??
        (typeof config.program === 'string' && path.isAbsolute(config.program)
          ? path.dirname(config.program)
          : process.cwd());
    }

    return config;
  }
}

export function activate(context: vscode.ExtensionContext) {
  // The server is implemented in Node.js
  const serverModule = context.asAbsolutePath(path.join('dist', 'server.cjs'));

  // If the extension is launched in debug mode, then the debug server options are used
  // Otherwise the run options are used
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: ['--nolazy', '--inspect=6009'] },
    },
  };

  const readCompilerConfig = () => {
    const cfg = vscode.workspace.getConfiguration('typelang');
    return {
      compiler: {
        engine: cfg.get<'typescript' | 'native'>('compiler.engine', 'typescript'),
        nativePath: cfg.get<string>('compiler.nativePath', ''),
        fallbackToTypeScript: cfg.get<boolean>('compiler.fallbackToTypeScript', true),
      },
    };
  };

  // Options to control the language client
  const clientOptions: LanguageClientOptions = {
    // Register the client for TypeLang documents
    documentSelector: [{ scheme: 'file', language: 'typelang' }],
    initializationOptions: readCompilerConfig(),
    synchronize: {
      // Notify the server about TypeLang source, manifest, and configuration changes
      configurationSection: 'typelang',
      fileEvents: vscode.workspace.createFileSystemWatcher('**/*.{tl,toml,jsonc,lock}'),
    },
  };

  // Create the language client and start the client.
  client = new LanguageClient(
    'typelang',
    'TypeLang Language Server',
    serverOptions,
    clientOptions
  );

  // Status bar switcher allowing instant swapping between TypeScript and Native compiler engines.
  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  statusBarItem.command = 'typelang.selectCompilerEngine';
  const updateStatusBar = async () => {
    const cfg = readCompilerConfig().compiler;
    let label = cfg.engine === 'native' ? '$(rocket) TypeLang: Native' : '$(zap) TypeLang: TS';
    let tooltip =
      cfg.engine === 'native'
        ? 'Active compiler engine: Native (LLVM/Clang). Click to switch.'
        : 'Active compiler engine: TypeScript (Original). Click to switch.';

    if (client && client.isRunning()) {
      try {
        const status = await client.sendRequest<{
          requested: string;
          effective: string;
          nativeBinary: string | null;
          nativeAvailable: boolean;
          fallbackReason: string | null;
        }>('typelang/getEngineStatus');
        if (status.requested === 'native' && status.effective === 'typescript') {
          label = '$(warning) TypeLang: Native→TS';
          tooltip = status.fallbackReason || 'Native binary unavailable; using TypeScript fallback. Click to switch.';
        } else if (status.effective === 'native' && status.nativeBinary) {
          tooltip = `Active compiler engine: Native (${status.nativeBinary}). Click to switch.`;
        }
      } catch {
        // Keep config-derived label while LSP starts up
      }
    }
    statusBarItem.text = label;
    statusBarItem.tooltip = tooltip;
    statusBarItem.show();
  };

  const applyEngineSelection = async (nextEngine: 'typescript' | 'native') => {
    const cfg = vscode.workspace.getConfiguration('typelang');
    await cfg.update('compiler.engine', nextEngine, vscode.ConfigurationTarget.Workspace);
    const updated = readCompilerConfig();
    if (client && client.isRunning()) {
      try {
        const res = await client.sendRequest<{
          effective: string;
          fallbackReason: string | null;
        }>('typelang/setEngine', updated);
        if (res.fallbackReason && nextEngine === 'native') {
          const action = await vscode.window.showWarningMessage(
            res.fallbackReason,
            'Install / Configure Native Compiler'
          );
          if (action === 'Install / Configure Native Compiler') {
            await vscode.commands.executeCommand('typelang.installNativeCompiler');
          }
        } else {
          vscode.window.showInformationMessage(
            `TypeLang compiler engine switched to ${nextEngine === 'native' ? 'Native (LLVM/Clang)' : 'TypeScript'}.`
          );
        }
      } catch {
        // Will pick up via onDidChangeConfiguration
      }
    }
    await updateStatusBar();
  };

  const installOrConfigureNativeCompiler = async () => {
    const pick = await vscode.window.showQuickPick(
      [
        {
          label: 'Download prebuilt binary (SHA-256 verified)',
          detail: 'Downloads typelang-native from a TypeLang Downloads server into ~/.local/bin.',
          action: 'download' as const,
        },
        {
          label: 'Select existing local binary…',
          detail: 'Choose a typelang-native executable already built or downloaded on disk.',
          action: 'browse' as const,
        },
      ],
      { placeHolder: 'Install or configure the native TypeLang compiler' }
    );
    if (!pick) return;

    const cfg = vscode.workspace.getConfiguration('typelang');
    if (pick.action === 'browse') {
      const selected = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Use Native Compiler',
        title: 'Select typelang-native executable',
      });
      if (!selected || selected.length === 0) return;
      const chosenPath = selected[0].fsPath;
      await cfg.update('compiler.nativePath', chosenPath, vscode.ConfigurationTarget.Global);
      await applyEngineSelection('native');
      return;
    }

    if (process.platform !== 'linux' || process.arch !== 'x64') {
      const action = await vscode.window.showInformationMessage(
        'Prebuilt native compiler executables are currently published for linux-x64. On macOS, Windows, or arm64 Linux, build from source with `typelang build selfhost/pass7_bootstrap.tl --target native -o ~/.local/bin/typelang-native` and select the binary here.',
        'Open Releases'
      );
      if (action === 'Open Releases') {
        await vscode.env.openExternal(vscode.Uri.parse('https://github.com/Duroktar/TypelangHome/releases/latest'));
      }
      return;
    }

    const DEFAULT_NATIVE_MANIFEST_URL =
      'https://github.com/Duroktar/TypelangHome/releases/latest/download/native-manifest.json';
    const configuredBase = cfg.get<string>('compiler.downloadBaseUrl', '').trim();
    const normalizedBase = configuredBase.replace(/\/+$/, '');
    const manifestUrl = normalizedBase
      ? `${normalizedBase}/downloads/native-manifest.json`
      : DEFAULT_NATIVE_MANIFEST_URL;

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Installing TypeLang native compiler…',
        cancellable: false,
      },
      async () => {
        try {
          const manifestRes = await fetch(manifestUrl);
          if (!manifestRes.ok) {
            throw new Error(`Failed to fetch ${manifestUrl} (HTTP ${manifestRes.status})`);
          }
          const manifest = (await manifestRes.json()) as {
            version?: string;
            artifacts?: Record<string, { downloadUrl?: string; sha256?: string; filename?: string }>;
          };
          const linuxArt = manifest.artifacts?.['linux-x64'];
          if (!linuxArt?.downloadUrl || !linuxArt.sha256) {
            throw new Error('Native manifest does not contain a linux-x64 binary entry.');
          }
          const binUrl = linuxArt.downloadUrl.startsWith('http')
            ? linuxArt.downloadUrl
            : normalizedBase
              ? `${normalizedBase}${linuxArt.downloadUrl.startsWith('/') ? '' : '/'}${linuxArt.downloadUrl}`
              : `https://github.com/Duroktar/TypelangHome/releases/latest/download/${linuxArt.filename ?? linuxArt.downloadUrl.replace(/^\/+/, '')}`;
          const binRes = await fetch(binUrl);
          if (!binRes.ok) {
            throw new Error(`Failed to download ${binUrl} (HTTP ${binRes.status})`);
          }
          const buf = Buffer.from(await binRes.arrayBuffer());
          const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
          if (actualSha !== linuxArt.sha256) {
            throw new Error(`SHA-256 verification failed (expected ${linuxArt.sha256}, got ${actualSha}).`);
          }

          const installDir = path.join(os.homedir(), '.local', 'bin');
          const installPath = path.join(installDir, 'typelang-native');
          fs.mkdirSync(installDir, { recursive: true });
          fs.writeFileSync(installPath, buf, { mode: 0o755 });
          fs.chmodSync(installPath, 0o755);

          await cfg.update('compiler.nativePath', installPath, vscode.ConfigurationTarget.Global);
          await applyEngineSelection('native');
          vscode.window.showInformationMessage(
            `Installed TypeLang native compiler v${manifest.version ?? 'latest'} to ${installPath} (SHA-256 verified).`
          );
        } catch (err: any) {
          vscode.window.showErrorMessage(
            `Native compiler install failed: ${err?.message || String(err)}`
          );
        }
      }
    );
  };

  context.subscriptions.push(
    statusBarItem,
    vscode.commands.registerCommand('typelang.installNativeCompiler', installOrConfigureNativeCompiler),
    vscode.commands.registerCommand('typelang.selectCompilerEngine', async () => {
      const current = readCompilerConfig().compiler.engine;
      const choice = await vscode.window.showQuickPick(
        [
          {
            label: 'TypeScript (Original)',
            description: current === 'typescript' ? 'Active' : undefined,
            detail: 'Full-featured bundled TypeScript compiler, type checker, and LSP analyzer.',
            engine: 'typescript' as const,
          },
          {
            label: 'Native (LLVM / Clang)',
            description: current === 'native' ? 'Active' : undefined,
            detail: 'Self-hosted native TypeLang compiler with real JSON diagnostics and TS fallback.',
            engine: 'native' as const,
          },
          {
            label: 'Install / Configure Native Compiler…',
            detail: 'Download the SHA-256 verified binary or point to a local executable.',
            engine: 'install' as const,
          },
        ],
        { placeHolder: 'Select TypeLang compiler engine' }
      );
      if (!choice) return;
      if (choice.engine === 'install') {
        await installOrConfigureNativeCompiler();
      } else {
        await applyEngineSelection(choice.engine);
      }
    }),
    vscode.commands.registerCommand('typelang.toggleCompilerEngine', async () => {
      const current = readCompilerConfig().compiler.engine;
      await applyEngineSelection(current === 'native' ? 'typescript' : 'native');
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('typelang.compiler')) {
        void updateStatusBar();
      }
    })
  );

  // Start the client. This will also launch the server process.
  client.start().then(() => updateStatusBar());
  void updateStatusBar();

  // Register the TypeLang DAP configuration provider for F5 presets and auto-resolution.
  const debugProvider = new TypeLangDebugConfigurationProvider();
  context.subscriptions.push(
    vscode.debug.registerDebugConfigurationProvider('typelang', debugProvider),
    vscode.debug.registerDebugConfigurationProvider(
      'typelang',
      debugProvider,
      vscode.DebugConfigurationProviderTriggerKind.Initial
    )
  );

  // Register inline variable values during debugging, backed by the TypeLang language server.
  interface LspInlineValueItem {
    range: { start: { line: number; character: number }; end: { line: number; character: number } };
    kind: 'variable' | 'evaluatableExpression';
    variableName?: string;
    expression?: string;
    caseSensitiveLookup: boolean;
  }

  context.subscriptions.push(
    vscode.languages.registerInlineValuesProvider('typelang', {
      async provideInlineValues(document, viewPort, inlineContext, token) {
        if (!client || !client.isRunning() || token.isCancellationRequested) {
          return [];
        }
        try {
          const items = await client.sendRequest<LspInlineValueItem[]>(
            'typelang/inlineValues',
            {
              textDocument: { uri: document.uri.toString() },
              range: {
                start: { line: viewPort.start.line, character: viewPort.start.character },
                end: { line: viewPort.end.line, character: viewPort.end.character },
              },
              context: {
                frameId: inlineContext.frameId,
                stoppedLocation: {
                  start: {
                    line: inlineContext.stoppedLocation.start.line,
                    character: inlineContext.stoppedLocation.start.character,
                  },
                  end: {
                    line: inlineContext.stoppedLocation.end.line,
                    character: inlineContext.stoppedLocation.end.character,
                  },
                },
              },
            },
            token
          );
          if (!Array.isArray(items) || token.isCancellationRequested) {
            return [];
          }
          return items.map((item) => {
            const range = new vscode.Range(
              item.range.start.line,
              item.range.start.character,
              item.range.end.line,
              item.range.end.character
            );
            if (item.kind === 'evaluatableExpression' && item.expression) {
              return new vscode.InlineValueEvaluatableExpression(range, item.expression);
            }
            return new vscode.InlineValueVariableLookup(
              range,
              item.variableName,
              item.caseSensitiveLookup
            );
          });
        } catch {
          return [];
        }
      },
    })
  );
}

export function deactivate(): Thenable<void> | undefined {
  if (!client) {
    return undefined;
  }
  return client.stop();
}
