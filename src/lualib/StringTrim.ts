export function __TS__StringTrim(this: string): string {
    // http://lua-users.org/wiki/StringTrim
    let value = this;
    const bom = string.char(239, 187, 191);
    const nbsp = string.char(194, 160);
    while (string.sub(value, 1, 3) === bom) value = string.sub(value, 4);
    while (string.sub(value, -3) === bom) value = string.sub(value, 1, -4);
    while (string.sub(value, 1, 2) === nbsp) value = string.sub(value, 3);
    while (string.sub(value, -2) === nbsp) value = string.sub(value, 1, -3);
    while (true) {
        const first = string.sub(value, 1, 1);
        if (first === " " || first === "\t" || first === "\r" || first === "\n" || first === "\f" || first === "\v") {
            value = string.sub(value, 2);
        } else {
            break;
        }
    }
    while (true) {
        const last = string.sub(value, -1);
        if (last === " " || last === "\t" || last === "\r" || last === "\n" || last === "\f" || last === "\v") {
            value = string.sub(value, 1, -2);
        } else {
            break;
        }
    }
    return value;
}
