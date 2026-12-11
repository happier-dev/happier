/**
 * Packaged grammar acquisition is a platform asset boundary: the app ships each grammar as an asset that Metro
 * serves and `expo-asset` reads, which Node cannot `require`. Unit tests keep the real Shiki core, regex engine
 * and grammar registrations and replace only that acquisition with the grammar package's own loaders.
 *
 * Use as `vi.mock('@/components/ui/code/highlighting/shiki/loadShikiLanguages', createShikiPackagedGrammarsModuleMock)`.
 */
export async function createShikiPackagedGrammarsModuleMock() {
    const { bundledLanguages } = await import('shiki/langs');
    return {
        bundledShikiLanguageLoaders: bundledLanguages,
        loadShikiLanguages: async () => bundledLanguages,
    };
}
