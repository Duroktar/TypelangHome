import { renderDocComment } from './docComments';

export interface StdLibFunctionDoc {
  name: string;
  signature: string;
  description: string;
  typeLangImpl: string;
  jsImpl: string;
  example: string;
}

export interface StdLibModuleDoc {
  id: string;
  name: string;
  category: 'Monad' | 'Algebraic' | 'Core' | 'Runtime' | 'Concurrency';
  tagline: string;
  description: string;
  typeDefinition: string;
  typeLangSource: string;
  jsSource: string;
  doNotationSnippet?: string;
  lawsDoc?: {
    leftIdentity?: string;
    rightIdentity?: string;
    associativity?: string;
    inverse?: string;
    reflexivity?: string;
    symmetry?: string;
    transitivity?: string;
  };
  functions: StdLibFunctionDoc[];
}

export const STDLIB_MODULES: StdLibModuleDoc[] = [
  {
    id: 'Option',
    name: 'Option',
    category: 'Monad',
    tagline: 'Safe optional values without null or undefined exceptions',
    description: 'The Option monad represents an optional value: every Option is either Some and contains a value, or None, and does not. It is the functional alternative to null/undefined pointers.',
    typeDefinition: `type Option<a> =
  | Some(val: a): Option<a>
  | None: Option<a>`,
    lawsDoc: {
      leftIdentity: 'flatMap(pure(x), f)  ===  f(x)',
      rightIdentity: 'flatMap(m, pure)  ===  m',
      associativity: 'flatMap(flatMap(m, f), g)  ===  flatMap(m, (x) => flatMap(f(x), g))'
    },
    doNotationSnippet: `import Option.{ Some, None, getOrElse, map, filter }

let result = do(Option) {
  userId <- Some(42);
  user <- findUserById(userId);
  profile <- user.profile;
  pure profile.email;
}`,
    typeLangSource: `// Option Module Implementation in TypeLang
module Option {
  export function pure<a>(val: a): Option<a> {
    Some(val)
  }

  export function of<a>(val: a): Option<a> {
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

  export function getOrElse<a>(opt: Option<a>, defaultVal: a): a {
    match (opt) {
      Some(v) => v
      None => defaultVal
    }
  }

  export function orElse<a>(opt: Option<a>, altOpt: Option<a>): Option<a> {
    match (opt) {
      Some(_) => opt
      None => altOpt
    }
  }

  export function map<a, b>(opt: Option<a>, fn: (x: a) => b): Option<b> {
    match (opt) {
      Some(v) => Some(fn(v))
      None => None
    }
  }

  export function flatMap<a, b>(opt: Option<a>, fn: (x: a) => Option<b>): Option<b> {
    match (opt) {
      Some(v) => fn(v)
      None => None
    }
  }

  export function filter<a>(opt: Option<a>, pred: (x: a) => boolean): Option<a> {
    match (opt) {
      Some(v) => if (pred(v)) Some(v) else None
      None => None
    }
  }

  export function fold<a, b>(opt: Option<a>, defaultVal: b, fn: (x: a) => b): b {
    match (opt) {
      Some(v) => fn(v)
      None => defaultVal
    }
  }

  export function flatten<a>(opt: Option<Option<a>>): Option<a> {
    match (opt) {
      Some(inner) => inner
      None => None
    }
  }

  export function zip<a, b>(optA: Option<a>, optB: Option<b>): Option<(a, b)> {
    match (optA) {
      Some(a) => match (optB) {
        Some(b) => Some((a, b))
        None => None
      }
      None => None
    }
  }

  export function toResult<a, e>(opt: Option<a>, err: e): Result<a, e> {
    match (opt) {
      Some(v) => Ok(v)
      None => Err(err)
    }
  }

  export function contains<a>(opt: Option<a>, elem: a): boolean {
    match (opt) {
      Some(v) => v == elem
      None => false
    }
  }

  export function exists<a>(opt: Option<a>, pred: (x: a) => boolean): boolean {
    match (opt) {
      Some(v) => pred(v)
      None => false
    }
  }

  export function tap<a>(opt: Option<a>, fn: (x: a) => void): Option<a> {
    match (opt) {
      Some(v) => { fn(v); opt }
      None => None
    }
  }
}`,
    jsSource: `const $Some = (val) => Object.freeze({ $tag: "Some", val, $args: [val] });
const $None = Object.freeze({ $tag: "None", $args: [] });
const $Option = {
  Some: $Some,
  None: $None,
  pure: $Some,
  of: $Some,
  isSome: (opt) => Boolean(opt && typeof opt === "object" && opt.$tag === "Some"),
  isNone: (opt) => Boolean(!opt || typeof opt !== "object" || opt.$tag === "None"),
  getOrElse: (opt, defaultVal) => (opt && typeof opt === "object" && opt.$tag === "Some" ? opt.val : defaultVal),
  map: (opt, fn) => (opt && typeof opt === "object" && opt.$tag === "Some" && typeof fn === "function" ? $Some(fn(opt.val)) : $None),
  flatMap: (opt, fn) => (opt && typeof opt === "object" && opt.$tag === "Some" && typeof fn === "function" ? fn(opt.val) : $None),
  filter: (opt, pred) => (opt && typeof opt === "object" && opt.$tag === "Some" && typeof pred === "function" && pred(opt.val) ? opt : $None),
  flatten: (opt) => (opt && typeof opt === "object" && opt.$tag === "Some" ? opt.val : $None),
  zip: (a, b) => (a && typeof a === "object" && a.$tag === "Some" && b && typeof b === "object" && b.$tag === "Some" ? $Some([a.val, b.val]) : $None),
  fromNullable: (v) => (v === null || v === undefined ? $None : $Some(v)),
  fold: (opt, defaultVal, fn) => (opt && typeof opt === "object" && opt.$tag === "Some" && typeof fn === "function" ? fn(opt.val) : defaultVal),
  orElse: (opt, alt) => (opt && typeof opt === "object" && opt.$tag === "Some" ? opt : alt),
  toResult: (opt, err) => (opt && typeof opt === "object" && opt.$tag === "Some" ? $Ok(opt.val) : $Err(err)),
  contains: (opt, elem) => Boolean(opt && typeof opt === "object" && opt.$tag === "Some" && opt.val === elem),
  exists: (opt, pred) => Boolean(opt && typeof opt === "object" && opt.$tag === "Some" && typeof pred === "function" && pred(opt.val)),
  tap: (opt, fn) => { if (opt && typeof opt === "object" && opt.$tag === "Some" && typeof fn === "function") fn(opt.val); return opt; }
};`,
    functions: [
      {
        name: 'pure',
        signature: 'pure<a>(val: a): Option<a>',
        description: 'Lifts a pure value into an Option by wrapping it with Some(val).',
        typeLangImpl: 'function pure<a>(val: a): Option<a> { Some(val) }',
        jsImpl: '(val) => $Some(val)',
        example: 'let opt = Option.pure(42) // Some(42)'
      },
      {
        name: 'map',
        signature: 'map<a, b>(opt: Option<a>, fn: (x: a) => b): Option<b>',
        description: 'Applies a function to the value inside Some, or returns None unchanged.',
        typeLangImpl: 'function map<a, b>(opt: Option<a>, fn: (x: a) => b): Option<b> {\n  match (opt) {\n    Some(v) => Some(fn(v))\n    None => None\n  }\n}',
        jsImpl: '(opt, fn) => (opt?.$tag === "Some" ? $Some(fn(opt.val)) : $None)',
        example: 'Option.map(Some(10), (x: number) => x * 2) // Some(20)'
      },
      {
        name: 'flatMap',
        signature: 'flatMap<a, b>(opt: Option<a>, fn: (x: a) => Option<b>): Option<b>',
        description: 'Sequences two monadic Option computations, propagating None if either fails.',
        typeLangImpl: 'function flatMap<a, b>(opt: Option<a>, fn: (x: a) => Option<b>): Option<b> {\n  match (opt) {\n    Some(v) => fn(v)\n    None => None\n  }\n}',
        jsImpl: '(opt, fn) => (opt?.$tag === "Some" ? fn(opt.val) : $None)',
        example: 'Option.flatMap(Some(10), (x: number) => if (x > 5) Some(x) else None)'
      },
      {
        name: 'getOrElse',
        signature: 'getOrElse<a>(opt: Option<a>, defaultVal: a): a',
        description: 'Extracts the value from Some, or returns defaultVal if None.',
        typeLangImpl: 'function getOrElse<a>(opt: Option<a>, defaultVal: a): a {\n  match (opt) {\n    Some(v) => v\n    None => defaultVal\n  }\n}',
        jsImpl: '(opt, defaultVal) => (opt?.$tag === "Some" ? opt.val : defaultVal)',
        example: 'Option.getOrElse(None, 100) // 100'
      },
      {
        name: 'filter',
        signature: 'filter<a>(opt: Option<a>, pred: (x: a) => boolean): Option<a>',
        description: 'Retains the value if Some and pred(val) is true, otherwise returns None.',
        typeLangImpl: 'function filter<a>(opt: Option<a>, pred: (x: a) => boolean): Option<a> {\n  match (opt) {\n    Some(v) => if (pred(v)) Some(v) else None\n    None => None\n  }\n}',
        jsImpl: '(opt, pred) => (opt?.$tag === "Some" && pred(opt.val) ? opt : $None)',
        example: 'Option.filter(Some(12), (x: number) => x % 2 == 0) // Some(12)'
      },
      {
        name: 'fold',
        signature: 'fold<a, b>(opt: Option<a>, defaultVal: b, fn: (x: a) => b): b',
        description: 'Applies fn if Some, or returns defaultVal if None.',
        typeLangImpl: 'function fold<a, b>(opt: Option<a>, defaultVal: b, fn: (x: a) => b): b {\n  match (opt) {\n    Some(v) => fn(v)\n    None => defaultVal\n  }\n}',
        jsImpl: '(opt, defaultVal, fn) => (opt?.$tag === "Some" ? fn(opt.val) : defaultVal)',
        example: 'Option.fold(Some("hello"), 0, (s: string) => String.len(s)) // 5'
      }
    ]
  },
  {
    id: 'Result',
    name: 'Result',
    category: 'Monad',
    tagline: 'Railway-oriented error handling with explicit failure values',
    description: 'Result is a type used for returning and propagating errors. It has two variants: Ok representing success and containing a value, and Err representing error and containing an error cause.',
    typeDefinition: `type Result<a, e> =
  | Ok(val: a): Result<a, e>
  | Err(err: e): Result<a, e>`,
    lawsDoc: {
      leftIdentity: 'flatMap(pure(x), f)  ===  f(x)',
      rightIdentity: 'flatMap(m, pure)  ===  m',
      associativity: 'flatMap(flatMap(m, f), g)  ===  flatMap(m, (x) => flatMap(f(x), g))'
    },
    doNotationSnippet: `import Result.{ Ok, Err, map, mapError, getOrElse }

function safeCalculate(rawInput: string): Result<number, string> {
  do(Result) {
    num <- parseNumber(rawInput);
    positive <- if (num > 0) Ok(num) else Err("Number must be positive");
    reciprocal <- if (positive != 0) Ok(100 / positive) else Err("Division by zero");
    pure reciprocal * 2;
  }
}`,
    typeLangSource: `// Result Module Implementation in TypeLang
module Result {
  export function pure<a, e>(val: a): Result<a, e> {
    Ok(val)
  }

  export function of<a, e>(val: a): Result<a, e> {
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

  export function getOrElse<a, e>(res: Result<a, e>, defaultVal: a): a {
    match (res) {
      Ok(v) => v
      Err(_) => defaultVal
    }
  }

  export function orElse<a, e>(res: Result<a, e>, altRes: Result<a, e>): Result<a, e> {
    match (res) {
      Ok(_) => res
      Err(_) => altRes
    }
  }

  export function map<a, b, e>(res: Result<a, e>, fn: (x: a) => b): Result<b, e> {
    match (res) {
      Ok(v) => Ok(fn(v))
      Err(err) => Err(err)
    }
  }

  export function mapError<a, e, e2>(res: Result<a, e>, fn: (err: e) => e2): Result<a, e2> {
    match (res) {
      Ok(v) => Ok(v)
      Err(err) => Err(fn(err))
    }
  }

  export function flatMap<a, b, e>(res: Result<a, e>, fn: (x: a) => Result<b, e>): Result<b, e> {
    match (res) {
      Ok(v) => fn(v)
      Err(err) => Err(err)
    }
  }

  export function fold<a, e, b>(res: Result<a, e>, onErr: (err: e) => b, onOk: (val: a) => b): b {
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

  export function fromOption<a, e>(opt: Option<a>, err: e): Result<a, e> {
    match (opt) {
      Some(v) => Ok(v)
      None => Err(err)
    }
  }

  export function fromTry<a>(fn: () => a): Result<a, string> {
    // Wrapped with runtime try/catch
    Ok(fn())
  }
}`,
    jsSource: `const $Ok = (val) => Object.freeze({ $tag: "Ok", val, $args: [val] });
const $Err = (err) => Object.freeze({ $tag: "Err", err, $args: [err] });
const $Result = {
  Ok: $Ok,
  Err: $Err,
  pure: $Ok,
  of: $Ok,
  isOk: (res) => Boolean(res && typeof res === "object" && res.$tag === "Ok"),
  isErr: (res) => Boolean(!res || typeof res !== "object" || res.$tag === "Err"),
  getOrElse: (res, defaultVal) => (res && typeof res === "object" && res.$tag === "Ok" ? res.val : defaultVal),
  map: (res, fn) => (res && typeof res === "object" && res.$tag === "Ok" && typeof fn === "function" ? $Ok(fn(res.val)) : res),
  mapError: (res, fn) => (res && typeof res === "object" && res.$tag === "Err" && typeof fn === "function" ? $Err(fn(res.err)) : res),
  flatMap: (res, fn) => (res && typeof res === "object" && res.$tag === "Ok" && typeof fn === "function" ? fn(res.val) : res),
  flatten: (res) => (res && typeof res === "object" && res.$tag === "Ok" ? res.val : res),
  toOption: (res) => (res && typeof res === "object" && res.$tag === "Ok" ? $Some(res.val) : $None),
  fromOption: (opt, err) => (opt && typeof opt === "object" && opt.$tag === "Some" ? $Ok(opt.val) : $Err(err)),
  fold: (res, onErr, onOk) => (res && typeof res === "object" && res.$tag === "Ok" && typeof onOk === "function" ? onOk(res.val) : (typeof onErr === "function" ? onErr(res && res.$tag === "Err" ? res.err : res) : res)),
  orElse: (res, alt) => (res && typeof res === "object" && res.$tag === "Ok" ? res : alt),
  zip: (a, b) => (a && typeof a === "object" && a.$tag === "Ok" && b && typeof b === "object" && b.$tag === "Ok" ? $Ok([a.val, b.val]) : (a && a.$tag === "Err" ? a : b)),
  tap: (res, fn) => { if (res && typeof res === "object" && res.$tag === "Ok" && typeof fn === "function") fn(res.val); return res; },
  fromTry: (fn) => { try { return $Ok(typeof fn === "function" ? fn() : fn); } catch(e) { return $Err(e?.message || String(e)); } }
};`,
    functions: [
      {
        name: 'pure',
        signature: 'pure<a, e>(val: a): Result<a, e>',
        description: 'Lifts a successful value into a Result by wrapping with Ok(val).',
        typeLangImpl: 'function pure<a, e>(val: a): Result<a, e> { Ok(val) }',
        jsImpl: '(val) => $Ok(val)',
        example: 'let res = Result.pure(200) // Ok(200)'
      },
      {
        name: 'map',
        signature: 'map<a, b, e>(res: Result<a, e>, fn: (x: a) => b): Result<b, e>',
        description: 'Transforms the successful Ok value, leaving Err untouched.',
        typeLangImpl: 'function map<a, b, e>(res: Result<a, e>, fn: (x: a) => b): Result<b, e> {\n  match (res) {\n    Ok(v) => Ok(fn(v))\n    Err(e) => Err(e)\n  }\n}',
        jsImpl: '(res, fn) => (res?.$tag === "Ok" ? $Ok(fn(res.val)) : res)',
        example: 'Result.map(Ok(10), (x: number) => x * 5) // Ok(50)'
      },
      {
        name: 'mapError',
        signature: 'mapError<a, e, e2>(res: Result<a, e>, fn: (err: e) => e2): Result<a, e2>',
        description: 'Transforms the error inside Err, leaving Ok untouched.',
        typeLangImpl: 'function mapError<a, e, e2>(res: Result<a, e>, fn: (err: e) => e2): Result<a, e2> {\n  match (res) {\n    Ok(v) => Ok(v)\n    Err(e) => Err(fn(e))\n  }\n}',
        jsImpl: '(res, fn) => (res?.$tag === "Err" ? $Err(fn(res.err)) : res)',
        example: 'Result.mapError(Err(404), (code: number) => concat("HTTP Error ", to_string(code)))'
      },
      {
        name: 'flatMap',
        signature: 'flatMap<a, b, e>(res: Result<a, e>, fn: (x: a) => Result<b, e>): Result<b, e>',
        description: 'Sequences fallible operations. If Ok, calls fn with the value; if Err, stops early.',
        typeLangImpl: 'function flatMap<a, b, e>(res: Result<a, e>, fn: (x: a) => Result<b, e>): Result<b, e> {\n  match (res) {\n    Ok(v) => fn(v)\n    Err(e) => Err(e)\n  }\n}',
        jsImpl: '(res, fn) => (res?.$tag === "Ok" ? fn(res.val) : res)',
        example: 'Result.flatMap(safeParse("10"), (n: number) => safeDivide(100, n))'
      },
      {
        name: 'fold',
        signature: 'fold<a, e, b>(res: Result<a, e>, onErr: (err: e) => b, onOk: (val: a) => b): b',
        description: 'Folds a Result into a single output by handling both Ok and Err cases.',
        typeLangImpl: 'function fold<a, e, b>(res: Result<a, e>, onErr: (err: e) => b, onOk: (val: a) => b): b {\n  match (res) {\n    Ok(v) => onOk(v)\n    Err(e) => onErr(e)\n  }\n}',
        jsImpl: '(res, onErr, onOk) => (res?.$tag === "Ok" ? onOk(res.val) : onErr(res.err))',
        example: 'Result.fold(res, (err: string) => 0, (val: number) => val)'
      }
    ]
  },
  {
    id: 'Either',
    name: 'Either',
    category: 'Monad',
    tagline: 'Disjoint union representing two possible types (Left or Right)',
    description: 'The Either type represents values with two possibilities: Left(a) or Right(b). By convention, Right is used to contain successful values, and Left contains error or auxiliary data.',
    typeDefinition: `type Either<l, r> =
  | Left(left: l): Either<l, r>
  | Right(right: r): Either<l, r>`,
    lawsDoc: {
      leftIdentity: 'flatMap(pure(x), f)  ===  f(x)',
      rightIdentity: 'flatMap(m, pure)  ===  m',
      associativity: 'flatMap(flatMap(m, f), g)  ===  flatMap(m, (x) => flatMap(f(x), g))'
    },
    doNotationSnippet: `import Either.{ Left, Right, map, fold }

let computation = do(Either) {
  valA <- Right(10);
  valB <- Right(20);
  pure valA + valB;
}`,
    typeLangSource: `// Either Module Implementation in TypeLang
module Either {
  export function pure<l, r>(val: r): Either<l, r> {
    Right(val)
  }

  export function of<l, r>(val: r): Either<l, r> {
    Right(val)
  }

  export function left<l, r>(lVal: l): Either<l, r> {
    Left(lVal)
  }

  export function right<l, r>(rVal: r): Either<l, r> {
    Right(rVal)
  }

  export function isRight<l, r>(e: Either<l, r>): boolean {
    match (e) {
      Right(_) => true
      Left(_) => false
    }
  }

  export function isLeft<l, r>(e: Either<l, r>): boolean {
    match (e) {
      Right(_) => false
      Left(_) => true
    }
  }

  export function getOrElse<l, r>(e: Either<l, r>, defaultVal: r): r {
    match (e) {
      Right(v) => v
      Left(_) => defaultVal
    }
  }

  export function map<l, r, r2>(e: Either<l, r>, fn: (x: r) => r2): Either<l, r2> {
    match (e) {
      Right(v) => Right(fn(v))
      Left(lVal) => Left(lVal)
    }
  }

  export function mapLeft<l, r, l2>(e: Either<l, r>, fn: (err: l) => l2): Either<l2, r> {
    match (e) {
      Right(v) => Right(v)
      Left(lVal) => Left(fn(lVal))
    }
  }

  export function flatMap<l, r, r2>(e: Either<l, r>, fn: (x: r) => Either<l, r2>): Either<l, r2> {
    match (e) {
      Right(v) => fn(v)
      Left(lVal) => Left(lVal)
    }
  }

  export function fold<l, r, b>(e: Either<l, r>, onLeft: (l: l) => b, onRight: (r: r) => b): b {
    match (e) {
      Right(v) => onRight(v)
      Left(lVal) => onLeft(lVal)
    }
  }

  export function swap<l, r>(e: Either<l, r>): Either<r, l> {
    match (e) {
      Right(v) => Left(v)
      Left(lVal) => Right(lVal)
    }
  }
}`,
    jsSource: `const $Left = (left) => Object.freeze({ $tag: "Left", left, $args: [left] });
const $Right = (right) => Object.freeze({ $tag: "Right", right, $args: [right] });
const $Either = {
  Left: $Left,
  Right: $Right,
  pure: $Right,
  of: $Right,
  left: $Left,
  right: $Right,
  isLeft: (e) => Boolean(e && typeof e === "object" && e.$tag === "Left"),
  isRight: (e) => Boolean(e && typeof e === "object" && e.$tag === "Right"),
  getOrElse: (e, defaultVal) => (e && typeof e === "object" && e.$tag === "Right" ? e.right : defaultVal),
  map: (e, fn) => (e && typeof e === "object" && e.$tag === "Right" && typeof fn === "function" ? $Right(fn(e.right)) : e),
  mapLeft: (e, fn) => (e && typeof e === "object" && e.$tag === "Left" && typeof fn === "function" ? $Left(fn(e.left)) : e),
  flatMap: (e, fn) => (e && typeof e === "object" && e.$tag === "Right" && typeof fn === "function" ? fn(e.right) : e),
  fold: (e, onLeft, onRight) => (e && typeof e === "object" && e.$tag === "Right" && typeof onRight === "function" ? onRight(e.right) : (typeof onLeft === "function" ? onLeft(e && e.$tag === "Left" ? e.left : e) : e)),
  swap: (e) => (e && typeof e === "object" && e.$tag === "Right" ? $Left(e.right) : (e && e.$tag === "Left" ? $Right(e.left) : e)),
  toOption: (e) => (e && typeof e === "object" && e.$tag === "Right" ? $Some(e.right) : $None),
  toResult: (e) => (e && typeof e === "object" && e.$tag === "Right" ? $Ok(e.right) : $Err(e?.left)),
  fromResult: (res) => (res && typeof res === "object" && res.$tag === "Ok" ? $Right(res.val) : $Left(res?.err))
};`,
    functions: [
      {
        name: 'pure',
        signature: 'pure<l, r>(val: r): Either<l, r>',
        description: 'Lifts a value into Right(val).',
        typeLangImpl: 'function pure<l, r>(val: r): Either<l, r> { Right(val) }',
        jsImpl: '(val) => $Right(val)',
        example: 'Either.pure(42) // Right(42)'
      },
      {
        name: 'swap',
        signature: 'swap<l, r>(e: Either<l, r>): Either<r, l>',
        description: 'Swaps Left to Right and Right to Left.',
        typeLangImpl: 'function swap<l, r>(e: Either<l, r>): Either<r, l> {\n  match (e) {\n    Right(r) => Left(r)\n    Left(l) => Right(l)\n  }\n}',
        jsImpl: '(e) => (e.$tag === "Right" ? $Left(e.right) : $Right(e.left))',
        example: 'Either.swap(Left("err")) // Right("err")'
      }
    ]
  },
  {
    id: 'Reader',
    name: 'Reader',
    category: 'Monad',
    tagline: 'Dependency injection & environment propagation without global state',
    description: 'The Reader monad represents a computation that can read values from a shared environment r, pass it implicitly, and compute a result a.',
    typeDefinition: `type Reader<r, a> = {
  run: (environment: r) => a
}`,
    lawsDoc: {
      leftIdentity: 'flatMap(pure(x), f)  ===  f(x)',
      rightIdentity: 'flatMap(m, pure)  ===  m',
      associativity: 'flatMap(flatMap(m, f), g)  ===  flatMap(m, (x) => flatMap(f(x), g))'
    },
    doNotationSnippet: `import Reader.{ ask, asks, run, local }

type Config = { host: string, port: number }

let buildUrl = do(Reader) {
  cfg <- Reader.ask();
  pure concat("https://", concat(cfg.host, concat(":", to_string(cfg.port))));
}

let endpoint = Reader.run(buildUrl, { host: "localhost", port: 8080 })`,
    typeLangSource: `// Reader Module Implementation in TypeLang
module Reader {
  export function pure<r, a>(val: a): Reader<r, a> {
    { run: (_env: r) => val }
  }

  export function ask<r>(): Reader<r, r> {
    { run: (env: r) => env }
  }

  export function asks<r, a>(fn: (env: r) => a): Reader<r, a> {
    { run: (env: r) => fn(env) }
  }

  export function run<r, a>(reader: Reader<r, a>, environment: r): a {
    reader.run(environment)
  }

  export function map<r, a, b>(reader: Reader<r, a>, fn: (x: a) => b): Reader<r, b> {
    { run: (env: r) => fn(reader.run(env)) }
  }

  export function flatMap<r, a, b>(reader: Reader<r, a>, fn: (x: a) => Reader<r, b>): Reader<r, b> {
    { run: (env: r) => {
        let val = reader.run(env);
        let nextReader = fn(val);
        nextReader.run(env)
      }
    }
  }

  export function local<r, r2, a>(reader: Reader<r, a>, transformEnv: (env: r2) => r): Reader<r2, a> {
    { run: (env: r2) => reader.run(transformEnv(env)) }
  }
}`,
    jsSource: `const $wrapReader = (fn) => ({ $tag: "Reader", run: typeof fn === "function" ? fn : (_r) => fn });
const $Reader = {
  pure: (v) => $wrapReader((_r) => v),
  of: (v) => $wrapReader((_r) => v),
  ask: () => $wrapReader((r) => r),
  asks: (fn) => $wrapReader((r) => typeof fn === "function" ? fn(r) : r),
  run: (reader, env) => (reader && typeof reader.run === "function" ? reader.run(env) : reader),
  map: (reader, fn) => $wrapReader((r) => { const v = reader && typeof reader.run === "function" ? reader.run(r) : reader; return typeof fn === "function" ? fn(v) : v; }),
  flatMap: (reader, fn) => $wrapReader((r) => { const v = reader && typeof reader.run === "function" ? reader.run(r) : reader; const next = typeof fn === "function" ? fn(v) : v; return next && typeof next.run === "function" ? next.run(r) : next; }),
  local: (reader, transformEnv) => $wrapReader((r) => { const tr = typeof transformEnv === "function" ? transformEnv(r) : r; return reader && typeof reader.run === "function" ? reader.run(tr) : reader; })
};`,
    functions: [
      {
        name: 'ask',
        signature: 'ask<r>(): Reader<r, r>',
        description: 'Retrieves the current ambient environment.',
        typeLangImpl: 'function ask<r>(): Reader<r, r> { { run: (env: r) => env } }',
        jsImpl: '() => $wrapReader((r) => r)',
        example: 'Reader.ask()'
      },
      {
        name: 'asks',
        signature: 'asks<r, a>(fn: (env: r) => a): Reader<r, a>',
        description: 'Projects a property or function out of the environment.',
        typeLangImpl: 'function asks<r, a>(fn: (env: r) => a): Reader<r, a> { { run: (env: r) => fn(env) } }',
        jsImpl: '(fn) => $wrapReader((r) => fn(r))',
        example: 'Reader.asks((c: Config) => c.port)'
      },
      {
        name: 'run',
        signature: 'run<r, a>(reader: Reader<r, a>, environment: r): a',
        description: 'Executes the Reader computation by supplying the environment.',
        typeLangImpl: 'function run<r, a>(reader: Reader<r, a>, environment: r): a { reader.run(environment) }',
        jsImpl: '(reader, env) => reader.run(env)',
        example: 'Reader.run(myReader, { token: "abc" })'
      }
    ]
  },
  {
    id: 'Writer',
    name: 'Writer',
    category: 'Monad',
    tagline: 'Pure functional accumulator and audit trail logging',
    description: 'The Writer monad allows accumulating an auxiliary log or monoid alongside a computed result, without mutating any global state.',
    typeDefinition: `type Writer<w, a> = {
  val: a,
  log: [w],
  run: () => (a, [w])
}`,
    lawsDoc: {
      leftIdentity: 'flatMap(pure(x), f)  ===  f(x)',
      rightIdentity: 'flatMap(m, pure)  ===  m',
      associativity: 'flatMap(flatMap(m, f), g)  ===  flatMap(m, (x) => flatMap(f(x), g))'
    },
    doNotationSnippet: `import Writer.{ tell, run }

let loggedCompute = do(Writer) {
  _ <- Writer.tell("Parsing parameters");
  let val = 42;
  _ <- Writer.tell("Calculated master answer");
  pure val;
}

let result = Writer.run(loggedCompute)
let val = result[0]
let logs = result[1]`,
    typeLangSource: `// Writer Module Implementation in TypeLang
module Writer {
  export function pure<w, a>(val: a): Writer<w, a> {
    { val: val, log: [] }
  }

  export function tell<w>(entry: w): Writer<w, void> {
    { val: (), log: [entry] }
  }

  export function run<w, a>(writer: Writer<w, a>): (a, [w]) {
    (writer.val, writer.log)
  }

  export function value<w, a>(writer: Writer<w, a>): a {
    writer.val
  }

  export function log<w, a>(writer: Writer<w, a>): [w] {
    writer.log
  }

  export function map<w, a, b>(writer: Writer<w, a>, fn: (x: a) => b): Writer<w, b> {
    { val: fn(writer.val), log: writer.log }
  }

  export function flatMap<w, a, b>(writer: Writer<w, a>, fn: (x: a) => Writer<w, b>): Writer<w, b> {
    let next = fn(writer.val);
    { val: next.val, log: Array.concat(writer.log, next.log) }
  }
}`,
    jsSource: `const $wrapWriter = (val, log = []) => ({ $tag: "Writer", val, log: Array.isArray(log) ? log : [log], run: () => [val, Array.isArray(log) ? log : [log]] });
const $Writer = {
  pure: (v) => $wrapWriter(v, []),
  of: (v) => $wrapWriter(v, []),
  tell: (entry) => $wrapWriter(null, [entry]),
  run: (w) => (w && typeof w.run === "function" ? w.run() : [w?.val, w?.log || []]),
  value: (w) => (w ? w.val : null),
  log: (w) => (w && Array.isArray(w.log) ? w.log : []),
  map: (w, fn) => $wrapWriter(typeof fn === "function" ? fn(w?.val) : w?.val, w?.log || []),
  flatMap: (w, fn) => { const next = typeof fn === "function" ? fn(w?.val) : null; return $wrapWriter(next?.val, [...(w?.log || []), ...(next?.log || [])]); },
  listen: (w) => $wrapWriter([w?.val, w?.log || []], w?.log || [])
};`,
    functions: [
      {
        name: 'tell',
        signature: 'tell<w>(entry: w): Writer<w, void>',
        description: 'Appends a single log entry into the Writer accumulator.',
        typeLangImpl: 'function tell<w>(entry: w): Writer<w, void> { { val: (), log: [entry] } }',
        jsImpl: '(entry) => $wrapWriter(null, [entry])',
        example: 'Writer.tell("Step 1 done")'
      },
      {
        name: 'run',
        signature: 'run<w, a>(writer: Writer<w, a>): (a, [w])',
        description: 'Executes the Writer computation and returns a tuple of (value, logs).',
        typeLangImpl: 'function run<w, a>(writer: Writer<w, a>): (a, [w]) { (writer.val, writer.log) }',
        jsImpl: '(w) => [w.val, w.log]',
        example: 'let res = Writer.run(w)'
      }
    ]
  },
  {
    id: 'State',
    name: 'State',
    category: 'Monad',
    tagline: 'Pure stateful computation without mutable variables',
    description: 'The State monad models stateful computations as pure functions of type (s: State) => (result: a, nextState: s).',
    typeDefinition: `type State<s, a> = {
  run: (initialState: s) => (a, s)
}`,
    lawsDoc: {
      leftIdentity: 'flatMap(pure(x), f)  ===  f(x)',
      rightIdentity: 'flatMap(m, pure)  ===  m',
      associativity: 'flatMap(flatMap(m, f), g)  ===  flatMap(m, (x) => flatMap(f(x), g))'
    },
    doNotationSnippet: `import State.{ get, set, modify, run }

let counterPipeline = do(State) {
  count <- State.get();
  _ <- State.set(count + 1);
  _ <- State.modify((s: number) => s * 10);
  pure count;
}

let result = State.run(counterPipeline, 5) // (5, 60)`,
    typeLangSource: `// State Module Implementation in TypeLang
module State {
  export function pure<s, a>(val: a): State<s, a> {
    { run: (s: s) => (val, s) }
  }

  export function get<s>(): State<s, s> {
    { run: (s: s) => (s, s) }
  }

  export function set<s>(newState: s): State<s, void> {
    { run: (_s: s) => ((), newState) }
  }

  export function modify<s>(fn: (s: s) => s): State<s, void> {
    { run: (s: s) => ((), fn(s)) }
  }

  export function run<s, a>(st: State<s, a>, initialState: s): (a, s) {
    st.run(initialState)
  }

  export function evalState<s, a>(st: State<s, a>, initialState: s): a {
    let r = st.run(initialState);
    r[0]
  }

  export function execState<s, a>(st: State<s, a>, initialState: s): s {
    let r = st.run(initialState);
    r[1]
  }

  export function map<s, a, b>(st: State<s, a>, fn: (x: a) => b): State<s, b> {
    { run: (s: s) => {
        let res = st.run(s);
        (fn(res[0]), res[1])
      }
    }
  }

  export function flatMap<s, a, b>(st: State<s, a>, fn: (x: a) => State<s, b>): State<s, b> {
    { run: (s: s) => {
        let res = st.run(s);
        let nextStateMonad = fn(res[0]);
        nextStateMonad.run(res[1])
      }
    }
  }
}`,
    jsSource: `const $wrapState = (fn) => ({ $tag: "State", run: typeof fn === "function" ? fn : (s) => [null, s] });
const $State = {
  pure: (v) => $wrapState((s) => [v, s]),
  of: (v) => $wrapState((s) => [v, s]),
  get: () => $wrapState((s) => [s, s]),
  set: (ns) => $wrapState((_s) => [null, ns]),
  modify: (fn) => $wrapState((s) => [null, typeof fn === "function" ? fn(s) : s]),
  run: (st, s) => (st && typeof st.run === "function" ? st.run(s) : [null, s]),
  evalState: (st, s) => { const r = st && typeof st.run === "function" ? st.run(s) : [null, s]; return Array.isArray(r) ? r[0] : r; },
  execState: (st, s) => { const r = st && typeof st.run === "function" ? st.run(s) : [null, s]; return Array.isArray(r) ? r[1] : r; },
  map: (st, fn) => $wrapState((s) => { const [v, ns] = st && typeof st.run === "function" ? st.run(s) : [null, s]; return [typeof fn === "function" ? fn(v) : v, ns]; }),
  flatMap: (st, fn) => $wrapState((s) => { const [v, ns] = st && typeof st.run === "function" ? st.run(s) : [null, s]; const next = typeof fn === "function" ? fn(v) : null; return next && typeof next.run === "function" ? next.run(ns) : [null, ns]; })
};`,
    functions: [
      {
        name: 'get',
        signature: 'get<s>(): State<s, s>',
        description: 'Fetches the current state value.',
        typeLangImpl: 'function get<s>(): State<s, s> { { run: (s: s) => (s, s) } }',
        jsImpl: '() => $wrapState((s) => [s, s])',
        example: 'State.get()'
      },
      {
        name: 'set',
        signature: 'set<s>(newState: s): State<s, void>',
        description: 'Replaces the existing state with newState.',
        typeLangImpl: 'function set<s>(newState: s): State<s, void> { { run: (_s: s) => ((), newState) } }',
        jsImpl: '(ns) => $wrapState((_s) => [null, ns])',
        example: 'State.set(100)'
      },
      {
        name: 'modify',
        signature: 'modify<s>(fn: (s: s) => s): State<s, void>',
        description: 'Modifies the current state with a transition function fn.',
        typeLangImpl: 'function modify<s>(fn: (s: s) => s): State<s, void> { { run: (s: s) => ((), fn(s)) } }',
        jsImpl: '(fn) => $wrapState((s) => [null, fn(s)])',
        example: 'State.modify((s: number) => s + 1)'
      }
    ]
  },
  {
    id: 'Task',
    name: 'Task',
    category: 'Monad',
    tagline: 'Lazy and composable asynchronous computations',
    description: 'The Task monad encapsulates lazy computations that produce a value when executed via Task.run().',
    typeDefinition: `type Task<a> = {
  run: () => a
}`,
    lawsDoc: {
      leftIdentity: 'flatMap(pure(x), f)  ===  f(x)',
      rightIdentity: 'flatMap(m, pure)  ===  m',
      associativity: 'flatMap(flatMap(m, f), g)  ===  flatMap(m, (x) => flatMap(f(x), g))'
    },
    doNotationSnippet: `import Task.{ succeed, delay, run }

let asyncPipeline = do(Task) {
  raw <- Task.succeed(100);
  computed <- Task.delay(() => raw * 2);
  pure computed + 50;
}

let result = Task.run(asyncPipeline) // 250`,
    typeLangSource: `// Task Module Implementation in TypeLang
module Task {
  export function pure<a>(val: a): Task<a> {
    { run: () => val }
  }

  export function succeed<a>(val: a): Task<a> {
    { run: () => val }
  }

  export function delay<a>(fn: () => a): Task<a> {
    { run: fn }
  }

  export function run<a>(task: Task<a>): a {
    task.run()
  }

  export function map<a, b>(task: Task<a>, fn: (x: a) => b): Task<b> {
    { run: () => fn(task.run()) }
  }

  export function flatMap<a, b>(task: Task<a>, fn: (x: a) => Task<b>): Task<b> {
    { run: () => {
        let val = task.run();
        let nextTask = fn(val);
        nextTask.run()
      }
    }
  }
}`,
    jsSource: `const $wrapTask = (fn) => ({ $tag: "Task", run: typeof fn === "function" ? fn : () => fn });
const $Task = {
  pure: (v) => $wrapTask(() => v),
  of: (v) => $wrapTask(() => v),
  succeed: (v) => $wrapTask(() => v),
  delay: (fn) => $wrapTask(typeof fn === "function" ? fn : () => fn),
  run: (t) => (t && typeof t.run === "function" ? t.run() : t),
  map: (t, fn) => $wrapTask(() => { const v = t && typeof t.run === "function" ? t.run() : t; return typeof fn === "function" ? fn(v) : v; }),
  flatMap: (t, fn) => $wrapTask(() => { const v = t && typeof t.run === "function" ? t.run() : t; const next = typeof fn === "function" ? fn(v) : v; return next && typeof next.run === "function" ? next.run() : next; })
};`,
    functions: [
      {
        name: 'succeed',
        signature: 'succeed<a>(val: a): Task<a>',
        description: 'Creates a Task that immediately resolves to val upon execution.',
        typeLangImpl: 'function succeed<a>(val: a): Task<a> { { run: () => val } }',
        jsImpl: '(val) => $wrapTask(() => val)',
        example: 'Task.succeed("data")'
      },
      {
        name: 'run',
        signature: 'run<a>(task: Task<a>): a',
        description: 'Executes the task computation and returns the computed result.',
        typeLangImpl: 'function run<a>(task: Task<a>): a { task.run() }',
        jsImpl: '(task) => task.run()',
        example: 'Task.run(t)'
      }
    ]
  },
  {
    id: 'IO',
    name: 'IO',
    category: 'Monad',
    tagline: 'Deferred input/output and referentially transparent side-effects',
    description: 'The IO monad represents deferred I/O operations, ensuring pure functional code remains free of unmanaged side effects until IO.run() is invoked.',
    typeDefinition: `type IO<a> = {
  run: () => a
}`,
    lawsDoc: {
      leftIdentity: 'flatMap(pure(x), f)  ===  f(x)',
      rightIdentity: 'flatMap(m, pure)  ===  m',
      associativity: 'flatMap(flatMap(m, f), g)  ===  flatMap(m, (x) => flatMap(f(x), g))'
    },
    doNotationSnippet: `import IO.{ println, delay, run }

let program = do(IO) {
  _ <- IO.println("Starting application...");
  time <- IO.delay(() => Date.now());
  _ <- IO.println(concat("Current timestamp: ", to_string(time)));
  pure 0;
}

IO.run(program)`,
    typeLangSource: `// IO Module Implementation in TypeLang
module IO {
  export function pure<a>(val: a): IO<a> {
    { run: () => val }
  }

  export function delay<a>(fn: () => a): IO<a> {
    { run: fn }
  }

  export function run<a>(io: IO<a>): a {
    io.run()
  }

  export function println(msg: string): IO<void> {
    { run: () => println(msg) }
  }

  export function map<a, b>(io: IO<a>, fn: (x: a) => b): IO<b> {
    { run: () => fn(io.run()) }
  }

  export function flatMap<a, b>(io: IO<a>, fn: (x: a) => IO<b>): IO<b> {
    { run: () => {
        let val = io.run();
        let nextIO = fn(val);
        nextIO.run()
      }
    }
  }
}`,
    jsSource: `const $wrapIO = (comp) => ({ $tag: "IO", run: typeof comp === "function" ? comp : () => comp });
const $IO = {
  pure: (v) => $wrapIO(() => v),
  of: (v) => $wrapIO(() => v),
  delay: (fn) => $wrapIO(typeof fn === "function" ? fn : () => fn),
  map: (io, fn) => $wrapIO(() => { const v = io && typeof io.run === "function" ? io.run() : io; return typeof fn === "function" ? fn(v) : v; }),
  flatMap: (io, fn) => $wrapIO(() => { const v = io && typeof io.run === "function" ? io.run() : io; const next = typeof fn === "function" ? fn(v) : v; return next && typeof next.run === "function" ? next.run() : next; }),
  run: (io) => (io && typeof io.run === "function" ? io.run() : io),
  println: (msg) => $wrapIO(() => console.log(String(msg)))
};`,
    functions: [
      {
        name: 'println',
        signature: 'println(msg: string): IO<void>',
        description: 'Creates a deferred IO operation to print a string message to console.',
        typeLangImpl: 'function println(msg: string): IO<void> { { run: () => println(msg) } }',
        jsImpl: '(msg) => $wrapIO(() => console.log(String(msg)))',
        example: 'IO.println("Hello World")'
      },
      {
        name: 'readLine',
        signature: 'readLine(): string',
        description: 'Reads a single line from standard input (stripping any trailing newline). Returns an empty string on EOF.',
        typeLangImpl: 'function readLine(): string',
        jsImpl: '$read_line',
        example: 'let line = IO.readLine()'
      },
      {
        name: 'prompt',
        signature: 'prompt(msg: string): string',
        description: 'Writes a prompt message to standard output without a trailing newline, flushes, and reads one line from standard input.',
        typeLangImpl: 'function prompt(msg: string): string',
        jsImpl: '$io_prompt',
        example: 'let name = IO.prompt("Name: ")'
      },
      {
        name: 'readAll',
        signature: 'readAll(): string',
        description: 'Reads all remaining data from standard input until EOF as a single UTF-8 string.',
        typeLangImpl: 'function readAll(): string',
        jsImpl: '$read_all',
        example: 'let input = IO.readAll()'
      },
      {
        name: 'run',
        signature: 'run<a>(io: IO<a>): a',
        description: 'Executes the IO action, performing all deferred side effects.',
        typeLangImpl: 'function run<a>(io: IO<a>): a { io.run() }',
        jsImpl: '(io) => io.run()',
        example: 'IO.run(action)'
      }
    ]
  },
  {
    id: 'Array',
    name: 'Array',
    category: 'Core',
    tagline: 'Standard array and list manipulation utilities',
    description: 'High-performance collection methods for arrays including immutable transformation, mapping, filtering, reducing, slicing, searching, sorting, and range generation.',
    typeDefinition: `type Array<a> = [a]`,
    typeLangSource: `module Array {
  export function len<a>(arr: a[]): number
  export function map<a, b>(arr: a[], f: (x: a) => b): b[]
  export function filter<a>(arr: a[], pred: (x: a) => boolean): a[]
  export function reduce<a, b>(arr: a[], init: b, f: (acc: b, x: a) => b): b
  export function push<a>(arr: a[], val: a): a[]
  export function slice<a>(arr: a[], start: number, end: number): a[]
  export function concat<a>(a: a[], b: a[]): a[]
  export function join<a>(arr: a[], sep: string): string
  export function reverse<a>(arr: a[]): a[]
  export function includes<a>(arr: a[], val: a): boolean
  export function indexOf<a>(arr: a[], val: a): number
  export function find<a>(arr: a[], pred: (x: a) => boolean): a
  export function some<a>(arr: a[], pred: (x: a) => boolean): boolean
  export function every<a>(arr: a[], pred: (x: a) => boolean): boolean
  export function flatMap<a, b>(arr: a[], f: (x: a) => b[]): b[]
  export function sort<a>(arr: a[]): a[]
  export function range(start: number, end: number): number[]
}`,
    jsSource: `const $Array = {
  len: (arr) => Array.isArray(arr) ? arr.length : 0,
  map: (arr, fn) => Array.isArray(arr) && typeof fn === "function" ? arr.map(fn) : [],
  filter: (arr, fn) => Array.isArray(arr) && typeof fn === "function" ? arr.filter(fn) : [],
  reduce: (arr, init, fn) => Array.isArray(arr) && typeof fn === "function" ? arr.reduce(fn, init) : init,
  push: (arr, elem) => Array.isArray(arr) ? [...arr, elem] : [elem],
  slice: (arr, start, end) => Array.isArray(arr) ? arr.slice(start, end) : [],
  concat: (a, b) => Array.isArray(a) && Array.isArray(b) ? a.concat(b) : [],
  join: (arr, sep) => Array.isArray(arr) ? arr.join(sep) : "",
  reverse: (arr) => Array.isArray(arr) ? [...arr].reverse() : [],
  includes: (arr, val) => Array.isArray(arr) ? arr.includes(val) : false,
  indexOf: (arr, val) => Array.isArray(arr) ? arr.indexOf(val) : -1,
  find: (arr, pred) => Array.isArray(arr) ? arr.find(pred) : null,
  some: (arr, pred) => Array.isArray(arr) ? arr.some(pred) : false,
  every: (arr, pred) => Array.isArray(arr) ? arr.every(pred) : false,
  flatMap: (arr, fn) => Array.isArray(arr) ? arr.flatMap(fn) : [],
  sort: (arr) => Array.isArray(arr) ? [...arr].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) : [],
  range: (start, end) => { const out = []; for (let i = start; i < end; i++) out.push(i); return out; }
};`,
    functions: [
      {
        name: 'len',
        signature: 'len<a>(arr: [a]): number',
        description: 'Returns the number of elements in an array.',
        typeLangImpl: 'extern function len<a>(arr: [a]): number',
        jsImpl: '(arr) => arr.length',
        example: 'println(to_string(Array.len([1, 2, 3])))'
      },
      {
        name: 'map',
        signature: 'map<a, b>(arr: [a], fn: (x: a) => b): [b]',
        description: 'Creates a new array by applying fn to every element.',
        typeLangImpl: 'extern function map<a, b>(arr: [a], fn: (x: a) => b): [b]',
        jsImpl: '(arr, fn) => arr.map(fn)',
        example: 'let doubled = Array.map([1, 2, 3], fn(x: number) => x * 2)\nprintln(to_string(doubled))'
      },
      {
        name: 'filter',
        signature: 'filter<a>(arr: [a], pred: (x: a) => boolean): [a]',
        description: 'Filters array elements matching predicate pred.',
        typeLangImpl: 'extern function filter<a>(arr: [a], pred: (x: a) => boolean): [a]',
        jsImpl: '(arr, pred) => arr.filter(pred)',
        example: 'let evens = Array.filter([1, 2, 3, 4], fn(x: number) => x % 2 == 0)\nprintln(to_string(evens))'
      },
      {
        name: 'reduce',
        signature: 'reduce<a, b>(arr: [a], init: b, fn: (acc: b, elem: a) => b): b',
        description: 'Reduces an array to a single value starting from init and folding left with fn.',
        typeLangImpl: 'extern function reduce<a, b>(arr: [a], init: b, fn: (acc: b, elem: a) => b): b',
        jsImpl: '(arr, init, fn) => arr.reduce(fn, init)',
        example: 'let sum = Array.reduce([1, 2, 3, 4], 0, fn(acc: number, x: number) => acc + x)\nprintln(to_string(sum))'
      },
      {
        name: 'push',
        signature: 'push<a>(arr: [a], elem: a): [a]',
        description: 'Returns a new array with elem appended to the end.',
        typeLangImpl: 'extern function push<a>(arr: [a], elem: a): [a]',
        jsImpl: '(arr, elem) => [...arr, elem]',
        example: 'println(to_string(Array.push([1, 2], 3)))'
      },
      {
        name: 'slice',
        signature: 'slice<a>(arr: [a], start: number, end: number): [a]',
        description: 'Returns a shallow copy of the subarray between start (inclusive) and end (exclusive).',
        typeLangImpl: 'extern function slice<a>(arr: [a], start: number, end: number): [a]',
        jsImpl: '(arr, start, end) => arr.slice(start, end)',
        example: 'println(to_string(Array.slice([10, 20, 30, 40], 1, 3)))'
      },
      {
        name: 'concat',
        signature: 'concat<a>(a: [a], b: [a]): [a]',
        description: 'Concatenates two arrays into a new array preserving order.',
        typeLangImpl: 'extern function concat<a>(a: [a], b: [a]): [a]',
        jsImpl: '(a, b) => a.concat(b)',
        example: 'println(to_string(Array.concat([1, 2], [3, 4])))'
      },
      {
        name: 'join',
        signature: 'join<a>(arr: [a], sep: string): string',
        description: 'Joins array elements into a single string separated by sep.',
        typeLangImpl: 'extern function join<a>(arr: [a], sep: string): string',
        jsImpl: '(arr, sep) => arr.join(sep)',
        example: 'println(Array.join(["a", "b", "c"], "-"))'
      },
      {
        name: 'reverse',
        signature: 'reverse<a>(arr: [a]): [a]',
        description: 'Returns a new array with elements in reverse order.',
        typeLangImpl: 'extern function reverse<a>(arr: [a]): [a]',
        jsImpl: '(arr) => [...arr].reverse()',
        example: 'println(to_string(Array.reverse([1, 2, 3])))'
      },
      {
        name: 'includes',
        signature: 'includes<a>(arr: [a], val: a): boolean',
        description: 'Reports whether arr contains an element equal to val.',
        typeLangImpl: 'extern function includes<a>(arr: [a], val: a): boolean',
        jsImpl: '(arr, val) => arr.includes(val)',
        example: 'println(to_string(Array.includes([1, 2, 3], 2)))'
      },
      {
        name: 'indexOf',
        signature: 'indexOf<a>(arr: [a], val: a): number',
        description: 'Returns the index of the first occurrence of val, or -1 if absent.',
        typeLangImpl: 'extern function indexOf<a>(arr: [a], val: a): number',
        jsImpl: '(arr, val) => arr.indexOf(val)',
        example: 'println(to_string(Array.indexOf(["x", "y", "z"], "y")))'
      },
      {
        name: 'find',
        signature: 'find<a>(arr: [a], pred: (x: a) => boolean): a',
        description: 'Returns the first element matching pred.',
        typeLangImpl: 'extern function find<a>(arr: [a], pred: (x: a) => boolean): a',
        jsImpl: '(arr, pred) => arr.find(pred)',
        example: 'let found = Array.find([3, 7, 10, 14], fn(x: number) => x > 8)\nprintln(to_string(found))'
      },
      {
        name: 'some',
        signature: 'some<a>(arr: [a], pred: (x: a) => boolean): boolean',
        description: 'Returns true if at least one element satisfies pred.',
        typeLangImpl: 'extern function some<a>(arr: [a], pred: (x: a) => boolean): boolean',
        jsImpl: '(arr, pred) => arr.some(pred)',
        example: 'println(to_string(Array.some([1, 3, 4], fn(x: number) => x % 2 == 0)))'
      },
      {
        name: 'every',
        signature: 'every<a>(arr: [a], pred: (x: a) => boolean): boolean',
        description: 'Returns true if every element satisfies pred.',
        typeLangImpl: 'extern function every<a>(arr: [a], pred: (x: a) => boolean): boolean',
        jsImpl: '(arr, pred) => arr.every(pred)',
        example: 'println(to_string(Array.every([2, 4, 6], fn(x: number) => x % 2 == 0)))'
      },
      {
        name: 'flatMap',
        signature: 'flatMap<a, b>(arr: [a], fn: (x: a) => [b]): [b]',
        description: 'Maps each element to an array and flattens the result by one level.',
        typeLangImpl: 'extern function flatMap<a, b>(arr: [a], fn: (x: a) => [b]): [b]',
        jsImpl: '(arr, fn) => arr.flatMap(fn)',
        example: 'println(to_string(Array.flatMap([1, 2, 3], fn(x: number) => [x, x * 10])))'
      },
      {
        name: 'sort',
        signature: 'sort<a>(arr: [a]): [a]',
        description: 'Returns a new array sorted in ascending order.',
        typeLangImpl: 'extern function sort<a>(arr: [a]): [a]',
        jsImpl: '(arr) => [...arr].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))',
        example: 'println(to_string(Array.sort([3, 1, 4, 1, 5])))'
      },
      {
        name: 'range',
        signature: 'range(start: number, end: number): [number]',
        description: 'Generates an array of integers from start (inclusive) up to end (exclusive).',
        typeLangImpl: 'extern function range(start: number, end: number): [number]',
        jsImpl: '(start, end) => Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i)',
        example: 'println(to_string(Array.range(0, 5)))'
      }
    ]
  },
  {
    id: 'String',
    name: 'String',
    category: 'Core',
    tagline: 'Text manipulation, parsing, searching, and formatting operations',
    description: 'Standard UTF-8 string utilities for length, slicing, splitting, trimming, casing, replacing, padding, character codes, and numeric parsing.',
    typeDefinition: `type String = string`,
    typeLangSource: `module String {
  export function len(s: string): number
  export function slice(s: string, start: number, end: number): string
  export function substring(s: string, start: number, end: number): string
  export function split(s: string, delim: string): string[]
  export function contains(s: string, sub: string): boolean
  export function startsWith(s: string, prefix: string): boolean
  export function endsWith(s: string, suffix: string): boolean
  export function indexOf(s: string, needle: string): number
  export function lastIndexOf(s: string, needle: string): number
  export function trim(s: string): string
  export function toUpperCase(s: string): string
  export function toLowerCase(s: string): string
  export function concat(a: string, b: string): string
  export function replace(s: string, search: string, replacement: string): string
  export function replaceAll(s: string, search: string, replacement: string): string
  export function repeat(s: string, count: number): string
  export function padStart(s: string, targetLen: number, pad: string): string
  export function padEnd(s: string, targetLen: number, pad: string): string
  export function isEmpty(s: string): boolean
  export function charCodeAt(s: string, idx: number): number
  export function fromCharCode(code: number): string
  export function parseInt(s: string): number
  export function parseFloat(s: string): number
}`,
    jsSource: `const $String = {
  len: (s) => String(s).length,
  slice: (s, start, end) => String(s).slice(start, end),
  substring: (s, start, end) => String(s).substring(start, end),
  split: (s, delim) => String(s).split(delim),
  contains: (s, sub) => String(s).includes(sub),
  startsWith: (s, prefix) => String(s).startsWith(prefix),
  endsWith: (s, suffix) => String(s).endsWith(suffix),
  indexOf: (s, needle) => String(s).indexOf(needle),
  lastIndexOf: (s, needle) => String(s).lastIndexOf(needle),
  trim: (s) => String(s).trim(),
  toUpperCase: (s) => String(s).toUpperCase(),
  toLowerCase: (s) => String(s).toLowerCase(),
  concat: (a, b) => String(a) + String(b),
  replace: (s, search, repl) => String(s).replace(search, repl),
  replaceAll: (s, search, repl) => String(s).split(search).join(repl),
  repeat: (s, n) => String(s).repeat(Math.max(0, n)),
  padStart: (s, len, pad) => String(s).padStart(len, pad),
  padEnd: (s, len, pad) => String(s).padEnd(len, pad),
  isEmpty: (s) => String(s).length === 0,
  charCodeAt: (s, i) => String(s).charCodeAt(i),
  fromCharCode: (c) => String.fromCharCode(c),
  parseInt: (s) => Number.parseInt(String(s), 10),
  parseFloat: (s) => Number.parseFloat(String(s))
};`,
    functions: [
      {
        name: 'len',
        signature: 'len(s: string): number',
        description: 'Returns the character length of a string.',
        typeLangImpl: 'extern function len(s: string): number',
        jsImpl: '(s) => String(s).length',
        example: 'println(to_string(String.len("hello")))'
      },
      {
        name: 'slice',
        signature: 'slice(s: string, start: number, end: number): string',
        description: 'Extracts a section of a string from start (inclusive) to end (exclusive).',
        typeLangImpl: 'extern function slice(s: string, start: number, end: number): string',
        jsImpl: '(s, start, end) => String(s).slice(start, end)',
        example: 'println(String.slice("TypeLang", 0, 4))'
      },
      {
        name: 'substring',
        signature: 'substring(s: string, start: number, end: number): string',
        description: 'Returns the substring between indices start and end.',
        typeLangImpl: 'extern function substring(s: string, start: number, end: number): string',
        jsImpl: '(s, start, end) => String(s).substring(start, end)',
        example: 'println(String.substring("TypeLang", 4, 8))'
      },
      {
        name: 'split',
        signature: 'split(s: string, delim: string): [string]',
        description: 'Splits a string into a list of substrings separated by delim.',
        typeLangImpl: 'extern function split(s: string, delim: string): [string]',
        jsImpl: '(s, delim) => String(s).split(delim)',
        example: 'println(to_string(String.split("a,b,c", ",")))'
      },
      {
        name: 'contains',
        signature: 'contains(s: string, sub: string): boolean',
        description: 'Checks whether sub appears anywhere inside s.',
        typeLangImpl: 'extern function contains(s: string, sub: string): boolean',
        jsImpl: '(s, sub) => String(s).includes(sub)',
        example: 'println(to_string(String.contains("hello world", "world")))'
      },
      {
        name: 'startsWith',
        signature: 'startsWith(s: string, prefix: string): boolean',
        description: 'Checks whether s begins with prefix.',
        typeLangImpl: 'extern function startsWith(s: string, prefix: string): boolean',
        jsImpl: '(s, prefix) => String(s).startsWith(prefix)',
        example: 'println(to_string(String.startsWith("typelang", "type")))'
      },
      {
        name: 'endsWith',
        signature: 'endsWith(s: string, suffix: string): boolean',
        description: 'Checks whether s ends with suffix.',
        typeLangImpl: 'extern function endsWith(s: string, suffix: string): boolean',
        jsImpl: '(s, suffix) => String(s).endsWith(suffix)',
        example: 'println(to_string(String.endsWith("main.tl", ".tl")))'
      },
      {
        name: 'indexOf',
        signature: 'indexOf(s: string, needle: string): number',
        description: 'Returns the index of the first occurrence of needle in s, or -1.',
        typeLangImpl: 'extern function indexOf(s: string, needle: string): number',
        jsImpl: '(s, needle) => String(s).indexOf(needle)',
        example: 'println(to_string(String.indexOf("banana", "na")))'
      },
      {
        name: 'lastIndexOf',
        signature: 'lastIndexOf(s: string, needle: string): number',
        description: 'Returns the index of the last occurrence of needle in s, or -1.',
        typeLangImpl: 'extern function lastIndexOf(s: string, needle: string): number',
        jsImpl: '(s, needle) => String(s).lastIndexOf(needle)',
        example: 'println(to_string(String.lastIndexOf("banana", "na")))'
      },
      {
        name: 'trim',
        signature: 'trim(s: string): string',
        description: 'Removes leading and trailing whitespace from s.',
        typeLangImpl: 'extern function trim(s: string): string',
        jsImpl: '(s) => String(s).trim()',
        example: 'println(String.trim("  hello  "))'
      },
      {
        name: 'toUpperCase',
        signature: 'toUpperCase(s: string): string',
        description: 'Converts all characters in s to uppercase.',
        typeLangImpl: 'extern function toUpperCase(s: string): string',
        jsImpl: '(s) => String(s).toUpperCase()',
        example: 'println(String.toUpperCase("hello"))'
      },
      {
        name: 'toLowerCase',
        signature: 'toLowerCase(s: string): string',
        description: 'Converts all characters in s to lowercase.',
        typeLangImpl: 'extern function toLowerCase(s: string): string',
        jsImpl: '(s) => String(s).toLowerCase()',
        example: 'println(String.toLowerCase("HELLO"))'
      },
      {
        name: 'concat',
        signature: 'concat(a: string, b: string): string',
        description: 'Concatenates two strings into one.',
        typeLangImpl: 'extern function concat(a: string, b: string): string',
        jsImpl: '(a, b) => String(a) + String(b)',
        example: 'println(String.concat("Type", "Lang"))'
      },
      {
        name: 'replace',
        signature: 'replace(s: string, search: string, replacement: string): string',
        description: 'Replaces the first occurrence of search in s with replacement.',
        typeLangImpl: 'extern function replace(s: string, search: string, replacement: string): string',
        jsImpl: '(s, search, replacement) => String(s).replace(search, replacement)',
        example: 'println(String.replace("foo bar foo", "foo", "baz"))'
      },
      {
        name: 'replaceAll',
        signature: 'replaceAll(s: string, search: string, replacement: string): string',
        description: 'Replaces all occurrences of search in s with replacement.',
        typeLangImpl: 'extern function replaceAll(s: string, search: string, replacement: string): string',
        jsImpl: '(s, search, replacement) => String(s).split(search).join(replacement)',
        example: 'println(String.replaceAll("foo bar foo", "foo", "baz"))'
      },
      {
        name: 'repeat',
        signature: 'repeat(s: string, count: number): string',
        description: 'Repeats s count times and returns the concatenated result.',
        typeLangImpl: 'extern function repeat(s: string, count: number): string',
        jsImpl: '(s, count) => String(s).repeat(count)',
        example: 'println(String.repeat("-", 10))'
      },
      {
        name: 'padStart',
        signature: 'padStart(s: string, targetLen: number, pad: string): string',
        description: 'Pads the start of s with pad until the result reaches targetLen.',
        typeLangImpl: 'extern function padStart(s: string, targetLen: number, pad: string): string',
        jsImpl: '(s, targetLen, pad) => String(s).padStart(targetLen, pad)',
        example: 'println(String.padStart("42", 5, "0"))'
      },
      {
        name: 'padEnd',
        signature: 'padEnd(s: string, targetLen: number, pad: string): string',
        description: 'Pads the end of s with pad until the result reaches targetLen.',
        typeLangImpl: 'extern function padEnd(s: string, targetLen: number, pad: string): string',
        jsImpl: '(s, targetLen, pad) => String(s).padEnd(targetLen, pad)',
        example: 'println(String.padEnd("hi", 5, "."))'
      },
      {
        name: 'isEmpty',
        signature: 'isEmpty(s: string): boolean',
        description: 'Returns true when s has zero length.',
        typeLangImpl: 'function isEmpty(s: string): boolean { String.len(s) == 0 }',
        jsImpl: '(s) => String(s).length === 0',
        example: 'println(to_string(String.isEmpty("")))'
      },
      {
        name: 'charCodeAt',
        signature: 'charCodeAt(s: string, idx: number): number',
        description: 'Returns the numeric character code at index idx in s.',
        typeLangImpl: 'extern function charCodeAt(s: string, idx: number): number',
        jsImpl: '(s, idx) => String(s).charCodeAt(idx)',
        example: 'println(to_string(String.charCodeAt("A", 0)))'
      },
      {
        name: 'fromCharCode',
        signature: 'fromCharCode(code: number): string',
        description: 'Constructs a single-character string from a numeric character code.',
        typeLangImpl: 'extern function fromCharCode(code: number): string',
        jsImpl: '(code) => String.fromCharCode(code)',
        example: 'println(String.fromCharCode(65))'
      },
      {
        name: 'parseInt',
        signature: 'parseInt(s: string): number',
        description: 'Parses a base-10 integer from a string.',
        typeLangImpl: 'extern function parseInt(s: string): number',
        jsImpl: '(s) => Number.parseInt(String(s), 10)',
        example: 'println(to_string(String.parseInt("42")))'
      },
      {
        name: 'parseFloat',
        signature: 'parseFloat(s: string): number',
        description: 'Parses a string into a floating-point number.',
        typeLangImpl: 'extern function parseFloat(s: string): number',
        jsImpl: '(s) => Number.parseFloat(String(s))',
        example: 'println(to_string(String.parseFloat("3.14159")))'
      }
    ]
  },
  {
    id: 'Math',
    name: 'Math',
    category: 'Core',
    tagline: 'Standard mathematical and trigonometric functions',
    description: 'Full suite of math operations: power, root, trigonometric functions, rounding, bitwise operations, and constants like PI.',
    typeDefinition: `module Math`,
    typeLangSource: `module Math {
  export extern function sqrt(x: number): number
  export extern function abs(x: number): number
  export extern function floor(x: number): number
  export extern function ceil(x: number): number
  export extern function round(x: number): number
  export extern function min(a: number, b: number): number
  export extern function max(a: number, b: number): number
  export extern function pow(base: number, exp: number): number
  export extern function random(): number
  export extern function cos(rad: number): number
  export extern function sin(rad: number): number
  export extern function tan(rad: number): number
  export extern function asin(x: number): number
  export extern function acos(x: number): number
  export extern function atan(x: number): number
  export extern function atan2(y: number, x: number): number
  export extern function hypot(x: number, y: number): number
  export extern function clamp(x: number, lo: number, hi: number): number
  export extern function lerp(a: number, b: number, t: number): number
  export extern function sign(x: number): number
  export extern function trunc(x: number): number
  export extern function fract(x: number): number
  export extern function degToRad(deg: number): number
  export extern function radToDeg(rad: number): number
  export extern function log(x: number): number
  export extern function bitwise_and(a: number, b: number): number
  export extern function bitwise_or(a: number, b: number): number
  export extern function bitwise_xor(a: number, b: number): number
  export extern function bitwise_not(x: number): number
  export extern function bitwise_shl(a: number, b: number): number
  export extern function bitwise_shr(a: number, b: number): number
  export let PI: number = 3.141592653589793
  export let TAU: number = 6.283185307179586
  export let E: number = 2.718281828459045
}`,
    jsSource: `const $Math = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
  random: Math.random,
  cos: Math.cos,
  sin: Math.sin,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  hypot: Math.hypot,
  clamp: (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x),
  lerp: (a, b, t) => a + (b - a) * t,
  sign: Math.sign,
  trunc: Math.trunc,
  fract: (x) => x - Math.floor(x),
  degToRad: (d) => d * (Math.PI / 180),
  radToDeg: (r) => r * (180 / Math.PI),
  log: Math.log,
  bitwise_and: (a, b) => Number(a) & Number(b),
  bitwise_or: (a, b) => Number(a) | Number(b),
  bitwise_xor: (a, b) => Number(a) ^ Number(b),
  bitwise_not: (x) => ~Number(x),
  bitwise_shl: (a, b) => Number(a) << Number(b),
  bitwise_shr: (a, b) => Number(a) >> Number(b),
  PI: Math.PI,
  TAU: Math.PI * 2,
  E: Math.E
};`,
    functions: [
      {
        name: 'sqrt',
        signature: 'sqrt(x: number): number',
        description: 'Returns the square root of a number.',
        typeLangImpl: 'extern function sqrt(x: number): number',
        jsImpl: 'Math.sqrt',
        example: 'import Math\nprintln(to_string(Math.sqrt(16)))'
      },
      {
        name: 'abs',
        signature: 'abs(x: number): number',
        description: 'Returns the absolute value of x.',
        typeLangImpl: 'extern function abs(x: number): number',
        jsImpl: 'Math.abs',
        example: 'import Math\nprintln(to_string(Math.abs(-42)))'
      },
      {
        name: 'floor',
        signature: 'floor(x: number): number',
        description: 'Rounds x down to the nearest integer.',
        typeLangImpl: 'extern function floor(x: number): number',
        jsImpl: 'Math.floor',
        example: 'import Math\nprintln(to_string(Math.floor(3.9)))'
      },
      {
        name: 'ceil',
        signature: 'ceil(x: number): number',
        description: 'Rounds x up to the nearest integer.',
        typeLangImpl: 'extern function ceil(x: number): number',
        jsImpl: 'Math.ceil',
        example: 'import Math\nprintln(to_string(Math.ceil(3.1)))'
      },
      {
        name: 'round',
        signature: 'round(x: number): number',
        description: 'Rounds x to the nearest integer.',
        typeLangImpl: 'extern function round(x: number): number',
        jsImpl: 'Math.round',
        example: 'import Math\nprintln(to_string(Math.round(3.6)))'
      },
      {
        name: 'min',
        signature: 'min(a: number, b: number): number',
        description: 'Returns the smaller of a and b.',
        typeLangImpl: 'extern function min(a: number, b: number): number',
        jsImpl: 'Math.min',
        example: 'import Math\nprintln(to_string(Math.min(10, 4)))'
      },
      {
        name: 'max',
        signature: 'max(a: number, b: number): number',
        description: 'Returns the larger of a and b.',
        typeLangImpl: 'extern function max(a: number, b: number): number',
        jsImpl: 'Math.max',
        example: 'import Math\nprintln(to_string(Math.max(10, 4)))'
      },
      {
        name: 'pow',
        signature: 'pow(base: number, exp: number): number',
        description: 'Returns base raised to the power of exp.',
        typeLangImpl: 'extern function pow(base: number, exp: number): number',
        jsImpl: 'Math.pow',
        example: 'import Math\nprintln(to_string(Math.pow(2, 8)))'
      },
      {
        name: 'random',
        signature: 'random(): number',
        description: 'Returns a pseudo-random floating-point number in [0, 1).',
        typeLangImpl: 'extern function random(): number',
        jsImpl: 'Math.random',
        example: 'import Math\nprintln(to_string(Math.random()))'
      },
      {
        name: 'sin',
        signature: 'sin(x: number): number',
        description: 'Returns the sine of an angle in radians.',
        typeLangImpl: 'extern function sin(x: number): number',
        jsImpl: 'Math.sin',
        example: 'import Math\nprintln(to_string(Math.sin(Math.PI / 2)))'
      },
      {
        name: 'cos',
        signature: 'cos(x: number): number',
        description: 'Returns the cosine of an angle in radians.',
        typeLangImpl: 'extern function cos(x: number): number',
        jsImpl: 'Math.cos',
        example: 'import Math\nprintln(to_string(Math.cos(0)))'
      },
      {
        name: 'atan2',
        signature: 'atan2(y: number, x: number): number',
        description: 'Returns the angle in radians from the positive x-axis to the point (x, y).',
        typeLangImpl: 'extern function atan2(y: number, x: number): number',
        jsImpl: 'Math.atan2',
        example: 'import Math\nprintln(to_string(Math.atan2(1, 1)))'
      },
      {
        name: 'log',
        signature: 'log(x: number): number',
        description: 'Returns the natural logarithm (base e) of x.',
        typeLangImpl: 'extern function log(x: number): number',
        jsImpl: 'Math.log',
        example: 'import Math\nprintln(to_string(Math.log(Math.E)))'
      },
      {
        name: 'bitwise_and',
        signature: 'bitwise_and(a: number, b: number): number',
        description: 'Computes the 32-bit bitwise AND of a and b.',
        typeLangImpl: 'extern function bitwise_and(a: number, b: number): number',
        jsImpl: '(a, b) => Number(a) & Number(b)',
        example: 'import Math\nprintln(to_string(Math.bitwise_and(12, 10)))'
      },
      {
        name: 'bitwise_or',
        signature: 'bitwise_or(a: number, b: number): number',
        description: 'Computes the 32-bit bitwise OR of a and b.',
        typeLangImpl: 'extern function bitwise_or(a: number, b: number): number',
        jsImpl: '(a, b) => Number(a) | Number(b)',
        example: 'import Math\nprintln(to_string(Math.bitwise_or(12, 10)))'
      },
      {
        name: 'bitwise_xor',
        signature: 'bitwise_xor(a: number, b: number): number',
        description: 'Computes the 32-bit bitwise XOR of a and b.',
        typeLangImpl: 'extern function bitwise_xor(a: number, b: number): number',
        jsImpl: '(a, b) => Number(a) ^ Number(b)',
        example: 'import Math\nprintln(to_string(Math.bitwise_xor(12, 10)))'
      },
      {
        name: 'bitwise_not',
        signature: 'bitwise_not(x: number): number',
        description: 'Computes the 32-bit bitwise NOT (two’s complement inversion) of x.',
        typeLangImpl: 'extern function bitwise_not(x: number): number',
        jsImpl: '(x) => ~Number(x)',
        example: 'import Math\nprintln(to_string(Math.bitwise_not(0)))'
      },
      {
        name: 'bitwise_shl',
        signature: 'bitwise_shl(a: number, b: number): number',
        description: 'Shifts a left by b bits.',
        typeLangImpl: 'extern function bitwise_shl(a: number, b: number): number',
        jsImpl: '(a, b) => Number(a) << Number(b)',
        example: 'import Math\nprintln(to_string(Math.bitwise_shl(1, 4)))'
      },
      {
        name: 'bitwise_shr',
        signature: 'bitwise_shr(a: number, b: number): number',
        description: 'Arithmetic right shift of a by b bits.',
        typeLangImpl: 'extern function bitwise_shr(a: number, b: number): number',
        jsImpl: '(a, b) => Number(a) >> Number(b)',
        example: 'import Math\nprintln(to_string(Math.bitwise_shr(16, 2)))'
      },
      {
        name: 'PI',
        signature: 'PI: number',
        description: 'Ratio of a circle’s circumference to its diameter (3.141592653589793).',
        typeLangImpl: 'export let PI: number = 3.141592653589793',
        jsImpl: 'Math.PI',
        example: 'import Math\nprintln(to_string(Math.PI))'
      },
      {
        name: 'tan',
        signature: 'tan(rad: number): number',
        description: 'Returns the tangent of an angle in radians.',
        typeLangImpl: 'extern function tan(rad: number): number',
        jsImpl: 'Math.tan',
        example: 'import Math\nprintln(to_string(Math.tan(0)))'
      },
      {
        name: 'asin',
        signature: 'asin(x: number): number',
        description: 'Returns the arcsine of x in radians.',
        typeLangImpl: 'extern function asin(x: number): number',
        jsImpl: 'Math.asin',
        example: 'import Math\nprintln(to_string(Math.asin(1)))'
      },
      {
        name: 'acos',
        signature: 'acos(x: number): number',
        description: 'Returns the arccosine of x in radians.',
        typeLangImpl: 'extern function acos(x: number): number',
        jsImpl: 'Math.acos',
        example: 'import Math\nprintln(to_string(Math.acos(1)))'
      },
      {
        name: 'atan',
        signature: 'atan(x: number): number',
        description: 'Returns the arctangent of x in radians.',
        typeLangImpl: 'extern function atan(x: number): number',
        jsImpl: 'Math.atan',
        example: 'import Math\nprintln(to_string(Math.atan(1)))'
      },
      {
        name: 'hypot',
        signature: 'hypot(x: number, y: number): number',
        description: 'Returns sqrt(x*x + y*y) without intermediate overflow.',
        typeLangImpl: 'extern function hypot(x: number, y: number): number',
        jsImpl: 'Math.hypot',
        example: 'import Math\nprintln(to_string(Math.hypot(3, 4)))'
      },
      {
        name: 'clamp',
        signature: 'clamp(x: number, lo: number, hi: number): number',
        description: 'Constrains x to the inclusive range [lo, hi].',
        typeLangImpl: 'extern function clamp(x: number, lo: number, hi: number): number',
        jsImpl: '(x, lo, hi) => (x < lo ? lo : x > hi ? hi : x)',
        example: 'import Math\nprintln(to_string(Math.clamp(12, 0, 10)))'
      },
      {
        name: 'lerp',
        signature: 'lerp(a: number, b: number, t: number): number',
        description: 'Linearly interpolates between a and b by factor t.',
        typeLangImpl: 'extern function lerp(a: number, b: number, t: number): number',
        jsImpl: '(a, b, t) => a + (b - a) * t',
        example: 'import Math\nprintln(to_string(Math.lerp(0, 10, 0.25)))'
      },
      {
        name: 'sign',
        signature: 'sign(x: number): number',
        description: 'Returns -1, 0, or 1 indicating the sign of x.',
        typeLangImpl: 'extern function sign(x: number): number',
        jsImpl: 'Math.sign',
        example: 'import Math\nprintln(to_string(Math.sign(-5)))'
      },
      {
        name: 'trunc',
        signature: 'trunc(x: number): number',
        description: 'Truncates x toward zero by removing the fractional part.',
        typeLangImpl: 'extern function trunc(x: number): number',
        jsImpl: 'Math.trunc',
        example: 'import Math\nprintln(to_string(Math.trunc(-3.8)))'
      },
      {
        name: 'fract',
        signature: 'fract(x: number): number',
        description: 'Returns the fractional part x - floor(x) in [0, 1).',
        typeLangImpl: 'extern function fract(x: number): number',
        jsImpl: '(x) => x - Math.floor(x)',
        example: 'import Math\nprintln(to_string(Math.fract(3.25)))'
      },
      {
        name: 'degToRad',
        signature: 'degToRad(deg: number): number',
        description: 'Converts degrees to radians.',
        typeLangImpl: 'extern function degToRad(deg: number): number',
        jsImpl: '(d) => d * (Math.PI / 180)',
        example: 'import Math\nprintln(to_string(Math.degToRad(180)))'
      },
      {
        name: 'radToDeg',
        signature: 'radToDeg(rad: number): number',
        description: 'Converts radians to degrees.',
        typeLangImpl: 'extern function radToDeg(rad: number): number',
        jsImpl: '(r) => r * (180 / Math.PI)',
        example: 'import Math\nprintln(to_string(Math.radToDeg(Math.PI)))'
      },
      {
        name: 'TAU',
        signature: 'TAU: number',
        description: 'Full circle constant 2 * PI (6.283185307179586).',
        typeLangImpl: 'export let TAU: number = 6.283185307179586',
        jsImpl: 'Math.PI * 2',
        example: 'import Math\nprintln(to_string(Math.TAU))'
      },
      {
        name: 'E',
        signature: 'E: number',
        description: 'Euler’s number, base of the natural logarithm (2.718281828459045).',
        typeLangImpl: 'export let E: number = 2.718281828459045',
        jsImpl: 'Math.E',
        example: 'import Math\nprintln(to_string(Math.E))'
      }
    ]
  },
  {
    id: 'Setoid',
    name: 'Setoid',
    category: 'Algebraic',
    tagline: 'Equivalence relation abstraction for deep structural equality comparison',
    description: 'The Setoid abstraction represents data types with an equivalence relation satisfying reflexivity, symmetry, and transitivity.',
    typeDefinition: `type Setoid<a> = { equals: (x: a, y: a) => boolean }`,
    lawsDoc: {
      leftIdentity: 'equals(a, a) === true (Reflexivity)',
      rightIdentity: 'equals(a, b) === equals(b, a) (Symmetry)',
      associativity: 'if equals(a, b) && equals(b, c) then equals(a, c) (Transitivity)'
    },
    typeLangSource: `module Setoid {
  export function equals<a, b>(a: a, b: b): boolean
  export function notEquals<a, b>(a: a, b: b): boolean
  export function fromEquals<a>(eqFn: (x: a, y: a) => boolean): Setoid<a>
  export function contramap<a, b>(s: Setoid<b>, fn: (x: a) => b): Setoid<a>
}`,
    jsSource: `const $Setoid = {
  equals: (a, b) => $deepEquals(a, b),
  notEquals: (a, b) => !$deepEquals(a, b),
  fromEquals: (eqFn) => ({ equals: eqFn }),
  contramap: (setoid, fn) => ({ equals: (x, y) => setoid.equals(fn(x), fn(y)) })
};`,
    functions: [
      {
        name: 'equals',
        signature: 'equals<a, b>(a: a, b: b): boolean',
        description: 'Deep structural equality check across primitives, records, tuples, ADTs, and arrays.',
        typeLangImpl: 'extern function equals<a, b>(a: a, b: b): boolean',
        jsImpl: '(a, b) => $deepEquals(a, b)',
        example: 'Setoid.equals([1, 2, 3], [1, 2, 3]) // true'
      },
      {
        name: 'notEquals',
        signature: 'notEquals<a, b>(a: a, b: b): boolean',
        description: 'Negated equality comparison check.',
        typeLangImpl: 'extern function notEquals<a, b>(a: a, b: b): boolean',
        jsImpl: '(a, b) => !$deepEquals(a, b)',
        example: 'Setoid.notEquals("hello", "world") // true'
      },
      {
        name: 'contramap',
        signature: 'contramap<a, b>(setoid: Setoid<b>, fn: (x: a) => b): Setoid<a>',
        description: 'Derives a Setoid<a> from a Setoid<b> and a mapping function f: a -> b.',
        typeLangImpl: 'function contramap<a, b>(s: Setoid<b>, fn: (x: a) => b): Setoid<a>',
        jsImpl: '(setoid, fn) => ({ equals: (x, y) => setoid.equals(fn(x), fn(y)) })',
        example: 'let byId = Setoid.contramap(Setoid, (user) => user.id)'
      }
    ]
  },
  {
    id: 'Ord',
    name: 'Ord',
    category: 'Algebraic',
    tagline: 'Total ordering and comparison abstraction for sorting, clamping, and bounds',
    description: 'The Ord abstraction extends Setoid with total ordering relationships (Less, Equal, Greater).',
    typeDefinition: `type Ordering = Less | Equal | Greater
type Ord<a> = { compare: (x: a, y: a) => Ordering }`,
    typeLangSource: `module Ord {
  export function compare<a>(a: a, b: a): Ordering
  export function min<a>(a: a, b: a): a
  export function max<a>(a: a, b: a): a
  export function clamp<a>(val: a, minVal: a, maxVal: a): a
  export function between<a>(val: a, minVal: a, maxVal: a): boolean
  export function isLess<a>(a: a, b: a): boolean
  export function isGreater<a>(a: a, b: a): boolean
  export function isEqual<a>(a: a, b: a): boolean
  export function contramap<a, b>(ordB: Ord<b>, fn: (x: a) => b): Ord<a>
  export function reverse<a>(ord: Ord<a>): Ord<a>
}`,
    jsSource: `const $Ord = {
  compare: (a, b) => $compareVals(a, b),
  min: (a, b) => ($compareVals(a, b) === $OrderingLess ? a : b),
  max: (a, b) => ($compareVals(a, b) === $OrderingGreater ? a : b),
  clamp: (val, minVal, maxVal) => ($compareVals(val, minVal) === $OrderingLess ? minVal : ($compareVals(val, maxVal) === $OrderingGreater ? maxVal : val)),
  between: (val, minVal, maxVal) => ($compareVals(val, minVal) !== $OrderingLess && $compareVals(val, maxVal) !== $OrderingGreater),
  reverse: (ord) => ({ compare: (x, y) => ord.compare(y, x) })
};`,
    functions: [
      {
        name: 'compare',
        signature: 'compare<a>(a: a, b: a): Ordering',
        description: 'Compares two values returning Less, Equal, or Greater.',
        typeLangImpl: 'extern function compare<a>(a: a, b: a): Ordering',
        jsImpl: '(a, b) => $compareVals(a, b)',
        example: 'Ord.compare(10, 20) // Less'
      },
      {
        name: 'clamp',
        signature: 'clamp<a>(val: a, minVal: a, maxVal: a): a',
        description: 'Restricts a value within a lower and upper bound.',
        typeLangImpl: 'function clamp<a>(val: a, minVal: a, maxVal: a): a',
        jsImpl: '(val, minVal, maxVal) => ...',
        example: 'Ord.clamp(150, 0, 100) // 100'
      },
      {
        name: 'between',
        signature: 'between<a>(val: a, minVal: a, maxVal: a): boolean',
        description: 'Checks whether a value is inclusively within bounds.',
        typeLangImpl: 'function between<a>(val: a, minVal: a, maxVal: a): boolean',
        jsImpl: '(val, minVal, maxVal) => ...',
        example: 'Ord.between(5, 1, 10) // true'
      }
    ]
  },
  {
    id: 'Semigroup',
    name: 'Semigroup',
    category: 'Algebraic',
    tagline: 'Associative binary combination operation abstraction',
    description: 'A Semigroup is an algebraic structure with an associative binary operation `combine(a, b)`. Also accessible via alias `SemiGroup`.',
    typeDefinition: `type Semigroup<a> = { combine: (x: a, y: a) => a }`,
    lawsDoc: {
      leftIdentity: '',
      rightIdentity: '',
      associativity: 'combine(combine(a, b), c) === combine(a, combine(b, c))'
    },
    typeLangSource: `module Semigroup {
  export function combine<a>(a: a, b: a): a
  export function concatAll<a>(list: Array<a>, fallback: a): a
  export function first<a>(): Semigroup<a>
  export function last<a>(): Semigroup<a>
  export function struct<a>(semigroups: a): Semigroup<a>
  export function dual<a>(s: Semigroup<a>): Semigroup<a>
}`,
    jsSource: `const $Semigroup = {
  combine: (a, b) => $combineSemigroup(a, b),
  concatAll: (list, fallback) => (list.length === 0 ? fallback : list.reduce($combineSemigroup)),
  dual: (s) => ({ combine: (a, b) => s.combine(b, a) })
};`,
    functions: [
      {
        name: 'combine',
        signature: 'combine<a>(a: a, b: a): a',
        description: 'Combines two elements using structural or primitive semigroup addition/concatenation.',
        typeLangImpl: 'extern function combine<a>(a: a, b: a): a',
        jsImpl: '(a, b) => $combineSemigroup(a, b)',
        example: 'Semigroup.combine("Hello ", "World") // "Hello World"'
      },
      {
        name: 'concatAll',
        signature: 'concatAll<a>(list: Array<a>, fallback: a): a',
        description: 'Reduces an array of elements using the semigroup operation.',
        typeLangImpl: 'function concatAll<a>(list: Array<a>, fallback: a): a',
        jsImpl: '(list, fallback) => list.reduce($combineSemigroup, fallback)',
        example: 'Semigroup.concatAll([1, 2, 3, 4], 0) // 10'
      }
    ]
  },
  {
    id: 'Monoid',
    name: 'Monoid',
    category: 'Algebraic',
    tagline: 'Semigroup with an identity element (empty value)',
    description: 'A Monoid is an associative semigroup equipped with a identity element `empty` such that `combine(empty, x) === x === combine(x, empty)`.',
    typeDefinition: `type Monoid<a> = { empty: () => a, combine: (x: a, y: a) => a }`,
    lawsDoc: {
      leftIdentity: 'combine(empty(), x) === x',
      rightIdentity: 'combine(x, empty()) === x',
      associativity: 'combine(combine(a, b), c) === combine(a, combine(b, c))'
    },
    typeLangSource: `module Monoid {
  export function empty<a>(typeOrName: string): a
  export function combine<a>(a: a, b: a): a
  export function concatAll<a>(list: Array<a>, identity: a): a
  export const Sum: Monoid<number>
  export const Product: Monoid<number>
  export const String: Monoid<string>
  export const Array: Monoid<any>
  export const All: Monoid<boolean>
  export const Any: Monoid<boolean>
  export function struct<a>(monoids: a): Monoid<a>
}`,
    jsSource: `const $Monoid = {
  empty: (typeOrName) => $monoidEmptyMap[typeOrName],
  combine: $combineSemigroup,
  concatAll: (list, identity) => list.reduce($combineSemigroup, identity),
  Sum: { empty: () => 0, combine: (a, b) => a + b },
  Product: { empty: () => 1, combine: (a, b) => a * b },
  All: { empty: () => true, combine: (a, b) => a && b }
};`,
    functions: [
      {
        name: 'concatAll',
        signature: 'concatAll<a>(list: Array<a>, identity: a): a',
        description: 'Aggregates a list of monoidal values, returning identity if list is empty.',
        typeLangImpl: 'function concatAll<a>(list: Array<a>, identity: a): a',
        jsImpl: '(list, identity) => list.reduce($combineSemigroup, identity)',
        example: 'Monoid.concatAll(["a", "b", "c"], "") // "abc"'
      },
      {
        name: 'struct',
        signature: 'struct<a>(monoids: a): Monoid<a>',
        description: 'Combines a record of monoids into a monoid for the record shape.',
        typeLangImpl: 'function struct<a>(monoids: a): Monoid<a>',
        jsImpl: '(monoids) => ({ empty: ..., combine: ... })',
        example: 'let StatsMonoid = Monoid.struct({ count: Monoid.Sum, label: Monoid.String })'
      }
    ]
  },
  {
    id: 'Group',
    name: 'Group',
    category: 'Algebraic',
    tagline: 'Monoid equipped with an inverse operation (invert / subtract)',
    description: 'A Group extends a Monoid with an inverse operation `invert(x)` such that `combine(x, invert(x)) === empty()`.',
    typeDefinition: `type Group<a> = { empty: () => a, combine: (x: a, y: a) => a, invert: (x: a) => a }`,
    lawsDoc: {
      leftIdentity: 'combine(empty(), x) === x',
      rightIdentity: 'combine(x, empty()) === x',
      associativity: 'combine(combine(a, b), c) === combine(a, combine(b, c))',
      inverse: 'combine(x, invert(x)) === empty()'
    },
    typeLangSource: `module Group {
  export function invert<a>(a: a): a
  export function subtract<a>(a: a, b: a): a
  export const SumNumber: Group<number>
  export const ProductNonZero: Group<number>
}`,
    jsSource: `const $Group = {
  invert: (a) => (typeof a === "number" ? -a : a.invert()),
  subtract: (a, b) => a - b,
  SumNumber: { empty: () => 0, combine: (a, b) => a + b, invert: (a) => -a }
};`,
    functions: [
      {
        name: 'invert',
        signature: 'invert<a>(a: a): a',
        description: 'Returns the inverse element of a group member.',
        typeLangImpl: 'function invert<a>(a: a): a',
        jsImpl: '(a) => (typeof a === "number" ? -a : a.invert())',
        example: 'Group.invert(42) // -42'
      },
      {
        name: 'subtract',
        signature: 'subtract<a>(a: a, b: a): a',
        description: 'Subtracts b from a by combining a with the inverse of b.',
        typeLangImpl: 'function subtract<a>(a: a, b: a): a',
        jsImpl: '(a, b) => a - b',
        example: 'Group.subtract(100, 25) // 75'
      }
    ]
  },
  {
    id: 'Functor',
    name: 'Functor',
    category: 'Algebraic',
    tagline: 'Mapping interface for wrapped / parameterized container structures',
    description: 'A Functor allows mapping functions over data wrapped in containers (Option, Result, Either, Array, Task, State, etc.).',
    typeDefinition: `type Functor<f> = { map: <a, b>(fa: f<a>, fn: (x: a) => b) => f<b> }`,
    lawsDoc: {
      leftIdentity: 'map(fa, (x) => x) === fa (Identity)',
      associativity: 'map(map(fa, f), g) === map(fa, (x) => g(f(x))) (Composition)'
    },
    typeLangSource: `module Functor {
  export function map<f, a, b>(fa: f<a>, fn: (x: a) => b): f<b>
  export function lift<f, a, b>(fn: (x: a) => b): (fa: f<a>) => f<b>
  export function as<f, a, b>(fa: f<a>, val: b): f<b>
  export function voidRight<f, a>(fa: f<a>): f<null>
  export function flap<f, a, b>(fab: f<(x: a) => b>, a: a): f<b>
}`,
    jsSource: `const $Functor = {
  map: $mapFunctor,
  lift: (fn) => (fa) => $mapFunctor(fa, fn),
  as: (fa, val) => $mapFunctor(fa, () => val)
};`,
    functions: [
      {
        name: 'map',
        signature: 'map<f, a, b>(fa: f<a>, fn: (x: a) => b): f<b>',
        description: 'Applies a function to the inner value(s) of any functor object.',
        typeLangImpl: 'extern function map<f, a, b>(fa: f<a>, fn: (x: a) => b): f<b>',
        jsImpl: '(fa, fn) => $mapFunctor(fa, fn)',
        example: 'Functor.map(Some(5), (x) => x * 2) // Some(10)'
      },
      {
        name: 'lift',
        signature: 'lift<f, a, b>(fn: (x: a) => b): (fa: f<a>) => f<b>',
        description: 'Lifts an un-wrapped function a -> b to a functor function f<a> -> f<b>.',
        typeLangImpl: 'function lift<f, a, b>(fn: (x: a) => b): (fa: f<a>) => f<b>',
        jsImpl: '(fn) => (fa) => $mapFunctor(fa, fn)',
        example: 'let doubleOpt = Functor.lift((x: number) => x * 2)'
      }
    ]
  },
  {
    id: 'Contravariant',
    name: 'Contravariant',
    category: 'Algebraic',
    tagline: 'Contravariant functor mapping inputs for consumer/predicate structures',
    description: 'A Contravariant functor maps over function argument positions (inputs) rather than outputs (e.g. Predicate, Setoid, Ord, Encoder).',
    typeDefinition: `type Contravariant<f> = { contramap: <a, b>(fa: f<b>, fn: (x: a) => b) => f<a> }`,
    typeLangSource: `module Contravariant {
  export function contramap<f, a, b>(fa: f<b>, fn: (x: a) => b): f<a>
  export function cmap<f, a, b>(fa: f<b>, fn: (x: a) => b): f<a>
  export function predicate<a>(pred: (x: a) => boolean): any
}`,
    jsSource: `const $Contravariant = {
  contramap: (fa, fn) => (x) => fa(fn(x)),
  predicate: (pred) => ({ run: pred, cmap: (fn) => (x) => pred(fn(x)) })
};`,
    functions: [
      {
        name: 'contramap',
        signature: 'contramap<f, a, b>(fa: f<b>, fn: (x: a) => b): f<a>',
        description: 'Pre-composes an input transformation function fn: a -> b onto a consumer/predicate f<b>.',
        typeLangImpl: 'function contramap<f, a, b>(fa: f<b>, fn: (x: a) => b): f<a>',
        jsImpl: '(fa, fn) => (x) => fa(fn(x))',
        example: 'let isEvenUser = Contravariant.contramap((n: number) => n % 2 == 0, (user) => user.age)'
      }
    ]
  },
  {
    id: 'Applicative',
    name: 'Applicative',
    category: 'Algebraic',
    tagline: 'Applicative functors with pure injection and curried function application (ap)',
    description: 'Applicative functors allow applying wrapped functions to wrapped arguments independently and combining multiple effects.',
    typeDefinition: `type Applicative<f> = { pure: <a>(x: a) => f<a>, ap: <a, b>(ff: f<(x: a) => b>, fa: f<a>) => f<b> }`,
    lawsDoc: {
      leftIdentity: 'ap(pure(f), pure(x)) === pure(f(x)) (Identity)',
      associativity: 'ap(pure((f) => (x) => f(x)), fa) === fa'
    },
    typeLangSource: `module Applicative {
  export function pure<a>(val: a): Option<a>
  export function ap<f, a, b>(ff: f<(x: a) => b>, fa: f<a>): f<b>
  export function lift2<f, a, b, c>(fn: (x: a, y: b) => c, fa: f<a>, fb: f<b>): f<c>
  export function lift3<f, a, b, c, d>(fn: (x: a, y: b, z: c) => d, fa: f<a>, fb: f<b>, fc: f<c>): f<d>
  export function zip<f, a, b>(fa: f<a>, fb: f<b>): f<[a, b]>
}`,
    jsSource: `const $Applicative = {
  pure: $Some,
  ap: $apApplicative,
  lift2: (fn, fa, fb) => $apApplicative($mapFunctor(fa, (a) => (b) => fn(a, b)), fb),
  zip: (fa, fb) => $apApplicative($mapFunctor(fa, (a) => (b) => [a, b]), fb)
};`,
    functions: [
      {
        name: 'ap',
        signature: 'ap<f, a, b>(ff: f<(x: a) => b>, fa: f<a>): f<b>',
        description: 'Applies a wrapped function ff to a wrapped value fa.',
        typeLangImpl: 'extern function ap<f, a, b>(ff: f<(x: a) => b>, fa: f<a>): f<b>',
        jsImpl: '(ff, fa) => $apApplicative(ff, fa)',
        example: 'Applicative.ap(Some((x) => x + 10), Some(5)) // Some(15)'
      },
      {
        name: 'lift2',
        signature: 'lift2<f, a, b, c>(fn: (x: a, y: b) => c, fa: f<a>, fb: f<b>): f<c>',
        description: 'Lifts a binary function (a, b) -> c to operate over two applicative structures.',
        typeLangImpl: 'function lift2<f, a, b, c>(fn: (x: a, y: b) => c, fa: f<a>, fb: f<b>): f<c>',
        jsImpl: '(fn, fa, fb) => ...',
        example: 'Applicative.lift2((x, y) => x + y, Some(3), Some(4)) // Some(7)'
      }
    ]
  },
  {
    id: 'Validation',
    name: 'Validation',
    category: 'Algebraic',
    tagline: 'Error-accumulating Applicative structure for form & request validation',
    description: 'Unlike Result/Either (which short-circuits on first error), Validation accumulates ALL errors using a semigroup list.',
    typeDefinition: `type Validation<a> = Valid(val: a) | Invalid(errs: Array<any>)`,
    typeLangSource: `module Validation {
  export function Valid<a>(val: a): Validation<a>
  export function Invalid<e>(errs: Array<e>): Validation<any>
  export function pure<a>(val: a): Validation<a>
  export function invalid<e>(err: e): Validation<any>
  export function isValid<a>(v: Validation<a>): boolean
  export function isInvalid<a>(v: Validation<a>): boolean
  export function map<a, b>(v: Validation<a>, fn: (x: a) => b): Validation<b>
  export function ap<a, b>(vf: Validation<(x: a) => b>, va: Validation<a>): Validation<b>
  export function accumulate<a, b, c>(v1: Validation<a>, v2: Validation<b>, fn: (x: a, y: b) => c): Validation<c>
  export function getOrElse<a>(v: Validation<a>, defaultVal: a): a
  export function toResult<a>(v: Validation<a>): Result<a, any>
}`,
    jsSource: `const $Validation = {
  Valid: $Valid,
  Invalid: $Invalid,
  pure: $Valid,
  invalid: (err) => $Invalid([err]),
  accumulate: (v1, v2, fn) => {
    if (v1.$tag === 'Valid' && v2.$tag === 'Valid') return $Valid(fn(v1.val, v2.val));
    return $Invalid([...(v1.errs || []), ...(v2.errs || [])]);
  }
};`,
    functions: [
      {
        name: 'accumulate',
        signature: 'accumulate<a, b, c>(v1: Validation<a>, v2: Validation<b>, fn: (x: a, y: b) => c): Validation<c>',
        description: 'Combines two validations, gathering errors from both if invalid.',
        typeLangImpl: 'function accumulate<a, b, c>(v1: Validation<a>, v2: Validation<b>, fn: (x: a, y: b) => c): Validation<c>',
        jsImpl: '(v1, v2, fn) => ...',
        example: 'Validation.accumulate(Invalid(["Name missing"]), Invalid(["Age must be positive"]), User)'
      }
    ]
  },
  {
    id: 'Bifunctor',
    name: 'Bifunctor',
    category: 'Algebraic',
    tagline: 'Mapping two covariant type parameters independently (Result, Either, Tuple)',
    description: 'A Bifunctor is a container with two type parameters (e.g. Either<l, r>, Result<a, e>) allowing mapping both sides simultaneously via `bimap(fab, f, g)`.',
    typeDefinition: `type Bifunctor<f> = { bimap: <a, b, c, d>(fab: f<a, b>, f: (x: a) => c, g: (y: b) => d) => f<c, d> }`,
    typeLangSource: `module Bifunctor {
  export function bimap<f, a, b, c, d>(fab: f<a, b>, f: (x: a) => c, g: (y: b) => d): f<c, d>
}`,
    jsSource: `const $Bifunctor = {
  bimap: (fab, f, g) => (fab.$tag === "Ok" ? $Ok(g(fab.val)) : $Err(f(fab.err)))
};`,
    functions: [
      {
        name: 'bimap',
        signature: 'bimap<f, a, b, c, d>(fab: f<a, b>, f: (x: a) => c, g: (y: b) => d): f<c, d>',
        description: 'Applies f to the left/error parameter and g to the right/value parameter.',
        typeLangImpl: 'function bimap<f, a, b, c, d>(fab: f<a, b>, f: (x: a) => c, g: (y: b) => d): f<c, d>',
        jsImpl: '(fab, f, g) => ...',
        example: 'Bifunctor.bimap(Ok(10), (e) => "Error: " + e, (v) => v * 2) // Ok(20)'
      }
    ]
  },
  {
    id: 'Profunctor',
    name: 'Profunctor',
    category: 'Algebraic',
    tagline: 'Contravariant on input and covariant on output (Functions, Kleisli arrows)',
    description: 'Profunctors map contravariantly over input positions and covariantly over output positions via `dimap(pab, f, g)`.',
    typeDefinition: `type Profunctor<p> = { dimap: <a, b, c, d>(pab: p<a, b>, f: (x: c) => a, g: (y: b) => d) => p<c, d> }`,
    typeLangSource: `module Profunctor {
  export function dimap<p, a, b, c, d>(pab: p<a, b>, f: (x: c) => a, g: (y: b) => d): p<c, d>
  export function promap<p, a, b, c, d>(pab: p<a, b>, f: (x: c) => a, g: (y: b) => d): p<c, d>
}`,
    jsSource: `const $Profunctor = {
  dimap: (pab, f, g) => (x) => g(pab(f(x)))
};`,
    functions: [
      {
        name: 'dimap',
        signature: 'dimap<p, a, b, c, d>(pab: p<a, b>, f: (x: c) => a, g: (y: b) => d): p<c, d>',
        description: 'Transforms a function/arrow pab by pre-processing input with f and post-processing output with g.',
        typeLangImpl: 'function dimap<p, a, b, c, d>(pab: p<a, b>, f: (x: c) => a, g: (y: b) => d): p<c, d>',
        jsImpl: '(pab, f, g) => (x) => g(pab(f(x)))',
        example: 'Profunctor.dimap((n: number) => n * 2, (str) => String.parseInt(str), (num) => "Res: " + to_string(num))'
      }
    ]
  },
  {
    id: 'Foldable',
    name: 'Foldable',
    category: 'Algebraic',
    tagline: 'Data structure traversal and reduction into summary values or monoids',
    description: 'Foldable structures can be collapsed into a single value using left fold or monoidal accumulation.',
    typeDefinition: `type Foldable<f> = { foldLeft: <a, b>(fa: f<a>, initial: b, fn: (acc: b, x: a) => b) => b }`,
    typeLangSource: `module Foldable {
  export function foldLeft<f, a, b>(fa: f<a>, initial: b, fn: (acc: b, x: a) => b): b
  export function foldMap<f, a, m>(fa: f<a>, monoid: Monoid<m>, fn: (x: a) => m): m
}`,
    jsSource: `const $Foldable = {
  foldLeft: (fa, initial, fn) => (Array.isArray(fa) ? fa.reduce(fn, initial) : initial),
  foldMap: (fa, monoid, fn) => fa.reduce((acc, x) => monoid.combine(acc, fn(x)), monoid.empty())
};`,
    functions: [
      {
        name: 'foldLeft',
        signature: 'foldLeft<f, a, b>(fa: f<a>, initial: b, fn: (acc: b, x: a) => b): b',
        description: 'Reduces any foldable structure (Array, Option, Result) from left to right.',
        typeLangImpl: 'function foldLeft<f, a, b>(fa: f<a>, initial: b, fn: (acc: b, x: a) => b): b',
        jsImpl: '(fa, initial, fn) => ...',
        example: 'Foldable.foldLeft([1, 2, 3, 4], 0, (acc, x) => acc + x) // 10'
      },
      {
        name: 'foldMap',
        signature: 'foldMap<f, a, m>(fa: f<a>, monoid: Monoid<m>, fn: (x: a) => m): m',
        description: 'Maps each element to a monoid and combines the results.',
        typeLangImpl: 'function foldMap<f, a, m>(fa: f<a>, monoid: Monoid<m>, fn: (x: a) => m): m',
        jsImpl: '(fa, monoid, fn) => ...',
        example: 'Foldable.foldMap(["a", "b", "c"], Monoid.String, (x) => x + "!") // "a!b!c!"'
      }
    ]
  },
  {
    id: 'DOM',
    name: 'DOM',
    category: 'Runtime',
    tagline: 'Reactive Virtual DOM & Browser Rendering System',
    description: 'Client-side web engine for mounting Virtual DOM components, interactive stateful UI, canvas 2D contexts, audio synthesis, and event listeners.',
    typeDefinition: `type VNode = { tag: string, props: any, children: [any], $vnode: boolean }`,
    typeLangSource: `module DOM {
  export extern function h(tag: string, props: any, children: [any]): VNode
  export extern function render(vnode: VNode, containerId: string): void
  export extern function getElementById(id: string): any
  export extern function createCanvas(id: string, width: number, height: number): any
  export extern function getAudioContext(): any
}`,
    jsSource: `const $DOM = {
  h: (tag, props, children) => ({ $vnode: true, tag, props: props || {}, children: Array.isArray(children) ? children : [children] }),
  render: (vnode, containerId) => { /* virtual dom reconciler */ },
  getElementById: (id) => typeof document !== 'undefined' ? document.getElementById(id) : null
};`,
    functions: [
      {
        name: 'h',
        signature: 'h(tag: string, props: any, children: [any]): VNode',
        description: 'Creates a Virtual DOM node element.',
        typeLangImpl: 'extern function h(tag: string, props: any, children: [any]): VNode',
        jsImpl: '(tag, props, children) => ({ $vnode: true, tag, props, children })',
        example: 'DOM.h("button", { onClick: () => count = count + 1 }, ["Click me"])'
      },
      {
        name: 'render',
        signature: 'render(vnode: VNode, containerId: string): void',
        description: 'Mounts and reconciles a Virtual DOM root inside a container element.',
        typeLangImpl: 'extern function render(vnode: VNode, containerId: string): void',
        jsImpl: '(vnode, containerId) => { /* DOM mount */ }',
        example: 'DOM.render(appView, "root")'
      }
    ]
  },
  {
    id: 'Node',
    name: 'Node',
    category: 'Runtime',
    tagline: 'Server-side Express microservice & filesystem runtime',
    description: 'Server runtime providing HTTP server creation, routing, JSON response emission, asynchronous file read/write operations, and port listening.',
    typeDefinition: `module Node`,
    typeLangSource: `module Node {
  export extern function createServer(): any
  export extern function get(server: any, path: string, handler: (req: any, res: any) => void): void
  export extern function post(server: any, path: string, handler: (req: any, res: any) => void): void
  export extern function listen(server: any, port: number, callback: () => void): void
  export extern function readFile(path: string): string
  export extern function writeFile(path: string, content: string): void
  export extern function json(res: any, data: any): void
}`,
    jsSource: `const $Node = {
  createServer: () => ({ routes: [] }),
  readFile: (path) => "mock file content",
  writeFile: (path, content) => {},
  listen: (server, port, cb) => { if (typeof cb === 'function') cb(); }
};`,
    functions: [
      {
        name: 'createServer',
        signature: 'createServer(): any',
        description: 'Instantiates a new HTTP microservice server instance.',
        typeLangImpl: 'extern function createServer(): any',
        jsImpl: '() => ({ routes: [] })',
        example: 'let app = Node.createServer()'
      },
      {
        name: 'listen',
        signature: 'listen(server: any, port: number, callback: () => void): void',
        description: 'Starts the server listening on the specified port.',
        typeLangImpl: 'extern function listen(server: any, port: number, callback: () => void): void',
        jsImpl: '(server, port, cb) => cb()',
        example: 'Node.listen(app, 3000, () => println("Server running on port 3000"))'
      }
    ]
  },
  {
    id: 'Net',
    name: 'Net',
    category: 'Runtime',
    tagline: 'TCP sockets, DNS lookup, and URL parsing across targets',
    description: 'Provides synchronous TCP client and server sockets, local port inspection, socket timeouts, DNS hostname resolution, last-error diagnostics, and pure URL parsing backed by POSIX sockets on native targets and worker bridges on JS/WASM hosts.',
    typeDefinition: `type ParsedUrl = { protocol: string, host: string, port: number, path: string, query: string }`,
    typeLangSource: `module Net {
  export function connect(host: string, port: number): number
  export function listen(port: number): number
  export function accept(server: number): number
  export function send(sock: number, data: string): number
  export function recv(sock: number, maxBytes: number): string
  export function recvAll(sock: number, maxBytes: number): string
  export function close(sock: number): void
  export function localPort(sock: number): number
  export function setTimeout(sock: number, ms: number): boolean
  export function resolve(host: string): string
  export function lastError(): string
  export function parseUrl(url: string): ParsedUrl
}`,
    jsSource: `const $Net = { connect, listen, accept, send, recv, recvAll, close, localPort, setTimeout, resolve, lastError, parseUrl };`,
    functions: [
      {
        name: 'connect',
        signature: 'connect(host: string, port: number): number',
        description: 'Opens a TCP connection to host:port and returns a socket handle (or -1 on error).',
        typeLangImpl: 'function connect(host: string, port: number): number',
        jsImpl: '(host, port) => $netBridge.connect(host, port)',
        example: 'let sock = Net.connect("127.0.0.1", 8080)'
      },
      {
        name: 'listen',
        signature: 'listen(port: number): number',
        description: 'Binds and listens on a TCP port (0 selects an ephemeral port) and returns a server handle.',
        typeLangImpl: 'function listen(port: number): number',
        jsImpl: '(port) => $netBridge.listen(port)',
        example: 'let srv = Net.listen(0)'
      },
      {
        name: 'accept',
        signature: 'accept(server: number): number',
        description: 'Accepts an incoming TCP connection from a listening socket handle.',
        typeLangImpl: 'function accept(server: number): number',
        jsImpl: '(server) => $netBridge.accept(server)',
        example: 'let client = Net.accept(srv)'
      },
      {
        name: 'send',
        signature: 'send(sock: number, data: string): number',
        description: 'Writes UTF-8 string bytes to an open socket and returns the number of bytes sent.',
        typeLangImpl: 'function send(sock: number, data: string): number',
        jsImpl: '(sock, data) => $netBridge.send(sock, data)',
        example: 'let n = Net.send(sock, "PING\\n")'
      },
      {
        name: 'recv',
        signature: 'recv(sock: number, maxBytes: number): string',
        description: 'Reads up to maxBytes from a socket and returns the received string.',
        typeLangImpl: 'function recv(sock: number, maxBytes: number): string',
        jsImpl: '(sock, maxBytes) => $netBridge.recv(sock, maxBytes)',
        example: 'let msg = Net.recv(client, 1024)'
      },
      {
        name: 'recvAll',
        signature: 'recvAll(sock: number, maxBytes: number): string',
        description: 'Reads from a socket until EOF or maxBytes is reached.',
        typeLangImpl: 'function recvAll(sock: number, maxBytes: number): string',
        jsImpl: '(sock, maxBytes) => $netBridge.recvAll(sock, maxBytes)',
        example: 'let payload = Net.recvAll(sock, 65536)'
      },
      {
        name: 'close',
        signature: 'close(sock: number): void',
        description: 'Closes an open client or server socket handle.',
        typeLangImpl: 'function close(sock: number): void',
        jsImpl: '(sock) => $netBridge.close(sock)',
        example: 'Net.close(sock)'
      },
      {
        name: 'localPort',
        signature: 'localPort(sock: number): number',
        description: 'Returns the local TCP port bound to a socket handle (useful after listen(0)).',
        typeLangImpl: 'function localPort(sock: number): number',
        jsImpl: '(sock) => $netBridge.localPort(sock)',
        example: 'let port = Net.localPort(srv)'
      },
      {
        name: 'setTimeout',
        signature: 'setTimeout(sock: number, ms: number): boolean',
        description: 'Configures the receive/send timeout in milliseconds for a socket handle.',
        typeLangImpl: 'function setTimeout(sock: number, ms: number): boolean',
        jsImpl: '(sock, ms) => $netBridge.setTimeout(sock, ms)',
        example: 'let ok = Net.setTimeout(sock, 2000)'
      },
      {
        name: 'resolve',
        signature: 'resolve(host: string): string',
        description: 'Resolves a hostname to an IPv4/IPv6 address string.',
        typeLangImpl: 'function resolve(host: string): string',
        jsImpl: '(host) => $netBridge.resolve(host)',
        example: 'let ip = Net.resolve("localhost")'
      },
      {
        name: 'lastError',
        signature: 'lastError(): string',
        description: 'Returns the most recent network error message from the runtime.',
        typeLangImpl: 'function lastError(): string',
        jsImpl: '() => $netBridge.lastError()',
        example: 'let err = Net.lastError()'
      },
      {
        name: 'parseUrl',
        signature: 'parseUrl(url: string): ParsedUrl',
        description: 'Parses a URL string into protocol, host, port, path, and query fields.',
        typeLangImpl: 'function parseUrl(url: string): ParsedUrl',
        jsImpl: '(url) => parseUrlPure(url)',
        example: 'let u = Net.parseUrl("http://127.0.0.1:8080/items?a=1")'
      }
    ]
  },
  {
    id: 'HTTP',
    name: 'HTTP',
    category: 'Runtime',
    tagline: 'Concurrent HTTP/1.1 client & server, async fetch, and URL encoding',
    description: 'Provides non-blocking HTTP.serve/serveAsync listeners, awaitable HTTP.fetch client calls returning Future<HttpResponse>, synchronous helpers (get/post/request), response constructors (text/json/response), raw socket request parsing/writing, and RFC-style percent-encoding.',
    typeDefinition: `type HttpResponse = { status: number, ok: boolean, body: string, headers: Map, error: string }
type HttpRequest = { method: string, path: string, query: string, version: string, headers: Map, body: string, error: string }
type HttpServerResponse = { status: number, body: string, contentType: string }
type HttpServer = { id: number, port: number }`,
    typeLangSource: `module HTTP {
  export function get(url: string): HttpResponse
  export function post(url: string, body: string): HttpResponse
  export function request(method: string, url: string, headers: Map, body: string): HttpResponse
  export function fetch(url: string): Future<HttpResponse>
  export function fetchWith(method: string, url: string, headers: Map, body: string): Future<HttpResponse>
  export function serve(port: number, handler: (req: HttpRequest) -> HttpServerResponse): void
  export function serveAsync(port: number, handler: (req: HttpRequest) -> HttpServerResponse): HttpServer
  export function stopServer(server: HttpServer): void
  export function serverPort(server: HttpServer): number
  export function response(status: number, body: string, contentType: string): HttpServerResponse
  export function text(status: number, body: string): HttpServerResponse
  export function json(status: number, body: string): HttpServerResponse
  export function readRequest(sock: number): HttpRequest
  export function writeResponse(sock: number, status: number, body: string, contentType: string): boolean
  export function urlEncode(s: string): string
  export function urlDecode(s: string): string
}`,
    jsSource: `const $HTTP = { get, post, request, fetch, fetchWith, serve, serveAsync, stopServer, serverPort, response, text, json, readRequest, writeResponse, urlEncode, urlDecode };`,
    functions: [
      {
        name: 'get',
        signature: 'get(url: string): HttpResponse',
        description: 'Performs a synchronous HTTP/1.1 GET request and returns the parsed response record.',
        typeLangImpl: 'function get(url: string): HttpResponse',
        jsImpl: '(url) => $netBridge.httpRequest("GET", url, {}, "")',
        example: 'let res = HTTP.get("http://127.0.0.1:8080/health")'
      },
      {
        name: 'post',
        signature: 'post(url: string, body: string): HttpResponse',
        description: 'Performs a synchronous HTTP/1.1 POST request with the given body string.',
        typeLangImpl: 'function post(url: string, body: string): HttpResponse',
        jsImpl: '(url, body) => $netBridge.httpRequest("POST", url, {}, body)',
        example: 'let res = HTTP.post("http://127.0.0.1:8080/echo", "hello")'
      },
      {
        name: 'request',
        signature: 'request(method: string, url: string, headers: Map, body: string): HttpResponse',
        description: 'Performs a synchronous HTTP/1.1 request with custom method, headers Map, and body.',
        typeLangImpl: 'function request(method: string, url: string, headers: Map, body: string): HttpResponse',
        jsImpl: '(method, url, headers, body) => $netBridge.httpRequest(method, url, headers, body)',
        example: 'let res = HTTP.request("PUT", url, hdrs, payload)'
      },
      {
        name: 'fetch',
        signature: 'fetch(url: string): Future<HttpResponse>',
        description: 'Starts a non-blocking HTTP/1.1 GET request and returns an awaitable Future<HttpResponse>.',
        typeLangImpl: 'function fetch(url: string): Future<HttpResponse>',
        jsImpl: '(url) => $tlRuntime.httpFetch("GET", url, {}, "")',
        example: 'let res = Async.await(HTTP.fetch("http://127.0.0.1:8080/health"))'
      },
      {
        name: 'fetchWith',
        signature: 'fetchWith(method: string, url: string, headers: Map, body: string): Future<HttpResponse>',
        description: 'Starts a non-blocking HTTP/1.1 request with custom method, headers Map, and body.',
        typeLangImpl: 'function fetchWith(method: string, url: string, headers: Map, body: string): Future<HttpResponse>',
        jsImpl: '(method, url, headers, body) => $tlRuntime.httpFetch(method, url, headers, body)',
        example: 'let res = Async.await(HTTP.fetchWith("POST", url, hdrs, payload))'
      },
      {
        name: 'serve',
        signature: 'serve(port: number, handler: (req: HttpRequest) -> HttpServerResponse): void',
        description: 'Starts a concurrent HTTP/1.1 server loop on the given port until stopped.',
        typeLangImpl: 'function serve(port: number, handler: (req: HttpRequest) -> HttpServerResponse): void',
        jsImpl: '(port, handler) => $tlRuntime.httpServe(port, handler)',
        example: 'HTTP.serve(8080, (req) => HTTP.text(200, "ok"))'
      },
      {
        name: 'serveAsync',
        signature: 'serveAsync(port: number, handler: (req: HttpRequest) -> HttpServerResponse): HttpServer',
        description: 'Starts a non-blocking background HTTP/1.1 server and returns an HttpServer handle immediately.',
        typeLangImpl: 'function serveAsync(port: number, handler: (req: HttpRequest) -> HttpServerResponse): HttpServer',
        jsImpl: '(port, handler) => $tlRuntime.httpServeAsync(port, handler)',
        example: 'let srv = HTTP.serveAsync(0, (req) => HTTP.json(200, "{\\"ok\\":true}"))'
      },
      {
        name: 'stopServer',
        signature: 'stopServer(server: HttpServer): void',
        description: 'Gracefully stops an active HTTP server started with HTTP.serveAsync.',
        typeLangImpl: 'function stopServer(server: HttpServer): void',
        jsImpl: '(server) => $tlRuntime.httpStopServer(server)',
        example: 'HTTP.stopServer(srv)'
      },
      {
        name: 'serverPort',
        signature: 'serverPort(server: HttpServer): number',
        description: 'Returns the bound TCP port number of an HttpServer handle.',
        typeLangImpl: 'function serverPort(server: HttpServer): number',
        jsImpl: '(server) => $tlRuntime.httpServerPort(server)',
        example: 'let p = HTTP.serverPort(srv)'
      },
      {
        name: 'response',
        signature: 'response(status: number, body: string, contentType: string): HttpServerResponse',
        description: 'Builds a typed HttpServerResponse record for HTTP.serve handlers.',
        typeLangImpl: 'function response(status: number, body: string, contentType: string): HttpServerResponse',
        jsImpl: '(status, body, contentType) => ({ status, body, contentType })',
        example: 'HTTP.response(200, "<h1>Hi</h1>", "text/html")'
      },
      {
        name: 'text',
        signature: 'text(status: number, body: string): HttpServerResponse',
        description: 'Builds a plain-text HttpServerResponse record.',
        typeLangImpl: 'function text(status: number, body: string): HttpServerResponse',
        jsImpl: '(status, body) => ({ status, body, contentType: "text/plain; charset=utf-8" })',
        example: 'HTTP.text(200, "hello")'
      },
      {
        name: 'json',
        signature: 'json(status: number, body: string): HttpServerResponse',
        description: 'Builds an application/json HttpServerResponse record.',
        typeLangImpl: 'function json(status: number, body: string): HttpServerResponse',
        jsImpl: '(status, body) => ({ status, body, contentType: "application/json" })',
        example: 'HTTP.json(200, "{\\"ok\\":true}")'
      },
      {
        name: 'readRequest',
        signature: 'readRequest(sock: number): HttpRequest',
        description: 'Reads and parses an incoming HTTP/1.1 request from an accepted TCP socket.',
        typeLangImpl: 'function readRequest(sock: number): HttpRequest',
        jsImpl: '(sock) => $netBridge.readHttpRequest(sock)',
        example: 'let req = HTTP.readRequest(client)'
      },
      {
        name: 'writeResponse',
        signature: 'writeResponse(sock: number, status: number, body: string, contentType: string): boolean',
        description: 'Writes a formatted HTTP/1.1 response with Content-Length and Content-Type to a socket.',
        typeLangImpl: 'function writeResponse(sock: number, status: number, body: string, contentType: string): boolean',
        jsImpl: '(sock, status, body, contentType) => $netBridge.writeHttpResponse(sock, status, body, contentType)',
        example: 'HTTP.writeResponse(client, 200, "ok", "text/plain")'
      },
      {
        name: 'urlEncode',
        signature: 'urlEncode(s: string): string',
        description: 'Percent-encodes a string for safe use in URL query parameters or paths.',
        typeLangImpl: 'function urlEncode(s: string): string',
        jsImpl: '(s) => urlEncodePure(s)',
        example: 'let q = HTTP.urlEncode("hello world&x=1")'
      },
      {
        name: 'urlDecode',
        signature: 'urlDecode(s: string): string',
        description: 'Decodes a percent-encoded URL component string.',
        typeLangImpl: 'function urlDecode(s: string): string',
        jsImpl: '(s) => urlDecodePure(s)',
        example: 'let raw = HTTP.urlDecode("hello%20world%26x%3D1")'
      }
    ]
  },
  {
    id: 'Async',
    name: 'Async',
    category: 'Concurrency',
    tagline: 'Pluggable structured concurrency with Future<a>, spawn, await, all, and race',
    description: 'Schedules lightweight concurrent tasks via each target’s pluggable async runtime (V8 Promises on JS/Node, task workers on Native/C11, host/poll_oneoff on WASM).',
    typeDefinition: `type Future<a>`,
    typeLangSource: `module Async {
  export function spawn<a>(fn: () -> a): Future<a>
  export function await<a>(future: Future<a>): a
  export function blockOn<a>(future: Future<a>): a
  export function all<a>(futures: Future<a>[]): Future<a[]>
  export function race<a>(futures: Future<a>[]): Future<a>
  export function resolve<a>(val: a): Future<a>
  export function sleep(ms: number): Future<void>
  export function yieldNow(): Future<void>
}`,
    jsSource: `const $Async = { spawn, await: awaitFn, blockOn, all, race, resolve, sleep, yieldNow };`,
    functions: [
      {
        name: 'spawn',
        signature: 'spawn<a>(fn: () -> a): Future<a>',
        description: 'Launches an asynchronous task on the active pluggable runtime and returns its Future.',
        typeLangImpl: 'function spawn<a>(fn: () -> a): Future<a>',
        jsImpl: '(fn) => $tlRuntime.asyncSpawn(fn)',
        example: 'let f = Async.spawn(() => 42)'
      },
      {
        name: 'await',
        signature: 'await<a>(future: Future<a>): a',
        description: 'Awaits completion of a Future and returns its resolved value.',
        typeLangImpl: 'function await<a>(future: Future<a>): a',
        jsImpl: '(f) => $tlRuntime.asyncAwait(f)',
        example: 'let val = Async.await(f)'
      },
      {
        name: 'blockOn',
        signature: 'blockOn<a>(future: Future<a>): a',
        description: 'Blocks or drives the current executor until the Future completes.',
        typeLangImpl: 'function blockOn<a>(future: Future<a>): a',
        jsImpl: '(f) => $tlRuntime.asyncAwait(f)',
        example: 'let val = Async.blockOn(f)'
      },
      {
        name: 'all',
        signature: 'all<a>(futures: Future<a>[]): Future<a[]>',
        description: 'Combines an array of Futures into a single Future resolving to an array of all results.',
        typeLangImpl: 'function all<a>(futures: Future<a>[]): Future<a[]>',
        jsImpl: '(fs) => $tlRuntime.asyncAll(fs)',
        example: 'let list = Async.await(Async.all([f1, f2]))'
      },
      {
        name: 'race',
        signature: 'race<a>(futures: Future<a>[]): Future<a>',
        description: 'Resolves with the value of the first Future in the array to complete.',
        typeLangImpl: 'function race<a>(futures: Future<a>[]): Future<a>',
        jsImpl: '(fs) => $tlRuntime.asyncRace(fs)',
        example: 'let first = Async.await(Async.race([f1, f2]))'
      },
      {
        name: 'resolve',
        signature: 'resolve<a>(val: a): Future<a>',
        description: 'Creates an immediately resolved Future wrapping the given value.',
        typeLangImpl: 'function resolve<a>(val: a): Future<a>',
        jsImpl: '(v) => $tlRuntime.asyncResolve(v)',
        example: 'let f = Async.resolve("done")'
      },
      {
        name: 'sleep',
        signature: 'sleep(ms: number): Future<void>',
        description: 'Creates a non-blocking timer Future resolving after ms milliseconds.',
        typeLangImpl: 'function sleep(ms: number): Future<void>',
        jsImpl: '(ms) => $tlRuntime.asyncSleep(ms)',
        example: 'Async.await(Async.sleep(10))'
      },
      {
        name: 'yieldNow',
        signature: 'yieldNow(): Future<void>',
        description: 'Yields control to sibling tasks on the active scheduler.',
        typeLangImpl: 'function yieldNow(): Future<void>',
        jsImpl: '() => $tlRuntime.asyncYield()',
        example: 'Async.await(Async.yieldNow())'
      }
    ]
  },
  {
    id: 'Thread',
    name: 'Thread',
    category: 'Concurrency',
    tagline: 'Parallel OS/Worker thread execution with isolated heaps and join',
    description: 'Spawns parallel execution units across CPU cores (POSIX threads on Native, Worker threads/Web Workers on JS/WASM host, cooperative fallback on pure WASI).',
    typeDefinition: `type ThreadHandle<a>`,
    typeLangSource: `module Thread {
  export function spawn<a>(fn: () -> a): ThreadHandle<a>
  export function join<a>(handle: ThreadHandle<a>): Result<a, string>
  export function cpuCount(): number
  export function currentId(): number
  export function yieldNow(): void
}`,
    jsSource: `const $Thread = { spawn, join, cpuCount, currentId, yieldNow };`,
    functions: [
      {
        name: 'spawn',
        signature: 'spawn<a>(fn: () -> a): ThreadHandle<a>',
        description: 'Spawns a parallel worker thread executing fn and returns a ThreadHandle.',
        typeLangImpl: 'function spawn<a>(fn: () -> a): ThreadHandle<a>',
        jsImpl: '(fn) => $tlRuntime.threadSpawn(fn)',
        example: 'let h = Thread.spawn(() => 21 * 2)'
      },
      {
        name: 'join',
        signature: 'join<a>(handle: ThreadHandle<a>): Result<a, string>',
        description: 'Waits for a worker thread to finish and returns Ok(value) or Err(message).',
        typeLangImpl: 'function join<a>(handle: ThreadHandle<a>): Result<a, string>',
        jsImpl: '(h) => $tlRuntime.threadJoin(h)',
        example: 'let res = Thread.join(h)'
      },
      {
        name: 'cpuCount',
        signature: 'cpuCount(): number',
        description: 'Returns the number of logical CPU cores reported by the host runtime.',
        typeLangImpl: 'function cpuCount(): number',
        jsImpl: '() => $tlRuntime.threadCpuCount()',
        example: 'let cores = Thread.cpuCount()'
      },
      {
        name: 'currentId',
        signature: 'currentId(): number',
        description: 'Returns the numeric identifier of the current thread (0 on main).',
        typeLangImpl: 'function currentId(): number',
        jsImpl: '() => $tlRuntime.threadCurrentId()',
        example: 'let tid = Thread.currentId()'
      },
      {
        name: 'yieldNow',
        signature: 'yieldNow(): void',
        description: 'Hints the scheduler to yield the current thread time slice.',
        typeLangImpl: 'function yieldNow(): void',
        jsImpl: '() => $tlRuntime.threadYield()',
        example: 'Thread.yieldNow()'
      }
    ]
  },
  {
    id: 'Channel',
    name: 'Channel',
    category: 'Concurrency',
    tagline: 'Typed multi-producer/multi-consumer FIFO message passing channels',
    description: 'Safe message-passing queues between tasks and threads supporting unbounded/bounded buffering, blocking/non-blocking receives, and explicit closing.',
    typeDefinition: `type Channel<a>`,
    typeLangSource: `module Channel {
  export function unbounded<a>(): Channel<a>
  export function bounded<a>(capacity: number): Channel<a>
  export function send<a>(ch: Channel<a>, val: a): boolean
  export function recv<a>(ch: Channel<a>): Option<a>
  export function tryRecv<a>(ch: Channel<a>): Option<a>
  export function close<a>(ch: Channel<a>): void
  export function isClosed<a>(ch: Channel<a>): boolean
  export function len<a>(ch: Channel<a>): number
}`,
    jsSource: `const $Channel = { unbounded, bounded, send, recv, tryRecv, close, isClosed, len };`,
    functions: [
      {
        name: 'unbounded',
        signature: 'unbounded<a>(): Channel<a>',
        description: 'Creates an unbounded multi-producer multi-consumer FIFO channel.',
        typeLangImpl: 'function unbounded<a>(): Channel<a>',
        jsImpl: '() => $tlRuntime.chanNew(-1)',
        example: 'let ch = Channel.unbounded()'
      },
      {
        name: 'bounded',
        signature: 'bounded<a>(capacity: number): Channel<a>',
        description: 'Creates a bounded FIFO channel with maximum buffered capacity.',
        typeLangImpl: 'function bounded<a>(capacity: number): Channel<a>',
        jsImpl: '(cap) => $tlRuntime.chanNew(cap)',
        example: 'let ch = Channel.bounded(8)'
      },
      {
        name: 'send',
        signature: 'send<a>(ch: Channel<a>, val: a): boolean',
        description: 'Enqueues a value into the channel. Returns false if the channel is closed.',
        typeLangImpl: 'function send<a>(ch: Channel<a>, val: a): boolean',
        jsImpl: '(ch, val) => $tlRuntime.chanSend(ch, val)',
        example: 'Channel.send(ch, "ping")'
      },
      {
        name: 'recv',
        signature: 'recv<a>(ch: Channel<a>): Option<a>',
        description: 'Receives the next queued value, or None if the channel is closed and empty.',
        typeLangImpl: 'function recv<a>(ch: Channel<a>): Option<a>',
        jsImpl: '(ch) => $tlRuntime.chanRecv(ch)',
        example: 'let msg = Channel.recv(ch)'
      },
      {
        name: 'tryRecv',
        signature: 'tryRecv<a>(ch: Channel<a>): Option<a>',
        description: 'Attempts a non-blocking receive without waiting if the channel is empty.',
        typeLangImpl: 'function tryRecv<a>(ch: Channel<a>): Option<a>',
        jsImpl: '(ch) => $tlRuntime.chanTryRecv(ch)',
        example: 'let maybe = Channel.tryRecv(ch)'
      },
      {
        name: 'close',
        signature: 'close<a>(ch: Channel<a>): void',
        description: 'Closes the channel and wakes any waiting receivers/senders.',
        typeLangImpl: 'function close<a>(ch: Channel<a>): void',
        jsImpl: '(ch) => $tlRuntime.chanClose(ch)',
        example: 'Channel.close(ch)'
      },
      {
        name: 'isClosed',
        signature: 'isClosed<a>(ch: Channel<a>): boolean',
        description: 'Returns true if the channel has been closed.',
        typeLangImpl: 'function isClosed<a>(ch: Channel<a>): boolean',
        jsImpl: '(ch) => $tlRuntime.chanIsClosed(ch)',
        example: 'Channel.isClosed(ch)'
      },
      {
        name: 'len',
        signature: 'len<a>(ch: Channel<a>): number',
        description: 'Returns the current number of buffered messages in the channel.',
        typeLangImpl: 'function len<a>(ch: Channel<a>): number',
        jsImpl: '(ch) => $tlRuntime.chanLen(ch)',
        example: 'Channel.len(ch)'
      }
    ]
  },
  {
    id: 'Sync',
    name: 'Sync',
    category: 'Concurrency',
    tagline: 'Opt-in shared-memory synchronization via Mutex<T> and Atomic integers',
    description: 'Provides mutually exclusive value containers (Mutex<T>) and lock-free atomic counters (Atomic) for explicit shared state across tasks and threads.',
    typeDefinition: `type Mutex<a>
type Atomic`,
    typeLangSource: `module Sync {
  export function newMutex<a>(initial: a): Mutex<a>
  export function withLock<a, b>(mutex: Mutex<a>, fn: (val: a) -> b): b
  export function get<a>(mutex: Mutex<a>): a
  export function set<a>(mutex: Mutex<a>, val: a): void
  export function update<a>(mutex: Mutex<a>, fn: (val: a) -> a): a
  export function newAtomic(initial: number): Atomic
  export function load(a: Atomic): number
  export function store(a: Atomic, val: number): void
  export function add(a: Atomic, delta: number): number
  export function compareAndSwap(a: Atomic, expected: number, desired: number): boolean
}`,
    jsSource: `const $Sync = { newMutex, withLock, get, set, update, newAtomic, load, store, add, compareAndSwap };`,
    functions: [
      {
        name: 'newMutex',
        signature: 'newMutex<a>(initial: a): Mutex<a>',
        description: 'Creates a new Mutex wrapping the given initial value.',
        typeLangImpl: 'function newMutex<a>(initial: a): Mutex<a>',
        jsImpl: '(v) => $tlRuntime.mutexNew(v)',
        example: 'let m = Sync.newMutex(0)'
      },
      {
        name: 'withLock',
        signature: 'withLock<a, b>(mutex: Mutex<a>, fn: (val: a) -> b): b',
        description: 'Acquires the mutex lock, invokes fn with the protected value, and releases the lock.',
        typeLangImpl: 'function withLock<a, b>(mutex: Mutex<a>, fn: (val: a) -> b): b',
        jsImpl: '(m, fn) => $tlRuntime.mutexWithLock(m, fn)',
        example: 'let n = Sync.withLock(m, (v) => v + 1)'
      },
      {
        name: 'get',
        signature: 'get<a>(mutex: Mutex<a>): a',
        description: 'Locks the mutex, reads the current protected value, and unlocks.',
        typeLangImpl: 'function get<a>(mutex: Mutex<a>): a',
        jsImpl: '(m) => $tlRuntime.mutexGet(m)',
        example: 'let v = Sync.get(m)'
      },
      {
        name: 'set',
        signature: 'set<a>(mutex: Mutex<a>, val: a): void',
        description: 'Locks the mutex, replaces the protected value, and unlocks.',
        typeLangImpl: 'function set<a>(mutex: Mutex<a>, val: a): void',
        jsImpl: '(m, v) => $tlRuntime.mutexSet(m, v)',
        example: 'Sync.set(m, 42)'
      },
      {
        name: 'update',
        signature: 'update<a>(mutex: Mutex<a>, fn: (val: a) -> a): a',
        description: 'Atomically updates the protected value using fn under the mutex lock and returns the new value.',
        typeLangImpl: 'function update<a>(mutex: Mutex<a>, fn: (val: a) -> a): a',
        jsImpl: '(m, fn) => $tlRuntime.mutexUpdate(m, fn)',
        example: 'let next = Sync.update(m, (v) => v + 1)'
      },
      {
        name: 'newAtomic',
        signature: 'newAtomic(initial: number): Atomic',
        description: 'Creates an Atomic integer initialized to the given number.',
        typeLangImpl: 'function newAtomic(initial: number): Atomic',
        jsImpl: '(v) => $tlRuntime.atomicNew(v)',
        example: 'let hits = Sync.newAtomic(0)'
      },
      {
        name: 'load',
        signature: 'load(a: Atomic): number',
        description: 'Atomically reads the current integer value.',
        typeLangImpl: 'function load(a: Atomic): number',
        jsImpl: '(a) => $tlRuntime.atomicLoad(a)',
        example: 'let n = Sync.load(hits)'
      },
      {
        name: 'store',
        signature: 'store(a: Atomic, val: number): void',
        description: 'Atomically writes a new integer value.',
        typeLangImpl: 'function store(a: Atomic, val: number): void',
        jsImpl: '(a, v) => $tlRuntime.atomicStore(a, v)',
        example: 'Sync.store(hits, 10)'
      },
      {
        name: 'add',
        signature: 'add(a: Atomic, delta: number): number',
        description: 'Atomically adds delta and returns the updated value.',
        typeLangImpl: 'function add(a: Atomic, delta: number): number',
        jsImpl: '(a, d) => $tlRuntime.atomicAdd(a, d)',
        example: 'let total = Sync.add(hits, 1)'
      },
      {
        name: 'compareAndSwap',
        signature: 'compareAndSwap(a: Atomic, expected: number, desired: number): boolean',
        description: 'Atomically sets the value to desired if current == expected; returns whether the swap succeeded.',
        typeLangImpl: 'function compareAndSwap(a: Atomic, expected: number, desired: number): boolean',
        jsImpl: '(a, e, d) => $tlRuntime.atomicCas(a, e, d)',
        example: 'let ok = Sync.compareAndSwap(hits, 0, 1)'
      }
    ]
  },
  {
    id: 'Raylib',
    name: 'Raylib',
    category: 'Runtime',
    tagline: '2D Graphics, Game Loop, Input, Collisions & Audio',
    description: 'Easy-to-use Raylib-inspired graphics standard library for building interactive 2D games, simulations, and visualizations directly on an auto-managed HiDPI canvas in the browser (with headless CLI stubs).',
    typeDefinition: `module Raylib`,
    typeLangSource: `module Raylib {
  export function initWindow(width: number, height: number, title: string): void
  export function runLoop(updateFn: () => void): void
  export function beginDrawing(): void
  export function endDrawing(): void
  export function clearBackground(col: string): void
  export function drawCircle(cx: number, cy: number, r: number, col: string): void
  export function drawRectangle(x: number, y: number, w: number, h: number, col: string): void
  export function drawText(text: string, x: number, y: number, fontSize: number, col: string): void
  export function isKeyDown(key: number): boolean
  export function getMouseX(): number
  export function getMouseY(): number
}`,
    jsSource: `const $Raylib = { initWindow, runLoop, beginDrawing, endDrawing, clearBackground, drawCircle, drawRectangle, drawText, isKeyDown, getMouseX, getMouseY };`,
    functions: [
      { name: 'initWindow', signature: 'initWindow(width: number, height: number, title: string): void', description: 'Creates a HiDPI drawing window with chrome and binds keyboard/mouse input.', typeLangImpl: 'function initWindow(width: number, height: number, title: string): void', jsImpl: '(w, h, title) => $Raylib.initWindow(w, h, title)', example: 'Raylib.initWindow(680, 400, "My Game")' },
      { name: 'closeWindow', signature: 'closeWindow(): void', description: 'Stops the active loop and tears down input listeners.', typeLangImpl: 'function closeWindow(): void', jsImpl: '() => $Raylib.closeWindow()', example: 'Raylib.closeWindow()' },
      { name: 'setTargetFPS', signature: 'setTargetFPS(fps: number): void', description: 'Sets the target frame rate hint for the window.', typeLangImpl: 'function setTargetFPS(fps: number): void', jsImpl: '(fps) => $Raylib.setTargetFPS(fps)', example: 'Raylib.setTargetFPS(60)' },
      { name: 'runLoop', signature: 'runLoop(updateFn: () => void): void', description: 'Starts a managed requestAnimationFrame loop that automatically stops on reload.', typeLangImpl: 'function runLoop(updateFn: () => void): void', jsImpl: '(fn) => $Raylib.runLoop(fn)', example: 'Raylib.runLoop(fn() { Raylib.beginDrawing(); Raylib.clearBackground(Raylib.DARKSLATE); Raylib.endDrawing(); })' },
      { name: 'beginDrawing', signature: 'beginDrawing(): void', description: 'Begins a new frame and updates delta time, FPS, and mouse deltas.', typeLangImpl: 'function beginDrawing(): void', jsImpl: '() => $Raylib.beginDrawing()', example: 'Raylib.beginDrawing()' },
      { name: 'endDrawing', signature: 'endDrawing(): void', description: 'Finalizes the frame and flushes per-frame pressed/released input queues.', typeLangImpl: 'function endDrawing(): void', jsImpl: '() => $Raylib.endDrawing()', example: 'Raylib.endDrawing()' },
      { name: 'clearBackground', signature: 'clearBackground(col: string): void', description: 'Clears the entire canvas with the specified color.', typeLangImpl: 'function clearBackground(col: string): void', jsImpl: '(col) => $Raylib.clearBackground(col)', example: 'Raylib.clearBackground(Raylib.DARKSLATE)' },
      { name: 'getFrameTime', signature: 'getFrameTime(): number', description: 'Returns clamped delta time in seconds for the last frame.', typeLangImpl: 'function getFrameTime(): number', jsImpl: '() => $Raylib.getFrameTime()', example: 'let dt = Raylib.getFrameTime()' },
      { name: 'getFPS', signature: 'getFPS(): number', description: 'Returns the smoothed current frames per second.', typeLangImpl: 'function getFPS(): number', jsImpl: '() => $Raylib.getFPS()', example: 'let fps = Raylib.getFPS()' },
      { name: 'color', signature: 'color(r: number, g: number, b: number, a: number): string', description: 'Creates an RGBA color string from 0-255 channels.', typeLangImpl: 'function color(r: number, g: number, b: number, a: number): string', jsImpl: '(r, g, b, a) => $Raylib.color(r, g, b, a)', example: 'Raylib.color(99, 102, 241, 200)' },
      { name: 'rgb', signature: 'rgb(r: number, g: number, b: number): string', description: 'Creates an opaque RGB color string from 0-255 channels.', typeLangImpl: 'function rgb(r: number, g: number, b: number): string', jsImpl: '(r, g, b) => $Raylib.rgb(r, g, b)', example: 'Raylib.rgb(34, 211, 238)' },
      { name: 'fade', signature: 'fade(col: string, alpha: number): string', description: 'Returns a color with updated opacity in [0, 1].', typeLangImpl: 'function fade(col: string, alpha: number): string', jsImpl: '(c, a) => $Raylib.fade(c, a)', example: 'Raylib.fade(Raylib.CYAN, 0.35)' },
      { name: 'drawLine', signature: 'drawLine(x1: number, y1: number, x2: number, y2: number, col: string): void', description: 'Draws a 1px line segment between two points.', typeLangImpl: 'function drawLine(x1: number, y1: number, x2: number, y2: number, col: string): void', jsImpl: '(...a) => $Raylib.drawLine(...a)', example: 'Raylib.drawLine(0, 0, 100, 100, Raylib.CYAN)' },
      { name: 'drawLineEx', signature: 'drawLineEx(x1: number, y1: number, x2: number, y2: number, thick: number, col: string): void', description: 'Draws a rounded-cap line with custom stroke width.', typeLangImpl: 'function drawLineEx(x1: number, y1: number, x2: number, y2: number, thick: number, col: string): void', jsImpl: '(...a) => $Raylib.drawLineEx(...a)', example: 'Raylib.drawLineEx(10, 10, 120, 80, 3, Raylib.INDIGO)' },
      { name: 'drawRectangle', signature: 'drawRectangle(x: number, y: number, w: number, h: number, col: string): void', description: 'Draws a filled rectangle.', typeLangImpl: 'function drawRectangle(x: number, y: number, w: number, h: number, col: string): void', jsImpl: '(...a) => $Raylib.drawRectangle(...a)', example: 'Raylib.drawRectangle(20, 20, 120, 60, Raylib.INDIGO)' },
      { name: 'drawRectangleRounded', signature: 'drawRectangleRounded(x: number, y: number, w: number, h: number, roundness: number, col: string): void', description: 'Draws a filled rounded rectangle.', typeLangImpl: 'function drawRectangleRounded(x: number, y: number, w: number, h: number, roundness: number, col: string): void', jsImpl: '(...a) => $Raylib.drawRectangleRounded(...a)', example: 'Raylib.drawRectangleRounded(20, 20, 120, 40, 0.4, Raylib.INDIGO)' },
      { name: 'drawRectangleGradientV', signature: 'drawRectangleGradientV(x: number, y: number, w: number, h: number, topCol: string, bottomCol: string): void', description: 'Draws a vertically shaded gradient rectangle.', typeLangImpl: 'function drawRectangleGradientV(x: number, y: number, w: number, h: number, topCol: string, bottomCol: string): void', jsImpl: '(...a) => $Raylib.drawRectangleGradientV(...a)', example: 'Raylib.drawRectangleGradientV(0, 0, 680, 400, "#090f20", "#111b36")' },
      { name: 'drawCircle', signature: 'drawCircle(cx: number, cy: number, r: number, col: string): void', description: 'Draws a filled circle.', typeLangImpl: 'function drawCircle(cx: number, cy: number, r: number, col: string): void', jsImpl: '(...a) => $Raylib.drawCircle(...a)', example: 'Raylib.drawCircle(200, 150, 24, Raylib.EMERALD)' },
      { name: 'drawCircleGradient', signature: 'drawCircleGradient(cx: number, cy: number, r: number, innerCol: string, outerCol: string): void', description: 'Draws a radial glow/gradient circle.', typeLangImpl: 'function drawCircleGradient(cx: number, cy: number, r: number, innerCol: string, outerCol: string): void', jsImpl: '(...a) => $Raylib.drawCircleGradient(...a)', example: 'Raylib.drawCircleGradient(200, 150, 48, Raylib.fade(Raylib.CYAN, 0.4), Raylib.BLANK)' },
      { name: 'drawPoly', signature: 'drawPoly(cx: number, cy: number, sides: number, r: number, rotDeg: number, col: string): void', description: 'Draws a regular filled polygon.', typeLangImpl: 'function drawPoly(cx: number, cy: number, sides: number, r: number, rotDeg: number, col: string): void', jsImpl: '(...a) => $Raylib.drawPoly(...a)', example: 'Raylib.drawPoly(320, 200, 6, 30, 0, Raylib.GOLD)' },
      { name: 'drawGrid', signature: 'drawGrid(slices: number, spacing: number, col: string): void', description: 'Draws a 2D reference grid across the viewport.', typeLangImpl: 'function drawGrid(slices: number, spacing: number, col: string): void', jsImpl: '(...a) => $Raylib.drawGrid(...a)', example: 'Raylib.drawGrid(20, 32, "rgba(148,163,184,0.12)")' },
      { name: 'drawText', signature: 'drawText(text: string, x: number, y: number, fontSize: number, col: string): void', description: 'Draws crisp monospace text at the given position.', typeLangImpl: 'function drawText(text: string, x: number, y: number, fontSize: number, col: string): void', jsImpl: '(...a) => $Raylib.drawText(...a)', example: 'Raylib.drawText("Hello Raylib!", 20, 20, 18, Raylib.RAYWHITE)' },
      { name: 'drawFPS', signature: 'drawFPS(x: number, y: number): void', description: 'Draws a color-coded FPS readout.', typeLangImpl: 'function drawFPS(x: number, y: number): void', jsImpl: '(x, y) => $Raylib.drawFPS(x, y)', example: 'Raylib.drawFPS(16, 16)' },
      { name: 'isKeyDown', signature: 'isKeyDown(key: number): boolean', description: 'Returns true while the specified key code is held.', typeLangImpl: 'function isKeyDown(key: number): boolean', jsImpl: '(k) => $Raylib.isKeyDown(k)', example: 'if (Raylib.isKeyDown(Raylib.KEY_D)) { x = x + 4 }' },
      { name: 'isKeyPressed', signature: 'isKeyPressed(key: number): boolean', description: 'Returns true on the frame a key was pressed.', typeLangImpl: 'function isKeyPressed(key: number): boolean', jsImpl: '(k) => $Raylib.isKeyPressed(k)', example: 'if (Raylib.isKeyPressed(Raylib.KEY_SPACE)) { jump() }' },
      { name: 'getMouseX', signature: 'getMouseX(): number', description: 'Returns cursor X position in canvas coordinates.', typeLangImpl: 'function getMouseX(): number', jsImpl: '() => $Raylib.getMouseX()', example: 'let mx = Raylib.getMouseX()' },
      { name: 'getMouseY', signature: 'getMouseY(): number', description: 'Returns cursor Y position in canvas coordinates.', typeLangImpl: 'function getMouseY(): number', jsImpl: '() => $Raylib.getMouseY()', example: 'let my = Raylib.getMouseY()' },
      { name: 'checkCollisionCircleRec', signature: 'checkCollisionCircleRec(cx: number, cy: number, r: number, rx: number, ry: number, rw: number, rh: number): boolean', description: 'Checks overlap between a circle and an axis-aligned rectangle.', typeLangImpl: 'function checkCollisionCircleRec(cx: number, cy: number, r: number, rx: number, ry: number, rw: number, rh: number): boolean', jsImpl: '(...a) => $Raylib.checkCollisionCircleRec(...a)', example: 'Raylib.checkCollisionCircleRec(bx, by, br, px, py, pw, ph)' },
      { name: 'playSound', signature: 'playSound(freq: number, duration: number, waveType: string, volume: number): void', description: 'Plays a synthesized Web Audio tone for game SFX.', typeLangImpl: 'function playSound(freq: number, duration: number, waveType: string, volume: number): void', jsImpl: '(...a) => $Raylib.playSound(...a)', example: 'Raylib.playSound(440, 0.06, "triangle", 0.05)' }
    ]
  },
  {
    id: 'ImGui',
    name: 'ImGui',
    category: 'Runtime',
    tagline: 'Immediate-Mode GUI (Dear ImGui style) for Tools & HUDs',
    description: 'Canvas-rendered immediate-mode UI library inspired by Dear ImGui. Supports draggable floating windows, collapsible panels, tabs, sliders, drag floats, combos, text inputs, color swatches, progress bars, and live plots. Attaches directly to Raylib or runs standalone.',
    typeDefinition: `module ImGui`,
    typeLangSource: `module ImGui {
  export function init(width: number, height: number, title: string): void
  export function newFrame(): void
  export function begin(title: string, x: number, y: number, w: number, h: number): boolean
  export function end(): void
  export function render(): void
  export function button(label: string): boolean
  export function checkbox(label: string, checked: boolean): boolean
  export function sliderFloat(label: string, value: number, min: number, max: number): number
  export function sliderInt(label: string, value: number, min: number, max: number): number
  export function plotLines(label: string, values: number[], min: number, max: number, height: number): void
}`,
    jsSource: `const $ImGui = { init, newFrame, begin, end, render, button, checkbox, sliderFloat, sliderInt, plotLines };`,
    functions: [
      { name: 'init', signature: 'init(width: number, height: number, title: string): void', description: 'Initializes a standalone ImGui window backed by Raylib.', typeLangImpl: 'function init(width: number, height: number, title: string): void', jsImpl: '(w, h, t) => $ImGui.init(w, h, t)', example: 'ImGui.init(720, 440, "Tool Studio")' },
      { name: 'runLoop', signature: 'runLoop(drawFn: () => void): void', description: 'Runs an immediate-mode loop with automatic beginDrawing/newFrame/render/endDrawing.', typeLangImpl: 'function runLoop(drawFn: () => void): void', jsImpl: '(fn) => $ImGui.runLoop(fn)', example: 'ImGui.runLoop(fn() { if (ImGui.begin("Panel", 20, 20, 260, 200)) { ImGui.text("Hello!") }; ImGui.end() })' },
      { name: 'newFrame', signature: 'newFrame(): void', description: 'Begins an ImGui pass inside an existing Raylib frame.', typeLangImpl: 'function newFrame(): void', jsImpl: '() => $ImGui.newFrame()', example: 'ImGui.newFrame()' },
      { name: 'begin', signature: 'begin(title: string, x: number, y: number, w: number, h: number): boolean', description: 'Starts a draggable, collapsible window; returns true if expanded.', typeLangImpl: 'function begin(title: string, x: number, y: number, w: number, h: number): boolean', jsImpl: '(...a) => $ImGui.begin(...a)', example: 'if (ImGui.begin("Inspector", 16, 16, 250, 320)) { ... }' },
      { name: 'end', signature: 'end(): void', description: 'Closes the current ImGui window.', typeLangImpl: 'function end(): void', jsImpl: '() => $ImGui.end()', example: 'ImGui.end()' },
      { name: 'render', signature: 'render(): void', description: 'Flushes deferred combo dropdowns and color picker overlays.', typeLangImpl: 'function render(): void', jsImpl: '() => $ImGui.render()', example: 'ImGui.render()' },
      { name: 'setTheme', signature: 'setTheme(name: string): void', description: 'Switches theme between "dark", "indigo", "classic", and "light".', typeLangImpl: 'function setTheme(name: string): void', jsImpl: '(n) => $ImGui.setTheme(n)', example: 'ImGui.setTheme("indigo")' },
      { name: 'text', signature: 'text(label: string): void', description: 'Draws a line of text inside the current window.', typeLangImpl: 'function text(label: string): void', jsImpl: '(s) => $ImGui.text(s)', example: 'ImGui.text("Hello ImGui")' },
      { name: 'textColored', signature: 'textColored(label: string, col: string): void', description: 'Draws colored text.', typeLangImpl: 'function textColored(label: string, col: string): void', jsImpl: '(s, c) => $ImGui.textColored(s, c)', example: 'ImGui.textColored("Status: OK", "#34d399")' },
      { name: 'button', signature: 'button(label: string): boolean', description: 'Draws a clickable button and returns true on the click frame.', typeLangImpl: 'function button(label: string): boolean', jsImpl: '(l) => $ImGui.button(l)', example: 'if (ImGui.button("Spawn")) { spawn() }' },
      { name: 'checkbox', signature: 'checkbox(label: string, checked: boolean): boolean', description: 'Draws a toggle checkbox and returns the updated boolean.', typeLangImpl: 'function checkbox(label: string, checked: boolean): boolean', jsImpl: '(l, c) => $ImGui.checkbox(l, c)', example: 'paused = ImGui.checkbox("Paused", paused)' },
      { name: 'sliderFloat', signature: 'sliderFloat(label: string, value: number, min: number, max: number): number', description: 'Draws a floating-point slider and returns the updated value.', typeLangImpl: 'function sliderFloat(label: string, value: number, min: number, max: number): number', jsImpl: '(...a) => $ImGui.sliderFloat(...a)', example: 'speed = ImGui.sliderFloat("Speed", speed, 0.1, 5.0)' },
      { name: 'sliderInt', signature: 'sliderInt(label: string, value: number, min: number, max: number): number', description: 'Draws an integer slider and returns the updated integer.', typeLangImpl: 'function sliderInt(label: string, value: number, min: number, max: number): number', jsImpl: '(...a) => $ImGui.sliderInt(...a)', example: 'count = ImGui.sliderInt("Count", count, 1, 50)' },
      { name: 'dragFloat', signature: 'dragFloat(label: string, value: number, speed: number, min: number, max: number): number', description: 'Draws a horizontal drag-to-scrub numeric box.', typeLangImpl: 'function dragFloat(label: string, value: number, speed: number, min: number, max: number): number', jsImpl: '(...a) => $ImGui.dragFloat(...a)', example: 'fov = ImGui.dragFloat("FOV", fov, 0.1, 20, 120)' },
      { name: 'inputText', signature: 'inputText(label: string, text: string): string', description: 'Draws an editable single-line text input returning the updated string.', typeLangImpl: 'function inputText(label: string, text: string): string', jsImpl: '(l, t) => $ImGui.inputText(l, t)', example: 'title = ImGui.inputText("Title", title)' },
      { name: 'combo', signature: 'combo(label: string, currentIdx: number, items: string[]): number', description: 'Draws a dropdown selector returning the selected index.', typeLangImpl: 'function combo(label: string, currentIdx: number, items: string[]): number', jsImpl: '(...a) => $ImGui.combo(...a)', example: 'mode = ImGui.combo("Mode", mode, ["A", "B", "C"])' },
      { name: 'colorEdit', signature: 'colorEdit(label: string, colorHex: string): string', description: 'Draws a color swatch with a quick palette picker.', typeLangImpl: 'function colorEdit(label: string, colorHex: string): string', jsImpl: '(l, c) => $ImGui.colorEdit(l, c)', example: 'accent = ImGui.colorEdit("Accent", accent)' },
      { name: 'collapsingHeader', signature: 'collapsingHeader(label: string, defaultOpen: boolean): boolean', description: 'Draws a collapsible section header returning whether it is open.', typeLangImpl: 'function collapsingHeader(label: string, defaultOpen: boolean): boolean', jsImpl: '(l, o) => $ImGui.collapsingHeader(l, o)', example: 'if (ImGui.collapsingHeader("Stats", true)) { ... }' },
      { name: 'tabBar', signature: 'tabBar(id: string, tabs: string[], activeIdx: number): number', description: 'Draws a horizontal tab selector returning the active tab index.', typeLangImpl: 'function tabBar(id: string, tabs: string[], activeIdx: number): number', jsImpl: '(...a) => $ImGui.tabBar(...a)', example: 'tab = ImGui.tabBar("tabs", ["General", "Style"], tab)' },
      { name: 'progressBar', signature: 'progressBar(fraction: number, label: string): void', description: 'Draws a filled progress bar in [0, 1].', typeLangImpl: 'function progressBar(fraction: number, label: string): void', jsImpl: '(f, l) => $ImGui.progressBar(f, l)', example: 'ImGui.progressBar(0.65, "Loading 65%")' },
      { name: 'plotLines', signature: 'plotLines(label: string, values: number[], min: number, max: number, height: number): void', description: 'Draws a live line sparkline plot.', typeLangImpl: 'function plotLines(label: string, values: number[], min: number, max: number, height: number): void', jsImpl: '(...a) => $ImGui.plotLines(...a)', example: 'ImGui.plotLines("FPS", fpsHist, 0, 75, 44)' },
      { name: 'plotHistogram', signature: 'plotHistogram(label: string, values: number[], min: number, max: number, height: number): void', description: 'Draws a bar histogram chart.', typeLangImpl: 'function plotHistogram(label: string, values: number[], min: number, max: number, height: number): void', jsImpl: '(...a) => $ImGui.plotHistogram(...a)', example: 'ImGui.plotHistogram("Bins", bars, 0, 1, 56)' }
    ]
  },
  {
    id: 'Path',
    name: 'Path',
    category: 'Runtime',
    tagline: 'Portable POSIX-style path manipulation utilities',
    description: 'Cross-platform path helpers with backslash normalization and zero OS dependencies. Works identically across browser, Node, and evaluator runtimes.',
    typeDefinition: `module Path`,
    typeLangSource: `module Path {
  export let sep: string = "/"
  export function join(a: string, b: string): string
  export function joinAll(parts: string[]): string
  export function normalize(p: string): string
  export function dirname(p: string): string
  export function basename(p: string): string
  export function extname(p: string): string
  export function stem(p: string): string
  export function withExt(p: string, ext: string): string
  export function isAbsolute(p: string): boolean
  export function split(p: string): string[]
}`,
    jsSource: `const $Path = { sep: "/", join, joinAll, normalize, dirname, basename, extname, stem, withExt, isAbsolute, split };`,
    functions: [
      { name: 'sep', signature: 'sep: string', description: 'Canonical portable path separator ("/").', typeLangImpl: 'let sep: string = "/"', jsImpl: '"/"', example: 'Path.sep' },
      { name: 'join', signature: 'join(a: string, b: string): string', description: 'Joins two path segments and normalizes redundant slashes and dot segments.', typeLangImpl: 'function join(a: string, b: string): string', jsImpl: '(a, b) => $Path.join(a, b)', example: 'Path.join("src", "./main.tl") // "src/main.tl"' },
      { name: 'joinAll', signature: 'joinAll(parts: string[]): string', description: 'Joins an array of path segments and normalizes the result.', typeLangImpl: 'function joinAll(parts: string[]): string', jsImpl: '(parts) => $Path.joinAll(parts)', example: 'Path.joinAll(["src", "lang", "..", "cli"]) // "src/cli"' },
      { name: 'normalize', signature: 'normalize(p: string): string', description: 'Converts backslashes to "/", collapses duplicate slashes, and resolves "." and "..".', typeLangImpl: 'function normalize(p: string): string', jsImpl: '(p) => $Path.normalize(p)', example: 'Path.normalize("a/b/../c//d") // "a/c/d"' },
      { name: 'dirname', signature: 'dirname(p: string): string', description: 'Returns the parent directory of a path.', typeLangImpl: 'function dirname(p: string): string', jsImpl: '(p) => $Path.dirname(p)', example: 'Path.dirname("/app/src/main.tl") // "/app/src"' },
      { name: 'basename', signature: 'basename(p: string): string', description: 'Returns the last segment of a path.', typeLangImpl: 'function basename(p: string): string', jsImpl: '(p) => $Path.basename(p)', example: 'Path.basename("/app/src/main.tl") // "main.tl"' },
      { name: 'extname', signature: 'extname(p: string): string', description: 'Returns the file extension including the leading dot, or "" if none.', typeLangImpl: 'function extname(p: string): string', jsImpl: '(p) => $Path.extname(p)', example: 'Path.extname("archive.tar.gz") // ".gz"' },
      { name: 'stem', signature: 'stem(p: string): string', description: 'Returns the basename without its file extension.', typeLangImpl: 'function stem(p: string): string', jsImpl: '(p) => $Path.stem(p)', example: 'Path.stem("/app/src/main.tl") // "main"' },
      { name: 'withExt', signature: 'withExt(p: string, ext: string): string', description: 'Replaces (or strips if empty) the file extension of a path.', typeLangImpl: 'function withExt(p: string, ext: string): string', jsImpl: '(p, ext) => $Path.withExt(p, ext)', example: 'Path.withExt("src/main.tl", ".js") // "src/main.js"' },
      { name: 'isAbsolute', signature: 'isAbsolute(p: string): boolean', description: 'Returns true if the path starts with "/" or a Windows drive letter.', typeLangImpl: 'function isAbsolute(p: string): boolean', jsImpl: '(p) => $Path.isAbsolute(p)', example: 'Path.isAbsolute("/usr/local/bin") // true' },
      { name: 'split', signature: 'split(p: string): string[]', description: 'Normalizes and splits a path into non-empty segments.', typeLangImpl: 'function split(p: string): string[]', jsImpl: '(p) => $Path.split(p)', example: 'Path.split("src/lang/lexer.ts") // ["src", "lang", "lexer.ts"]' }
    ]
  },
  {
    id: 'Base64',
    name: 'Base64',
    category: 'Runtime',
    tagline: 'RFC 4648 UTF-8-safe Base64 and Base64URL encoding',
    description: 'Zero-dependency standard and URL-safe Base64 encoder, decoder, and validator with full UTF-8 support across browser, Node, and evaluator runtimes.',
    typeDefinition: `module Base64`,
    typeLangSource: `module Base64 {
  export function encode(input: string): string
  export function decode(encoded: string): string
  export function encodeUrl(input: string): string
  export function decodeUrl(encoded: string): string
  export function isValid(input: string): boolean
}`,
    jsSource: `const $Base64 = { encode, decode, encodeUrl, decodeUrl, isValid };`,
    functions: [
      { name: 'encode', signature: 'encode(input: string): string', description: 'Encodes a UTF-8 string into standard Base64 with "=" padding.', typeLangImpl: 'function encode(input: string): string', jsImpl: '(s) => $Base64.encode(s)', example: 'Base64.encode("hello") // "aGVsbG8="' },
      { name: 'decode', signature: 'decode(encoded: string): string', description: 'Decodes a standard Base64 string back into UTF-8 text; throws on invalid input.', typeLangImpl: 'function decode(encoded: string): string', jsImpl: '(s) => $Base64.decode(s)', example: 'Base64.decode("aGVsbG8=") // "hello"' },
      { name: 'encodeUrl', signature: 'encodeUrl(input: string): string', description: 'Encodes a UTF-8 string into unpadded URL-safe Base64URL.', typeLangImpl: 'function encodeUrl(input: string): string', jsImpl: '(s) => $Base64.encodeUrl(s)', example: 'Base64.encodeUrl("a+b/c?") // "YStiL2M_"' },
      { name: 'decodeUrl', signature: 'decodeUrl(encoded: string): string', description: 'Decodes padded or unpadded Base64URL back into UTF-8 text; throws on invalid input.', typeLangImpl: 'function decodeUrl(encoded: string): string', jsImpl: '(s) => $Base64.decodeUrl(s)', example: 'Base64.decodeUrl("YStiL2M_") // "a+b/c?"' },
      { name: 'isValid', signature: 'isValid(input: string): boolean', description: 'Returns true if input is valid standard Base64 or Base64URL.', typeLangImpl: 'function isValid(input: string): boolean', jsImpl: '(s) => $Base64.isValid(s)', example: 'Base64.isValid("aGVsbG8=") // true' }
    ]
  },
  {
    id: 'URL',
    name: 'URL',
    category: 'Runtime',
    tagline: 'Portable URL parsing, formatting, and query-string utilities',
    description: 'Zero-dependency URL parser, formatter, percent encoder/decoder, and query-string inspector across browser, Node, C11, LLVM IR, WASM, and evaluator runtimes.',
    typeDefinition: `type UrlParts = {
  protocol: string,
  host: string,
  hostname: string,
  port: string,
  pathname: string,
  search: string,
  hash: string,
  origin: string
}`,
    typeLangSource: `module URL {
  export function parse(raw: string): UrlParts
  export function format(parts: UrlParts): string
  export function encode(input: string): string
  export function decode(encoded: string): string
  export function parseQuery(input: string): Map<string, string>
  export function buildQuery(params: Map<string, string>): string
  export function getParam(urlOrQuery: string, key: string): string
  export function hasParam(urlOrQuery: string, key: string): boolean
  export function isValid(raw: string): boolean
}`,
    jsSource: `const $URL = { parse, format, encode, decode, parseQuery, buildQuery, getParam, hasParam, isValid };`,
    functions: [
      { name: 'parse', signature: 'parse(raw: string): UrlParts', description: 'Parses a URL string into protocol, host, hostname, port, pathname, search, hash, and origin fields.', typeLangImpl: 'function parse(raw: string): UrlParts', jsImpl: '(s) => $URL.parse(s)', example: 'URL.parse("https://example.com:8443/api?v=2#top").hostname // "example.com"' },
      { name: 'format', signature: 'format(parts: UrlParts): string', description: 'Formats a UrlParts record back into a canonical URL string.', typeLangImpl: 'function format(parts: UrlParts): string', jsImpl: '(p) => $URL.format(p)', example: 'URL.format(URL.parse("https://example.com/a?x=1"))' },
      { name: 'encode', signature: 'encode(input: string): string', description: 'Percent-encodes a URI component string using uppercase UTF-8 hex escapes.', typeLangImpl: 'function encode(input: string): string', jsImpl: '(s) => $URL.encode(s)', example: 'URL.encode("hello world") // "hello%20world"' },
      { name: 'decode', signature: 'decode(encoded: string): string', description: 'Decodes a percent-encoded URI component string (preserving literal "+").', typeLangImpl: 'function decode(encoded: string): string', jsImpl: '(s) => $URL.decode(s)', example: 'URL.decode("hello%20world") // "hello world"' },
      { name: 'parseQuery', signature: 'parseQuery(input: string): Map<string, string>', description: 'Parses query parameters from a query string or full URL into a Map<string, string>.', typeLangImpl: 'function parseQuery(input: string): Map<string, string>', jsImpl: '(s) => $URL.parseQuery(s)', example: 'URL.parseQuery("?page=2&sort=asc")' },
      { name: 'buildQuery', signature: 'buildQuery(params: Map<string, string>): string', description: 'Serializes a Map<string, string> into an encoded key=value query string.', typeLangImpl: 'function buildQuery(params: Map<string, string>): string', jsImpl: '(m) => $URL.buildQuery(m)', example: 'URL.buildQuery(Map.set(Map.new(), "q", "type lang"))' },
      { name: 'getParam', signature: 'getParam(urlOrQuery: string, key: string): string', description: 'Returns the value for the given query parameter key, or "" if missing.', typeLangImpl: 'function getParam(urlOrQuery: string, key: string): string', jsImpl: '(u, k) => $URL.getParam(u, k)', example: 'URL.getParam("https://x.test/?lang=tl", "lang") // "tl"' },
      { name: 'hasParam', signature: 'hasParam(urlOrQuery: string, key: string): boolean', description: 'Returns true if the query parameter key is present in the URL or query string.', typeLangImpl: 'function hasParam(urlOrQuery: string, key: string): boolean', jsImpl: '(u, k) => $URL.hasParam(u, k)', example: 'URL.hasParam("https://x.test/?debug", "debug") // true' },
      { name: 'isValid', signature: 'isValid(raw: string): boolean', description: 'Returns true if raw parses into a URL with a valid scheme and non-empty hostname.', typeLangImpl: 'function isValid(raw: string): boolean', jsImpl: '(s) => $URL.isValid(s)', example: 'URL.isValid("https://typelang.dev") // true' }
    ]
  },
  {
    id: 'Time',
    name: 'Time',
    category: 'Runtime',
    tagline: 'Portable UTC calendar math, ISO-8601 parsing, and monotonic helpers',
    description: 'Deterministic UTC timestamp construction, field extraction, ISO-8601 formatting/parsing, and duration arithmetic across all targets.',
    typeDefinition: `module Time`,
    typeLangSource: `module Time {
  export function now(): number
  export function nowSeconds(): number
  export function fromParts(year: number, month: number, day: number, hours: number, minutes: number, seconds: number): number
  export function year(ms: number): number
  export function month(ms: number): number
  export function day(ms: number): number
  export function hours(ms: number): number
  export function minutes(ms: number): number
  export function seconds(ms: number): number
  export function weekday(ms: number): number
  export function formatIso(ms: number): string
  export function parseIso(iso: string): number
  export function addSeconds(ms: number, sec: number): number
  export function addMinutes(ms: number, min: number): number
  export function addHours(ms: number, hrs: number): number
  export function addDays(ms: number, days: number): number
  export function diffMs(a: number, b: number): number
  export function sleep(ms: number): void
}`,
    jsSource: `const $Time = { now, nowSeconds, fromParts, year, month, day, hours, minutes, seconds, weekday, formatIso, parseIso, addSeconds, addMinutes, addHours, addDays, diffMs, sleep };`,
    functions: [
      { name: 'now', signature: 'now(): number', description: 'Returns the current Unix epoch time in milliseconds.', typeLangImpl: 'function now(): number', jsImpl: '() => $Time.now()', example: 'let ts = Time.now()' },
      { name: 'nowSeconds', signature: 'nowSeconds(): number', description: 'Returns the current Unix epoch time in whole seconds.', typeLangImpl: 'function nowSeconds(): number', jsImpl: '() => $Time.nowSeconds()', example: 'let sec = Time.nowSeconds()' },
      { name: 'fromParts', signature: 'fromParts(year: number, month: number, day: number, hours: number, minutes: number, seconds: number): number', description: 'Constructs a UTC epoch timestamp (in milliseconds) from calendar components.', typeLangImpl: 'function fromParts(year: number, month: number, day: number, hours: number, minutes: number, seconds: number): number', jsImpl: '(y, mo, d, h, mi, s) => $Time.fromParts(y, mo, d, h, mi, s)', example: 'Time.fromParts(2026, 6, 15, 14, 30, 45)' },
      { name: 'year', signature: 'year(ms: number): number', description: 'Extracts the 4-digit UTC year from a timestamp in milliseconds.', typeLangImpl: 'function year(ms: number): number', jsImpl: '(ms) => $Time.year(ms)', example: 'Time.year(1781533845000) // 2026' },
      { name: 'month', signature: 'month(ms: number): number', description: 'Extracts the 1-based UTC month (1..12) from a timestamp in milliseconds.', typeLangImpl: 'function month(ms: number): number', jsImpl: '(ms) => $Time.month(ms)', example: 'Time.month(1781533845000) // 6' },
      { name: 'day', signature: 'day(ms: number): number', description: 'Extracts the 1-based UTC day of month (1..31) from a timestamp in milliseconds.', typeLangImpl: 'function day(ms: number): number', jsImpl: '(ms) => $Time.day(ms)', example: 'Time.day(1781533845000) // 15' },
      { name: 'hours', signature: 'hours(ms: number): number', description: 'Extracts the UTC hour (0..23) from a timestamp in milliseconds.', typeLangImpl: 'function hours(ms: number): number', jsImpl: '(ms) => $Time.hours(ms)', example: 'Time.hours(1781533845000) // 14' },
      { name: 'minutes', signature: 'minutes(ms: number): number', description: 'Extracts the UTC minute (0..59) from a timestamp in milliseconds.', typeLangImpl: 'function minutes(ms: number): number', jsImpl: '(ms) => $Time.minutes(ms)', example: 'Time.minutes(1781533845000) // 30' },
      { name: 'seconds', signature: 'seconds(ms: number): number', description: 'Extracts the UTC second (0..59) from a timestamp in milliseconds.', typeLangImpl: 'function seconds(ms: number): number', jsImpl: '(ms) => $Time.seconds(ms)', example: 'Time.seconds(1781533845000) // 45' },
      { name: 'weekday', signature: 'weekday(ms: number): number', description: 'Returns the UTC day of week (0 = Sunday .. 6 = Saturday).', typeLangImpl: 'function weekday(ms: number): number', jsImpl: '(ms) => $Time.weekday(ms)', example: 'Time.weekday(0) // 4' },
      { name: 'formatIso', signature: 'formatIso(ms: number): string', description: 'Formats a UTC millisecond timestamp as an ISO-8601 UTC string (YYYY-MM-DDTHH:mm:ss.sssZ).', typeLangImpl: 'function formatIso(ms: number): string', jsImpl: '(ms) => $Time.formatIso(ms)', example: 'Time.formatIso(0) // "1970-01-01T00:00:00.000Z"' },
      { name: 'parseIso', signature: 'parseIso(iso: string): number', description: 'Parses an ISO-8601 timestamp string into Unix epoch milliseconds (0 if invalid).', typeLangImpl: 'function parseIso(iso: string): number', jsImpl: '(s) => $Time.parseIso(s)', example: 'Time.parseIso("2026-06-15T14:30:45.000Z")' },
      { name: 'addSeconds', signature: 'addSeconds(ms: number, sec: number): number', description: 'Adds sec seconds to a millisecond timestamp.', typeLangImpl: 'function addSeconds(ms: number, sec: number): number', jsImpl: '(ms, s) => $Time.addSeconds(ms, s)', example: 'Time.addSeconds(0, 30) // 30000' },
      { name: 'addMinutes', signature: 'addMinutes(ms: number, min: number): number', description: 'Adds min minutes to a millisecond timestamp.', typeLangImpl: 'function addMinutes(ms: number, min: number): number', jsImpl: '(ms, m) => $Time.addMinutes(ms, m)', example: 'Time.addMinutes(0, 5) // 300000' },
      { name: 'addHours', signature: 'addHours(ms: number, hrs: number): number', description: 'Adds hrs hours to a millisecond timestamp.', typeLangImpl: 'function addHours(ms: number, hrs: number): number', jsImpl: '(ms, h) => $Time.addHours(ms, h)', example: 'Time.addHours(0, 2) // 7200000' },
      { name: 'addDays', signature: 'addDays(ms: number, days: number): number', description: 'Adds days days (86,400,000 ms each) to a millisecond timestamp.', typeLangImpl: 'function addDays(ms: number, days: number): number', jsImpl: '(ms, d) => $Time.addDays(ms, d)', example: 'Time.addDays(0, 1) // 86400000' },
      { name: 'diffMs', signature: 'diffMs(a: number, b: number): number', description: 'Returns the difference (a - b) between two millisecond timestamps.', typeLangImpl: 'function diffMs(a: number, b: number): number', jsImpl: '(a, b) => $Time.diffMs(a, b)', example: 'Time.diffMs(5000, 1200) // 3800' },
      { name: 'sleep', signature: 'sleep(ms: number): void', description: 'Pauses execution for the requested duration in milliseconds.', typeLangImpl: 'function sleep(ms: number): void', jsImpl: '(ms) => $Time.sleep(ms)', example: 'Time.sleep(10)' }
    ]
  },
  {
    id: 'Map',
    name: 'Map',
    category: 'Core',
    tagline: 'Insertion-order string-keyed hash map available in the global prelude',
    description: 'Mutable string-keyed dictionary preserving insertion order. Backed by native hash maps on LLVM/C11/WASM and ES Map on JS/Node runtimes.',
    typeDefinition: `type Map`,
    typeLangSource: `module Map {
  export function new(): Map
  export function set<v>(m: Map, key: string, val: v): Map
  export function get<v>(m: Map, key: string): v
  export function has(m: Map, key: string): boolean
  export function delete(m: Map, key: string): boolean
  export function keys(m: Map): string[]
  export function values<v>(m: Map): v[]
  export function entries<v>(m: Map): v[]
  export function size(m: Map): number
  export function clear(m: Map): void
}`,
    jsSource: `const $Map = {
  new: () => new Map(),
  set: (m, k, v) => { m.set(String(k), v); return m; },
  get: (m, k) => m.get(String(k)),
  has: (m, k) => m.has(String(k)),
  delete: (m, k) => m.delete(String(k)),
  keys: (m) => Array.from(m.keys()),
  values: (m) => Array.from(m.values()),
  entries: (m) => Array.from(m.entries()),
  size: (m) => m.size,
  clear: (m) => { m.clear(); }
};`,
    functions: [
      { name: 'new', signature: 'new(): Map', description: 'Creates a new empty Map.', typeLangImpl: 'function new(): Map', jsImpl: '() => new Map()', example: 'let m = Map.new()\nMap.set(m, "lang", "TypeLang")\nprintln(Map.get(m, "lang"))' },
      { name: 'set', signature: 'set<v>(m: Map, key: string, val: v): Map', description: 'Inserts or updates key with val in m and returns m.', typeLangImpl: 'function set<v>(m: Map, key: string, val: v): Map', jsImpl: '(m, k, v) => m.set(String(k), v)', example: 'let m = Map.new()\nMap.set(m, "a", 1)\nMap.set(m, "b", 2)\nprintln(to_string(Map.size(m)))' },
      { name: 'get', signature: 'get<v>(m: Map, key: string): v', description: 'Retrieves the value stored under key in m.', typeLangImpl: 'function get<v>(m: Map, key: string): v', jsImpl: '(m, k) => m.get(String(k))', example: 'let m = Map.new()\nMap.set(m, "port", 3000)\nprintln(to_string(Map.get(m, "port")))' },
      { name: 'has', signature: 'has(m: Map, key: string): boolean', description: 'Returns true if key exists in m.', typeLangImpl: 'function has(m: Map, key: string): boolean', jsImpl: '(m, k) => m.has(String(k))', example: 'let m = Map.new()\nMap.set(m, "ok", true)\nprintln(to_string(Map.has(m, "ok")))' },
      { name: 'delete', signature: 'delete(m: Map, key: string): boolean', description: 'Removes key from m and returns true if it was present.', typeLangImpl: 'function delete(m: Map, key: string): boolean', jsImpl: '(m, k) => m.delete(String(k))', example: 'let m = Map.new()\nMap.set(m, "tmp", 1)\nprintln(to_string(Map.delete(m, "tmp")))' },
      { name: 'keys', signature: 'keys(m: Map): [string]', description: 'Returns all keys in insertion order.', typeLangImpl: 'function keys(m: Map): string[]', jsImpl: '(m) => Array.from(m.keys())', example: 'let m = Map.new()\nMap.set(m, "x", 10)\nMap.set(m, "y", 20)\nprintln(to_string(Map.keys(m)))' },
      { name: 'values', signature: 'values<v>(m: Map): [v]', description: 'Returns all values in insertion order.', typeLangImpl: 'function values<v>(m: Map): v[]', jsImpl: '(m) => Array.from(m.values())', example: 'let m = Map.new()\nMap.set(m, "x", 10)\nMap.set(m, "y", 20)\nprintln(to_string(Map.values(m)))' },
      { name: 'entries', signature: 'entries<v>(m: Map): [v]', description: 'Returns all [key, value] entries in insertion order.', typeLangImpl: 'function entries<v>(m: Map): v[]', jsImpl: '(m) => Array.from(m.entries())', example: 'let m = Map.new()\nMap.set(m, "k", "v")\nprintln(to_string(Map.entries(m)))' },
      { name: 'size', signature: 'size(m: Map): number', description: 'Returns the number of key-value pairs stored in m.', typeLangImpl: 'function size(m: Map): number', jsImpl: '(m) => m.size', example: 'let m = Map.new()\nMap.set(m, "a", 1)\nprintln(to_string(Map.size(m)))' },
      { name: 'clear', signature: 'clear(m: Map): void', description: 'Removes all entries from m.', typeLangImpl: 'function clear(m: Map): void', jsImpl: '(m) => { m.clear(); }', example: 'let m = Map.new()\nMap.set(m, "a", 1)\nMap.clear(m)\nprintln(to_string(Map.size(m)))' }
    ]
  },
  {
    id: 'Set',
    name: 'Set',
    category: 'Core',
    tagline: 'Insertion-order collection of unique values in the global prelude',
    description: 'Hash set preserving insertion order for fast membership checks and deduplication across JS, Node, LLVM, C11, and WASM targets.',
    typeDefinition: `type Set`,
    typeLangSource: `module Set {
  export function new(): Set
  export function add<v>(s: Set, val: v): Set
  export function has<v>(s: Set, val: v): boolean
  export function delete<v>(s: Set, val: v): boolean
  export function values<v>(s: Set): v[]
  export function size(s: Set): number
  export function clear(s: Set): void
}`,
    jsSource: `const $Set = {
  new: () => new Set(),
  add: (s, v) => { s.add(v); return s; },
  has: (s, v) => s.has(v),
  delete: (s, v) => s.delete(v),
  values: (s) => Array.from(s.values()),
  size: (s) => s.size,
  clear: (s) => { s.clear(); }
};`,
    functions: [
      { name: 'new', signature: 'new(): Set', description: 'Creates a new empty Set.', typeLangImpl: 'function new(): Set', jsImpl: '() => new Set()', example: 'let s = Set.new()\nSet.add(s, "alpha")\nprintln(to_string(Set.size(s)))' },
      { name: 'add', signature: 'add<v>(s: Set, val: v): Set', description: 'Adds val to s if not already present and returns s.', typeLangImpl: 'function add<v>(s: Set, val: v): Set', jsImpl: '(s, v) => { s.add(v); return s; }', example: 'let s = Set.new()\nSet.add(s, 1)\nSet.add(s, 1)\nprintln(to_string(Set.size(s)))' },
      { name: 'has', signature: 'has<v>(s: Set, val: v): boolean', description: 'Returns true if val is a member of s.', typeLangImpl: 'function has<v>(s: Set, val: v): boolean', jsImpl: '(s, v) => s.has(v)', example: 'let s = Set.new()\nSet.add(s, "ok")\nprintln(to_string(Set.has(s, "ok")))' },
      { name: 'delete', signature: 'delete<v>(s: Set, val: v): boolean', description: 'Removes val from s and returns true if it was present.', typeLangImpl: 'function delete<v>(s: Set, val: v): boolean', jsImpl: '(s, v) => s.delete(v)', example: 'let s = Set.new()\nSet.add(s, "x")\nprintln(to_string(Set.delete(s, "x")))' },
      { name: 'values', signature: 'values<v>(s: Set): [v]', description: 'Returns an array containing all members of s in insertion order.', typeLangImpl: 'function values<v>(s: Set): v[]', jsImpl: '(s) => Array.from(s.values())', example: 'let s = Set.new()\nSet.add(s, "a")\nSet.add(s, "b")\nprintln(to_string(Set.values(s)))' },
      { name: 'size', signature: 'size(s: Set): number', description: 'Returns the number of unique values stored in s.', typeLangImpl: 'function size(s: Set): number', jsImpl: '(s) => s.size', example: 'let s = Set.new()\nSet.add(s, 42)\nprintln(to_string(Set.size(s)))' },
      { name: 'clear', signature: 'clear(s: Set): void', description: 'Removes all values from s.', typeLangImpl: 'function clear(s: Set): void', jsImpl: '(s) => { s.clear(); }', example: 'let s = Set.new()\nSet.add(s, 1)\nSet.clear(s)\nprintln(to_string(Set.size(s)))' }
    ]
  },
  {
    id: 'JSON',
    name: 'JSON',
    category: 'Core',
    tagline: 'Portable JSON parsing and serialization',
    description: 'Recursive-descent JSON parser and serializer backed by thin native/WASM intrinsics and standard JSON in JS/Node.',
    typeDefinition: `module JSON`,
    typeLangSource: `module JSON {
  export function parse<a>(src: string): a
  export function stringify<a>(val: a): string
}`,
    jsSource: `const $JSON = {
  parse: (src) => JSON.parse(String(src)),
  stringify: (val) => JSON.stringify(val)
};`,
    functions: [
      { name: 'parse', signature: 'parse<a>(src: string): a', description: 'Parses a JSON string into a TypeLang value.', typeLangImpl: 'function parse<a>(src: string): a', jsImpl: '(src) => JSON.parse(String(src))', example: 'import JSON\nlet data = JSON.parse("[1, 2, 3]")\nprintln(to_string(data))' },
      { name: 'stringify', signature: 'stringify<a>(val: a): string', description: 'Serializes a TypeLang value to a compact JSON string.', typeLangImpl: 'function stringify<a>(val: a): string', jsImpl: '(val) => JSON.stringify(val)', example: 'import JSON\nprintln(JSON.stringify([1, 2, 3]))' }
    ]
  },
  {
    id: 'OS',
    name: 'OS',
    category: 'Runtime',
    tagline: 'Process arguments, environment variables, sleep, and exit',
    description: 'Cross-target operating system helpers for inspecting CLI arguments, reading environment variables, pausing execution, and exiting with a status code.',
    typeDefinition: `module OS`,
    typeLangSource: `module OS {
  export function args(): string[]
  export function argCount(): number
  export function env(name: string): string
  export function exit(code: number): void
  export function sleep(ms: number): void
}`,
    jsSource: `const $OS = {
  args: () => (typeof process !== "undefined" ? process.argv.slice(2) : []),
  argCount: () => (typeof process !== "undefined" ? Math.max(0, process.argv.length - 2) : 0),
  env: (name) => (typeof process !== "undefined" && process.env[name] ? process.env[name] : ""),
  exit: (code) => { if (typeof process !== "undefined") process.exit(code); },
  sleep: (_ms) => {}
};`,
    functions: [
      { name: 'args', signature: 'args(): [string]', description: 'Returns the command-line arguments passed to the program.', typeLangImpl: 'function args(): string[]', jsImpl: '() => process.argv.slice(2)', example: 'import OS\nprintln(to_string(OS.args()))' },
      { name: 'argCount', signature: 'argCount(): number', description: 'Returns the number of command-line arguments.', typeLangImpl: 'function argCount(): number', jsImpl: '() => process.argv.length - 2', example: 'import OS\nprintln(to_string(OS.argCount()))' },
      { name: 'env', signature: 'env(name: string): string', description: 'Reads an environment variable by name, or "" when unset.', typeLangImpl: 'function env(name: string): string', jsImpl: '(name) => process.env[name] ?? ""', example: 'import OS\nprintln(OS.env("HOME"))' },
      { name: 'exit', signature: 'exit(code: number): void', description: 'Terminates the process with the given numeric exit code.', typeLangImpl: 'function exit(code: number): void', jsImpl: '(code) => process.exit(code)', example: 'import OS\nOS.exit(0)' },
      { name: 'sleep', signature: 'sleep(ms: number): void', description: 'Blocks execution for the specified number of milliseconds.', typeLangImpl: 'function sleep(ms: number): void', jsImpl: '(ms) => sleepSync(ms)', example: 'import OS\nOS.sleep(50)' }
    ]
  },
  {
    id: 'FS',
    name: 'FS',
    category: 'Runtime',
    tagline: 'Portable filesystem read, write, and directory operations',
    description: 'POSIX filesystem helpers for reading and writing text files, checking existence, listing directories, creating directories, and deleting files. Safely stubbed on freestanding WASM.',
    typeDefinition: `module FS`,
    typeLangSource: `module FS {
  export function readFile(path: string): string
  export function writeFile(path: string, content: string): void
  export function exists(path: string): boolean
  export function readDir(path: string): string[]
  export function mkdir(path: string): boolean
  export function remove(path: string): boolean
}`,
    jsSource: `const $FS = {
  readFile: (p) => fs.readFileSync(p, "utf8"),
  writeFile: (p, c) => fs.writeFileSync(p, c, "utf8"),
  exists: (p) => fs.existsSync(p),
  readDir: (p) => fs.readdirSync(p),
  mkdir: (p) => { fs.mkdirSync(p, { recursive: true }); return true; },
  remove: (p) => { fs.rmSync(p, { force: true }); return true; }
};`,
    functions: [
      { name: 'readFile', signature: 'readFile(path: string): string', description: 'Reads the entire UTF-8 contents of the file at path.', typeLangImpl: 'function readFile(path: string): string', jsImpl: '(p) => fs.readFileSync(p, "utf8")', example: 'import FS\nlet text = FS.readFile("README.md")\nprintln(text)' },
      { name: 'writeFile', signature: 'writeFile(path: string, content: string): void', description: 'Writes content as UTF-8 text to the file at path, creating or truncating it.', typeLangImpl: 'function writeFile(path: string, content: string): void', jsImpl: '(p, c) => fs.writeFileSync(p, c, "utf8")', example: 'import FS\nFS.writeFile("out.txt", "hello")' },
      { name: 'exists', signature: 'exists(path: string): boolean', description: 'Checks whether a file or directory exists at path.', typeLangImpl: 'function exists(path: string): boolean', jsImpl: '(p) => fs.existsSync(p)', example: 'import FS\nprintln(to_string(FS.exists("out.txt")))' },
      { name: 'readDir', signature: 'readDir(path: string): [string]', description: 'Lists entry names in the directory at path.', typeLangImpl: 'function readDir(path: string): string[]', jsImpl: '(p) => fs.readdirSync(p)', example: 'import FS\nprintln(to_string(FS.readDir(".")))' },
      { name: 'mkdir', signature: 'mkdir(path: string): boolean', description: 'Creates a directory at path and returns true on success.', typeLangImpl: 'function mkdir(path: string): boolean', jsImpl: '(p) => { fs.mkdirSync(p, { recursive: true }); return true; }', example: 'import FS\nprintln(to_string(FS.mkdir("tmp")))' },
      { name: 'remove', signature: 'remove(path: string): boolean', description: 'Deletes the file at path and returns true if removed.', typeLangImpl: 'function remove(path: string): boolean', jsImpl: '(p) => { fs.rmSync(p, { force: true }); return true; }', example: 'import FS\nprintln(to_string(FS.remove("out.txt")))' }
    ]
  }
];

export interface GlobalPreludeIntrinsicDoc {
  name: string;
  signature: string;
  description: string;
  scope: 'Universal' | 'Browser / Event Loop' | 'Legacy / Native';
  example: string;
}

export const GLOBAL_PRELUDE_INTRINSICS: GlobalPreludeIntrinsicDoc[] = [
  { name: 'print', signature: 'print<a>(val: a): void', description: 'Writes a value to standard output without appending a newline.', scope: 'Universal', example: 'print("hello ")\nprintln("world")' },
  { name: 'println', signature: 'println<a>(val: a): void', description: 'Writes a value to standard output followed by a newline.', scope: 'Universal', example: 'println("Hello, TypeLang!")' },
  { name: 'eprintln', signature: 'eprintln(msg: string): void', description: 'Writes a string message to standard error followed by a newline.', scope: 'Universal', example: 'eprintln("warning: fallback used")' },
  { name: 'to_string', signature: 'to_string<a>(val: a): string', description: 'Converts any value to its canonical string representation.', scope: 'Universal', example: 'println(concat("n = ", to_string(42)))' },
  { name: 'concat', signature: 'concat(a: string, b: string): string', description: 'Concatenates two strings in order.', scope: 'Universal', example: 'println(concat("Type", "Lang"))' },
  { name: 'parse_int', signature: 'parse_int(s: string): number', description: 'Parses a string as a base-10 integer.', scope: 'Universal', example: 'println(to_string(parse_int("128")))' },
  { name: 'parse_float', signature: 'parse_float(s: string): number', description: 'Parses a string as a floating-point number.', scope: 'Universal', example: 'println(to_string(parse_float("3.14")))' },
  { name: 'char_code', signature: 'char_code(s: string, idx: number): number', description: 'Returns the numeric character code at index idx in s.', scope: 'Universal', example: 'println(to_string(char_code("A", 0)))' },
  { name: 'from_char_code', signature: 'from_char_code(code: number): string', description: 'Creates a single-character string from a numeric code.', scope: 'Universal', example: 'println(from_char_code(65))' },
  { name: 'time_now', signature: 'time_now(): number', description: 'Returns the current timestamp in milliseconds (prefer Time.now() in new code).', scope: 'Universal', example: 'println(to_string(time_now()))' },
  { name: 'args', signature: 'args(): [string]', description: 'Returns command-line arguments (prefer OS.args() in new code).', scope: 'Legacy / Native', example: 'println(to_string(args()))' },
  { name: 'arg_count', signature: 'arg_count(): number', description: 'Returns command-line argument count (prefer OS.argCount()).', scope: 'Legacy / Native', example: 'println(to_string(arg_count()))' },
  { name: 'exit', signature: 'exit(code: number): void', description: 'Exits the process with status code (prefer OS.exit()).', scope: 'Legacy / Native', example: 'exit(0)' },
  { name: 'read_file', signature: 'read_file(path: string): string', description: 'Reads UTF-8 text from a file (prefer FS.readFile()).', scope: 'Legacy / Native', example: 'println(read_file("README.md"))' },
  { name: 'write_file', signature: 'write_file(path: string, content: string): void', description: 'Writes UTF-8 text to a file (prefer FS.writeFile()).', scope: 'Legacy / Native', example: 'write_file("out.txt", "ok")' },
  { name: 'tl_frame_begin', signature: 'tl_frame_begin(): void', description: 'Marks the start of a temporary arena allocation frame on native targets.', scope: 'Legacy / Native', example: 'tl_frame_begin()' },
  { name: 'tl_frame_end', signature: 'tl_frame_end(): void', description: 'Reclaims temporary allocations created since the matching tl_frame_begin().', scope: 'Legacy / Native', example: 'tl_frame_end()' },
  { name: 'requestAnimationFrame', signature: 'requestAnimationFrame(callback: () => void): number', description: 'Schedules a callback for the next browser animation frame.', scope: 'Browser / Event Loop', example: 'requestAnimationFrame(fn() => println("frame"))' },
  { name: 'setInterval', signature: 'setInterval(callback: () => void, ms: number): number', description: 'Repeatedly invokes callback every ms milliseconds.', scope: 'Browser / Event Loop', example: 'let id = setInterval(fn() => println("tick"), 1000)' },
  { name: 'clearInterval', signature: 'clearInterval(handle: number): void', description: 'Cancels a repeating timer created by setInterval.', scope: 'Browser / Event Loop', example: 'clearInterval(id)' },
  { name: 'setTimeout', signature: 'setTimeout(callback: () => void, ms: number): number', description: 'Schedules callback to execute once after ms milliseconds.', scope: 'Browser / Event Loop', example: 'let id = setTimeout(fn() => println("done"), 250)' },
  { name: 'clearTimeout', signature: 'clearTimeout(handle: number): void', description: 'Cancels a pending timer created by setTimeout.', scope: 'Browser / Event Loop', example: 'clearTimeout(id)' }
];

const ROOT_BUILTIN_DOC_COMMENTS: Record<string, string> = {
  print: `/**
 * Writes a value to standard output without appending a newline.
 * @param val The value to write.
 * @returns Nothing.
 */`,
  println: `/**
 * Writes a value to standard output followed by a newline.
 * @param val The value to write.
 * @returns Nothing.
 */`,
  to_string: `/**
 * Converts a value to its canonical string representation.
 * @param val The value to convert.
 * @returns The formatted string.
 */`,
  concat: `/**
 * Concatenates two strings in order.
 * @param a The first string.
 * @param b The string to append.
 * @returns The concatenated string.
 */`,
  requestAnimationFrame: `/**
 * Schedules a callback for the next animation frame in browser runtimes.
 * @param callback The function to invoke for the next frame.
 */`,
  setInterval: `/**
 * Repeatedly invokes a callback at the requested interval.
 * @param callback The function to invoke.
 * @param ms The delay between invocations, in milliseconds.
 * @returns A timer handle that can be passed to clearInterval.
 */`,
  clearInterval: `/**
 * Cancels a repeating timer created by setInterval.
 * @param handle The timer handle to cancel.
 */`,
  setTimeout: `/**
 * Schedules a callback to run once after a delay.
 * @param callback The function to invoke.
 * @param ms The delay before invocation, in milliseconds.
 * @returns A timer handle that can be passed to clearTimeout.
 */`,
  clearTimeout: `/**
 * Cancels a pending one-shot timer created by setTimeout.
 * @param handle The timer handle to cancel.
 */`
};

export function getRootBuiltinDoc(name: string): string | undefined {
  const raw = ROOT_BUILTIN_DOC_COMMENTS[name];
  return raw ? renderDocComment(raw) : undefined;
}

export function getStdLibModuleDoc(moduleName: string): string | undefined {
  const normalizedName = moduleName.toLowerCase();
  const module = STDLIB_MODULES.find(entry => entry.id.toLowerCase() === normalizedName || entry.name.toLowerCase() === normalizedName);
  return module?.description;
}

export function getStdLibMemberDoc(
  moduleName: string,
  memberName: string,
  parameterNames: string[] = [],
  resultType?: string
): string | undefined {
  const normalizedName = moduleName.toLowerCase();
  const module = STDLIB_MODULES.find(entry => entry.id.toLowerCase() === normalizedName || entry.name.toLowerCase() === normalizedName);
  if (!module) return undefined;
  const fn = module.functions.find(entry => entry.name === memberName);
  const operationDocs: Record<string, string> = {
    pure: 'Lifts a plain value into the module’s computational context.',
    of: 'Constructs a value in the module’s context.',
    map: 'Transforms the value inside the context without changing the context itself.',
    flatMap: 'Chains a context-producing transformation while preserving the module’s sequencing rules.',
    filter: 'Keeps the value only when it satisfies the supplied predicate.',
    fold: 'Reduces the value to a result by selecting the appropriate branch or handler.',
    getOrElse: 'Extracts the contained value, or returns the provided fallback.',
    flatten: 'Removes one layer of nested context.',
    zip: 'Combines two values while preserving the module’s context semantics.',
    tap: 'Runs a side-effecting callback and returns the original contextual value.',
    swap: 'Exchanges the left and right cases of the value.',
    mapError: 'Transforms the error channel while preserving a successful value.',
    fromOption: 'Converts an optional value into this result type using the provided error.',
    toOption: 'Converts this value to an Option, discarding error information when present.',
    run: 'Executes the deferred computation with the supplied environment or state.',
    ask: 'Reads the complete environment supplied to a Reader computation.',
    asks: 'Projects a value from the Reader environment.',
    tell: 'Appends a value to the Writer output.',
    listen: 'Returns the computation result together with the output it produced.',
    get: 'Reads the current state.',
    set: 'Replaces the current state with the supplied value.',
    modify: 'Updates the current state with a transformation function.',
    evalState: 'Runs a state computation and returns only its result.',
    execState: 'Runs a state computation and returns only its final state.',
    combine: 'Combines two values using the algebraic instance’s operation.',
    concatAll: 'Combines a collection of values from left to right.',
    compare: 'Compares two values and returns their ordering.',
    contramap: 'Transforms inputs before passing them to the underlying operation.',
    bimap: 'Transforms both sides of a two-parameter value.',
    dimap: 'Transforms the input and output of a profunctor.',
    foldLeft: 'Traverses a collection from left to right while carrying an accumulator.',
    foldMap: 'Maps each element into a monoid and combines the results.',
    accumulate: 'Combines multiple validations while accumulating all available errors.',
    ap: 'Applies a function held in an applicative context to a contextual value.',
    lift2: 'Lifts a two-argument function to operate on applicative values.',
    lift3: 'Lifts a three-argument function to operate on applicative values.',
    isSome: 'Returns whether the Option contains a value.',
    isNone: 'Returns whether the Option is empty.',
    isOk: 'Returns whether the Result represents success.',
    isErr: 'Returns whether the Result represents failure.',
    isLeft: 'Returns whether the Either contains a left value.',
    isRight: 'Returns whether the Either contains a right value.',
    isValid: 'Returns whether the Validation represents success.',
    isInvalid: 'Returns whether the Validation contains errors.',
    min: 'Returns the smaller of two ordered values.',
    max: 'Returns the larger of two ordered values.',
    clamp: 'Bounds a value to the inclusive minimum and maximum.',
    between: 'Checks whether a value falls within the supplied bounds.',
    invert: 'Returns the inverse of a value in the group.',
    subtract: 'Combines a value with the inverse of another value.',
    stringify: 'Serializes a value as JSON text.',
    parse: 'Parses JSON text into a TypeLang value.',
    envGet: 'Reads an environment variable by name.',
    readFile: 'Reads text from a file path.',
    writeFile: 'Writes text to a file path.',
    createApp: 'Creates a new HTTP application instance.',
    getElementById: 'Looks up a DOM element by its identifier.',
    createElement: 'Creates a DOM element with the requested tag name.',
    setText: 'Replaces an element’s text content.',
    setHtml: 'Replaces an element’s HTML content.',
    setAttr: 'Sets an attribute on a DOM element.',
    appendChild: 'Appends a child node to a parent node.',
    addEventListener: 'Registers a callback for a DOM event.',
    mount: 'Mounts a virtual DOM tree into a browser container.',
    sleep: 'Pauses execution for the requested duration in milliseconds.',
    connect: 'Opens a TCP socket connection to a host and port.',
    accept: 'Accepts an incoming TCP connection on a listening socket.',
    send: 'Sends string bytes over an open TCP socket.',
    recv: 'Reads up to maxBytes from an open TCP socket.',
    recvAll: 'Reads from a TCP socket until EOF or maxBytes is reached.',
    close: 'Closes an open socket handle.',
    localPort: 'Returns the local TCP port bound to a socket handle.',
    resolve: 'Resolves a hostname to an IP address string.',
    lastError: 'Returns the last network error message.',
    parseUrl: 'Parses a URL string into protocol, host, port, path, and query fields.',
    post: 'Performs a synchronous HTTP/1.1 POST request.',
    request: 'Performs a synchronous HTTP/1.1 request with custom method, headers, and body.',
    readRequest: 'Reads and parses an HTTP/1.1 request from a socket.',
    writeResponse: 'Writes an HTTP/1.1 response with headers and body to a socket.',
    urlEncode: 'Percent-encodes a string for URL components.',
    urlDecode: 'Decodes a percent-encoded URL component string.',
    format: 'Formats structured components back into a canonical string.',
    parseQuery: 'Parses URL query parameters into a Map<string, string>.',
    buildQuery: 'Encodes a Map<string, string> into a query string.',
    getParam: 'Returns the value of a query parameter or "".',
    hasParam: 'Returns whether a query parameter key is present.',
    fromParts: 'Constructs a UTC millisecond timestamp from date/time components.',
    formatIso: 'Formats a UTC millisecond timestamp as an ISO-8601 string.',
    parseIso: 'Parses an ISO-8601 timestamp string into Unix epoch milliseconds.'
  };

  const description = fn?.description || operationDocs[memberName] ||
    `Provides the ${memberName} operation for values in the ${moduleName} module.`;
  const example = fn?.example;

  const paramDescriptions: Record<string, string> = {
    arr: 'The input array or collection.',
    opt: 'The optional value to inspect or transform.',
    res: 'The result value to inspect or transform.',
    fn: 'The callback applied to the input value.',
    pred: 'The predicate used to decide which values to keep.',
    elem: 'The element to add or combine.',
    initial: 'The initial accumulator value.',
    init: 'The initial accumulator value.',
    acc: 'The accumulated value passed to the next step.',
    accumulator: 'The accumulated value passed to the next step.',
    x: 'The value supplied to the callback.',
    value: 'The value to process.',
    val: 'The value to process.',
    defaultVal: 'The fallback value used when no value is available.',
    callback: 'The function invoked by this operation.'
  };
  const signature = fn?.signature || '';
  const signatureStart = signature.indexOf('(');
  let signatureEnd = signatureStart;
  let depth = 0;
  for (; signatureEnd >= 0 && signatureEnd < signature.length; signatureEnd++) {
    if (signature[signatureEnd] === '(') depth++;
    if (signature[signatureEnd] === ')' && --depth === 0) break;
  }
  const parameterList = signatureStart >= 0 ? signature.slice(signatureStart + 1, signatureEnd) : '';
  const parameters: string[] = [];
  let nestedDepth = 0;
  let segmentStart = 0;
  for (let index = 0; index <= parameterList.length; index++) {
    const char = parameterList[index];
    if (char === '(' || char === '[' || char === '{') nestedDepth++;
    if (char === ')' || char === ']' || char === '}') nestedDepth--;
    if ((char === ',' && nestedDepth === 0) || index === parameterList.length) {
      const parameterName = parameterList.slice(segmentStart, index).split(':')[0].trim();
      if (parameterName) parameters.push(parameterName);
      segmentStart = index + 1;
    }
  }
  const names = parameters.length ? parameters : parameterNames;
  const parameterTags = names.map(name => ` * @param ${name} ${paramDescriptions[name] || `The ${name} input used by this operation.`}`).join('\n');
  const returnText = (signatureEnd >= 0 && fn
    ? signature.slice(signatureEnd + 1).replace(/^\s*:\s*/, '').trim()
    : resultType) || '';
  const exampleTag = example ? ` * @example\n * ${example.replace(/\n/g, '\n * ')}\n` : '';
  const raw = `/**\n * ${description.replace(/\n/g, '\n * ')}\n${parameterTags ? `${parameterTags}\n` : ''}${returnText ? ` * @returns The result of this operation (${returnText}).\n` : ''}${exampleTag} */`;
  return renderDocComment(raw, names);
}
