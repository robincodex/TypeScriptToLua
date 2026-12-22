export function __TS__Pairs(value: unknown): any {
    const customPairs = (value as any)?.__pairs;
    if (typeof customPairs === "function") {
        return customPairs(value);
    }
    return (_G.pairs as any)(value);
}
