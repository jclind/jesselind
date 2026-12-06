// Vendored from @davidsouther/jiffies@2.2.5 (MIT), lib/esm/assert.js. Unchanged.
export class AssertionError extends Error {
    constructor(message = "Assertion failed") {
        super(message);
    }
}
/**
 * Throw an error when a condition is not met.
 */
export function assert(condition, message) {
    if (!condition) {
        throw new AssertionError(message instanceof Function ? message() : message);
    }
}
/**
 * Given a value, return it if it is not null nor undefined. Otherwise throw an
 * error.
 *
 * @template T
 * @returns {NonNullable<T>}
 */
export function assertExists(t, message = "Assertion failed: value does not exist") {
    assert(t != null, message);
    return t;
}
/**
 * @param {*} n
 * @returns string
 */
export function assertString(n, message = () => `Assertion failed: ${n} is not a string`) {
    assert(typeof n === "string", message);
    return n;
}
/**
 * Compile time assertion that no value will used at this point in control flow.
 */
export function checkExhaustive(value, message = `Unexpected value ${value}`) {
    throw new Error(message instanceof Function ? message() : message);
}
