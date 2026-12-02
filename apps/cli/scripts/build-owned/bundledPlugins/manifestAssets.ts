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
    const relativePath = bundledPluginManifestAssetRelativePath(entry.pluginPackageId);
    const out = renderBundledDeclarationAsset(`${renderCompactJsonLiteral(admitted.manifest)}\n`);
    return { relativePath, out };
  });
}
