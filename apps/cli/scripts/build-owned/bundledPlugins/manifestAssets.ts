import '../../../../../packages/cli-common/registerSourceRuntime.mjs';
import { renderCompactJsonLiteral } from './literals.ts';
import { bundledPluginManifestAssetRelativePath } from './manifestAssetPath.mjs';
import type { BundledPluginPackage } from './projectionFacts.ts';

const { compactActionSchemas } = await import('./actionSchemas.ts');
const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest');
const { renderBundledDeclarationAsset } = await import('../../../src/plugins/projection/registry/builtIn/declarationAssets.ts');

/** Admit compact declaration assets without changing authored runtime agreement facts. */
export function renderCliBundledPluginManifestAssets(params: Readonly<{
  pluginPackages: readonly BundledPluginPackage[];
}>): readonly Readonly<{ relativePath: string; out: string }>[] {
  return params.pluginPackages.map((entry) => {
    const admitted = ingestPluginManifestV2(compactActionSchemas(entry.manifest));
    if (!admitted.ok) {
      throw new Error(`Invalid compacted manifest '${entry.pluginId}': ${admitted.diagnostics.map(diagnostic => diagnostic.message).join('; ')}`);
    }
    // Optional access is granted only by an installation review, and bundled plugins have none,
    // so an optional request in a bundled manifest could never be authorized.
    const optional = admitted.manifest.hostAccess?.optional ?? [];
    if (optional.length > 0) {
      throw new Error(`Bundled plugin '${entry.pluginId}' declares optional host access (${optional.map(request => request.id).join(', ')}); bundled plugins have no installation review, so declare it as required`);
    }
    const relativePath = bundledPluginManifestAssetRelativePath(entry.pluginPackageId);
    const out = renderBundledDeclarationAsset(`${renderCompactJsonLiteral(admitted.manifest)}\n`);
    return { relativePath, out };
  });
}
