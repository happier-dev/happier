import { resolve, sep } from 'node:path';

/** The public viewer carries English copy without the mounted app's locale catalog. */
export function publicViewerTextModule(appPath) {
    return appPath === 'text' || appPath === 'text/translations/en'
        ? 'components/artifacts/publicViewerText.ts'
        : undefined;
}

/** Resolve the same authored UI import for the browser compiler and its source capture. */
function resolvePublicViewerAppAlias(uiSources, specifier, importer) {
    if (!specifier.startsWith('@/') || !importer.startsWith(`${uiSources}${sep}`)) return undefined;
    const appPath = specifier.slice(2);
    return resolve(uiSources, publicViewerTextModule(appPath) ?? appPath);
}

export function publicViewerAppAliases(uiSources) {
    return {
        name: 'public-share-app-aliases',
        setup({ onResolve, resolve: resolveModule }) {
            onResolve({ filter: /^@\// }, ({ path, importer, kind }) => {
                const target = resolvePublicViewerAppAlias(uiSources, path, importer);
                return target === undefined ? undefined : resolveModule(target, { resolveDir: uiSources, kind });
            });
        },
    };
}
