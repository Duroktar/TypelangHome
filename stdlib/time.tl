// TypeLang Standard Library — Time Module
// Explicit import required: import Time (or import Time.{ now, formatIso, parseIso })

export function now(): number {
  return Time.now()
}

export function nowSeconds(): number {
  return Time.nowSeconds()
}

export function fromParts(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
  seconds: number
): number {
  return Time.fromParts(year, month, day, hours, minutes, seconds)
}

export function year(ms: number): number {
  return Time.year(ms)
}

export function month(ms: number): number {
  return Time.month(ms)
}

export function day(ms: number): number {
  return Time.day(ms)
}

export function hours(ms: number): number {
  return Time.hours(ms)
}

export function minutes(ms: number): number {
  return Time.minutes(ms)
}

export function seconds(ms: number): number {
  return Time.seconds(ms)
}

export function weekday(ms: number): number {
  return Time.weekday(ms)
}

export function formatIso(ms: number): string {
  return Time.formatIso(ms)
}

export function parseIso(iso: string): number {
  return Time.parseIso(iso)
}

export function addSeconds(ms: number, sec: number): number {
  return Time.addSeconds(ms, sec)
}

export function addMinutes(ms: number, min: number): number {
  return Time.addMinutes(ms, min)
}

export function addHours(ms: number, hrs: number): number {
  return Time.addHours(ms, hrs)
}

export function addDays(ms: number, days: number): number {
  return Time.addDays(ms, days)
}

export function diffMs(a: number, b: number): number {
  return Time.diffMs(a, b)
}

export function sleep(ms: number): void {
  Time.sleep(ms)
}
