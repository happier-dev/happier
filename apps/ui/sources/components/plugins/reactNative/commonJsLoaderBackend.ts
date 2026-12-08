import type { PluginReactNativeLoaderBackend } from './loader';
import type { PluginUiCommonJsArtifactIdentity, PluginUiCommonJsModuleFunction } from './commonJsEvaluatorRuntime';

/** The sole installed executable-artifact backend on web, iOS, and Android. */
export function createPluginUiCommonJsLoaderBackend(): PluginReactNativeLoaderBackend {
    return Object.freeze({
        backendId: 'commonJs',
        available: true,
        diagnostics: Object.freeze([]),
        // Current active/pending reuse belongs to the executable activation host. The compiled
        // program is the byte owner's (one per digest); every load still runs it in a fresh namespace.
        loadInstalledBundle: async (input) => {
            const { compilePluginUiCommonJsBundle, instantiatePluginUiCommonJsProgram } = await import('./commonJsEvaluator');
            const requestedExport = input.moduleReference?.exportName ?? 'renderSurface';
            const identity = {
                pluginId: input.identity.pluginId,
                artifactId: input.identity.artifactId,
                digest: input.identity.artifactDigest,
            };
            const compile = (bytes: Uint8Array) => compilePluginUiCommonJsBundle({ bytes, identity, requestedExport }, compilePluginUiCommonJsModule);
            const program = input.readProgram?.(compile) ?? compile(input.bytes);
            return instantiatePluginUiCommonJsProgram(await program, { requestedExport }).readExport(requestedExport);
        },
    });
}

/** Web's module compiler; reached only for bytes admitted by the installed Artifact lease. */
export async function compilePluginUiCommonJsModule(
    source: string,
    identity: PluginUiCommonJsArtifactIdentity,
): Promise<PluginUiCommonJsModuleFunction> {
    const name = `${identity.pluginId}-${identity.artifactId}`.replace(/[^a-zA-Z0-9._-]/gu, '-');
    const url = URL.createObjectURL(new Blob([
        `export default function(module, exports, require) {\n"use strict";\n${source}\n}\n//# sourceURL=happier-plugin-ui-${name}.mjs`,
    ], { type: 'text/javascript' }));
    try {
        // Metro must preserve this browser import instead of treating the Blob URI as a bundle module.
        const namespace: { default: PluginUiCommonJsModuleFunction } = await import(/* @metro-ignore */ url);
        return namespace.default;
    } finally {
        URL.revokeObjectURL(url);
    }
}
