import { onTestFinished, vi } from 'vitest';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { readWorkspacePackages, resolveWorkspaceSource } from '../../../../../../../packages/cli-common/sourceRuntimeEntries.mjs';

const packaged = vi.hoisted(() => ({
    bytes: new Map<number, Uint8Array>(),
    hostModules: new Set<string>(),
    machineRpc: vi.fn(),
    readTriageDeclarationBytes: vi.fn(async () => {}),
}));

// Substitute packaged asset I/O and compile the Action and its destination with the production compiler.
vi.mock('./generatedBundledPluginUiArtifacts', async () => {
    const { join } = await import('node:path');
    const { compileUniversalPluginUiCommonJs } = await import('../../../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler');
    const { packageNameOfSpecifier } = await import('../../../../../../../packages/cli-common/sourceRuntimeEntries.mjs');
    const { PLUGIN_MANIFEST } = await import('../../../../../../../packages/plugins/triage/src/manifest');
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1,
        PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
    const { normalizePluginAccountCollectionContractV1 } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
    const { projectBundledPluginUiFirstPaintDeclaration } = await import('../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const root = resolve(process.cwd(), '../..');
    const packages = await readWorkspacePackages(root);
    const projectRoot = join(root, 'packages/plugins/triage');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const collectionContracts = manifest.contributes.accountCollections.map(contribution => {
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution });
        return { pluginId: contract.pluginId, collectionId: contract.collectionId,
            schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
    });
    const moduleEntries = [
        { asset: 1, artifactId: 'triage-account-runtime', entryPath: 'src/accountRuntime.ts', exportName: 'activate' },
        { asset: 2, artifactId: 'triage-mounted-ui-action-native', entryPath: 'src/actions/mountedUi.ts', exportName: 'activate' },
        { asset: 3, artifactId: 'triage-list-page-native', entryPath: 'src/ui/surface.tsx', exportName: 'renderSurface' },
    ] as const;
    const artifacts = await Promise.all(moduleEntries.map(async ({ asset, artifactId, entryPath, exportName }) => {
        const { bytes, esbuildVersion, externalSpecifiers } = await compileUniversalPluginUiCommonJs({
            projectRoot, artifactId, entryPath: join(projectRoot, entryPath),
            requestedExports: [exportName], exportConditions: ['happier-source'],
            resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
                ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
        });
        packaged.bytes.set(asset, bytes);
        for (const specifier of externalSpecifiers) packaged.hostModules.add(specifier);
        const relativePath = `react-native/${artifactId}/entry.cjs.bundle`;
        const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes }]);
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative',
            entry: relativePath, digest, files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes),
                byteSize: bytes.byteLength }], builtWith: { bundler: 'esbuild', version: esbuildVersion },
            executable: { exports: [exportName] }, hostUiApiRange: '^1.0.0' });
        return { pluginId: manifest.id, releaseVersion: manifest.version, artifactId, tier: 'reactNative',
            digest, artifactGraph, files: [{ relativePath, asset }] };
    }));
    const artifactGraphs = artifacts.map(artifact => artifact.artifactGraph);
    const declaration = { pluginId: manifest.id, pluginVersion: manifest.version, displayName: manifest.displayName,
        packageName: '@happier-dev/plugins-triage', normalizedManifest: manifest, artifactGraphs, collectionContracts,
        entriesById: projectPluginPortableUiDeclarationsV1(manifest, artifactGraphs),
        declaredExecution: { daemonActions: true, contributionPoints: true } };
    const firstPaint = await projectBundledPluginUiFirstPaintDeclaration(declaration);
    return { BUNDLED_PLUGIN_UI_APP_ARTIFACTS: artifacts, BUNDLED_PLUGIN_BRAND_MARKS: [],
        BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [{ ...firstPaint, async loadDeclaration() {
            await packaged.readTriageDeclarationBytes();
            return declaration;
        } }],
    };
});
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({
    localUri: `file:///test-app/${asset}.bundle`, downloadAsync: async () => undefined,
}) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    bytes = async () => packaged.bytes.get(Number(this.uri.match(/(\d+)\.bundle$/u)?.[1]))!;
} }));

export async function bridgePackagedHostModules(specifiers: readonly string[]) {
    // Load the real Vitest namespaces for the artifact's call-time Node requires.
    const packages = await readWorkspacePackages(resolve(process.cwd(), '../..'));
    const require = createRequire(import.meta.url);
    await Promise.all(specifiers
        .filter(specifier => /^@happier-dev\/(?:plugin-sdk|plugin-ui|protocol)(?:\/|$)/u.test(specifier))
        .map(async specifier => {
            const bridge = await loadVitestModuleForNodeRequire(pathToFileURL(require.resolve(specifier)),
                () => import(pathToFileURL(resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] })).href));
            onTestFinished(bridge.dispose);
        }));
}

export { packaged };
