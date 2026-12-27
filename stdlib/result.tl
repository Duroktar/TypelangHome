// TypeLang Standard Library — Result Module
// Pure railway-oriented error handling backed by the shared Result ADT.

module Result {
  export function pure<a, e>(val: a): Result<a, e> {
    Ok(val)
  }

  export function isOk<a, e>(res: Result<a, e>): boolean {
    match (res) {
      Ok(_) => true
      Err(_) => false
    }
  }

  export function isErr<a, e>(res: Result<a, e>): boolean {
    match (res) {
      Ok(_) => false
      Err(_) => true
    }
  }

  export function getOrElse<a, e>(res: Result<a, e>, fallback: a): a {
    match (res) {
      Ok(v) => v
      Err(_) => fallback
    }
  }

  export function orElse<a, e>(res: Result<a, e>, fallback: Result<a, e>): Result<a, e> {
    match (res) {
      Ok(_) => res
      Err(_) => fallback
    }
  }

  export function map<a, b, e>(res: Result<a, e>, f: (x: a) => b): Result<b, e> {
    match (res) {
      Ok(v) => Ok(f(v))
      Err(err) => Err(err)
    }
  }

  export function mapError<a, e, f>(res: Result<a, e>, f: (err: e) => f): Result<a, f> {
    match (res) {
      Ok(v) => Ok(v)
      Err(err) => Err(f(err))
    }
  }

  export function flatMap<a, b, e>(res: Result<a, e>, f: (x: a) => Result<b, e>): Result<b, e> {
    match (res) {
      Ok(v) => f(v)
      Err(err) => Err(err)
    }
  }

  export function fold<a, b, e>(res: Result<a, e>, onErr: (err: e) => b, onOk: (val: a) => b): b {
    match (res) {
      Ok(v) => onOk(v)
      Err(err) => onErr(err)
    }
  }

  export function toOption<a, e>(res: Result<a, e>): Option<a> {
    match (res) {
      Ok(v) => Some(v)
      Err(_) => None
    }
  }
}
