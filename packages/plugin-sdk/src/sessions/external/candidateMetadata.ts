/** Match the supplied candidate metadata fields independently, using one case-folded query. */
export function createExternalSessionCandidateMetadataMatcher(query: string, caseFold: 'invariant' | 'locale' = 'invariant') {
    const fold = caseFold === 'locale'
        ? (value: string) => value.toLocaleLowerCase()
        : (value: string) => value.toLowerCase();
    const needle = fold(query);
    return (...fields: readonly (string | null | undefined)[]): boolean =>
        !needle || fields.some(field => field != null && fold(field).includes(needle));
}
