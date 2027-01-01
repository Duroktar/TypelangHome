// ============================================================================
// TypeLang CLI - Command: init
// ============================================================================

import fs from 'fs';
import path from 'path';
import readline from 'readline';
import chalk from 'chalk';
import { Command, CommandContext } from '../types';
import {
  ManifestFormat,
  TypeLangManifest,
  MANIFEST_FILENAMES,
  stringifyTomlManifest,
  stringifyJsoncManifest,
} from '../../lang/manifest';
import { TYPELANG_VERSION } from '../../lang/version';
import {
  generateProjectAgentsMarkdown,
  generateTypeLangReferenceMarkdown,
} from '../../lang/agent_reference';
import { icons } from '../terminal';

function askPrompt(rl: readline.Interface, question: string): Promise<string> {
  return new Promise(resolve => {
    rl.question(question, answer => resolve(answer.trim()));
  });
}

function findExistingEntrypoint(cwd: string): string | null {
  const candidates = ['src/main.tl', 'main.tl', 'src/index.tl', 'index.tl', 'app.tl'];
  for (const rel of candidates) {
    if (fs.existsSync(path.join(cwd, rel))) {
      return rel;
    }
  }
  try {
    const entries = fs.readdirSync(cwd);
    const tlFile = entries.find(e => e.endsWith('.tl') || e.endsWith('.typelang'));
    if (tlFile) return tlFile;
    if (fs.existsSync(path.join(cwd, 'src'))) {
      const srcFiles = fs.readdirSync(path.join(cwd, 'src'));
      const srcTl = srcFiles.find(e => e.endsWith('.tl') || e.endsWith('.typelang'));
      if (srcTl) return `src/${srcTl}`;
    }
  } catch {}
  return null;
}

export const initCommand: Command = {
  name: 'init',
  description: 'Initialize a new TypeLang project config (typelang.toml or commented JSONC typelang.jsonc)',
  usage: 'typelang init [options]',
  examples: [
    'typelang init',
    'typelang init --format toml --name my-app --yes',
    'typelang init --format jsonc --yes',
    'typelang init --entry src/app.tl --yes'
  ],
  options: [
    {
      name: 'format',
      short: 'f',
      type: 'string',
      choices: ['toml', 'jsonc', 'json'],
      description: 'Manifest format: "toml" (typelang.toml) or "jsonc" (commented typelang.jsonc)'
    },
    {
      name: 'name',
      short: 'n',
      type: 'string',
      description: 'Package name (defaults to directory name)'
    },
    {
      name: 'entry',
      short: 'e',
      type: 'string',
      description: 'Project entry file path (e.g. src/main.tl)'
    },
    {
      name: 'yes',
      short: 'y',
      type: 'boolean',
      description: 'Accept defaults without interactive prompts'
    },
    {
      name: 'force',
      type: 'boolean',
      description: 'Overwrite an existing manifest if one already exists'
    },
    {
      name: 'no-agent-docs',
      type: 'boolean',
      description: 'Skip generating AGENTS.md and docs/TYPELANG_REFERENCE.md'
    }
  ],
  async execute(ctx: CommandContext): Promise<number> {
    const cwd = ctx.cwd;
    const defaultPkgName = (path.basename(cwd) || 'typelang-app')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '') || 'typelang-app';

    const existingManifest = MANIFEST_FILENAMES.find(f => fs.existsSync(path.join(cwd, f)));
    if (existingManifest && !ctx.flags.force) {
      console.error(
        chalk.red(`${icons.error} Project already initialized: found '${existingManifest}' in ${cwd}.`)
      );
      console.log(chalk.dim('Pass `--force` to regenerate the project manifest.'));
      return 1;
    }

    const detectedEntry = findExistingEntrypoint(cwd);
    const hasExistingSources = detectedEntry !== null;

    let formatArg = typeof ctx.flags.format === 'string' ? ctx.flags.format.toLowerCase() : undefined;
    if (formatArg === 'json') formatArg = 'jsonc';

    let format: ManifestFormat = formatArg === 'jsonc' ? 'jsonc' : 'toml';
    let pkgName = typeof ctx.flags.name === 'string' && ctx.flags.name.trim()
      ? ctx.flags.name.trim()
      : defaultPkgName;
    let entry = typeof ctx.flags.entry === 'string' && ctx.flags.entry.trim()
      ? ctx.flags.entry.trim()
      : (detectedEntry || 'src/main.tl');
    let configureAlias = true;

    const nonInteractive = Boolean(ctx.flags.yes) || !process.stdin.isTTY;

    if (!nonInteractive) {
      console.log(chalk.bold.hex('#38bdf8')('\nTypeLang Project Setup\n'));
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        if (!formatArg) {
          const fmtAns = await askPrompt(
            rl,
            `Manifest format ${chalk.dim('[1] typelang.toml (default) / [2] typelang.jsonc (JSONC with comments)')}: `
          );
          if (fmtAns === '2' || fmtAns.toLowerCase() === 'jsonc' || fmtAns.toLowerCase() === 'json') {
            format = 'jsonc';
          }
        }

        if (!ctx.flags.name) {
          const nameAns = await askPrompt(rl, `Package name ${chalk.dim(`(${pkgName})`)}: `);
          if (nameAns) pkgName = nameAns;
        }

        if (!ctx.flags.entry) {
          const entryAns = await askPrompt(rl, `Entry file ${chalk.dim(`(${entry})`)}: `);
          if (entryAns) entry = entryAns;
        }

        const aliasAns = await askPrompt(rl, `Enable @/* -> src/* path alias? ${chalk.dim('(Y/n)')}: `);
        if (aliasAns.toLowerCase() === 'n' || aliasAns.toLowerCase() === 'no') {
          configureAlias = false;
        }
      } finally {
        rl.close();
      }
    }

    const manifestFilename = format === 'toml' ? 'typelang.toml' : 'typelang.jsonc';
    const manifestPath = path.join(cwd, manifestFilename);

    const pathsMap: Record<string, string> = {};
    if (configureAlias) {
      const entryDir = path.posix.dirname(entry.replace(/\\/g, '/'));
      const aliasTarget = entryDir === '.' ? '*' : `${entryDir}/*`;
      pathsMap['@/*'] = aliasTarget;
    }

    const manifest: TypeLangManifest = {
      name: pkgName,
      version: '0.1.0',
      typelang: TYPELANG_VERSION,
      entry,
      paths: pathsMap,
      dependencies: {},
    };

    const manifestContent =
      format === 'toml'
        ? stringifyTomlManifest(manifest, true)
        : stringifyJsoncManifest(manifest, true);

    fs.writeFileSync(manifestPath, manifestContent, 'utf8');

    const createdFiles: string[] = [manifestFilename];

    // Only scaffold sample TypeLang files when initializing an unpopulated project
    if (!hasExistingSources && !fs.existsSync(path.join(cwd, entry))) {
      const entryAbs = path.join(cwd, entry);
      const entryDir = path.dirname(entryAbs);
      fs.mkdirSync(entryDir, { recursive: true });

      const helperPath = path.join(entryDir, 'greet.tl');
      if (!fs.existsSync(helperPath)) {
        fs.writeFileSync(
          helperPath,
          `/// Greeting helper exported from greet module\nexport function greet(name: string): string {\n  return concat("Hello, ", concat(name, "!"));\n}\n`,
          'utf8'
        );
        createdFiles.push(path.relative(cwd, helperPath));
      }

      const importPath = configureAlias ? '@/greet' : './greet';
      fs.writeFileSync(
        entryAbs,
        `import { greet } from "${importPath}";\n\nprintln(greet("${pkgName}"));\n`,
        'utf8'
      );
      createdFiles.push(path.relative(cwd, entryAbs));
    }

    const skipAgentDocs = Boolean(ctx.flags['no-agent-docs']);
    if (!skipAgentDocs) {
      const agentsPath = path.join(cwd, 'AGENTS.md');
      if (!fs.existsSync(agentsPath) || Boolean(ctx.flags.force)) {
        const agentsContent = generateProjectAgentsMarkdown({
          projectName: pkgName,
          entry,
          manifestFilename,
          configureAlias,
          aliasTarget: pathsMap['@/*'],
          version: TYPELANG_VERSION,
        });
        fs.writeFileSync(agentsPath, agentsContent, 'utf8');
        createdFiles.push('AGENTS.md');
      }

      const docsDir = path.join(cwd, 'docs');
      fs.mkdirSync(docsDir, { recursive: true });
      const refPath = path.join(docsDir, 'TYPELANG_REFERENCE.md');
      if (!fs.existsSync(refPath) || Boolean(ctx.flags.force)) {
        const refContent = generateTypeLangReferenceMarkdown({ version: TYPELANG_VERSION });
        fs.writeFileSync(refPath, refContent, 'utf8');
        createdFiles.push(path.join('docs', 'TYPELANG_REFERENCE.md'));
      }
    }

    console.log(chalk.green(`\n${icons.success} Initialized TypeLang project `) + chalk.bold(pkgName));
    for (const f of createdFiles) {
      console.log(`  ${icons.bullet} Created ${chalk.cyan(f)}`);
    }
    if (hasExistingSources) {
      console.log(chalk.dim(`  Existing source files preserved (entry set to '${entry}').`));
    }
    console.log(chalk.dim('\nNext steps:'));
    console.log(chalk.dim('  typelang run                         # Type-check and run entrypoint'));
    console.log(chalk.dim('  typelang check                       # Validate types across all imported files'));
    console.log(chalk.dim('  typelang install <github.com/u/repo> # Add & lock a Git dependency'));

    return 0;
  },
};
