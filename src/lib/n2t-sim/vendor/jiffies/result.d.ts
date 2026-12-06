// Vendored from @davidsouther/jiffies@2.2.5 (MIT), lib/esm/result.d.ts. Unchanged.
export declare type None = null;
export declare type Some<T> = T;
export declare type Option<T> = Some<T> | None;
export declare type Err<E = Error> = {
    err: E;
    map: <U>(fn: (t: unknown) => Result<U>) => Result<U>;
};
export declare type Ok<T> = {
    ok: T;
    map: <U>(fn: (t: T) => Result<U>) => Result<U>;
};
export declare type Result<T, E = Error> = Ok<T> | Err<E>;
export declare const isNone: <T>(s: Option<T>) => s is null;
export declare const isSome: <T>(s: Option<T>) => s is T;
export declare function None<T = unknown>(_?: T): Option<T>;
export declare function Some<T>(t: Option<T>): Option<T>;
export declare function Some<T>(t: T): Option<T>;
export declare const isOk: <T, E>(t: Result<T, E>) => t is Ok<T>;
export declare const isErr: <T, E>(e: Result<T, E>) => e is Err<E>;
export declare const isResult: <T, E>(t: Result<T, E>) => t is Result<T, E>;
export declare function Ok<T>(ok: Ok<T>): T;
export declare function Ok<T>(t?: T): Ok<T>;
export declare function Err<E>(e: Err<E>): E;
export declare function Err<E>(e: E): Err<E>;
export declare function Err<E>(e: string): Err<E>;
export declare function unwrap<T, E>(result: Result<T, E>): T | never;
export declare function unwrap<O>(some: Option<O>): O | never;
export declare function unwrapOr<T, E>(result: Result<T, E>, def: T): T;
export declare function unwrapOr<T>(some: Some<T>, def: T): T;
export declare function unwrapOrElse<T, E>(result: Result<T, Error>, def: () => T): T;
export declare function unwrapOrElse<T>(some: Some<T>, def: () => T): T;
