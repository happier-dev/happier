import '../../../../../packages/cli-common/registerSourceRuntime.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderCompactJsonLiteral } from './literals.ts';
import { bundledPluginManifestAssetRelativePath } from './manifestAssetPath.mjs';
import type { PublishedManifestBaseline } from './options.ts';
import type { BundledPluginPackage } from './projectionFacts.ts';

const { compactActionSchemas } = await import('./actionSchemas.ts');
const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest');
const { renderBundledDeclarationAsset } = await import('../../../src/plugins/projection/registry/builtIn/declarationAssets.ts');
const { decodeBundledDeclarationManifest } = await import('../../../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
const { normalizePluginAccountCollectionContractV1, PluginAccountCollectionContributionV1Schema } = await import('@happier-dev/protocol/plugins/data/collectionsV1');

type PluginAccountCollectionContributionV1 = import('@happier-dev/protocol').PluginAccountCollectionContributionV1;
type AdmittedManifest = Extract<ReturnType<typeof ingestPluginManifestV2>, { ok: true }>['manifest'];

const CLI_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function readApprovedAsset(baseline: PublishedManifestBaseline, relativePath: string): Buffer | null {
  const path = `apps/cli/${relativePath}`;
  const options = { cwd: baseline.repositoryDir };
  const listed = execFileSync('git', ['ls-tree', '--name-only', baseline.revision, '--', path], options);
  return listed.length === 0 ? null : execFileSync('git', ['cat-file', 'blob', `${baseline.revision}:${path}`], options);
}

/** A local author can compare the working copy with their committed projection. */
function readCommittedAsset(relativePath: string): Buffer | null {
  try {
    return execFileSync('git', ['cat-file', 'blob', `HEAD:./${relativePath}`], { cwd: CLI_ROOT, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

function collectionDigests(pluginId: string, contributions: readonly PluginAccountCollectionContributionV1[]) {
  return new Map(contributions.map((contribution) => {
    const contract = normalizePluginAccountCollectionContractV1({ pluginId, contribution });
    return [contract.collectionId, contract] as const;
  }));
}

function publishedContributions(published: Readonly<Record<string, unknown>>): PluginAccountCollectionContributionV1[] {
  const contributes = published.contributes;
  if (contributes === null || typeof contributes !== 'object' || !('accountCollections' in contributes)
    || !Array.isArray(contributes.accountCollections)) return [];
  return contributes.accountCollections.map(contribution => PluginAccountCollectionContributionV1Schema.parse(contribution));
}

/**
 * Readers admit a writer by schemaVersion and contract digest, so a changed
 * contract at a published version strands every Account that saved the old one
 * (channel-state at v25, v30 and v35). Refuse it here, where it is produced.
 */
function assertCollectionVersionsBumped(
  manifest: AdmittedManifest,
  relativePath: string,
  readPublishedAsset: (relativePath: string) => Buffer | null,
): void {
  const contributions = manifest.contributes?.accountCollections ?? [];
  if (contributions.length === 0) return;
  const published = readPublishedAsset(relativePath);
  if (published === null) return;
  const before = collectionDigests(manifest.id, publishedContributions(decodeBundledDeclarationManifest(published)));
  for (const [collectionId, contract] of collectionDigests(manifest.id, contributions)) {
    const previous = before.get(collectionId);
    if (previous === undefined || previous.schemaVersion !== contract.schemaVersion
      || previous.contractDigest === contract.contractDigest) continue;
    throw new Error(`Bundled plugin '${manifest.id}' changed Account Collection '${collectionId}' at its published schemaVersion ${contract.schemaVersion} `
      + `(contract ${previous.contractDigest} -> ${contract.contractDigest}). Bump its schemaVersion and add a migration from ${contract.schemaVersion}.`);
  }
}

/** Admit compact declaration assets without changing authored runtime agreement facts. */
export function renderCliBundledPluginManifestAssets(params: Readonly<{
  pluginPackages: readonly BundledPluginPackage[];
  publishedManifestBaseline?: PublishedManifestBaseline;
  readPublishedAsset?: (relativePath: string) => Buffer | null;
}>): readonly Readonly<{ relativePath: string; out: string }>[] {
  const { publishedManifestBaseline } = params;
  const readPublishedAsset = params.readPublishedAsset ?? (publishedManifestBaseline
    ? (relativePath: string) => readApprovedAsset(publishedManifestBaseline, relativePath)
    : readCommittedAsset);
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
    assertCollectionVersionsBumped(admitted.manifest, relativePath, readPublishedAsset);
    const out = renderBundledDeclarationAsset(`${renderCompactJsonLiteral(admitted.manifest)}\n`);
    return { relativePath, out };
  });
}
