/** @noSelfInFile */

export function __TS__ArrayFrom(
    this: void,
    arrayLike: ArrayLike<unknown> | Iterable<unknown>,
    mapFn?: (this: unknown, element: unknown, index: number) => unknown,
    thisArg?: unknown
): unknown[] {
    const result = [];
    let index = 0;
    const length = (arrayLike as ArrayLike<unknown>).length;

    if (typeof length === "number") {
        while (index < length) {
            // Array-like objects are 0-based, unlike Lua arrays.
            const value = (arrayLike as ArrayLike<unknown>)[index];
            result.push(mapFn === undefined ? value : mapFn.call(thisArg, value, index));
            index++;
        }
    } else {
        for (const value of arrayLike as Iterable<unknown>) {
            result.push(mapFn === undefined ? value : mapFn.call(thisArg, value, index));
            index++;
        }
    }
    return result;
}
