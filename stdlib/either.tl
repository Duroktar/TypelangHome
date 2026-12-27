// TypeLang Standard Library — Either Module
// Disjoint union values backed by the shared Either ADT.

module Either {
  export function pure<l, r>(val: r): Either<l, r> {
    Right(val)
  }

  export function isLeft<l, r>(e: Either<l, r>): boolean {
    match (e) {
      Left(_) => true
      Right(_) => false
    }
  }

  export function isRight<l, r>(e: Either<l, r>): boolean {
    match (e) {
      Left(_) => false
      Right(_) => true
    }
  }

  export function getOrElse<l, r>(e: Either<l, r>, fallback: r): r {
    match (e) {
      Right(v) => v
      Left(_) => fallback
    }
  }

  export function map<l, r, b>(e: Either<l, r>, f: (x: r) => b): Either<l, b> {
    match (e) {
      Right(v) => Right(f(v))
      Left(l) => Left(l)
    }
  }

  export function mapLeft<l, r, b>(e: Either<l, r>, f: (x: l) => b): Either<b, r> {
    match (e) {
      Right(v) => Right(v)
      Left(l) => Left(f(l))
    }
  }

  export function flatMap<l, r, b>(e: Either<l, r>, f: (x: r) => Either<l, b>): Either<l, b> {
    match (e) {
      Right(v) => f(v)
      Left(l) => Left(l)
    }
  }

  export function swap<l, r>(e: Either<l, r>): Either<r, l> {
    match (e) {
      Right(v) => Left(v)
      Left(l) => Right(l)
    }
  }

  export function fold<l, r, b>(e: Either<l, r>, onLeft: (x: l) => b, onRight: (x: r) => b): b {
    match (e) {
      Right(v) => onRight(v)
      Left(l) => onLeft(l)
    }
  }
}
