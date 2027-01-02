import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { resolvePluginStorePathLayout } from '../../../../../apps/cli/src/plugins/store/pathLayout';
import { readPreparedImmutablePluginGeneration } from '../../../../../apps/cli/src/plugins/store/registry/generationStore';
import { describe, expect, it } from 'vitest';

import {
    createLocalExtensionPackageManifest,
    writeLocalExtensionPackageFixture,
    writeRuntimeProjectionPluginFixture,
} from './localPackageFixture';

describe('localPackageFixture', () => {
    it('rejects retired and unknown contribution families instead of emitting invalid manifests', async () => {
        expect(() => createLocalExtensionPackageManifest({
            pluginId: 'acme.invalid-families',
            contributes: {
                agentSettings: [{ id: 'retired-agent-settings' }],
                lifecycleHandlers: [{ id: 'retired-lifecycle-handler' }],
                mysteryFamily: [{ id: 'unknown-family' }],
            },
        })).toThrow(
            'Unsupported plugin contribution families: agentSettings, lifecycleHandlers, mysteryFamily',
        );
    });

    it('rejects deferred public contribution families instead of treating a fixture as an authoring path', () => {
        expect(() => createLocalExtensionPackageManifest({
            pluginId: 'acme.deferred-public-families',
            contributes: {
                browserActions: [],
                browserTargets: [],
                requestInterceptors: [],
            },
        })).toThrow(
            'Unsupported plugin contribution families: browserActions, browserTargets, requestInterceptors',
        );
    });

    it('authors runtime projection fixtures with canonical typed settings and resources', async () => {
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-runtime-projection-fixture-'));

        try {
            await writeRuntimeProjectionPluginFixture({
                pluginRoot,
                pluginId: 'acme.runtime-projection',
                settingsId: 'preferences',
                resourceId: 'prompt',
            });

            const onDisk = PluginManifestV2Schema.parse(JSON.parse(
                await readFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), 'utf8'),
            ));
            expect(onDisk.contributes).toMatchObject({
                settings: [{
                    id: 'preferences',
                    target: { kind: 'plugin' },
                    scope: 'daemon',
                    fields: [{
                        id: 'enabled',
                        schema: { type: 'boolean' },
                    }],
                }],
                resources: [{
                    id: 'prompt',
                    kind: 'prompt',
                }],
            });
        } finally {
            await rm(pluginRoot, { recursive: true, force: true });
        }
    });

    it('seeds trusted local plugins through the current registry commit and immutable generation', async () => {
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-local-package-fixture-state-plugin-'));
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-local-package-fixture-state-home-'));
        const { writeEnabledLocalExtensionPackageState } = await import('./localPackageFixture');

        try {
            await writeLocalExtensionPackageFixture({
                pluginRoot,
                daemonModuleContents: 'export async function activate() {}\n',
                manifest: createLocalExtensionPackageManifest({
                    pluginId: 'acme.local.state',
                    version: '1.2.3',
                }),
            });
            await writeEnabledLocalExtensionPackageState({
                happyHomeDir,
                pluginRoot,
                pluginId: 'acme.local.state',
                manifestVersion: '1.2.3',
            });

            const paths = resolvePluginStorePathLayout(happyHomeDir);
            const generationRoot = paths.generationsDir;
            const registryCommit = JSON.parse(
                await readFile(paths.registryCurrentFilePath, 'utf8'),
            ) as {
                installationState?: { revisionId?: string };
                pluginOccurrenceIds?: Record<string, { immutableGenerationId?: string }>;
            };
            const generationId = registryCommit.pluginOccurrenceIds?.['acme.local.state']?.immutableGenerationId;
            if (typeof generationId !== 'string') throw new Error('Registry is missing the installed generation ID');
            const generation = await readPreparedImmutablePluginGeneration({ paths, immutableGenerationId: generationId });
            expect(registryCommit.installationState?.revisionId).toEqual(expect.any(String));

            const installationState = JSON.parse(
                await readFile(
                    join(
                        paths.stateRevisionsDir,
                        registryCommit.installationState!.revisionId!,
                        'plugin-installations.v1.json',
                    ),
                    'utf8',
                ),
            ) as {
                runtimeCatalog?: { plugins?: Record<string, unknown> };
            };
            expect(installationState.runtimeCatalog?.plugins?.['acme.local.state']).toEqual(
                expect.objectContaining({
                    source: expect.objectContaining({
                        locator: pluginRoot,
                        installPolicy: 'link',
                        resolvedPath: join(generationRoot, generationId),
                        manifestPath: join(generation.rootPath, '.happier-plugin', 'plugin.json'),
                        devWatch: true,
                    }),
                    install: expect.objectContaining({
                        mode: 'managed_install',
                        manifestVersion: '1.2.3',
                        trust: expect.objectContaining({
                            pluginId: 'acme.local.state',
                            state: 'trusted',
                        }),
                    }),
                    state: expect.objectContaining({
                        enabled: true,
                    }),
                }),
            );
            expect(generation.record).toMatchObject({
                pluginId: 'acme.local.state',
                immutableGenerationId: generationId,
            });
            await expect(readFile(join(paths.stateDir, 'plugin-state.v1.json'), 'utf8'))
                .rejects
                .toMatchObject({ code: 'ENOENT' });
            await expect(readFile(join(happyHomeDir, 'extensions', 'plugins', 'state', 'plugin-state.v1.json'), 'utf8'))
                .rejects
                .toMatchObject({ code: 'ENOENT' });
        } finally {
            await rm(pluginRoot, { recursive: true, force: true });
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

});
