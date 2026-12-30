import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createDaemonPluginDevelopmentRootsOwner } from '@/plugins/daemon/developmentRoots';
import { readPluginManifest } from '@/plugins/manifest/read';
import { readInstalledPluginCatalogSnapshot } from '@/plugins/projection/catalog/installed';
import { buildPluginProjectionV2 } from '@/plugins/projection/registry/projection/v2';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { readCurrentCommittedPluginGenerations } from '@/plugins/store/registry/generationStore';
import { approveSourceInPlacePluginFixture, seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';

import { resolveExecutablePluginRuntimeRegistry, type ResolvedExecutablePluginRuntimeRegistry } from './resolveExecutablePluginRuntimeRegistry';

const PLUGIN_ID = 'acme.brand-runtime';

function digest(bytes: Uint8Array): `sha256:${string}` {
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

async function createPng(): Promise<Buffer> {
    const sharp = (await import('sharp')).default;
    return await sharp({
        create: {
            width: 64,
            height: 64,
            channels: 4,
            background: { r: 74, g: 49, b: 132, alpha: 1 },
        },
    }).png().toBuffer();
}

async function seedFixture(writeBrandFile: boolean): Promise<Readonly<{
    happyHomeDir: string;
    pluginRoot: string;
    brandBytes: Buffer;
}>> {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-brand-runtime-home-'));
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-brand-runtime-plugin-'));
    const brandBytes = await createPng();
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await mkdir(join(pluginRoot, 'assets'), { recursive: true });
    if (writeBrandFile) {
        await writeFile(join(pluginRoot, 'assets', 'brand.png'), brandBytes);
    }
    await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
        schemaVersion: 2,
        id: PLUGIN_ID,
        version: '1.0.0',
        displayName: 'Brand runtime fixture',
        engines: { happier: '^0.3.0' },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './daemon.mjs' },
        brand: { iconResourceId: 'brand-icon', monochrome: true },
        activation: { events: [{ kind: 'startup' }] },
        hostAccess: { required: [], optional: [] },
        contributes: {
            resources: [{
                id: 'brand-icon',
                kind: 'asset',
                path: 'assets/brand.png',
                contentType: 'image/png',
            }],
        },
    }), 'utf8');
    await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n', 'utf8');
    await seedCurrentLocalPathPluginFixture({
        happyHomeDir,
        pluginRoot,
        pluginId: PLUGIN_ID,
        manifestVersion: '1.0.0',
    });
    return Object.freeze({ happyHomeDir, pluginRoot, brandBytes });
}

async function resolveFixtureRuntimeInputs(fixture: Readonly<{
    happyHomeDir: string;
    pluginRoot: string;
}>) {
    const generationAuthority = await readCurrentCommittedPluginGenerations(
        resolvePluginStorePaths({ happyHomeDir: fixture.happyHomeDir }),
        { isolateInvalidInstalledGenerations: false },
    );
    const admitted = generationAuthority?.generations.get(PLUGIN_ID);
    if (!generationAuthority || !admitted) {
        throw new Error('Expected the admitted immutable brand fixture generation');
    }
    const manifestPath = join(
        admitted.rootPath,
        ...admitted.record.manifestRelativePath.split('/'),
    );
    const immutableManifest = await readPluginManifest({ sourceProvenance: 'registryCustodied',
        manifestPath,
        manifestAuthority: 'external',
        enforceEngineCompatibility: true,
    });
    if (!immutableManifest.ok) {
        throw new Error(immutableManifest.diagnostics.map((diagnostic) => diagnostic.message).join('\n'));
    }
    const resourceDefinition = immutableManifest.manifest.contributes.resources
        .find((resource) => resource.id === 'brand-icon');
    if (!resourceDefinition || resourceDefinition.source === 'dynamic') {
        throw new Error('Expected the admitted packaged brand Resource declaration');
    }
    const sourceSpec = {
        kind: 'path' as const,
        locator: fixture.pluginRoot,
        trustPolicy: 'local_trusted' as const,
        installPolicy: 'link' as const,
        resolvedVersion: '1.0.0',
    };
    return Object.freeze({
        admitted,
        generationAuthority,
        contributes: createResolvedContributionRegistry({
            resources: [{
                provenance: 'external',
                source: { kind: 'path' },
                pluginId: PLUGIN_ID,
                pluginRootPath: admitted.rootPath,
                manifestPath,
                daemonEntryPath: join(admitted.rootPath, 'daemon.mjs'),
                sourceSpec,
                definition: {
                    kindVersion: 1,
                    id: resourceDefinition.id,
                    type: resourceDefinition.kind,
                    source: 'packaged',
                    path: resourceDefinition.path,
                    contentType: resourceDefinition.contentType,
                },
            }],
            activationTargets: [{
                provenance: 'external',
                source: { kind: 'path' },
                pluginId: PLUGIN_ID,
                manifestPath,
                daemonEntryPath: join(admitted.rootPath, 'daemon.mjs'),
                sourceSpec,
                activationEvents: ['startup'],
                manifest: immutableManifest.manifest,
            }],
        }),
    });
}

describe('executable plugin portable brand Resource projection', () => {
    it('binds the manifest declaration to the exact admitted immutable Resource facts', async () => {
        const fixture = await seedFixture(true);
        const sharp = (await import('sharp')).default;
        const inspectPng = vi.spyOn(sharp.prototype, 'metadata');
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            const inputs = await resolveFixtureRuntimeInputs(fixture);
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir: fixture.happyHomeDir,
                contributes: inputs.contributes,
                generationAuthority: inputs.generationAuthority,
            });

            expect(runtime.durableRevision).toBe(
                inputs.generationAuthority.commit?.revision ?? -1,
            );
            expect(inspectPng).toHaveBeenCalledTimes(0);
            const [brand, repeated] = await Promise.all([
                runtime.getPluginBrandAsset?.(PLUGIN_ID),
                runtime.getPluginBrandAsset?.(PLUGIN_ID),
            ]);
            expect(brand).toEqual({
                state: 'available',
                monochrome: true,
                resource: { pluginId: PLUGIN_ID, localId: 'brand-icon' },
                width: 64,
                height: 64,
                digest: digest(fixture.brandBytes),
            });
            expect(repeated).toEqual(brand);
            expect(inspectPng).toHaveBeenCalledTimes(1);
            const occurrenceId = runtime.readPluginOccurrenceId?.(PLUGIN_ID);
            expect(occurrenceId).toBeTruthy();
            expect(runtime.readPluginSourceCustody?.(PLUGIN_ID)).toMatchObject({
                kind: 'managed',
                immutableGenerationId: inputs.admitted.record.immutableGenerationId,
            });
            const retirement = runtime.retirePluginConsumers?.([PLUGIN_ID]);
            expect(await runtime.getPluginBrandAsset?.(PLUGIN_ID)).toEqual({ state: 'retired' });
            expect(runtime.readPluginOccurrenceId?.(PLUGIN_ID)).toBeNull();
            expect(runtime.readPluginSourceCustody?.(PLUGIN_ID)).toBeNull();
            expect(runtime.isPluginOccurrenceCurrent?.(PLUGIN_ID, occurrenceId!)).toBe(false);
            await retirement;
        } finally {
            inspectPng.mockRestore();
            await runtime?.dispose();
            await rm(fixture.happyHomeDir, { recursive: true, force: true });
            await rm(fixture.pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('serves the declared mark from an approved source install without an immutable inventory', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-source-brand-home-'));
        const pluginRoot = await realpath(await mkdtemp(join(tmpdir(), 'happier-source-brand-plugin-')));
        const roots = createDaemonPluginDevelopmentRootsOwner({
            happyHomeDir,
            submitObservation: async () => ({ kind: 'committed', pluginId: PLUGIN_ID }),
            // The filesystem watcher is unnecessary for a single approved observation.
            startSourceObserver: async (sourceRootPath, observe) => {
                await observe({
                    ok: true,
                    sourceKind: 'packageRoot',
                    sourceRootPath,
                    observedRelativePaths: [],
                    declaredDependencies: {},
                    observedDirectoryPaths: [],
                    request: { kind: 'development', projectRoot: sourceRootPath },
                });
                return { stop() {}, failure: new Promise<Error>(() => {}) };
            },
        });
        let runtime: ResolvedExecutablePluginRuntimeRegistry | undefined;
        try {
            const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
            const brandBytes = await readFile(new URL('../../../../../packages/plugins/telemetry/src/brand.png', import.meta.url));
            const manifest = {
                schemaVersion: 2, id: PLUGIN_ID, version: '1.0.0', displayName: 'Source brand',
                engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
                entrypoints: { daemon: './daemon.mjs', development: './daemon.mjs' },
                activation: { events: [{ kind: 'startup' }] },
                hostAccess: { required: [], optional: [] },
                brand: { iconResourceId: 'brand-icon', monochrome: true },
                contributes: { resources: [{ id: 'brand-icon', kind: 'asset', path: 'src/brand.png', contentType: 'image/png' }] },
            };
            await mkdir(join(pluginRoot, '.happier-plugin'));
            await mkdir(join(pluginRoot, 'src'));
            await writeFile(manifestPath, JSON.stringify(manifest));
            await writeFile(join(pluginRoot, 'daemon.mjs'), 'export function activate() {}\n');
            await writeFile(join(pluginRoot, 'src', 'brand.png'), brandBytes);
            await approveSourceInPlacePluginFixture({ happyHomeDir, pluginRoot, manifestPath, manifest });
            await expect(roots.control({ kind: 'registerExplicit', rootPath: pluginRoot })).resolves.toMatchObject({ kind: 'status' });
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir, pluginIds: [PLUGIN_ID], resolveDevelopmentSourceAuthority: roots.resolveDevelopmentSourceAuthority,
            });
            expect(runtime.readPluginSourceCustody?.(PLUGIN_ID)).toMatchObject({ kind: 'development' });
            const brand = await runtime.getPluginBrandAsset?.(PLUGIN_ID);
            const catalog = await readInstalledPluginCatalogSnapshot({ happyHomeDir });
            const projection = buildPluginProjectionV2({
                registry: runtime.contributes,
                generation: 1,
                installedPackages: catalog.entries,
                brandAssetsByPluginId: brand ? { [PLUGIN_ID]: brand } : {},
            });
            const installed = projection.installedPackagesById[PLUGIN_ID];
            expect(installed).toMatchObject({
                source: { kind: 'path', locator: pluginRoot },
                occurrenceId: expect.any(String),
                brand: {
                    state: 'available', monochrome: true, resource: { pluginId: PLUGIN_ID, localId: 'brand-icon' },
                    width: 256, height: 256, digest: digest(brandBytes),
                },
            });
            if (installed?.brand?.state !== 'available' || !installed.occurrenceId) {
                throw new Error('Expected the projected brand and occurrence');
            }
            await expect(runtime.readUiResource?.({
                callerPluginId: installed.id,
                expectedCallerOccurrenceId: installed.occurrenceId,
                resourceId: installed.brand.resource.localId,
            })).resolves.toMatchObject({ digest: digest(brandBytes) });
        } finally {
            await runtime?.dispose();
            await roots.stop();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    });

    it('reports a neutral fallback without diagnostics when its declared brand file is unavailable', async () => {
        const fixture = await seedFixture(false);
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            const inputs = await resolveFixtureRuntimeInputs(fixture);
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir: fixture.happyHomeDir,
                contributes: inputs.contributes,
                generationAuthority: inputs.generationAuthority,
            });

            expect(runtime.pluginDiagnosticsByPluginId[PLUGIN_ID]).toEqual([]);
            expect(await runtime.getPluginBrandAsset?.(PLUGIN_ID)).toEqual({ state: 'missing' });
        } finally {
            await runtime?.dispose();
            await rm(fixture.happyHomeDir, { recursive: true, force: true });
            await rm(fixture.pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);

    it('serves an admitted external Resource across another plugin installation until its own occurrence retires', async () => {
        const fixture = await seedFixture(true);
        const peerRoot = await mkdtemp(join(tmpdir(), 'happier-brand-runtime-peer-'));
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            const inputs = await resolveFixtureRuntimeInputs(fixture);
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir: fixture.happyHomeDir,
                contributes: inputs.contributes,
                generationAuthority: inputs.generationAuthority,
            });
            const caller = {
                callerPluginId: PLUGIN_ID,
                expectedCallerOccurrenceId: runtime.readPluginOccurrenceId?.(PLUGIN_ID)!,
                resourceId: 'brand-icon',
            };
            await expect(runtime.readUiResource?.(caller)).resolves.toMatchObject({
                digest: digest(fixture.brandBytes),
            });

            await mkdir(join(peerRoot, '.happier-plugin'), { recursive: true });
            await writeFile(join(peerRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
                schemaVersion: 2, id: 'acme.brand-peer', version: '1.0.0',
                displayName: 'Peer fixture', engines: { happier: '^0.3.0' },
                runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
                hostAccess: { required: [], optional: [] }, contributes: {},
            }));
            await writeFile(join(peerRoot, 'daemon.mjs'), 'export function activate() {}\n');
            await seedCurrentLocalPathPluginFixture({
                happyHomeDir: fixture.happyHomeDir,
                pluginRoot: peerRoot, pluginId: 'acme.brand-peer', manifestVersion: '1.0.0',
            });
            await expect(runtime.readUiResource?.(caller)).resolves.toMatchObject({
                digest: digest(fixture.brandBytes),
            });

            runtime.fencePluginConsumers?.([PLUGIN_ID]);
            await expect(runtime.readUiResource?.(caller)).rejects.toMatchObject({
                code: 'plugin_generation_stale',
            });
        } finally {
            await runtime?.dispose();
            await rm(fixture.happyHomeDir, { recursive: true, force: true });
            await rm(fixture.pluginRoot, { recursive: true, force: true });
            await rm(peerRoot, { recursive: true, force: true });
        }
    }, 60_000);
});
