// TypeLang Standard Library — Option Module
// Pure functional optional values backed by the shared Option ADT.

module Option {
  export function pure<a>(val: a): Option<a> {
    Some(val)
  }

  export function isSome<a>(opt: Option<a>): boolean {
    match (opt) {
      Some(_) => true
      None => false
    }
  }

  export function isNone<a>(opt: Option<a>): boolean {
    match (opt) {
      Some(_) => false
      None => true
    }
  }

  export function getOrElse<a>(opt: Option<a>, fallback: a): a {
    match (opt) {
      Some(v) => v
      None => fallback
    }
  }

  export function orElse<a>(opt: Option<a>, fallback: Option<a>): Option<a> {
    match (opt) {
      Some(_) => opt
      None => fallback
    }
  }

  export function map<a, b>(opt: Option<a>, f: (x: a) => b): Option<b> {
    match (opt) {
      Some(v) => Some(f(v))
      None => None
    }
  }

  export function flatMap<a, b>(opt: Option<a>, f: (x: a) => Option<b>): Option<b> {
    match (opt) {
      Some(v) => f(v)
      None => None
    }
  }

  export function filter<a>(opt: Option<a>, pred: (x: a) => boolean): Option<a> {
    match (opt) {
      Some(v) => if (pred(v)) Some(v) else None
      None => None
    }
  }

  export function flatten<a>(opt: Option<Option<a>>): Option<a> {
    match (opt) {
      Some(inner) => inner
      None => None
    }
  }

  export function fold<a, b>(opt: Option<a>, fallback: b, f: (x: a) => b): b {
    match (opt) {
      Some(v) => f(v)
      None => fallback
    }
  }

  export function toResult<a, e>(opt: Option<a>, err: e): Result<a, e> {
    match (opt) {
      Some(v) => Ok(v)
      None => Err(err)
    }
  }
}
