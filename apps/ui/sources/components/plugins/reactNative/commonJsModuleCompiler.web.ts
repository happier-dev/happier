import type { PluginUiCommonJsArtifactIdentity, PluginUiCommonJsModuleFunction } from './commonJsEvaluatorRuntime';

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
