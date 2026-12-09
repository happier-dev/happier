/** Use one case-folded query and preserve space-joined search where the reader already offers it. */
export function createExternalSessionCandidateMetadataMatcher(
    query: string,
    caseFold: 'invariant' | 'locale' = 'invariant',
    fieldMatching: 'independent' | 'space-separated' = 'independent',
) {
    const fold = caseFold === 'locale'
        ? (value: string) => value.toLocaleLowerCase()
        : (value: string) => value.toLowerCase();
    const needle = fold(query);
    if (fieldMatching === 'space-separated') {
        return (...fields: readonly (string | null | undefined)[]): boolean =>
            !needle || fold(fields.filter(field => field != null).join(' ')).includes(needle);
    }
    return (...fields: readonly (string | null | undefined)[]): boolean =>
        !needle || fields.some(field => field != null && fold(field).includes(needle));
}
