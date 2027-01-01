import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol';
import {
    PLUGIN_UI_HOST_API_VERSION_V1,
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
    PluginUiArtifactIntegrityBindingV1Schema,
    PluginUiArtifactsManifestV2Schema,
    verifyPluginUiArtifactFileSetIntegrityV1,
} from '@happier-dev/protocol/plugins/ui';

import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createLocalPathPluginDistributionIdentity, createPluginTrustRecord } from '@/plugins/store/install/trustIdentity';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { prepareOwnedImmutablePluginGeneration } from '@/plugins/store/registry/generationStore';
import { PluginStateFileV1Schema } from '@/plugins/store/state';

import { createHostedWebStaticAssetLifecycle } from './lifecycle';
import { resolveHostedWebStaticAssetLifecycleSource } from './source';

const roots: string[] = [];
const pluginId = 'acme.generated-ui-runtime';
const artifactId = 'preview-web-artifact';
const rendererId = 'preview-web-renderer';
const entryPath = `hosted-web/${artifactId}/index.html`;
const assetPath = `hosted-web/${artifactId}/assets/progress%.svg`;
const sourcePath = `hosted-web/${artifactId}/assets/view.tsx`;
const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';

afterEach(async () => {
    await Promise.all(roots.splice(0).map(async (root) => await rm(root, { recursive: true, force: true })));
});

async function installGeneratedUiPlugin(input?: Readonly<{
    legacyPlatform?: 'android';
}>): Promise<Readonly<{
    happyHomeDir: string;
    installedRoot: string;
    html: string;
}>> {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-generated-ui-home-'));
    const sourceRoot = await mkdtemp(join(tmpdir(), 'happier-generated-ui-source-'));
    roots.push(happyHomeDir, sourceRoot);

    const html = '<!doctype html><html><body>Generated V2 preview</body></html>';
    const emitted = [
        { relativePath: entryPath, bytes: new TextEncoder().encode(html) },
        { relativePath: assetPath, bytes: new TextEncoder().encode(svg) },
        { relativePath: sourcePath, bytes: new TextEncoder().encode('export const view = <div />;') },
    ];
    const digest = computePluginUiArtifactFileSetSha256DigestV1(emitted);
    const manifestPath = join(sourceRoot, '.happier-plugin', 'plugin.json');
    const artifactsRoot = join(sourceRoot, 'dist', 'happier-plugin-ui');
    await mkdir(join(sourceRoot, '.happier-plugin'), { recursive: true });
    await mkdir(join(artifactsRoot, `hosted-web/${artifactId}/assets`), { recursive: true });
    const manifest = PluginManifestV2Schema.parse({
        schemaVersion: 2,
        id: pluginId,
        version: '1.0.0',
        displayName: 'Generated UI runtime fixture',
        engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
        hostAccess: { required: [], optional: [] },
        contributes: {
            ui: {
                views: [{
                    id: 'preview',
                    container: 'detailsTab',
                    target: { kind: 'session', sessionIdPath: '/session/id' },
                    renderer: rendererId,
                }],
                renderers: [{
                    id: rendererId,
                    kind: 'hostedWeb',
                    source: { kind: 'artifact', artifact: artifactId },
                }],
                translations: [],
            },
        },
    });
    await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
    const artifacts = PluginUiArtifactsManifestV2Schema.parse({
        version: 2,
        entries: [{
            artifactId,
            tier: 'hostedWeb',
            entry: entryPath,
            files: emitted.map((file) => ({
                relativePath: file.relativePath,
                digest: computePluginUiArtifactSha256DigestV1(file.bytes),
                byteSize: file.bytes.byteLength,
            })),
            digest,
            builtWith: { staging: 'staticDirectory' },
            hostUiApiRange: String(PLUGIN_UI_HOST_API_VERSION_V1),
        }],
    });
    // Filesystem fault: V2 is universal and rejects obsolete platform metadata.
    const published = input?.legacyPlatform ? { ...artifacts,
        entries: artifacts.entries.map(entry => ({ ...entry, platform: input.legacyPlatform })) } : artifacts;
    await writeFile(join(artifactsRoot, 'ui-artifacts.json'), JSON.stringify(published), 'utf8');
    for (const file of emitted) {
        await writeFile(join(artifactsRoot, file.relativePath), file.bytes);
    }

    const distribution = await createLocalPathPluginDistributionIdentity(sourceRoot);
    const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
    const catalogRecord = PluginStateFileV1Schema.parse({
        t: 'happier_plugin_state_v1',
        schemaVersion: 1,
        plugins: {
            [pluginId]: {
                source: {
                    kind: 'path',
                    locator: sourceRoot,
                    trustPolicy: 'local_trusted',
                    installPolicy: 'link',
                    resolvedPath: sourceRoot,
                    manifestPath,
                },
                compatibility: { status: 'compatible', diagnostics: [] },
                install: { mode: 'link', manifestVersion: '1.0.0', trust, updatePolicy: 'allowed' },
                state: { enabled: true },
            },
        },
    }).plugins[pluginId]!;
    const store = createPluginRegistryStateStore({
        happyHomeDir,
        runtimeLifecycle: {
            prepare: async () => ({
                abort: async () => undefined,
                adopt: async () => undefined,
            }),
        },
    });
    const preparedGeneration = await prepareOwnedImmutablePluginGeneration({
        paths: store.paths,
        pluginId,
        sourceRootPath: sourceRoot,
        manifestRelativePath: '.happier-plugin/plugin.json',
        distribution,
        updatePolicy: 'allowed',
        createdAtMs: Date.now(),
    });
    try {
        await store.install({
            pluginId,
            catalogRecord,
            trust,
            updatePolicy: 'allowed',
            optionalAccess: [],
            approvedAuthorityManifest: manifest,
            preparedGeneration,
        });
    } finally {
        await preparedGeneration.cleanup();
    }
    const installedRoot = (await store.read()).plugins[pluginId]?.install.installedPath;
    if (!installedRoot) throw new Error('Expected committed immutable plugin generation');

    return { happyHomeDir, installedRoot, html };
}

async function resolveGeneratedLifecycleSource(happyHomeDir: string) {
    const registry = await resolveMergedContributionRegistry({ happyHomeDir });
    expect(registry.pluginDiagnosticsByPluginId[pluginId]).toEqual([]);
    const uiRenderersV2 = registry.uiRenderersV2?.filter((renderer) => renderer.pluginId === pluginId);
    expect(uiRenderersV2).toEqual([
        expect.objectContaining({
            definition: expect.objectContaining({ id: rendererId, kind: 'hostedWeb' }),
        }),
    ]);
    expect(registry).not.toHaveProperty('uiArtifacts');
    expect(registry.introspectionContributions?.filter((contribution) => (
        contribution.pluginId === pluginId && contribution.family === 'hostedWeb'
    )) ?? []).toEqual([]);
    return await resolveHostedWebStaticAssetLifecycleSource({
        registry: {
            uiRenderersV2,
            uiViewsV2: registry.uiViewsV2?.filter((view) => view.pluginId === pluginId),
        },
        sessionId: 'session-generated-ui',
        machineId: 'machine-generated-ui',
    });
}

function createLifecycle() {
    return createHostedWebStaticAssetLifecycle({
        verifyArtifact: ({ files, digest }) => {
            const integrity = PluginUiArtifactIntegrityBindingV1Schema.safeParse({
                digest,
                pluginId,
                contributionId: artifactId,
                artifactKind: 'hostedWebAsset',
            });
            if (!integrity.success) {
                return { ok: false as const, reasonCode: 'unsupported_digest' };
            }
            const result = verifyPluginUiArtifactFileSetIntegrityV1({
                files,
                integrity: integrity.data,
            });
            return result.ok
                ? { ok: true as const }
                : { ok: false as const, reasonCode: result.reasonCode };
        },
        registerPreview: async (resource) => resource,
        unregisterPreview: async () => undefined,
    });
}

describe('generated V2 UI installed runtime', () => {
    it('serves a generated artifact from the committed generation and rejects stale bytes or legacy platform metadata', async () => {
        const installed = await installGeneratedUiPlugin();
        expect(installed.installedRoot).toContain('/generations/');
        const source = await resolveGeneratedLifecycleSource(installed.happyHomeDir);
        expect(source.diagnostics).toEqual([]);
        expect(source.contributions).toEqual([
            expect.objectContaining({
                pluginId,
                contributionId: rendererId,
                installedRoot: await realpath(join(installed.installedRoot, 'dist', 'happier-plugin-ui')),
                runtimeMode: {
                    kind: 'installedStaticAssets',
                    artifactId,
                    assetRootId: `hosted-web/${artifactId}`,
                },
            }),
        ]);

        const lifecycle = createLifecycle();
        const active = await lifecycle.sync(source.contributions);
        expect(active.diagnostics).toEqual([]);
        expect(active.active).toHaveLength(1);
        try {
            const { baseUrl } = active.active[0]!;
            const response = await fetch(`${baseUrl}/`);
            await expect(response.text()).resolves.toBe(installed.html);
            const image = await fetch(`${baseUrl}/assets/progress%25.svg`);
            expect(image.status).toBe(200);
            await expect(image.text()).resolves.toBe(svg);
            const source = await fetch(`${baseUrl}/assets/view.tsx`);
            expect(source.status).toBe(415);
            expect(source.headers.get('x-happier-static-asset-error')).toBe('mime_type_not_allowed');
        } finally {
            await lifecycle.stop();
        }

        await writeFile(
            join(installed.installedRoot, 'dist', 'happier-plugin-ui', sourcePath),
            'export const view = <pre />;',
            'utf8',
        );
        const staleLifecycle = createLifecycle();
        try {
            const stale = await staleLifecycle.sync(source.contributions);
            expect(stale.diagnostics).toEqual([]);
            expect(stale.active).toHaveLength(1);
            const { baseUrl } = stale.active[0]!;
            const response = await fetch(`${baseUrl}/`);
            expect(response.status).toBe(500);
            expect(response.headers.get('x-happier-static-asset-error')).toBe('static_asset_server_error');
            await expect(response.text()).resolves.toBe('');
        } finally {
            await staleLifecycle.stop();
        }

        const legacyPlatform = await installGeneratedUiPlugin({ legacyPlatform: 'android' });
        const rejected = await resolveGeneratedLifecycleSource(legacyPlatform.happyHomeDir);
        expect(rejected.contributions).toEqual([]);
        expect(rejected.diagnostics).toEqual([
            expect.objectContaining({
                pluginId,
                contributionId: rendererId,
                code: 'hosted_web_static_artifact_missing',
            }),
        ]);
    });
});
