export function __TS__ArraySort<T>(this: T[], compareFn?: (this: void, a: T, b: T) => number): T[] {
    if (compareFn !== undefined) {
        table.sort(this, function (this: void, a, b) {
            return compareFn(a, b) < 0;
        });
    } else {
        table.sort(this);
    }
    return this;
}
