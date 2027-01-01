// ============================================================================
// TypeLang CLI - Interactive Terminal Prompts & Arrow-Key Selector
// Node.js only (never imported by browser bundles).
// ============================================================================

import chalk from 'chalk';
import { icons } from './terminal';

export interface PromptStreams {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

export interface SelectableItem<T> {
  id: string;
  label: string;
  badges?: string[];
  meta?: string;
  details?: string[];
  searchText?: string;
  disabled?: string;
  value: T;
}

export interface SelectPromptOptions<T> {
  title: string;
  subtitle?: string;
  items: SelectableItem<T>[];
  initialIndex?: number;
  pageSize?: number;
  allowFilter?: boolean;
  emptyMessage?: string;
}

function stripAnsi(str: string): string {
  return str.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

function hasRawModeTty(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): boolean {
  return Boolean(
    (input as any).isTTY &&
    (output as any).isTTY &&
    typeof (input as any).setRawMode === 'function'
  );
}

export function isInteractiveTerminal(
  streams?: PromptStreams,
  options?: { allowPiped?: boolean; json?: boolean }
): boolean {
  if (options?.json) return false;
  const input = streams?.input ?? process.stdin;
  const output = streams?.output ?? process.stdout;
  if (options?.allowPiped) {
    return Boolean(input && !(input as any).destroyed && !(input as any).readableEnded);
  }
  return Boolean((input as any).isTTY && (output as any).isTTY);
}

export class PromptSession {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  private buffer = '';
  private ended = false;
  private readonly onEndMark: () => void;

  constructor(streams?: PromptStreams) {
    this.input = streams?.input ?? process.stdin;
    this.output = streams?.output ?? process.stdout;
    this.onEndMark = () => {
      this.ended = true;
    };
    this.input.on('end', this.onEndMark);
    this.input.on('close', this.onEndMark);
    if ((this.input as any).readableEnded) {
      this.ended = true;
    }
  }

  get isRawTty(): boolean {
    return hasRawModeTty(this.input, this.output);
  }

  write(text: string): void {
    this.output.write(text);
  }

  writeLine(text = ''): void {
    this.output.write(`${text}\n`);
  }

  async readLine(promptText: string): Promise<string | null> {
    this.output.write(promptText);

    const existingNl = this.buffer.search(/\r?\n/);
    if (existingNl !== -1) {
      const line = this.buffer.slice(0, existingNl);
      const sepLen = this.buffer[existingNl] === '\r' && this.buffer[existingNl + 1] === '\n' ? 2 : 1;
      this.buffer = this.buffer.slice(existingNl + sepLen);
      return line;
    }

    if (this.ended || (this.input as any).readableEnded) {
      if (this.buffer.length > 0) {
        const rest = this.buffer;
        this.buffer = '';
        return rest;
      }
      return null;
    }

    return new Promise<string | null>((resolve) => {
      const cleanup = () => {
        this.input.off('data', onData);
        this.input.off('end', onEnd);
        this.input.off('close', onEnd);
        if (typeof (this.input as any).pause === 'function' && (this.input as any).isTTY) {
          (this.input as any).pause();
        }
      };

      const onEnd = () => {
        this.ended = true;
        cleanup();
        if (this.buffer.length > 0) {
          const rest = this.buffer;
          this.buffer = '';
          resolve(rest);
        } else {
          resolve(null);
        }
      };

      const onData = (chunk: Buffer | string) => {
        const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        if (str.includes('\u0003')) {
          cleanup();
          this.output.write('\n');
          resolve(null);
          return;
        }
        this.buffer += str;
        const nlIdx = this.buffer.search(/\r?\n/);
        if (nlIdx !== -1) {
          const line = this.buffer.slice(0, nlIdx);
          const sepLen = this.buffer[nlIdx] === '\r' && this.buffer[nlIdx + 1] === '\n' ? 2 : 1;
          this.buffer = this.buffer.slice(nlIdx + sepLen);
          cleanup();
          resolve(line);
        }
      };

      this.input.on('data', onData);
      this.input.once('end', onEnd);
      this.input.once('close', onEnd);
      if (typeof (this.input as any).resume === 'function') {
        (this.input as any).resume();
      }
    });
  }

  async confirm(
    message: string,
    options: { defaultYes?: boolean; autoYes?: boolean } = {}
  ): Promise<boolean> {
    if (options.autoYes) return true;
    const defaultYes = options.defaultYes ?? true;
    const hint = defaultYes ? '(Y/n)' : '(y/N)';

    for (let attempt = 0; attempt < 3; attempt++) {
      const answer = await this.readLine(`${chalk.cyan('?')} ${message} ${chalk.dim(hint)} `);
      if (answer === null) {
        return false;
      }
      const normalized = answer.trim().toLowerCase();
      if (normalized === '') return defaultYes;
      if (normalized === 'y' || normalized === 'yes') return true;
      if (normalized === 'n' || normalized === 'no') return false;
      this.writeLine(chalk.dim('  Please enter y (yes) or n (no).'));
    }
    return false;
  }

  async select<T>(options: SelectPromptOptions<T>): Promise<SelectableItem<T> | null> {
    if (options.items.length === 0) {
      if (options.emptyMessage) {
        this.writeLine(chalk.yellow(`  ${icons.warning} ${options.emptyMessage}`));
      }
      return null;
    }

    if (this.isRawTty) {
      return this.selectRawTty(options);
    }
    return this.selectNumberedFallback(options);
  }

  private async selectNumberedFallback<T>(
    options: SelectPromptOptions<T>
  ): Promise<SelectableItem<T> | null> {
    this.writeLine(chalk.bold.hex('#38bdf8')(`\n${options.title}`));
    if (options.subtitle) {
      this.writeLine(chalk.dim(`  ${options.subtitle}`));
    }
    this.writeLine('');

    const items = options.items;
    const maxNumWidth = String(items.length).length;
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const numStr = chalk.cyan(`[${String(idx + 1).padStart(maxNumWidth, ' ')}]`);
      const badgeStr = item.badges && item.badges.length > 0 ? ` ${item.badges.join(' ')}` : '';
      const metaStr = item.meta ? `  ${chalk.dim(item.meta)}` : '';
      const disabledStr = item.disabled ? chalk.red(` (${item.disabled})`) : '';
      this.writeLine(`  ${numStr} ${chalk.bold(item.label)}${badgeStr}${metaStr}${disabledStr}`);
    }
    this.writeLine(`  ${chalk.dim(`[${'q'.padStart(maxNumWidth, ' ')}] Cancel`)}`);
    this.writeLine('');

    while (true) {
      const ans = await this.readLine(
        `${chalk.cyan('?')} Select option ${chalk.dim(`[1-${items.length}, value, or q]`)}: `
      );
      if (ans === null) return null;
      const trimmed = ans.trim();
      if (!trimmed || trimmed.toLowerCase() === 'q' || trimmed.toLowerCase() === 'cancel') {
        return null;
      }

      if (/^\d+$/.test(trimmed)) {
        const idx = Number(trimmed) - 1;
        if (idx >= 0 && idx < items.length) {
          const picked = items[idx];
          if (picked.disabled) {
            this.writeLine(chalk.yellow(`  ${icons.warning} Unavailable: ${picked.disabled}`));
            continue;
          }
          return picked;
        }
      }

      const normInput = trimmed.replace(/^v/i, '').toLowerCase();
      const byId = items.find(
        it =>
          it.id.replace(/^v/i, '').toLowerCase() === normInput ||
          stripAnsi(it.label).replace(/^v/i, '').trim().toLowerCase() === normInput
      );
      if (byId) {
        if (byId.disabled) {
          this.writeLine(chalk.yellow(`  ${icons.warning} Unavailable: ${byId.disabled}`));
          continue;
        }
        return byId;
      }

      this.writeLine(chalk.yellow(`  ${icons.warning} Invalid selection '${trimmed}'. Enter 1-${items.length} or 'q'.`));
    }
  }

  private async selectRawTty<T>(
    options: SelectPromptOptions<T>
  ): Promise<SelectableItem<T> | null> {
    const input = this.input as NodeJS.ReadStream;
    const pageSize = Math.max(4, options.pageSize ?? 10);
    const allowFilter = options.allowFilter !== false;

    let filterMode = false;
    let filterQuery = '';
    let filtered = [...options.items];
    let cursor = Math.min(Math.max(0, options.initialIndex ?? 0), Math.max(0, filtered.length - 1));
    let scrollTop = 0;
    let renderedLines = 0;

    const applyFilter = () => {
      const q = filterQuery.trim().toLowerCase();
      if (!q) {
        filtered = [...options.items];
      } else {
        filtered = options.items.filter(it => {
          const hay = `${it.id} ${stripAnsi(it.label)} ${(it.badges || []).map(stripAnsi).join(' ')} ${stripAnsi(it.meta || '')} ${it.searchText || ''}`.toLowerCase();
          return hay.includes(q);
        });
      }
      cursor = 0;
      scrollTop = 0;
    };

    const ensureVisible = () => {
      if (cursor < scrollTop) scrollTop = cursor;
      if (cursor >= scrollTop + pageSize) scrollTop = cursor - pageSize + 1;
    };

    const render = () => {
      if (renderedLines > 0) {
        this.output.write(`\x1b[${renderedLines}A\x1b[0J`);
      }

      ensureVisible();
      const lines: string[] = [];
      lines.push(chalk.bold.hex('#38bdf8')(`${options.title}`));
      if (options.subtitle) {
        lines.push(chalk.dim(`  ${options.subtitle}`));
      }

      if (allowFilter) {
        if (filterMode || filterQuery) {
          lines.push(
            `  ${chalk.cyan('Filter:')} ${filterQuery || chalk.dim('(type to search)')}` +
            chalk.dim(`  (${filtered.length}/${options.items.length})`)
          );
        } else {
          lines.push(chalk.dim('  Controls: ↑/↓ or j/k navigate · / filter · Enter select · q/Esc cancel'));
        }
      } else {
        lines.push(chalk.dim('  Controls: ↑/↓ or j/k navigate · Enter select · q/Esc cancel'));
      }

      if (filtered.length === 0) {
        lines.push(chalk.yellow(`  ${icons.warning} No matching versions for "${filterQuery}" (Esc to clear)`));
      } else {
        const end = Math.min(filtered.length, scrollTop + pageSize);
        if (scrollTop > 0) {
          lines.push(chalk.dim(`    ↑ ${scrollTop} newer/above`));
        }
        for (let i = scrollTop; i < end; i++) {
          const it = filtered[i];
          const selected = i === cursor;
          const ptr = selected ? chalk.cyan.bold('❯') : ' ';
          const label = selected ? chalk.cyan.bold(it.label) : chalk.bold(it.label);
          const badges = it.badges && it.badges.length > 0 ? ` ${it.badges.join(' ')}` : '';
          const meta = it.meta ? `  ${chalk.dim(it.meta)}` : '';
          const dis = it.disabled ? chalk.red(` (${it.disabled})`) : '';
          lines.push(`  ${ptr} ${label}${badges}${meta}${dis}`);
        }
        if (end < filtered.length) {
          lines.push(chalk.dim(`    ↓ ${filtered.length - end} more below`));
        }

        const activeItem = filtered[cursor];
        if (activeItem?.details && activeItem.details.length > 0) {
          lines.push(chalk.dim('  ────────────────────────────────────────────────────────'));
          for (const d of activeItem.details.slice(0, 4)) {
            lines.push(`  ${d}`);
          }
        }
      }

      const outText = lines.join('\n') + '\n';
      renderedLines = lines.length;
      this.output.write(outText);
    };

    const wasRaw = Boolean(input.isRaw);
    input.setRawMode(true);
    input.resume();
    this.output.write('\x1b[?25l');

    try {
      render();
      return await new Promise<SelectableItem<T> | null>((resolve) => {
        const finish = (choice: SelectableItem<T> | null) => {
          input.off('data', onData);
          if (renderedLines > 0) {
            this.output.write(`\x1b[${renderedLines}A\x1b[0J`);
          }
          resolve(choice);
        };

        const onData = (chunk: Buffer | string) => {
          const raw = typeof chunk === 'string' ? chunk : chunk.toString('utf8');

          // Ctrl+C
          if (raw === '\u0003') {
            finish(null);
            return;
          }

          // Arrow / navigation escape sequences
          if (raw === '\x1b[A' || raw === '\x1bOA') {
            if (filtered.length > 0) {
              cursor = cursor > 0 ? cursor - 1 : filtered.length - 1;
            }
            render();
            return;
          }
          if (raw === '\x1b[B' || raw === '\x1bOB') {
            if (filtered.length > 0) {
              cursor = cursor < filtered.length - 1 ? cursor + 1 : 0;
            }
            render();
            return;
          }
          if (raw === '\x1b[5~') {
            cursor = Math.max(0, cursor - pageSize);
            render();
            return;
          }
          if (raw === '\x1b[6~') {
            cursor = Math.min(Math.max(0, filtered.length - 1), cursor + pageSize);
            render();
            return;
          }
          if (raw === '\x1b[H') {
            cursor = 0;
            render();
            return;
          }
          if (raw === '\x1b[F') {
            cursor = Math.max(0, filtered.length - 1);
            render();
            return;
          }

          // Bare Escape
          if (raw === '\x1b') {
            if (filterMode || filterQuery) {
              filterMode = false;
              filterQuery = '';
              applyFilter();
              render();
            } else {
              finish(null);
            }
            return;
          }

          // Enter
          if (raw === '\r' || raw === '\n') {
            if (filterMode) {
              filterMode = false;
              if (filtered.length === 1 && !filtered[0].disabled) {
                finish(filtered[0]);
                return;
              }
              render();
              return;
            }
            const chosen = filtered[cursor];
            if (!chosen) return;
            if (chosen.disabled) return;
            finish(chosen);
            return;
          }

          if (filterMode) {
            if (raw === '\x7f' || raw === '\b') {
              filterQuery = filterQuery.slice(0, -1);
              applyFilter();
              render();
              return;
            }
            // Printable chars
            if (raw.length === 1 && raw >= ' ' && raw <= '~') {
              filterQuery += raw;
              applyFilter();
              render();
            }
            return;
          }

          // Non-filter shortcuts
          if (raw === 'k') {
            if (filtered.length > 0) cursor = cursor > 0 ? cursor - 1 : filtered.length - 1;
            render();
          } else if (raw === 'j') {
            if (filtered.length > 0) cursor = cursor < filtered.length - 1 ? cursor + 1 : 0;
            render();
          } else if (raw === 'g') {
            cursor = 0;
            render();
          } else if (raw === 'G') {
            cursor = Math.max(0, filtered.length - 1);
            render();
          } else if (raw === 'q') {
            finish(null);
          } else if (raw === '/' && allowFilter) {
            filterMode = true;
            render();
          }
        };

        input.on('data', onData);
      });
    } finally {
      this.output.write('\x1b[?25h');
      try {
        input.setRawMode(wasRaw);
      } catch {}
      input.pause();
    }
  }

  close(): void {
    this.input.off('end', this.onEndMark);
    this.input.off('close', this.onEndMark);
  }
}
