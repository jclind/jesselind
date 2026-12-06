// Vendored from @davidsouther/jiffies@2.2.5 (MIT), lib/esm/assert.d.ts. Unchanged.
declare type AssertMessage = string | (() => string);
export declare class AssertionError extends Error {
    constructor(message?: string);
}
/**
 * Throw an error when a condition is not met.
 */
export declare function assert<_T extends true>(condition: boolean, message?: AssertMessage): void | never;
/**
 * Given a value, return it if it is not null nor undefined. Otherwise throw an
 * error.
 *
 * @template T
 * @returns {NonNullable<T>}
 */
export declare function assertExists<T>(t: T, message?: AssertMessage): NonNullable<T>;
/**
 * @param {*} n
 * @returns string
 */
export declare function assertString(n: unknown, message?: AssertMessage): string;
/**
 * Compile time assertion that no value will used at this point in control flow.
 */
export declare function checkExhaustive(value: never, message?: AssertMessage): never;
export {};
