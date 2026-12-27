// TypeLang Standard Library — OS Module
// Process arguments, environment variables, and exit helpers.

module OS {
  export function args(): string[] { OS.args() }
  export function argCount(): number { OS.argCount() }
  export function env(name: string): string { OS.env(name) }
  export function exit(code: number): void { OS.exit(code) }
  export function sleep(ms: number): void { OS.sleep(ms) }
}
