import '../../../../../packages/cli-common/registerSourceRuntime.mjs';
import { execFileSync, spawnSync, type ExecFileSyncOptionsWithBuffer } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderCompactJsonLiteral } from './literals.ts';
import { bundledPluginManifestAssetRelativePath } from './manifestAssetPath.mjs';
import type { PublishedManifestBaseline } from './options.ts';
import type { BundledPluginPackage } from './projectionFacts.ts';

const { compactActionSchemas } = await import('./actionSchemas.ts');
const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest');
const { renderBundledDeclarationAsset } = await import('../../../src/plugins/projection/registry/builtIn/declarationAssets.ts');
const { decodeBundledDeclarationManifest } = await import('../../../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
const { isPluginCollectionSchemaWideningV1, normalizePluginAccountCollectionContractV1, PluginAccountCollectionContributionV1Schema } = await import('@happier-dev/protocol/plugins/data/collectionsV1');

type PluginAccountCollectionContributionV1 = import('@happier-dev/protocol').PluginAccountCollectionContributionV1;
type AdmittedManifest = Extract<ReturnType<typeof ingestPluginManifestV2>, { ok: true }>['manifest'];

const CLI_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const WORKTREE_GIT_ENTRY = new URL('../../../../../.git', import.meta.url);

function readAssetAtRevision({ repositoryDir, revision }: PublishedManifestBaseline, path: string): Buffer | null {
  const options: ExecFileSyncOptionsWithBuffer = { cwd: repositoryDir, stdio: ['ignore', 'pipe', 'ignore'] };
  const listed = execFileSync('git', ['ls-tree', '-l', '-z', revision, '--', path], { ...options, encoding: 'utf8' });
  if (listed.length === 0) return null;
  const [, type, objectId, byteLengthText] = listed.slice(0, listed.indexOf('\t')).split(/\s+/u);
  const byteLength = Number(byteLengthText);
  if (type !== 'blob' || !objectId || !Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw new Error(`Invalid Git blob metadata for '${path}' at '${revision}'`);
  }
  // Git reports the immutable blob's byte length. Large manifests can exceed Node's default buffer.
  return execFileSync('git', ['cat-file', 'blob', objectId], { ...options, maxBuffer: byteLength });
}

/** A local author can compare the working copy with their committed projection. */
function readCommittedAsset(relativePath: string): Buffer | null {
  // Source archives have no local Git baseline. A selected approved baseline is independent of them.
  if (!existsSync(WORKTREE_GIT_ENTRY)) return null;
  try {
    return readAssetAtRevision({ repositoryDir: CLI_ROOT, revision: 'HEAD' }, relativePath);
  } catch (error) {
    // An unborn local checkout also has no committed declaration to compare.
    const head = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: CLI_ROOT, stdio: 'ignore' });
    if (head.status === 1) return null;
    throw error;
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
 * Readers admit writers by schema version and contract digest. At a published
 * version, allow the same widening the runtime can adopt without rewriting rows.
 */
function assertPublishedCollectionChangesCompatible(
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
      || previous.contractDigest === contract.contractDigest
      || isPluginCollectionSchemaWideningV1({ source: previous, target: contract })) continue;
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
    ? (relativePath: string) => readAssetAtRevision(publishedManifestBaseline, `apps/cli/${relativePath}`)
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
    assertPublishedCollectionChangesCompatible(admitted.manifest, relativePath, readPublishedAsset);
    const out = renderBundledDeclarationAsset(`${renderCompactJsonLiteral(admitted.manifest)}\n`);
    return { relativePath, out };
  });
}

/** Home needs only the declarations for saved lists, with no executable plugin imports. */
export function renderHomeBundledPluginCollectionDeclarations(
  manifests: readonly Pick<BundledPluginPackage['manifest'], 'id' | 'version' | 'contributes'>[],
): string {
  const declarations = [...manifests].sort((a, b) => a.id.localeCompare(b.id)).flatMap(manifest => {
    const collections = manifest.contributes.accountCollections;
    return collections.length === 0 ? [] : [
      `  [${JSON.stringify(manifest.id)}, { version: ${JSON.stringify(manifest.version)}, collections: [\n`
      + collections.map(collection => `    ${renderCompactJsonLiteral(collection)},\n`).join('')
      + '  ] }],',
    ];
  });
  return [
    '// Generated by apps/cli/scripts/build-owned/generateBundledPluginEntries.ts.',
    "import type { PluginAccountCollectionContributionV1 } from '@happier-dev/protocol';",
    '',
    'type Declaration = Readonly<{ version: string; collections: readonly PluginAccountCollectionContributionV1[] }>;',
    'export const homeBundledPluginCollectionDeclarations: ReadonlyMap<string, Declaration> = new Map<string, Declaration>([',
    ...declarations,
    ']);',
    '',
  ].join('\n');
}
