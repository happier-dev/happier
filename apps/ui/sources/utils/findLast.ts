// These searches are shared by native and web code using the ES2022 library.
export function findLastIndex<T>(values: readonly T[], matches: (value: T, index: number) => boolean): number {
    for (let index = values.length - 1; index >= 0; index--) {
        if (matches(values[index], index)) return index;
    }
    return -1;
}

export function findLast<T>(values: readonly T[], matches: (value: T, index: number) => boolean): T | undefined {
    const index = findLastIndex(values, matches);
    return index >= 0 ? values[index] : undefined;
}
