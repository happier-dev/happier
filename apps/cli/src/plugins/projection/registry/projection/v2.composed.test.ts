import { readIndexedBundledDeclarationManifest } from '../builtIn/declarationAssetFormat.mjs';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { RpcHandler } from '@/api/rpc/types';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    evaluatePluginActionPolicy,
    type PluginActionPresentUserGatePolicy,
} from '@happier-dev/protocol';

import { buildPluginProjectionV2, buildPluginSettingsProjectionV2 } from './v2';
import type {
    ResolvedActionContribution,
    ResolvedAgentContribution,
    ResolvedContributionRegistry,
    ResolvedTargetedPluginContributionDeclaration,
} from '../types';
import {
    PluginContributesV2Schema,
    PluginProjectionV2Schema,
    DaemonContributionRegistryProjectionDescribeResponseSchema,
    createPluginContributionIdentity,
} from '@happier-dev/protocol';
import type { PluginTargetedContributionV1 } from '@happier-dev/protocol';
import { adaptTargetActivationFacts } from '@/plugins/projection/introspection/targetActivationFacts';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { buildPluginProjectionFamiliesByIdV2 } from '@/plugins/projection/families';
import { resolveBuiltInContributions } from '../resolveBuiltInContributions';
import { createResolvedContributionRegistry } from '../createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '../fullProjection';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { projectManifestAgentContribution } from '../projectManifestAgentContribution';
import { projectPluginCatalogEntryIntrospection } from '@/plugins/projection/introspection/catalogEntry';
import type { PluginCatalogEntry } from '@/plugins/projection/catalog/installed';
import { parseDaemonContributionRegistryProjectionDescribeResponse } from '../../../../../../ui/sources/sync/api/daemon/daemonContributionRegistryProjectionProtocol';
import { PluginUiArtifactsManifestV2Schema } from '@happier-dev/protocol/plugins/ui';
import { resolveNotificationChannelSettingsContributions } from '@/plugins/settings/notificationChannelSettings';

function createEmptyResolvedContributionRegistry(): ResolvedContributionRegistry {
    return createResolvedContributionRegistry({});
}

function admitPluginRuntime(
    registry: ResolvedContributionRegistry,
    pluginId: string,
): ResolvedContributionRegistry {
    return {
        ...registry,
        occurrenceIdsByPluginId: {
            ...(registry.occurrenceIdsByPluginId ?? {}),
            [pluginId]: createPluginRuntimeOccurrenceId(pluginId),
        },
    };
}

describe('bundled first-party Settings projection', () => {
    const bundledRoot = new URL('../../../../../assets/bundled-plugin-manifests/', import.meta.url);
    const sourceRoot = new URL('../../../../../../../packages/plugins/', import.meta.url);
    const bundledManifestPaths = readdirSync(bundledRoot)
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map((name) => new URL(name, bundledRoot));
    const sourceManifestPaths = readdirSync(sourceRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => new URL(`${entry.name}/src/manifest.ts`, sourceRoot))
        .filter((path) => existsSync(path))
        .sort((left, right) => left.href.localeCompare(right.href));

    for (const [kind, paths] of [['bundled', bundledManifestPaths], ['source', sourceManifestPaths]] as const) {
        it(`admits every current ${kind} manifest Settings group through the daemon projection`, async () => {
            expect(paths.length).toBeGreaterThan(0);
            const loadedPlugins: LoadedPlugin[] = [];
            for (const manifestPath of paths) {
                const rawManifest: unknown = kind === 'bundled'
                    ? readIndexedBundledDeclarationManifest(manifestPath)
                    : await import(manifestPath.href).then(module => module.PLUGIN_MANIFEST ?? module.manifest);
                const manifest = normalizePluginManifestV2(rawManifest);
                loadedPlugins.push({
                    pluginId: manifest.id,
                    pluginRootPath: fileURLToPath(new URL('../', manifestPath)),
                    manifestPath: fileURLToPath(manifestPath),
                    daemonEntryPath: null,
                    devDaemonEntryPath: null,
                    sourceSpec: { kind: 'path', locator: fileURLToPath(manifestPath), trustPolicy: 'local_trusted', installPolicy: 'link' },
                    manifest,
                });
            }
            // Registry admission resolves cross-plugin references across the real bundled graph.
            const registry = createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: { loadedPlugins, diagnosticsByPluginId: {} },
                provenance: 'first_party',
            }));
            const settings = [
                ...(registry.settings ?? []),
                ...resolveNotificationChannelSettingsContributions(registry.notificationChannels ?? []),
            ];
            expect(settings.length).toBeGreaterThan(0);
            const projection = buildPluginSettingsProjectionV2({ registry, generation: 1 });
            expect(projection.diagnostics).toEqual([]);
            expect(Object.keys(projection.settingsById).sort()).toEqual(
                settings.map((group) => `${group.pluginId}/${group.definition.id}`).sort(),
            );
            expect(() => PluginProjectionV2Schema.parse(projection)).not.toThrow();
        });
    }

    it('names the plugin and invalid group while preserving a valid sibling group', () => {
        const pluginId = 'acme.settings-isolation';
        const loaded: LoadedPlugin = {
            pluginId,
            pluginRootPath: '/plugins/settings-isolation',
            manifestPath: '/plugins/settings-isolation/.happier-plugin/plugin.json',
            daemonEntryPath: null,
            devDaemonEntryPath: null,
            sourceSpec: { kind: 'path', locator: '/plugins/settings-isolation', trustPolicy: 'local_trusted', installPolicy: 'link' },
            manifest: normalizePluginManifestV2({
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Settings isolation', runtime: { apiVersion: 1 },
                contributes: { settings: [{
                    id: 'invalid-group', version: 1, title: 'Invalid group', target: { kind: 'plugin' }, scope: 'daemon',
                    fields: [{ id: 'ambiguous', title: 'Ambiguous', schema: { anyOf: [{ type: 'string' }, { type: 'number' }] } }],
                    presentation: { sections: [], subagentSections: [] },
                }, {
                    id: 'valid-group', version: 1, title: 'Valid group', target: { kind: 'plugin' }, scope: 'daemon',
                    fields: [{ id: 'enabled', title: 'Enabled', schema: { type: 'boolean' }, default: true }],
                    presentation: { sections: [], subagentSections: [] },
                }] },
            }),
        };
        const registry = createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} }, provenance: 'first_party',
        }));
        const projection = PluginProjectionV2Schema.parse(buildPluginSettingsProjectionV2({ registry, generation: 1 }));
        expect(Object.keys(projection.settingsById)).toEqual([`${pluginId}/valid-group`]);
        expect(projection.settingsById[`${pluginId}/valid-group`]?.fields[0]).toMatchObject({ id: 'enabled', defaultValue: true });
        expect(projection.diagnostics).toEqual([expect.objectContaining({
            contribution: { pluginId, localId: 'invalid-group' },
            data: expect.objectContaining({ code: 'PLUGIN_SETTINGS_PROJECTION_INVALID' }),
        })]);
    });
});

describe('buildPluginProjectionV2', () => {
    it('projects a Crew copy and Bot template through the same daemon catalog', () => {
        const pluginId = 'acme.starting-points';
        const copy = {
            v: 1,
            crew: {
                name: 'Release crew',
                lead: { rowId: 'row-1', label: 'Coordinator', as: 'session', job: 'Coordinate the release' },
                members: [{ rowId: 'row-2', label: 'Reviewer', as: 'subagent', job: 'Review the release' }],
            },
            roles: [],
            presets: [],
        };
        const botPath = 'bots/release.json';
        const loaded: LoadedPlugin = {
            pluginId,
            pluginRootPath: '/plugins/starting-points',
            manifestPath: '/plugins/starting-points/.happier-plugin/plugin.json',
            daemonEntryPath: null,
            devDaemonEntryPath: null,
            sourceSpec: { kind: 'path', locator: '/plugins/starting-points', trustPolicy: 'local_trusted', installPolicy: 'link' },
            manifest: normalizePluginManifestV2({
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Starting points', runtime: { apiVersion: 1 },
                contributes: {
                    crews: [{ id: 'release-crew', copy }],
                    botTemplates: [{ id: 'release-bot', path: botPath }],
                },
            }),
        };
        const registry = createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} }, provenance: 'external',
        }));
        const projection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry, generation: 1 }));

        expect(projection.diagnostics).toEqual([]);
        expect(projection.familiesById.crews?.entriesById).toEqual({
            [`${pluginId}/release-crew`]: {
                id: `${pluginId}/release-crew`, pluginId, pluginVersion: '1.0.0',
                definition: { id: 'release-crew', copy },
            },
        });
        expect(projection.familiesById.botTemplates?.entriesById).toEqual({
            [`${pluginId}/release-bot`]: {
                id: `${pluginId}/release-bot`, pluginId, pluginVersion: '1.0.0',
                definition: { id: 'release-bot', path: botPath },
            },
        });
    });

    it('carries the authored scoped confirmation default through normalization and the strict UI projection', async () => {
        const { createCollectionDetailPlugin } = await import('../../../../../../../packages/plugin-sdk/fixtures/qa-plugin-authoring/qa-collection-detail/index');
        const { manifest: original } = createCollectionDetailPlugin();
        const manifest = { ...original, contributes: { ...original.contributes,
            actions: (original.contributes.actions ?? []).map(action => action.id === 'clear'
                ? { ...action, confirmVerb: { key: 'actions.clear', fallback: 'Clear' }, irreversible: true as const,
                    personOnly: true as const,
                    toolExposure: { agent: 'direct' as const, mcp: 'discoverable_only' as const } } : action),
        } };
        const loaded: LoadedPlugin = {
            pluginId: manifest.id, pluginRootPath: '/plugins/reviews', manifestPath: '/plugins/reviews/.happier-plugin/plugin.json',
            daemonEntryPath: '/plugins/reviews/dist/index.js', devDaemonEntryPath: null,
            sourceSpec: { kind: 'path', locator: '/plugins/reviews', trustPolicy: 'local_trusted', installPolicy: 'link' },
            manifest: normalizePluginManifestV2(manifest),
        };
        const registry = admitPluginRuntime(createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} }, provenance: 'external',
        })), manifest.id);
        const projection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry, generation: 1 }));
        expect(projection.actionsById[`${manifest.id}/set-complete`]).toMatchObject({
            dangerLevel: 'writesLocal', confirmationWhen: { presentUserUi: false },
        });
        expect(projection.actionsById[`${manifest.id}/clear`]).not.toHaveProperty('confirmationWhen');
        expect(projection.actionsById[`${manifest.id}/clear`]).toMatchObject({
            confirmVerb: { key: 'actions.clear', fallback: 'Clear' }, irreversible: true,
            personOnly: true,
            toolExposure: { agent: 'direct', mcp: 'discoverable_only' },
        });
        expect(projection.actionsById[`${manifest.id}/restore`]).not.toHaveProperty('confirmationWhen');
        expect(projection.actionsById[`${manifest.id}/restore`]).not.toHaveProperty('toolExposure');
    });

    it('carries generated UI refusals through the real plugin details projection and clears them after repair', async () => {
        const pluginId = 'qa.collection-detail';
        const loaded: LoadedPlugin = {
            pluginId, pluginRootPath: '/plugins/reviews', manifestPath: '/plugins/reviews/.happier-plugin/plugin.json',
            daemonEntryPath: null, devDaemonEntryPath: null,
            sourceSpec: { kind: 'path', locator: '/plugins/reviews', trustPolicy: 'local_trusted', installPolicy: 'link' },
            manifest: normalizePluginManifestV2({
                schemaVersion: 2, id: pluginId, version: '0.1.0', displayName: 'Reviews', runtime: { apiVersion: 1 },
                contributes: { ui: {
                    renderers: [{ id: 'reviews', kind: 'reactNative', artifact: 'reviews-ui', requiredHostMethods: [] }],
                    views: [{ id: 'reviews', container: 'appPage', target: { kind: 'app' }, renderer: 'reviews', title: 'Reviews' }],
                } },
            }),
        };
        const registry = admitPluginRuntime(createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} }, provenance: 'external',
        })), pluginId);
        const installedPackages: readonly PluginCatalogEntry[] = [{
            pluginId, desiredGeneration: null, appliedGeneration: null, admittedIntegrity: null,
            title: 'Reviews', description: null, version: '0.1.0', enabled: true,
            source: { ...loaded.sourceSpec, resolvedPath: loaded.pluginRootPath, manifestPath: loaded.manifestPath },
            install: { mode: 'link', manifestVersion: '0.1.0' },
            compatibility: { status: 'compatible', diagnostics: [] },
            manifestPath: loaded.manifestPath, manifest: loaded.manifest, diagnostics: [],
            contributionIntrospection: projectPluginCatalogEntryIntrospection({
                pluginId, pluginVersion: '0.1.0', source: loaded.sourceSpec, manifest: loaded.manifest,
                generation: 1, host: 'daemon', platform: 'linux', occurredAtMs: 0, diagnostics: [],
            }),
        }];
        const hostRuntime = { reactNativeBundles: { hostRuntime: { hostUiApiVersion: '1.0.0' } } };
        const projection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry, generation: 1, installedPackages, pluginUiHostRuntime: hostRuntime }));
        const { adaptDaemonContributionRegistryProjectionToMergedProjectionInputs }: Readonly<{
            adaptDaemonContributionRegistryProjectionToMergedProjectionInputs(projection: ReturnType<typeof PluginProjectionV2Schema.parse>): Readonly<{
                pluginProjectionById: Readonly<Record<string, Readonly<{ diagnostics: readonly unknown[] }>>>;
            }>;
        }> = await import(
            new URL('../../../../../../ui/sources/agents/backendCatalog/daemonContributionRegistryProjectionAdapters.ts', import.meta.url).href
        );
        const detail = adaptDaemonContributionRegistryProjectionToMergedProjectionInputs(projection).pluginProjectionById[pluginId];
        expect(detail.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
            code: 'generated_react_native_artifact_missing', severity: 'error',
            contribution: { pluginId, localId: 'reviews' },
        })]));

        const digest = `sha256:${'a'.repeat(64)}`;
        const artifactEntry = 'react-native/reviews-ui/entry.cjs.bundle';
        const repairedArtifacts = PluginUiArtifactsManifestV2Schema.parse({ version: 2, entries: [{
            artifactId: 'reviews-ui', tier: 'reactNative',
            entry: artifactEntry, files: [{ relativePath: artifactEntry, digest, byteSize: 1 }], digest,
            builtWith: { bundler: 'esbuild', version: '0.25.0' },
            executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0',
        }] });
        const repaired = {
            ...registry,
            uiRenderersV2: registry.uiRenderersV2?.map((renderer) => ({ ...renderer,
                generatedUiArtifactsManifest: repairedArtifacts,
            })),
        };
        const repairedProjection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry: repaired, generation: 2, installedPackages, pluginUiHostRuntime: hostRuntime }));
        expect(adaptDaemonContributionRegistryProjectionToMergedProjectionInputs(repairedProjection).pluginProjectionById[pluginId].diagnostics).toEqual([]);
    });

    it('carries an admitted installation default hint into the supplying source package row', () => {
        const pluginId = 'acme.execution-default';
        const loaded: LoadedPlugin = {
            pluginId,
            pluginRootPath: `/plugins/${pluginId}`,
            manifestPath: `/plugins/${pluginId}/.happier-plugin/plugin.json`,
            daemonEntryPath: null,
            devDaemonEntryPath: null,
            sourceSpec: { kind: 'path', locator: `/plugins/${pluginId}`, trustPolicy: 'local_trusted', installPolicy: 'link' },
            manifest: normalizePluginManifestV2({
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Default target', runtime: { apiVersion: 1 },
                executionTarget: { default: 'installation', autoPick: false },
                contributes: { resources: [{ id: 'config', kind: 'config', path: 'config.json', contentType: 'application/json' }] },
            }),
        };
        const registry = createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} },
            provenance: 'external',
        }));
        const projection = buildPluginProjectionV2({ registry, generation: 1 });
        expect(projection.installedPackagesById[pluginId]?.executionTarget).toEqual({ default: 'installation', autoPick: false });
        const admitted = PluginProjectionV2Schema.parse(projection);
        expect(admitted.installedPackagesById[pluginId]?.executionTarget).toEqual({ default: 'installation', autoPick: false });
    });

    it.each([
        ['Plain Agent', 'Plain Agent'],
        [{ key: 'agent.title', fallback: '{provider} Agent', params: { provider: 'Review' } }, 'Review Agent'],
    ] as const)('projects the declared Agent title %j in Machine inventory', (title, expected) => {
        const contributes = PluginContributesV2Schema.parse({ agents: [{
            id: 'reviewer', title, runtime: { kind: 'custom' }, primary: 'sessions',
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        }] });
        const agent = projectManifestAgentContribution({
            definition: contributes.agents[0]!, pluginId: 'acme.review',
            provenance: 'external', source: { kind: 'path' },
        });
        const registry = { ...createEmptyResolvedContributionRegistry(), agents: [agent] };
        const projection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry, generation: 1 }));
        expect(projection.agentsById[agent.id]?.title).toBe(expected);
    });

    it('projects installed Agent output capabilities without inferring them for undeclared Agents', () => {
        const readProjectedAgent = (entry: ResolvedAgentContribution) => {
            const registry = { ...createEmptyResolvedContributionRegistry(), agents: [entry] };
            const projection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry, generation: 1 }));
            return projection.agentsById[entry.id]!;
        };
        const project = (usageReporting: true | undefined) => {
            const contributes = PluginContributesV2Schema.parse({ agents: [{
                id: 'reporter', title: 'Reporter', runtime: { kind: 'custom' }, primary: 'sessions',
                capabilities: {
                    surfaces: ['terminal'],
                    ...(usageReporting ? { structuredOutput: { formats: ['json'] } } : {}),
                    sessions: {
                        open: ['create'], delivery: ['newTurn'], cancel: true,
                        ...(usageReporting ? { usageReporting } : {}),
                    },
                },
            }] });
            const agent = projectManifestAgentContribution({
                definition: contributes.agents[0]!, pluginId: 'acme.reporting',
                provenance: 'external', source: { kind: 'path' },
            });
            const { richDefinition: _richDefinition, ...thinAgent } = agent;
            expect(readProjectedAgent(thinAgent)).not.toHaveProperty('capabilities');
            return readProjectedAgent(agent).capabilities;
        };
        expect(project(true)).toMatchObject({
            surfaces: ['terminal'],
            sessions: { usageReporting: true },
            structuredOutput: { formats: ['json'] },
        });
        const capabilitiesWithoutOutput = project(undefined);
        expect(capabilitiesWithoutOutput?.sessions).not.toHaveProperty('usageReporting');
        expect(capabilitiesWithoutOutput).not.toHaveProperty('structuredOutput');

        const contributes = PluginContributesV2Schema.parse({ agents: [{
            id: 'runner', title: 'Runner', runtime: { kind: 'custom' }, primary: 'executionRuns',
            capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } },
        }] });
        const runner = projectManifestAgentContribution({
            definition: contributes.agents[0]!, pluginId: 'acme.reporting',
            provenance: 'external', source: { kind: 'path' },
        });
        expect(readProjectedAgent(runner).capabilities?.executionRuns).toEqual({
            open: ['create'], checkpoint: false, stop: true,
        });
    });

    it('projects an attributed targeted-admission rejection through the canonical diagnostics record', () => {
        const contributorPluginId = 'examples.contributor';
        const targetPluginId = 'examples.absent-target';
        const declaration = {
            provenance: 'external',
            source: { kind: 'path' },
            pluginId: contributorPluginId,
            pluginVersion: '1.2.3',
            identity: createPluginContributionIdentity({
                pluginId: contributorPluginId,
                localId: 'provider-a',
            }),
            manifestPath: '/plugins/examples.contributor/.happier-plugin/plugin.json',
            definition: {
                id: 'provider-a',
                target: { pluginId: targetPluginId, pointId: 'providers' },
                protocol: { id: 'provider', version: 1 },
                operations: {},
            } satisfies PluginTargetedContributionV1,
        } satisfies ResolvedTargetedPluginContributionDeclaration;
        const contributorOccurrenceId = createPluginRuntimeOccurrenceId(contributorPluginId);
        const registry = createResolvedContributionRegistry({
            targetedPluginContributions: [declaration],
            occurrenceIdsByPluginId: { [contributorPluginId]: contributorOccurrenceId },
            immutableGenerationIdsByPluginId: {
                [contributorPluginId]: 'contributor-generation-a',
            },
        });

        const projection = buildPluginProjectionV2({ registry, generation: 7 });
        const diagnostic = projection.diagnostics.find((entry) => (
            entry.data.code === 'target_absent'
        ));

        expect(diagnostic).toMatchObject({
            data: {
                code: 'target_absent',
                message: 'Targeted contribution admission rejected (target_absent).',
                details: {
                    protocol: { id: 'provider', version: 1 },
                },
            },
            plugin: { id: contributorPluginId, version: '1.2.3', source: 'localPath' },
            contribution: { pluginId: contributorPluginId, localId: 'provider-a' },
            stage: 'normalization',
            occurrenceId: contributorOccurrenceId,
            host: 'daemon',
        });
        expect(PluginProjectionV2Schema.safeParse(projection).success).toBe(true);
    });

    it('projects an attributed cold target-semantic rejection from the canonical diagnostics map', () => {
        const contributorPluginId = 'examples.contributor';
        const targetPluginId = 'examples.target';
        const declaration = {
            provenance: 'external',
            source: { kind: 'path' },
            pluginId: contributorPluginId,
            pluginVersion: '1.2.3',
            identity: createPluginContributionIdentity({
                pluginId: contributorPluginId,
                localId: 'provider-a',
            }),
            manifestPath: '/plugins/examples.contributor/.happier-plugin/plugin.json',
            definition: {
                id: 'provider-a',
                target: { pluginId: targetPluginId, pointId: 'providers' },
                protocol: { id: 'provider', version: 1 },
                operations: {},
            } satisfies PluginTargetedContributionV1,
        } satisfies ResolvedTargetedPluginContributionDeclaration;
        const contributorOccurrenceId = createPluginRuntimeOccurrenceId(contributorPluginId);
        const registry = createResolvedContributionRegistry({
            targetedPluginContributions: [declaration],
            occurrenceIdsByPluginId: { [contributorPluginId]: contributorOccurrenceId },
            immutableGenerationIdsByPluginId: {
                [contributorPluginId]: 'contributor-generation-a',
            },
        });

        const projection = buildPluginProjectionV2({
            registry,
            generation: 7,
            pluginDiagnosticsByPluginId: {
                [contributorPluginId]: [{
                    code: 'descriptor_semantic_invalid',
                    message: 'Targeted contribution semantics rejected (descriptor_semantic_invalid).',
                    stage: 'normalization',
                    contribution: createPluginContributionIdentity({
                        pluginId: contributorPluginId,
                        localId: 'provider-a',
                    }),
                    details: {
                        targetPluginId,
                        pointId: 'providers',
                        protocol: { id: 'provider', version: 1 },
                    },
                }],
            },
        });

        expect(projection.diagnostics).toEqual(expect.arrayContaining([
            expect.objectContaining({
                data: expect.objectContaining({
                    code: 'descriptor_semantic_invalid',
                    message: 'Targeted contribution semantics rejected (descriptor_semantic_invalid).',
                    details: expect.objectContaining({
                        targetPluginId,
                        pointId: 'providers',
                        protocol: { id: 'provider', version: 1 },
                    }),
                }),
                plugin: { id: contributorPluginId, version: '1.2.3', source: 'localPath' },
                contribution: { pluginId: contributorPluginId, localId: 'provider-a' },
                stage: 'normalization',
                occurrenceId: contributorOccurrenceId,
                host: 'daemon',
            }),
        ]));
        expect(PluginProjectionV2Schema.safeParse(projection).success).toBe(true);
    });

    it('does not project a raw manifest digest as installed-package identity', () => {
        const projection = buildPluginProjectionV2({
            registry: {
                ...createEmptyResolvedContributionRegistry(),
                immutableGenerationIdsByPluginId: {
                    'com.acme.plugin': 'committed-generation-a',
                },
                agents: [{
                    id: 'acme-agent',
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'com.acme.plugin',
                    identity: createPluginContributionIdentity({
                        pluginId: 'com.acme.plugin',
                        localId: 'acme-agent',
                    }),
                    manifestPath: '/plugins/com.acme.plugin/.happier-plugin/plugin.json',
                    definition: {
                        kindVersion: 1,
                        id: 'acme-agent',
                        ownedBackendIds: [],
                    },
                }],
            },
            generation: 1,
        });

        expect(projection.installedPackagesById['com.acme.plugin']).toMatchObject({
            id: 'com.acme.plugin',
            immutableGenerationId: 'committed-generation-a',
            source: {
                kind: 'path',
                locator: '/plugins/com.acme.plugin/.happier-plugin/plugin.json',
            },
        });
        expect(projection.installedPackagesById['com.acme.plugin']).not.toHaveProperty('digest');
    });

    it('tells a mount whether its plugin declares contribution points, with the current custody', () => {
        const target = 'acme.target';
        const plain = 'acme.plain';
        const custody = { kind: 'development', registeredRootId: 'acme-root' } as const;
        const occurrenceIds: Readonly<Record<string, ReturnType<typeof createPluginRuntimeOccurrenceId>>> = {
            [target]: createPluginRuntimeOccurrenceId(target),
            [plain]: createPluginRuntimeOccurrenceId(plain),
        };
        const current = (pluginId: string) => ({
            occurrenceId: occurrenceIds[pluginId]!,
            sourceCustody: custody,
            desiredOccurrenceId: occurrenceIds[pluginId]!,
            appliedOccurrenceId: occurrenceIds[pluginId]!,
            applied: true,
            selectedAccess: [],
        });
        const registry: ResolvedContributionRegistry = {
            ...createEmptyResolvedContributionRegistry(),
            occurrenceIdsByPluginId: occurrenceIds,
            agents: [{
                    id: 'target-agent',
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.target',
                    identity: createPluginContributionIdentity({ pluginId: 'acme.target', localId: 'target-agent' }),
                    manifestPath: '/plugins/acme.target/.happier-plugin/plugin.json',
                    definition: { kindVersion: 1, id: 'target-agent', ownedBackendIds: [] },
                }, {
                    id: 'plain-agent',
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.plain',
                    identity: createPluginContributionIdentity({ pluginId: 'acme.plain', localId: 'plain-agent' }),
                    manifestPath: '/plugins/acme.plain/.happier-plugin/plugin.json',
                    definition: { kindVersion: 1, id: 'plain-agent', ownedBackendIds: [] },
                }],
            pluginContributionPoints: [{ pluginId: target }] as unknown as ResolvedContributionRegistry['pluginContributionPoints'],
        };

        const projection = buildPluginProjectionV2({
            registry,
            generation: 1,
            pluginFinalPolicyCurrentRuntimesById: new Map([[target, current(target)], [plain, current(plain)]]),
        });

        expect(projection.installedPackagesById[target]).toMatchObject({
            occurrenceId: occurrenceIds[target],
            sourceCustody: custody,
            declaresContributionPoints: true,
        });
        expect(projection.installedPackagesById[plain]).toMatchObject({
            sourceCustody: custody,
            declaresContributionPoints: false,
        });
        expect(PluginProjectionV2Schema.safeParse(projection).success).toBe(true);
        // Without a current occurrence fact the row makes no claim, and a
        // mount asks the daemon instead of assuming an empty snapshot.
        const metadataOnly = buildPluginProjectionV2({ registry, generation: 1 });
        expect(metadataOnly.installedPackagesById[plain]).not.toHaveProperty('declaresContributionPoints');
        expect(metadataOnly.installedPackagesById[plain]).not.toHaveProperty('declaresDaemonActions');
    });

    it('projects declaresDaemonActions for current occurrences independently of client-only actions and actionsById hydration', () => {
        const daemonPlugin = 'acme.daemon-tickets';
        const clientOnlyPlugin = 'acme.client-only';
        const occurrenceIds = { [daemonPlugin]: 'occ-daemon', [clientOnlyPlugin]: 'occ-client' };
        const custody = { kind: 'development', registeredRootId: 'root-actions' } as const;
        const current = (pluginId: string): PluginFinalPolicyCurrentRuntime => ({
            pluginId,
            occurrenceId: occurrenceIds[pluginId as keyof typeof occurrenceIds]!,
            applied: true,
            sourceCustody: custody,
        });
        const registry: ResolvedContributionRegistry = {
            ...createEmptyResolvedContributionRegistry(),
            occurrenceIdsByPluginId: occurrenceIds,
            actions: [{
                provenance: 'external',
                source: { kind: 'path' },
                pluginId: daemonPlugin,
                definition: {
                    kindVersion: 1,
                    id: 'list-tickets',
                    title: 'List tickets',
                    description: null,
                    safety: 'safe',
                    placements: [],
                    slash: null,
                    bindings: null,
                    examples: null,
                    surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: false },
                    inputHints: null,
                    inputSchema: {},
                    execution: { target: 'daemon' },
                    scopes: ['global'],
                    contributionSurfaces: ['ui'],
                    placementBindings: [],
                    dangerLevel: 'safe',
                },
            }, {
                provenance: 'external',
                source: { kind: 'path' },
                pluginId: clientOnlyPlugin,
                definition: {
                    kindVersion: 1,
                    id: 'open-client-panel',
                    title: 'Open client panel',
                    description: null,
                    safety: 'safe',
                    placements: [],
                    slash: null,
                    bindings: null,
                    examples: null,
                    surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: false },
                    inputHints: null,
                    inputSchema: {},
                    execution: { target: 'client', client: { artifactId: 'client-ui', exportName: 'activate' }, platforms: ['web'] },
                    scopes: ['global'],
                    contributionSurfaces: ['ui'],
                    placementBindings: [],
                    dangerLevel: 'safe',
                },
            }],
        };

        const projection = buildPluginProjectionV2({
            registry,
            generation: 2,
            pluginFinalPolicyCurrentRuntimesById: new Map([
                [daemonPlugin, current(daemonPlugin)],
                [clientOnlyPlugin, current(clientOnlyPlugin)],
            ]),
        });

        expect(projection.installedPackagesById[daemonPlugin]).toMatchObject({
            occurrenceId: occurrenceIds[daemonPlugin],
            sourceCustody: custody,
            declaresDaemonActions: true,
        });
        expect(projection.installedPackagesById[clientOnlyPlugin]).toMatchObject({
            occurrenceId: occurrenceIds[clientOnlyPlugin],
            sourceCustody: custody,
            declaresDaemonActions: false,
        });
        expect(PluginProjectionV2Schema.safeParse(projection).success).toBe(true);

        const metadataOnly = buildPluginProjectionV2({ registry, generation: 2 });
        expect(metadataOnly.installedPackagesById[daemonPlugin]).not.toHaveProperty('declaresDaemonActions');
        expect(metadataOnly.installedPackagesById[clientOnlyPlugin]).not.toHaveProperty('declaresDaemonActions');
    });

    it('projects canonical exact action danger and localized confirmation metadata', () => {
        const confirmation = {
            title: { key: 'actions.publish.title', fallback: 'Publish changes?' },
            body: { key: 'actions.publish.body', fallback: 'This updates the remote workspace.' },
            confirmLabel: { key: 'actions.publish.confirm', fallback: 'Publish' },
        } as const;
        const action: ResolvedActionContribution = {
            provenance: 'external',
            source: { kind: 'path' },
            pluginId: 'acme.publish',
            definition: {
                kindVersion: 1,
                id: 'publish',
                title: 'Publish',
                description: null,
                safety: 'danger',
                placements: [],
                slash: null,
                bindings: null,
                examples: null,
                surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: false },
                inputHints: null,
                inputSchema: {},
                execution: { target: 'daemon' },
                scopes: ['workspace'],
                contributionSurfaces: ['ui'],
                placementBindings: ['detailsPanel'],
                dangerLevel: 'writesRemote',
                confirmation,
            },
        };
        const projection = buildPluginProjectionV2({
            registry: admitPluginRuntime({ ...createEmptyResolvedContributionRegistry(), actions: [action] }, 'acme.publish'),
            generation: 1,
        });

        expect(projection.actionsById['acme.publish/publish']).toMatchObject({
            // The projected UI form must retain the declaration's semantic
            // scope. Deriving this from `surfaces.ui` would falsely turn a
            // workspace Action into a settings Action and strand the real
            // current qualified Action from its intended host surface.
            scopes: ['workspace'],
            dangerLevel: 'writesRemote',
            confirmation,
        });
        for (const dangerLevel of [
            'writesLocal',
            'writesRemote',
            'externalSideEffect',
            'destructive',
        ] as const) {
            const exact = buildPluginProjectionV2({
                registry: admitPluginRuntime({
                    ...createEmptyResolvedContributionRegistry(),
                    actions: [{
                        ...action,
                        definition: { ...action.definition, dangerLevel, confirmation },
                    }],
                }, 'acme.publish'),
                generation: 1,
            });
            expect(exact.actionsById['acme.publish/publish']?.dangerLevel).toBe(dangerLevel);
        }
    });

    it('carries a manifest-declared Voice Action through the resolved registry to the final actions projection', () => {
        const pluginId = 'acme.voice-action';
        const plugin = {
            pluginId,
            pluginRootPath: `/plugins/${pluginId}`,
            manifestPath: `/plugins/${pluginId}/.happier-plugin/plugin.json`,
            daemonEntryPath: `/plugins/${pluginId}/dist/plugin.js`,
            devDaemonEntryPath: null,
            sourceSpec: {
                kind: 'path',
                locator: `/plugins/${pluginId}`,
                trustPolicy: 'local_trusted',
                installPolicy: 'link',
            },
            manifest: normalizePluginManifestV2({
                schemaVersion: 2,
                id: pluginId,
                version: '1.0.0',
                displayName: 'Voice Action',
                engines: { happier: '^1.0.0' },
                runtime: { apiVersion: 1 },
                entrypoints: { daemon: './dist/plugin.js' },
                contributes: {
                    actions: [{
                        id: 'open-context',
                        title: 'Open context',
                        scopes: ['session'],
                        surfaces: ['voice'],
                        execution: { target: 'daemon' },
                        dangerLevel: 'safe',
                    }],
                },
            }),
        } satisfies LoadedPlugin;
        const registry = admitPluginRuntime(createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: { loadedPlugins: [plugin], diagnosticsByPluginId: {} },
            provenance: 'external',
        })), pluginId);

        const projection = buildPluginProjectionV2({ registry, generation: 1 });

        expect(projection.actionsById[`${pluginId}/open-context`]).toMatchObject({
            pluginId,
            id: 'open-context',
            surfaces: ['voice'],
        });
        expect(PluginProjectionV2Schema.safeParse(projection).success).toBe(true);
    });

    it('sends an Action\'s listed secret paths only to a reader that asks for them', async () => {
        const pluginId = 'acme.connections';
        const plugin = {
            pluginId,
            pluginRootPath: `/plugins/${pluginId}`,
            manifestPath: `/plugins/${pluginId}/.happier-plugin/plugin.json`,
            daemonEntryPath: `/plugins/${pluginId}/dist/plugin.js`,
            devDaemonEntryPath: null,
            sourceSpec: { kind: 'path', locator: `/plugins/${pluginId}`, trustPolicy: 'local_trusted', installPolicy: 'link' },
            manifest: normalizePluginManifestV2({
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Connections', engines: { happier: '^1.0.0' },
                runtime: { apiVersion: 1 }, entrypoints: { daemon: './dist/plugin.js' },
                contributes: { actions: [{ id: 'save', title: 'Save connection', scopes: ['session'], surfaces: ['voice'],
                    execution: { target: 'daemon' }, dangerLevel: 'safe', secretInputPaths: ['token'] }] },
            }),
        } satisfies LoadedPlugin;
        const registry = admitPluginRuntime(createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: { loadedPlugins: [plugin], diagnosticsByPluginId: {} }, provenance: 'external',
        })), pluginId);
        const handlers = new Map<string, RpcHandler>();
        registerDaemonContributionRegistryProjectionHandler({
            registerHandler(method, handler) { handlers.set(method, handler); },
        }, { resolveRegistry: async () => registry, resolveGeneration: async () => 17 });
        const read = async (request: object) => DaemonContributionRegistryProjectionDescribeResponseSchema.parse(
            await handlers.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)!({ machineId: 'fixture-machine', ...request }),
        ).projection.actionsById[`${pluginId}/save`];

        // An App from before the field refuses a whole reply that carries it, so the plain read never does.
        expect(await read({})).not.toHaveProperty('secretInputPaths');
        expect((await read({ actionSecretInputPaths: true }))?.secretInputPaths).toEqual(['token']);
        expect(await read({})).not.toHaveProperty('secretInputPaths');
    });

    it('retains localized Action presentation through the canonical author-to-projection path', () => {
        const pluginId = 'acme.localized-action';
        const plugin = {
            pluginId,
            pluginRootPath: `/plugins/${pluginId}`,
            manifestPath: `/plugins/${pluginId}/.happier-plugin/plugin.json`,
            daemonEntryPath: `/plugins/${pluginId}/dist/plugin.js`,
            devDaemonEntryPath: null,
            sourceSpec: {
                kind: 'path',
                locator: `/plugins/${pluginId}`,
                trustPolicy: 'local_trusted',
                installPolicy: 'link',
            },
            manifest: normalizePluginManifestV2({
                schemaVersion: 2,
                id: pluginId,
                version: '1.0.0',
                displayName: 'Localized Action',
                engines: { happier: '^1.0.0' },
                runtime: { apiVersion: 1 },
                entrypoints: { daemon: './dist/plugin.js' },
                contributes: {
                    actions: [{
                        id: 'refresh',
                        title: { key: 'actions.refresh.title', fallback: 'Refresh preview' },
                        description: { key: 'actions.refresh.description', fallback: 'Refresh the active preview.' },
                        scopes: ['session'],
                        surfaces: ['ui', 'voice'],
                        execution: { target: 'daemon' },
                        placementBindings: ['commandPalette'],
                        dangerLevel: 'safe',
                        inputSchema: {
                            type: 'object',
                            properties: { note: { type: 'string' } },
                            additionalProperties: false,
                        },
                        inputHints: {
                            title: { key: 'actions.refresh.form.title', fallback: 'Refresh options' },
                            description: { key: 'actions.refresh.form.description', fallback: 'Choose refresh options.' },
                            submitLabel: { key: 'actions.refresh.form.submit', fallback: 'Refresh' },
                            fields: [{
                                path: 'note',
                                widget: 'textarea',
                                defaultValue: 'Keep the supplied note',
                                title: { key: 'actions.refresh.note.title', fallback: 'Note' },
                                placeholder: { key: 'actions.refresh.note.placeholder', fallback: 'Optional note' },
                            }],
                        },
                    }],
                },
            }),
        } satisfies LoadedPlugin;
        const registry = admitPluginRuntime(createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: { loadedPlugins: [plugin], diagnosticsByPluginId: {} },
            provenance: 'external',
        })), pluginId);

        const projection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry, generation: 1 }));
        const projected = projection.actionsById[`${pluginId}/refresh`];

        expect(projected).toMatchObject({
            title: { key: 'actions.refresh.title', fallback: 'Refresh preview' },
            description: { key: 'actions.refresh.description', fallback: 'Refresh the active preview.' },
            inputHints: {
                title: { key: 'actions.refresh.form.title', fallback: 'Refresh options' },
                description: { key: 'actions.refresh.form.description', fallback: 'Choose refresh options.' },
                submitLabel: { key: 'actions.refresh.form.submit', fallback: 'Refresh' },
                fields: [{
                    path: 'note',
                    defaultValue: 'Keep the supplied note',
                    title: { key: 'actions.refresh.note.title', fallback: 'Note' },
                    placeholder: { key: 'actions.refresh.note.placeholder', fallback: 'Optional note' },
                }],
            },
        });
    });

    it('preserves the canonical client Action execution target and stamps its exact producer origin', () => {
        const pluginId = 'acme.client-actions';
        const outputSchema = {
            type: 'object',
            properties: {
                summary: { type: 'string' },
            },
            required: ['summary'],
            additionalProperties: false,
        } as const;
        const execution: ResolvedActionContribution['definition']['execution'] = {
            target: 'client',
            client: {
                artifactId: 'client-actions',
                exportName: 'activate',
            },
            platforms: ['web', 'ios'],
        };
        const origin = {
            serverIdentityId: 'srv_action_projection_fixture',
            materializationRef: {
                machineId: 'machine_action_projection_fixture',
                materializationId: 'materialization-action-a',
                pluginId,
            },
        } as const;
        const action: ResolvedActionContribution = {
            provenance: 'external',
            source: { kind: 'path' },
            pluginId,
            definition: {
                kindVersion: 1,
                id: 'open-client-preview',
                title: 'Open client preview',
                description: null,
                safety: 'safe',
                placements: [],
                slash: null,
                bindings: null,
                examples: null,
                surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: false },
                inputHints: null,
                inputSchema: {},
                outputSchema,
                execution,
                scopes: ['session'],
                contributionSurfaces: ['ui'],
                placementBindings: ['detailsPanel'],
                dangerLevel: 'safe',
            },
        };
        const introspectionContribution = {
            pluginId,
            pluginVersion: '1.0.0',
            source: 'development' as const,
            family: 'actions',
            identity: { kind: 'localId' as const, localId: 'open-client-preview' },
            registration: 'required' as const,
            consumer: 'action-dispatch',
            platforms: ['cli' as const],
        };

        const projected = buildPluginProjectionV2({
            registry: admitPluginRuntime({
                ...createEmptyResolvedContributionRegistry(),
                actions: [action],
                introspectionContributions: [introspectionContribution],
            }, pluginId),
            generation: 1,
            pluginExecutionOriginsByPluginId: { [pluginId]: origin },
        }).actionsById[`${pluginId}/open-client-preview`];

        expect(projected).toMatchObject({
            execution,
            dangerLevel: 'safe',
            available: true,
            executionOrigin: origin,
        });
        expect(projected?.execution).toEqual(execution);
        // Action schemas are read per Action on demand, never in the bulk projection.
        expect(projected).not.toHaveProperty('inputSchema');
        expect(projected).not.toHaveProperty('outputSchema');

        const unavailableProjection = buildPluginProjectionV2({
            registry: admitPluginRuntime({
                ...createEmptyResolvedContributionRegistry(),
                actions: [action],
                introspectionContributions: [introspectionContribution],
            }, pluginId),
            generation: 2,
            introspectionRuntimeSnapshot: adaptTargetActivationFacts({
                generation: 2,
                candidates: [introspectionContribution],
                plugins: [{ pluginId, pluginVersion: '1.0.0', source: 'development' }],
                targetActivationFacts: [{
                    pluginId,
                    pluginVersion: '1.0.0',
                    source: 'development',
                    occurrenceId: 'activation-2',
                    host: 'daemon',
                    platform: 'darwin',
                    occurredAtMs: 10,
                    status: 'unavailable',
                    required: [{ family: 'actions', localId: 'open-client-preview' }],
                    bound: [],
                    diagnostics: [{
                        code: 'plugin_activation_failed',
                        message: 'Activation failed',
                    }],
                }],
                runtimeState: 'current',
            }),
        }).actionsById[`${pluginId}/open-client-preview`];
        expect(unavailableProjection?.available).toBe(false);

        // Absence of an activation fact is the ordinary lazy-demand state,
        // already proven by the positive projection above.
    });

    it('projects only exact target-Action currentness facts when the runtime owner can resolve them', () => {
        const pluginId = 'acme.client-actions';
        const authorization = {
            generation: {
                targetGeneration: 'generation-7',
                desiredGeneration: 'generation-7',
                appliedGeneration: null,
                targetGenerationMode: 'current' as const,
            },
            resourceSelections: [],
            scopedGrants: [],
            serviceAvailability: [],
            operatingSystemAuthorization: [],
        } satisfies PluginActionPresentUserGatePolicy['authorization'];
        const action: ResolvedActionContribution = {
            provenance: 'external',
            source: { kind: 'path' },
            pluginId,
            definition: {
                kindVersion: 1,
                id: 'open-client-preview',
                title: 'Open client preview',
                description: null,
                safety: 'safe',
                placements: [],
                slash: null,
                bindings: null,
                examples: null,
                surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: false },
                inputHints: null,
                inputSchema: {},
                execution: { target: 'client', client: { artifactId: 'client-actions', exportName: 'activate' }, platforms: ['web'] },
                scopes: ['session'],
                contributionSurfaces: ['ui'],
                placementBindings: ['detailsPanel'],
                dangerLevel: 'safe',
            },
        };
        const resolveActionPresentUserGatePolicy = (candidatePluginId: string, localId: string) => {
            if (candidatePluginId !== pluginId || localId !== action.definition.id) return null;
            return {
                qualifiedId: `${candidatePluginId}/actions/${localId}`,
                occurrenceId: 'generation-7',
                dangerLevel: 'safe',
                scopes: ['session'],
                surfaces: ['ui'],
                authorization,
            } satisfies PluginActionPresentUserGatePolicy;
        };

        const projection = buildPluginProjectionV2({
            registry: admitPluginRuntime({ ...createEmptyResolvedContributionRegistry(), actions: [action] }, pluginId),
            generation: 1,
            resolveActionPresentUserGatePolicy,
            pluginFinalPolicyCurrentRuntimesById: new Map([[pluginId, {
                occurrenceId: createPluginRuntimeOccurrenceId(pluginId),
                sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-7', installSource: 'localPath' },
                desiredOccurrenceId: createPluginRuntimeOccurrenceId(pluginId),
                appliedOccurrenceId: null,
                applied: false,
                selectedAccess: [],
            }]]),
        });
        const projected = projection.actionsById[`${pluginId}/open-client-preview`];

        expect(projected?.authorization).toEqual(authorization);
        expect(evaluatePluginActionPolicy({
            ...authorization,
            confirmation: 'notRequired',
        })).toEqual({
            outcome: 'unavailable',
            code: 'plugin_action_generation_not_applied',
            requiresCurrentIntent: false,
        });
        expect(buildPluginProjectionV2({
            registry: admitPluginRuntime({ ...createEmptyResolvedContributionRegistry(), actions: [action] }, pluginId),
            generation: 1,
            resolveActionPresentUserGatePolicy,
        }).actionsById[`${pluginId}/open-client-preview`]).not.toHaveProperty('authorization');
    });

    it('leaves an Action producer origin absent when the projection lease has none', () => {
        const pluginId = 'acme.daemon-actions';
        const execution = { target: 'daemon' } as const;
        const action: ResolvedActionContribution = {
            provenance: 'external',
            source: { kind: 'path' },
            pluginId,
            definition: {
                kindVersion: 1,
                id: 'refresh',
                title: 'Refresh',
                description: null,
                safety: 'safe',
                placements: [],
                slash: null,
                bindings: null,
                examples: null,
                surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: false },
                inputHints: null,
                inputSchema: {},
                execution,
                scopes: ['session'],
                contributionSurfaces: ['ui'],
                placementBindings: ['detailsPanel'],
                dangerLevel: 'safe',
            },
        };

        const projected = buildPluginProjectionV2({
            registry: admitPluginRuntime({ ...createEmptyResolvedContributionRegistry(), actions: [action] }, pluginId),
            generation: 1,
        }).actionsById[`${pluginId}/refresh`];

        expect(projected).toMatchObject({ execution });
        expect(projected).not.toHaveProperty('executionOrigin');
    });

    it('does not stamp an Action with an origin whose materialization belongs to another plugin', () => {
        const pluginId = 'acme.current-actions';
        const execution = { target: 'daemon' } as const;
        const action: ResolvedActionContribution = {
            provenance: 'external',
            source: { kind: 'path' },
            pluginId,
            definition: {
                kindVersion: 1,
                id: 'refresh',
                title: 'Refresh',
                description: null,
                safety: 'safe',
                placements: [],
                slash: null,
                bindings: null,
                examples: null,
                surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: false },
                inputHints: null,
                inputSchema: {},
                execution,
                scopes: ['session'],
                contributionSurfaces: ['ui'],
                placementBindings: ['detailsPanel'],
                dangerLevel: 'safe',
            },
        };

        const projected = buildPluginProjectionV2({
            registry: admitPluginRuntime({ ...createEmptyResolvedContributionRegistry(), actions: [action] }, pluginId),
            generation: 1,
            pluginExecutionOriginsByPluginId: {
                [pluginId]: {
                    serverIdentityId: 'srv_action_projection_fixture',
                    materializationRef: {
                        machineId: 'machine_action_projection_fixture',
                        materializationId: 'materialization-action-b',
                        pluginId: 'acme.other-actions',
                    },
                },
            },
        }).actionsById[`${pluginId}/refresh`];

        expect(projected).toMatchObject({ execution });
        expect(projected).not.toHaveProperty('executionOrigin');
    });

    it('projects Action icon, priority, and every declared placement binding', () => {
        const action = {
            provenance: 'external',
            source: { kind: 'path' },
            pluginId: 'acme.preview',
            definition: {
                kindVersion: 1,
                id: 'refresh-preview',
                title: 'Refresh preview',
                description: null,
                icon: 'magic-wand',
                safety: 'safe',
                placements: [],
                slash: null,
                bindings: null,
                examples: null,
                surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: false },
                inputHints: null,
                inputSchema: {},
                execution: { target: 'daemon' },
                scopes: ['session'],
                contributionSurfaces: ['ui'],
                placementBindings: ['primary', 'secondary'] as const,
                priority: -10,
                dangerLevel: 'safe' as const,
            },
        } satisfies ResolvedActionContribution & Readonly<{
            definition: Readonly<{ placementBindings: readonly ['primary', 'secondary'] }>;
        }>;

        const projection = buildPluginProjectionV2({
            registry: admitPluginRuntime({ ...createEmptyResolvedContributionRegistry(), actions: [action] }, 'acme.preview'),
            generation: 1,
        });

        expect(projection.actionsById['acme.preview/refresh-preview']).toMatchObject({
          icon: 'magic-wand',
          priority: -10,
          placementBindings: ['primary', 'secondary'],
        });
    });

    it('projects plugin-only Actions without a CLI fallback or manufactured presentation', () => {
        const action: ResolvedActionContribution = {
            provenance: 'external',
            source: { kind: 'path' },
            pluginId: 'acme.provider',
            definition: {
                kindVersion: 1,
                id: 'refresh-provider-state',
                title: 'Refresh provider state',
                description: null,
                safety: 'danger',
                placements: [],
                slash: null,
                bindings: null,
                examples: null,
                surfaces: { ui: false, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false, plugin: true },
                inputHints: null,
                inputSchema: {},
                execution: { target: 'daemon' },
                operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'detail' } },
                scopes: ['session'],
                contributionSurfaces: ['plugin'],
                dangerLevel: 'writesRemote',
            },
        };

        const projection = buildPluginProjectionV2({
            registry: admitPluginRuntime({ ...createEmptyResolvedContributionRegistry(), actions: [action] }, 'acme.provider'),
            generation: 1,
        });

        expect(projection.actionsById['acme.provider/refresh-provider-state']).toMatchObject({
            surfaces: ['plugin'],
            dangerLevel: 'writesRemote',
            operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'detail' } },
        });
        expect(projection.actionsById['acme.provider/refresh-provider-state']).not.toHaveProperty('placement');
        expect(projection.actionsById['acme.provider/refresh-provider-state']).not.toHaveProperty('confirmation');
    });

    it('projects plugin-local resource ids under qualified keys', () => {
        const resource = (pluginId: string) => ({
            provenance: 'first_party' as const,
            source: { kind: 'bundled' as const },
            pluginId,
            definition: {
                kindVersion: 1 as const,
                id: 'review-prompt-resource',
                type: 'prompt',
                path: './resources/review-prompt.md',
            },
        });
        const projection = buildPluginProjectionV2({
            registry: {
                ...createEmptyResolvedContributionRegistry(),
                resources: [resource('happier.review.coderabbit'), resource('happier.review.deepsec')],
            },
            generation: 1,
        });

        expect(Object.keys(projection.resourcesById).sort()).toEqual([
            'happier.review.coderabbit/review-prompt-resource',
            'happier.review.deepsec/review-prompt-resource',
        ]);
    });

    it('projects actual dynamic Resource scopes without fabricating packaged paths', () => {
        const pluginId = 'acme.contextual-resources';
        const pluginRootPath = `/plugins/${pluginId}`;
        const loaded: LoadedPlugin = {
            pluginId, pluginRootPath,
            manifestPath: `${pluginRootPath}/.happier-plugin/plugin.json`,
            daemonEntryPath: null, devDaemonEntryPath: null,
            sourceSpec: { kind: 'archive', locator: `${pluginId}.tgz`, trustPolicy: 'prompt', installPolicy: 'copy' },
            manifest: normalizePluginManifestV2({
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Resources',
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
                contributes: { resources: [
                    { id: 'packaged', kind: 'asset', path: 'resources/banner.txt', contentType: 'text/plain' },
                    { id: 'account', source: 'dynamic', kind: 'config', contentType: 'application/json',
                        execution: { target: 'account', account: { artifactId: 'portable', exportName: 'activate' } } },
                    { id: 'session', source: 'dynamic', scope: 'session', kind: 'config', contentType: 'application/json' },
                    { id: 'surface', source: 'dynamic', scope: 'surface', kind: 'config', contentType: 'application/json',
                        sessionInbox: { detailResourceId: 'session' } },
                ] },
            }),
        };
        const resolved = projectLoadedPluginContributes({ loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} }, provenance: 'external' });
        const projection = buildPluginProjectionV2({ registry: { ...createEmptyResolvedContributionRegistry(), resources: resolved.resources ?? [] }, generation: 1 });
        const admitted = PluginProjectionV2Schema.parse(projection).resourcesById;
        expect(admitted[`${pluginId}/account`]).toMatchObject({ execution: {
            target: 'account', account: { artifactId: 'portable', exportName: 'activate' },
        } });
        expect(admitted[`${pluginId}/packaged`]).toMatchObject({ path: 'resources/banner.txt', scope: 'global' });
        expect(admitted[`${pluginId}/surface`]).toMatchObject({ sessionInbox: { detailResourceId: 'session' } });
        for (const [id, scope] of [['account', 'global'], ['session', 'session'], ['surface', 'surface']]) {
            expect(admitted[`${pluginId}/${id}`]).toMatchObject({ id, pluginId, scope, contentType: 'application/json' });
            expect(admitted[`${pluginId}/${id}`]).not.toHaveProperty('path');
        }
    });

    it('stamps Resource-only declarations with the actual runtime occurrence and execution origin', () => {
        const pluginId = 'acme.data';
        const registry = admitPluginRuntime({ ...createEmptyResolvedContributionRegistry(), resources: [{
            pluginId, provenance: 'external', source: { kind: 'path' },
            definition: { kindVersion: 1, id: 'report', type: 'config', source: 'dynamic', scope: 'global', contentType: 'application/json' },
        }] }, pluginId);
        const origin = { serverIdentityId: 'srv_data', materializationRef: {
            machineId: 'machine-a', materializationId: 'actual-data-materialization', pluginId,
        } };
        const project = (executionOrigin: typeof origin | undefined) => buildPluginProjectionV2({ registry, generation: 1,
            ...(executionOrigin ? { pluginExecutionOriginsByPluginId: { [pluginId]: executionOrigin } } : {}),
        });
        const projection = project(origin);
        expect(projection.resourcesById[`${pluginId}/report`]).toMatchObject({
            occurrenceId: registry.occurrenceIdsByPluginId![pluginId], executionOrigin: origin,
        });
        expect(PluginProjectionV2Schema.safeParse(projection).success).toBe(true);
        expect(project(undefined).resourcesById[`${pluginId}/report`]).not.toHaveProperty('executionOrigin');
        expect(project({ ...origin, materializationRef: { ...origin.materializationRef, pluginId: 'acme.other' } })
            .resourcesById[`${pluginId}/report`]).not.toHaveProperty('executionOrigin');
    });

    it('fails closed instead of relabeling an invalid resource kind as an asset', () => {
        expect(() => buildPluginProjectionV2({
            registry: {
                ...createEmptyResolvedContributionRegistry(),
                resources: [{
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.invalid-resource',
                    definition: {
                        kindVersion: 1,
                        id: 'executable',
                        type: 'executable',
                        path: './resources/tool',
                    },
                }],
            } as unknown as ResolvedContributionRegistry,
            generation: 1,
        })).toThrow(/invalid resource kind/i);
    });

    it('uses canonical diagnostic records without deduplicating equal messages from distinct stages', () => {
        const base = {
            version: 1 as const,
            data: { severity: 'error' as const, code: 'plugin_unavailable', message: 'Unavailable' },
            plugin: { id: 'acme.lifecycle', version: '1.0.0', source: 'development' as const },
            host: 'daemon' as const,
            platform: 'darwin',
            occurredAtMs: 10,
            resolution: { state: 'current' as const },
        };
        const diagnostics = [
            { ...base, id: 'discovery', stage: 'discovery' as const },
            { ...base, id: 'activation', stage: 'activation' as const },
        ];

        const projection = buildPluginProjectionV2({
            registry: createEmptyResolvedContributionRegistry(),
            generation: 2,
            introspectionRuntimeSnapshot: {
                generation: 2,
                runtimeState: 'current',
                runtimeFactsByQualifiedId: new Map(),
                diagnosticRecords: diagnostics,
            },
        });

        expect(projection.diagnostics).toEqual(diagnostics);
    });

    it('carries only the lifecycle rows a client reads, without inferring runtime binding or activation', () => {
        const candidate = (family: string, localId: string) => ({
            pluginId: 'acme.lifecycle',
            pluginVersion: '1.0.0',
            source: 'development' as const,
            family,
            identity: { kind: 'localId' as const, localId },
            registration: 'required' as const,
            consumer: 'lifecycle-host',
            platforms: ['cli' as const],
        });
        const projection = buildPluginProjectionV2({
            registry: {
                ...createEmptyResolvedContributionRegistry(),
                introspectionContributions: [
                    candidate('actions', 'run'),
                    candidate('agents', 'helper'),
                    candidate('composerReferences', 'issues'),
                ],
            },
            generation: 2,
        });

        // Action and Agent rows have no client reader: the Agent catalog and the
        // Action catalog are the describe's records of those; the complete
        // lifecycle table stays with the CLI inspector's catalog snapshot.
        expect(projection.contributionIntrospection?.contributions).toMatchObject([{
            contribution: { qualifiedId: 'acme.lifecycle/composerReferences/issues' },
            registration: { requirement: 'required', state: 'unbound' },
            activation: { state: 'dormant' },
        }]);
        expect(projection.contributionIntrospection?.contributions).toHaveLength(1);
    });

    it('joins exact T4 activation facts into the current generation projection', () => {
        const candidate = {
            pluginId: 'acme.lifecycle', pluginVersion: '1.0.0', source: 'development' as const,
            family: 'composerReferences', identity: { kind: 'localId' as const, localId: 'run' },
            registration: 'required' as const,
            consumer: 'composer-reference-host', platforms: ['cli' as const],
        };
        const introspectionRuntimeSnapshot = adaptTargetActivationFacts({
            generation: 4, candidates: [candidate], runtimeState: 'current',
            plugins: [{ pluginId: 'acme.lifecycle', pluginVersion: '1.0.0', source: 'development' }],
            targetActivationFacts: [{
                pluginId: 'acme.lifecycle', pluginVersion: '1.0.0', source: 'development',
                occurrenceId: '4', host: 'daemon', platform: 'darwin', occurredAtMs: 10,
                status: 'active',
                required: [{ family: 'composerReferences', localId: 'run' }],
                bound: [{ family: 'composerReferences', localId: 'run' }], diagnostics: [],
            }],
        });
        const projection = buildPluginProjectionV2({
            registry: { ...createEmptyResolvedContributionRegistry(), introspectionContributions: [candidate] },
            generation: 4,
            introspectionRuntimeSnapshot,
        });

        expect(projection.contributionIntrospection?.contributions).toEqual([
            expect.objectContaining({
                registration: { requirement: 'required', state: 'bound', occurrenceId: '4' },
                activation: { state: 'active', occurrenceId: '4' },
            }),
        ]);
    });

    it('omits declared model packs from general contribution describe', () => {
        const projection = buildPluginProjectionV2({
            registry: {
                ...createEmptyResolvedContributionRegistry(),
                introspectionContributions: [{
                    pluginId: 'com.acme.voice',
                    pluginVersion: '1.0.0',
                    source: 'development',
                    family: 'modelPacks',
                    identity: { kind: 'localId', localId: 'english-small' },
                    registration: 'notRequired',
                    consumer: 'model-pack-catalog',
                    platforms: ['cli'],
                }],
            },
            generation: 7,
        });

        expect(projection.familiesById).not.toHaveProperty('voiceModelPacks');
        expect(projection.familiesById).not.toHaveProperty('modelPacks');
        expect(projection.contributionIntrospection?.contributions).toEqual([]);
    });
    it('projects executable voice providers under qualified identities', () => {
        const provider = PluginContributesV2Schema.parse({ voiceProviders: [{
            id: 'conversation',
            title: 'Acme Conversation',
            kind: 'conversation',
            roles: ['conversation_stt', 'conversation_tts', 'realtime_conversation', 'turn_control'],
            platforms: ['web'],
            capabilities: {
                turn: { cancelResponse: true, bargeIn: true },
            },
            client: { artifactId: 'voice-ui', exportName: 'activate' },
        }] }).voiceProviders[0]!;
        const identity = createPluginContributionIdentity({ pluginId: 'com.acme.voice', localId: provider.id });
        const occurrenceId = createPluginRuntimeOccurrenceId('com.acme.voice');
        const projection = buildPluginProjectionV2({
            registry: {
                ...createEmptyResolvedContributionRegistry(),
                occurrenceIdsByPluginId: { 'com.acme.voice': occurrenceId },
                voiceProviders: [{
                    provenance: 'external', source: { kind: 'path' }, pluginId: 'com.acme.voice', identity,
                    manifestPath: '/plugins/com.acme.voice/plugin.json', definition: provider,
                }],
            },
            generation: 8,
        });

        expect(projection.familiesById.voiceProviders?.entriesById['com.acme.voice/conversation']).toMatchObject({
            id: 'com.acme.voice/conversation', pluginId: 'com.acme.voice', occurrenceId,
            contributionKey: 'com.acme.voice/conversation', definition: provider,
        });
    });
    it('projects admitted Agent provider requirements with provider-owned environment key names', () => {
        const registry = {
            ...createEmptyResolvedContributionRegistry(),
            agents: [{
                id: 'acme-agent',
                identity: { pluginId: 'acme.agent', localId: 'acme-agent' },
                provenance: 'external' as const,
                source: { kind: 'path' as const },
                pluginId: 'acme.agent',
                cliMetadata: {
                    executable: {
                        binaryName: 'acme',
                        sourcePreference: 'system-first' as const,
                    },
                    install: {
                        manual: { kind: 'none' as const },
                    },
                    auth: {
                        support: 'login_terminal' as const,
                        loginLaunches: [
                            { kind: 'primary' as const, args: ['login'] },
                            { kind: 'device_code' as const, args: ['login', '--device-code'] },
                        ],
                    },
                },
                catalogEntry: {
                    id: 'acme-agent',
                    cliSubcommand: 'acme-agent',
                    vendorResumeSupport: 'unsupported',
                    connectedServiceIds: ['openai-codex'],
                },
                definition: {
                    kindVersion: 1 as const,
                    id: 'acme-agent',
                    ownedBackendIds: [],
                    providerRequirements: {
                        acceptsProtocols: ['openai-responses'],
                        required: { streaming: true, toolRoundTrips: true },
                        credentialSupport: { supportsNoAuth: false, apiKeyTransports: [] },
                        authIsolation: {
                            suppressConnectedServiceIds: ['openai-codex'],
                            ownedEnvKeys: ['ACME_PROVIDER_KEY'],
                        },
                        materialization: 'spawnEnv',
                        applyPolicy: 'restart_session',
                        supportsFreeformModelIds: true,
                    },
                },
            }],
        } satisfies ResolvedContributionRegistry;

        const projection = buildPluginProjectionV2({ registry, generation: 9 });
        expect(projection.agentsById['acme-agent']).toMatchObject({
            id: 'acme-agent',
            providerOwnedEnvironmentKeys: ['ACME_PROVIDER_KEY'],
            connectedServiceIds: ['openai-codex'],
            cli: {
                executable: { binaryName: 'acme', sourcePreference: 'system-first' },
                auth: {
                    support: 'login_terminal',
                    loginLaunches: [
                        { kind: 'primary', args: ['login'] },
                        { kind: 'device_code', args: ['login', '--device-code'] },
                    ],
                },
            },
        });
        expect(PluginProjectionV2Schema.parse(projection).agentsById['acme-agent']?.connectedServiceIds)
            .toEqual(['openai-codex']);
        expect(projection.agentsById['acme-agent']).not.toHaveProperty('providerSupport');
        expect(PluginProjectionV2Schema.parse(projection).agentsById['acme-agent']?.providerRequirements)
            .toEqual({ ...registry.agents[0].definition.providerRequirements, authIsolation: {
                suppressConnectedServiceIds: ['happier.agent.codex/openai-codex'], ownedEnvKeys: ['ACME_PROVIDER_KEY'],
            } });
        expect(buildPluginProjectionV2({
            registry: createEmptyResolvedContributionRegistry(),
            generation: 10,
        }).agentsById['acme-agent']).toBeUndefined();
    });

    it('projects generation-pinned external-session operations and sources from a qualified Agent declaration', () => {
        const definition = PluginContributesV2Schema.parse({
            agents: [{
                id: 'acme-agent',
                title: 'Acme Agent',
                runtime: { kind: 'custom' },
                primary: 'sessions',
                capabilities: {
                    surfaces: ['externalSessions'],
                    sessions: {
                        open: ['create'],
                        delivery: ['newTurn'],
                        cancel: true,
                    },
                },
                surfaces: {
                    externalSession: {
                        sources: [{
                            sourceKind: 'acmeArchive',
                            schema: {
                                fields: [{ name: 'kind', kind: 'literal', value: 'acmeArchive' }],
                            },
                            key: { segments: [{ kind: 'literal', value: 'acmeArchive' }] },
                            instances: [{ kind: 'default', constants: {} }],
                        }],
                    },
                },
            }],
        }).agents[0]!;
        const registry = {
            ...createEmptyResolvedContributionRegistry(),
            agents: [{
                id: definition.id,
                identity: createPluginContributionIdentity({
                    pluginId: 'acme.external-sessions',
                    localId: definition.id,
                }),
                provenance: 'external' as const,
                source: { kind: 'path' as const },
                pluginId: 'acme.external-sessions',
                definition: {
                    kindVersion: 1 as const,
                    id: definition.id,
                    ownedBackendIds: [],
                },
                richDefinition: {
                    provenance: 'external' as const,
                    definition,
                },
            }],
        } satisfies ResolvedContributionRegistry;

        expect(buildPluginProjectionV2({ registry, generation: 17 }).agentsById['acme-agent']?.externalSessions)
            .toEqual({
                agent: {
                    pluginId: 'acme.external-sessions',
                    localId: 'acme-agent',
                },
                generation: 17,
                operations: {
                    listCandidates: true,
                    resolveLinkIdentity: true,
                    pageTranscript: true,
                    readAfterTranscript: true,
                },
                sources: definition.surfaces?.externalSession?.sources,
            });
    });

    it('retains the normalized external Agent lifecycle declaration instead of a presentation fallback', () => {
        const definition = PluginContributesV2Schema.parse({
            agents: [{
                id: 'acme-lifecycle',
                title: 'Acme Lifecycle',
                runtime: { kind: 'custom' },
                primary: 'sessions',
                capabilities: {
                    surfaces: ['terminal'],
                    sessions: {
                        open: ['create', 'resume', 'fork'],
                        delivery: ['newTurn', 'steer', 'followUp'],
                        cancel: true,
                        conversationRollback: true,
                        usageLimitRecovery: {
                            active: ['checkNow'],
                            inactive: ['checkNow', 'consumeResetCredit'],
                        },
                    },
                },
            }],
        }).agents[0]!;
        const registry = {
            ...createEmptyResolvedContributionRegistry(),
            agents: [{
                id: definition.id,
                identity: createPluginContributionIdentity({
                    pluginId: 'acme.lifecycle',
                    localId: definition.id,
                }),
                provenance: 'external' as const,
                source: { kind: 'path' as const },
                pluginId: 'acme.lifecycle',
                // These presentation-compatible fields must not become the
                // lifecycle authority for this external Agent.
                definition: {
                    kindVersion: 1 as const,
                    id: definition.id,
                    ownedBackendIds: [],
                    catalogAgentId: 'codex',
                },
                richDefinition: {
                    provenance: 'external' as const,
                    definition,
                },
            }],
        } satisfies ResolvedContributionRegistry;

        expect(buildPluginProjectionV2({ registry, generation: 18 }).agentsById['acme-lifecycle'])
            .toMatchObject({
                id: 'acme-lifecycle',
                identity: {
                    pluginId: 'acme.lifecycle',
                    localId: 'acme-lifecycle',
                },
                capabilities: {
                    surfaces: ['terminal'],
                    sessions: {
                        open: ['create', 'resume', 'fork'],
                        delivery: ['newTurn', 'steer', 'followUp'],
                        cancel: true,
                        conversationRollback: true,
                        usageLimitRecovery: {
                            active: ['checkNow'],
                            inactive: ['checkNow', 'consumeResetCredit'],
                        },
                    },
                },
            });
        expect(
            buildPluginProjectionV2({ registry, generation: 18 })
                .agentsById['acme-lifecycle']?.capabilities,
        ).not.toHaveProperty('executionRuns');
    });

    it.each([
        ['happier.machine.hetzner', 'hetzner'],
        ['happier.machine.digitalocean', 'digitalocean'],
    ])('carries hosted controller support for the bundled %s provisioner', (pluginId, localId) => {
        const builtIns = resolveBuiltInContributions({ pluginIds: [pluginId], contributionDomain: 'daemonRuntime' });
        const registry = createResolvedContributionRegistry({
            ...builtIns,
            occurrenceIdsByPluginId: { [pluginId]: createPluginRuntimeOccurrenceId(pluginId) },
        });
        const projection = buildPluginProjectionV2({ registry, generation: 1 });
        const admitted = parseDaemonContributionRegistryProjectionDescribeResponse({ protocolVersion: 1, projection });

        expect(admitted?.projection.familiesById.machineProvisioners?.entriesById[`${pluginId}/${localId}`]?.definition)
            .toMatchObject({ hostedController: true });
    });

    it('projects declared built-in external-session Agents', () => {
        const builtIns = resolveBuiltInContributions();
        const registry = {
            ...createEmptyResolvedContributionRegistry(),
            ...builtIns,
            // The daemon lease stamps these facts; static declarations alone
            // intentionally omit plugin-owned family rows from the wire.
            occurrenceIdsByPluginId: Object.fromEntries([
                'happier.agent.codex', 'happier.agent.claude', 'happier.agent.antigravity',
            ].map((pluginId) => [pluginId, createPluginRuntimeOccurrenceId(pluginId)])),
        } satisfies ResolvedContributionRegistry;
        const projection = buildPluginProjectionV2({ registry, generation: 21 });

        expect(projection.agentsById.codex?.capabilities).toMatchObject({
            sessions: {
                startupInstructions: { versions: [1] },
            },
        });
        for (const agentId of ['claude', 'codex', 'pi']) {
            expect(projection.agentsById[agentId]?.capabilities?.sessions?.usageReporting).toBe(true);
        }
        expect(projection.agentsById.gemini?.capabilities?.sessions).not.toHaveProperty('usageReporting');
        expect(projection.agentsById.ohMyPi?.identity).toEqual({
            pluginId: 'happier.agent.ohmypi',
            localId: 'ohmypi',
        });

        for (const agentId of ['pi', 'antigravity', 'auggie', 'cursor', 'copilot']) {
            const externalSessions = projection.agentsById[agentId]?.externalSessions;
            expect(externalSessions).toMatchObject({
                generation: 21,
                operations: {
                    listCandidates: true,
                    resolveLinkIdentity: true,
                    pageTranscript: true,
                    readAfterTranscript: true,
                },
            });
            expect(projection.installedPackagesById[externalSessions!.agent.pluginId]?.enabled).toBe(true);
        }

        // DF35: New Session consumes the complete response, including Connected
        // Accounts. An Agent-only projection cannot expose this admission failure.
        const admitted = parseDaemonContributionRegistryProjectionDescribeResponse({
            protocolVersion: 1,
            projection,
        });
        expect(admitted).not.toBeNull();
        for (const [pluginId, serviceId] of [
            ['happier.agent.codex', 'openai-codex'],
            ['happier.agent.claude', 'claude-subscription'],
            ['happier.agent.antigravity', 'antigravity-account'],
        ]) {
            const entry = admitted?.projection.familiesById.connectedAccounts?.entriesById[`${pluginId}/${serviceId}`];
            expect(entry?.authentication.modes).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: 'oauthAuthorizationCode', callbackUrl: expect.any(String) }),
            ]));
        }
    });

    it('isolates an unadmitted optional authentication entry without withdrawing the Machine projection', () => {
        const registry = {
            ...createEmptyResolvedContributionRegistry(),
            ...resolveBuiltInContributions(),
            occurrenceIdsByPluginId: Object.fromEntries([
                'happier.agent.codex', 'happier.agent.claude', 'happier.agent.antigravity',
            ].map((pluginId) => [pluginId, createPluginRuntimeOccurrenceId(pluginId)])),
        } satisfies ResolvedContributionRegistry;
        const projection = buildPluginProjectionV2({ registry, generation: 21 });
        const connectedAccounts = projection.familiesById.connectedAccounts!;
        const entryId = 'happier.agent.codex/openai-codex';
        const entry = connectedAccounts.entriesById[entryId]!;
        expect(PluginProjectionV2Schema.safeParse(projection).success).toBe(true);
        // The real producer supplied this declaration; an older daemon's wire
        // response carried these interim values before the contract narrowed.
        for (const browserReachability of ['reachable', 'unknown']) {
            const response = { protocolVersion: 1, projection: { ...projection,
                familiesById: { ...projection.familiesById, connectedAccounts: {
                    ...connectedAccounts, entriesById: { ...connectedAccounts.entriesById, [entryId]: {
                        ...entry, authentication: { ...entry.authentication,
                            modes: [{ ...entry.authentication.modes[0], browserReachability }],
                        },
                    } },
                } },
            } };
            const admitted = parseDaemonContributionRegistryProjectionDescribeResponse(response);
            expect(admitted).not.toBeNull();
            expect(admitted?.projection.agentsById).toEqual(projection.agentsById);
            expect(admitted?.projection.familiesById.connectedAccounts?.entriesById[entryId]).toBeUndefined();
            expect(admitted?.projection.familiesById.connectedAccounts?.entriesById['happier.agent.antigravity/antigravity-account'])
                .toEqual(connectedAccounts.entriesById['happier.agent.antigravity/antigravity-account']);
            expect(admitted?.projection.diagnostics).toEqual(expect.arrayContaining([
                expect.objectContaining({ data: expect.objectContaining({
                    code: 'plugin_compatibility_projection_invalid',
                    details: expect.objectContaining({ family: 'connectedAccounts', entryId }),
                }) }),
            ]));
            expect(DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(response).success).toBe(true);
            expect(parseDaemonContributionRegistryProjectionDescribeResponse({ ...response,
                projection: { ...response.projection, generation: -1 },
            })).toBeNull();
        }
    });

    it('fails closed when an Agent lacks its manifest-qualified identity', () => {
        const registry = {
            ...createEmptyResolvedContributionRegistry(),
            agents: [{
                id: 'identityless-agent',
                provenance: 'first_party',
                source: { kind: 'bundled' },
                definition: {
                    kindVersion: 1,
                    id: 'identityless-agent',
                    ownedBackendIds: [],
                },
            }],
        } satisfies ResolvedContributionRegistry;

        expect(() => buildPluginProjectionV2({ registry, generation: 21 }))
            .toThrow(/qualified identity/i);
    });

    const providerSourceKinds: ['path', 'git'] = ['path', 'git'];
    it.each(providerSourceKinds)('projects admitted Provider declarations from %s sources without losing their identity', sourceKind => {
        const occurrenceId = createPluginRuntimeOccurrenceId('acme.gateway');
        const registry = {
            ...createEmptyResolvedContributionRegistry(),
            occurrenceIdsByPluginId: { 'acme.gateway': occurrenceId },
            providers: [{
                provenance: 'external' as const,
                source: { kind: sourceKind },
                pluginId: 'acme.gateway',
                manifestPath: '/plugins/acme.gateway/plugin.json',
                daemonEntryPath: null,
                identity: {
                    pluginId: 'acme.gateway',
                    localId: 'main',
                },
                definition: {
                    v: 1 as const,
                    id: 'main',
                    name: 'Acme Gateway',
                    kind: 'cloud' as const,
                    endpointTemplates: [{
                        id: 'responses',
                        protocol: 'openai-responses' as const,
                        baseUrl: 'https://gateway.example/v1',
                        capabilities: {
                            streaming: 'unknown' as const,
                            toolRoundTrips: 'unknown' as const,
                            statefulResponses: 'unknown' as const,
                            reasoningControls: 'unknown' as const,
                        },
                    }],
                    catalog: { source: 'manual' as const, manualModelPolicy: 'allowed' as const },
                },
            }],
        } satisfies ResolvedContributionRegistry;
        const projection = buildPluginProjectionV2({ registry, generation: 7 });

        expect(projection.familiesById.providers?.entriesById['acme.gateway/main']).toEqual({
            id: 'acme.gateway/main',
            pluginId: 'acme.gateway',
            occurrenceId,
            definition: registry.providers[0].definition,
            provenance: 'external',
            ...(sourceKind === 'path' ? { sourceKind } : {}),
        });
        expect(PluginProjectionV2Schema.parse(projection).familiesById.providers?.entriesById['acme.gateway/main'])
            .toEqual(projection.familiesById.providers?.entriesById['acme.gateway/main']);
        const entry = projection.familiesById.providers?.entriesById['acme.gateway/main'];
        for (const invalid of [
            { ...entry, id: 'acme.other/main' },
            { ...entry, definition: { ...registry.providers[0].definition, id: 'other' } },
            { ...entry, definition: { ...registry.providers[0].definition, trusted: true } },
            { ...entry, provenance: 'trusted' },
            { ...entry, sourceKind: 'external' },
        ]) {
            expect(PluginProjectionV2Schema.safeParse({ ...projection, familiesById: {
                ...projection.familiesById,
                providers: { family: 'providers', entriesById: { 'acme.gateway/main': invalid } },
            } }).success).toBe(false);
        }
    });

    it('does not allow callers to override catalog-owned projection families', () => {
        type ProjectionFamilyResult = Readonly<{
            family: string;
            entriesById: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
        }>;
        type ProjectionFamilyDescriptor = Readonly<{
            family: string;
            project: (context: Readonly<{
                registry: ResolvedContributionRegistry;
                generation: number;
            }>) => ProjectionFamilyResult;
        }>;
        type ProjectionWithFamilies = ReturnType<typeof buildPluginProjectionV2> & Readonly<{
            familiesById: Readonly<Record<string, ProjectionFamilyResult>>;
        }>;
        type BuildProjectionWithFamilies = (
            params: Parameters<typeof buildPluginProjectionV2>[0] & Readonly<{
                familyDescriptors: readonly ProjectionFamilyDescriptor[];
            }>
        ) => ProjectionWithFamilies;

        const projectWithFamilies = buildPluginProjectionV2 as BuildProjectionWithFamilies;
        const projection = projectWithFamilies({
            registry: createEmptyResolvedContributionRegistry(),
            generation: 5,
            familyDescriptors: [
                {
                    family: 'scmHostingProviders',
                    project: ({ generation }) => ({
                        family: 'scmHostingProviders',
                        entriesById: {
                            github: {
                                id: 'github',
                                pluginId: 'acme.scm',
                                generation,
                                hostPattern: 'github.com',
                            },
                        },
                    }),
                },
            ],
        });

        expect(projection.familiesById.scmHostingProviders?.entriesById).toEqual({});
        expect(PluginProjectionV2Schema.parse(projection).familiesById).toEqual(projection.familiesById);
        expect(() => buildPluginProjectionFamiliesByIdV2({
            registry: createEmptyResolvedContributionRegistry(),
            generation: 5,
        }, [])).toThrow(/missing:/);
        expect(projection.agentsById).toEqual({});
        expect(projection).not.toHaveProperty('backendsById');
    });

    it('projects no backend map beside Agents', () => {
        const projection = buildPluginProjectionV2({
            registry: {
                ...createEmptyResolvedContributionRegistry(),
                agents: [
                    {
                        id: 'acme.provider',
                        identity: { pluginId: 'acme.plugin', localId: 'acme.provider' },
                        provenance: 'external',
                        source: { kind: 'path' },
                        pluginId: 'acme.plugin',
                        definition: {
                            kindVersion: 1,
                            id: 'acme.provider',
                            ownedBackendIds: ['acme.backend'],
                        },
                    },
                ],
            },
            generation: 1,
        });

        expect(projection).not.toHaveProperty('backendsById');
    });

    it('projects static MCP contribution families through the canonical projection family surface', () => {
        const registry = {
            ...createEmptyResolvedContributionRegistry(),
            occurrenceIdsByPluginId: {
                'acme.mcp': createPluginRuntimeOccurrenceId('acme.mcp'),
            },
            mcpServers: [
                {
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.mcp',
                    manifestPath: '/tmp/acme/.happier-plugin/plugin.json',
                    daemonEntryPath: '/tmp/acme/daemon.mjs',
                    definition: {
                        id: 'acme-server',
                        title: 'Acme hosted',
                        kind: 'static',
                        transport: { kind: 'http', url: 'https://mcp.example.test/' },
                    },
                },
            ],
            mcpDiscoverySources: [
                {
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.mcp',
                    manifestPath: '/tmp/acme/.happier-plugin/plugin.json',
                    daemonEntryPath: '/tmp/acme/daemon.mjs',
                    definition: {
                        id: 'acme-discovery',
                        title: 'Acme discovery',
                        loadedInHappierSessions: true,
                        metadata: { agentId: 'acme' },
                    },
                },
            ],
        } as unknown as ResolvedContributionRegistry;

        const projection = buildPluginProjectionV2({
            registry,
            generation: 6,
        });

        expect(projection.familiesById.mcp?.entriesById['server:acme.mcp/acme-server']).toMatchObject({
            id: 'server:acme.mcp/acme-server',
            localId: 'acme-server',
            pluginId: 'acme.mcp',
            contributionKind: 'server',
            title: 'Acme hosted',
            transport: { kind: 'http', url: 'https://mcp.example.test/' },
        });
        expect(projection.familiesById.mcp?.entriesById['discoverySource:acme.mcp/acme-discovery']).toMatchObject({
            id: 'discoverySource:acme.mcp/acme-discovery',
            localId: 'acme-discovery',
            pluginId: 'acme.mcp',
            contributionKind: 'discoverySource',
            title: 'Acme discovery',
            loadedInHappierSessions: true,
        });
        expect(projection.familiesById.mcp?.entriesById['backendClient:acme.backendClient']).toBeUndefined();
        expect(projection.familiesById.mcp?.entriesById['tool:acme.tool']).toBeUndefined();
        expect('mcpBackendClients' in projection).toBe(false);
        expect('mcpTools' in projection).toBe(false);
    });

    it('does not project the retired static hook-registration collection', () => {
        const registry = {
            agents: [],
                        actions: [],
            resources: [],
            activationTargets: [],
            hookRegistrations: [
                {
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.reload',
                    manifestPath: '/tmp/acme/.happier-plugin/plugin.json',
                    daemonEntryPath: '/tmp/acme/daemon.mjs',
                    sourceSpec: {
                        kind: 'path',
                        locator: '/tmp/acme',
                        trustPolicy: 'local_trusted',
                        installPolicy: 'link',
                    },
                    definition: {
                        id: 'session.spawned',
                        category: 'lifecycle',
                        scope: 'backend',
                        executionKind: 'observe',
                    },
                },
            ],
            actionsById: new Map(),
            resourcesById: new Map(),
                        catalogEntriesById: {},
            agentDefinitionsById: new Map(),
                        pluginDiagnosticsByPluginId: {},
        } as unknown as ResolvedContributionRegistry;

        const projection = buildPluginProjectionV2({
            registry,
            generation: 4,
        });

        expect(projection).not.toHaveProperty('hooksById');
    });

    it("projects built-in contributes as bundled sources so first-party plugins don't look like external installs", () => {
        const registry = createResolvedContributionRegistry({
            agents: [{
                id: 'happier.bundled',
                identity: { pluginId: 'happier.bundled', localId: 'happier.bundled' },
                provenance: 'first_party',
                source: { kind: 'bundled' },
                definition: {
                    kindVersion: 1,
                    id: 'happier.bundled',
                    ownedBackendIds: [],
                },
                // PS-02/PS-06: bundled first-party contributes carry a plugin id, but must not
                // be projected as if they were installed from a path/archive.
                pluginId: 'happier.bundled',
            }],
        });

        const projection = buildPluginProjectionV2({
            registry,
            generation: 1,
            installedPackages: [],
        });

        expect(projection.installedPackagesById).toEqual({
            'happier.bundled': expect.objectContaining({
                id: 'happier.bundled',
                source: {
                    kind: 'bundled',
                    locator: 'happier.bundled',
                },
            }),
        });
    });

    it('projects first-party provider settings backend ids for bundled multi-backend agents', () => {
        const registry: ResolvedContributionRegistry = {
            ...createEmptyResolvedContributionRegistry(),
            agents: [{
                id: 'antigravity',
                identity: { pluginId: 'happier.agent.antigravity', localId: 'antigravity' },
                provenance: 'first_party',
                source: { kind: 'bundled' },
                definition: {
                    kindVersion: 1,
                    id: 'antigravity',
                    ownedBackendIds: ['antigravity-localharness', 'antigravity-terminal'],
                    settingsBackendId: 'antigravity-localharness',
                    catalogAgentId: 'antigravity',
                    iconAgentId: 'antigravity',
                },
                pluginId: 'happier.agent.antigravity',
            }],
        };

        const projection = buildPluginProjectionV2({
            registry,
            generation: 1,
            installedPackages: [],
        });

        expect(projection.agentsById.antigravity).toEqual(expect.objectContaining({
            settingsBackendId: 'antigravity-localharness',
            catalogAgentId: 'antigravity',
            iconAgentId: 'antigravity',
        }));
        expect(projection).not.toHaveProperty('backendsById');
    });

    it('projects generic daemon settings for a plugin without losing explicit secret custody', () => {
        const registry: ResolvedContributionRegistry = {
            ...createEmptyResolvedContributionRegistry(),
            settings: [
                {
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.hooks',
                    manifestPath: '/tmp/acme/.happier-plugin/plugin.json',
                    daemonEntryPath: '/tmp/acme/daemon.mjs',
                    sourceSpec: {
                        kind: 'path',
                        locator: '/tmp/acme',
                        trustPolicy: 'local_trusted',
                        installPolicy: 'link',
                    },
                    definition: {
                        id: 'settings',
                        version: 1,
                        title: {
                            key: 'plugins.acme.settings.title',
                            fallback: 'Acme settings',
                        },
                        target: { kind: 'plugin' },
                        scope: 'daemon',
                        fields: [
                            {
                                id: 'api-token',
                                title: {
                                    key: 'plugins.acme.apiToken.label',
                                    fallback: 'API token',
                                },
                                description: {
                                    key: 'plugins.acme.apiToken.description',
                                    fallback: 'Used to authenticate requests.',
                                },
                                schema: { type: 'string', minLength: 1 },
                                secret: { custody: 'daemon' },
                            },
                            {
                                id: 'enabled',
                                title: 'Enabled',
                                schema: { type: 'boolean' },
                                availability: {},
                                default: true,
                            },
                        ],
                        presentation: { sections: [], subagentSections: [] },
                    },
                },
            ],
        };

        const projection = buildPluginProjectionV2({
            registry,
            generation: 9,
            installedPackages: [],
        });

        expect(projection.settingsById['acme.hooks/settings']).toEqual({
            id: 'settings',
            pluginId: 'acme.hooks',
            version: 1,
            title: {
                key: 'plugins.acme.settings.title',
                fallback: 'Acme settings',
            },
            scope: { kind: 'daemon' },
            presentation: {
                sections: [],
                subagentSections: [],
            },
            target: { kind: 'plugin' },
            fields: [
                expect.objectContaining({
                    id: 'api-token',
                    version: '1.0.0',
                    control: 'password',
                    secretCustody: 'daemon',
                    redaction: 'secret',
                    clearWhenEmpty: 'omit',
                    displayKey: {
                        key: 'plugins.acme.apiToken.label',
                        fallback: 'API token',
                    },
                    descriptionKey: {
                        key: 'plugins.acme.apiToken.description',
                        fallback: 'Used to authenticate requests.',
                    },
                }),
                expect.objectContaining({
                    id: 'enabled',
                    control: 'switch',
                    secretCustody: null,
                    defaultBooleanValue: true,
                }),
            ],
        });
        expect(projection.settingsById['acme.hooks/settings']?.fields.map((field) => field.id)).toEqual([
            'api-token',
            'enabled',
        ]);
        expect(projection.settingsById['acme.hooks/settings']?.fields[0]?.valueSchema).toEqual({
            type: 'string',
            minLength: 1,
        });
        expect(projection.settingsById['acme.hooks/settings']?.fields[0]).not.toHaveProperty('default');

        const settingsDeclarations = registry.settings;
        expect(settingsDeclarations).toBeDefined();
        if (!settingsDeclarations) throw new Error('settings declarations fixture is missing');
        const agentProjection = buildPluginProjectionV2({
            registry: {
                ...registry,
                settings: settingsDeclarations.map((entry) => ({
                    ...entry,
                    definition: {
                        ...entry.definition,
                        target: { kind: 'agent' as const, agent: 'reviewer' },
                    },
                })),
            },
            generation: 9,
            installedPackages: [],
        });
        expect(agentProjection.settingsById['acme.hooks/settings']?.target).toEqual({
            kind: 'agent',
            agent: { pluginId: 'acme.hooks', localId: 'reviewer' },
        });
    });

    it('projects notification channel configuration through canonical settings without exposing secret material', () => {
        const registry: ResolvedContributionRegistry = {
            ...createEmptyResolvedContributionRegistry(),
            notificationChannels: [{
                provenance: 'external',
                source: { kind: 'path' },
                pluginId: 'acme.notifications',
                definition: {
                    id: 'webhook',
                    kind: 'webhook',
                    title: 'Webhook',
                    configurable: true,
                    settings: [{
                        id: 'endpoint',
                        title: 'Endpoint',
                        schema: { type: 'string', minLength: 1 },
                        default: 'https://example.invalid/hook',
                    }, {
                        id: 'token',
                        title: 'Token',
                        schema: { type: 'string', minLength: 1 },
                        secret: true,
                    }],
                },
            }],
        };

        const projection = buildPluginProjectionV2({
            registry,
            generation: 10,
            installedPackages: [],
        });

        const settings = projection.settingsById['acme.notifications/notification-channel/webhook'];
        expect(settings).toMatchObject({
            id: 'notification-channel/webhook',
            pluginId: 'acme.notifications',
            scope: { kind: 'account' },
            target: { kind: 'plugin' },
            presentation: {
                sections: [{
                    id: 'configuration',
                    fields: ['webhook.endpoint', 'webhook.token'],
                }],
            },
        });
        expect(settings?.fields).toEqual([
            expect.objectContaining({
                id: 'webhook.endpoint',
                groupId: 'configuration',
                control: 'text',
                secretCustody: null,
                redaction: 'none',
                defaultValue: 'https://example.invalid/hook',
            }),
            expect.objectContaining({
                id: 'webhook.token',
                groupId: 'configuration',
                control: 'password',
                secretCustody: 'account',
                redaction: 'secret',
                clearWhenEmpty: 'omit',
            }),
        ]);
        expect(settings?.fields[1]).not.toHaveProperty('defaultValue');
    });

    it('projects the complete synced Agent settings contract through the generic settings front door', () => {
        const registry = createEmptyResolvedContributionRegistry();
        const projection = buildPluginProjectionV2({
            registry: {
                ...registry,
                settings: [{
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.agent',
                    manifestPath: '/tmp/acme/.happier-plugin/plugin.json',
                    daemonEntryPath: '/tmp/acme/daemon.mjs',
                    sourceSpec: {
                        kind: 'path',
                        locator: '/tmp/acme',
                        trustPolicy: 'local_trusted',
                        installPolicy: 'link',
                    },
                    definition: {
                        id: 'agent-settings',
                        version: 1,
                        title: 'Agent settings',
                        target: { kind: 'agent', agent: 'reviewer' },
                        scope: 'account',
                        presentation: {
                            icon: {
                                ionName: 'sparkles-outline',
                                color: { kind: 'theme', token: 'orange' },
                            },
                            sections: [{
                                id: 'runtime',
                                title: 'Runtime',
                                fields: ['runtimeMode', 'debugCategories'],
                            }],
                            subagentSections: [{
                                id: 'teams',
                                title: 'Teams',
                                items: [{
                                    id: 'teammates',
                                    title: 'Teammates',
                                }],
                            }],
                        },
                        fields: [{
                            id: 'runtimeMode',
                            title: 'Runtime mode',
                            schema: { type: 'string', enum: ['remote', 'terminal'] },
                            default: 'remote',
                            presentation: {
                                control: 'select',
                                options: [
                                    { value: 'remote', title: 'Remote' },
                                    { value: 'terminal', title: 'Terminal' },
                                ],
                            },
                        }, {
                            id: 'debugCategories',
                            title: 'Debug categories',
                            schema: {
                                type: 'array',
                                items: { type: 'string', enum: ['api', 'hooks'] },
                            },
                            default: [],
                            presentation: {
                                control: 'multiSelect',
                                options: [
                                    { value: 'api', title: 'API' },
                                    { value: 'hooks', title: 'Hooks' },
                                ],
                            },
                        }],
                    },
                }],
            },
            generation: 10,
            installedPackages: [],
        });

        expect(projection.settingsById['acme.agent/agent-settings']).toMatchObject({
            id: 'agent-settings',
            pluginId: 'acme.agent',
            version: 1,
            scope: { kind: 'account' },
            target: {
                kind: 'agent',
                agent: { pluginId: 'acme.agent', localId: 'reviewer' },
            },
            presentation: {
                sections: [{
                    id: 'runtime',
                    fields: ['runtimeMode', 'debugCategories'],
                }],
                subagentSections: [{
                    id: 'teams',
                    items: [{
                        id: 'teammates',
                    }],
                }],
            },
            fields: [{
                id: 'runtimeMode',
                valueSchema: { type: 'string', enum: ['remote', 'terminal'] },
                control: 'select',
                defaultValue: 'remote',
                presentation: {
                    control: 'select',
                    options: [
                        { value: 'remote', title: 'Remote' },
                        { value: 'terminal', title: 'Terminal' },
                    ],
                },
            }, {
                id: 'debugCategories',
                valueSchema: {
                    type: 'array',
                    items: { type: 'string', enum: ['api', 'hooks'] },
                },
                control: 'multiSelect',
                defaultValue: [],
            }],
        });
    });

    it.each(['number', 'integer', 'array', 'object', 'null'] as const)(
        "projects the canonical '%s' value type without narrowing its schema",
        (type) => {
            const registry = createEmptyResolvedContributionRegistry();
            const projection = buildPluginProjectionV2({
                registry: {
                    ...registry,
                    settings: [{
                        provenance: 'external',
                        source: { kind: 'path' },
                        pluginId: 'acme.unsupported',
                        definition: {
                            id: 'settings',
                            version: 1,
                            title: 'Unsupported settings',
                            target: { kind: 'plugin' },
                            scope: 'daemon',
                            fields: [{ id: 'value', title: 'Value', schema: { type } }],
                            presentation: { sections: [], subagentSections: [] },
                        },
                    }],
                },
                generation: 10,
            });
            expect(projection.settingsById['acme.unsupported/settings']?.fields[0]).toMatchObject({
                id: 'value',
                valueSchema: { type },
                control: type === 'number' || type === 'integer' ? 'number' : 'json',
            });
        },
    );

    it('preserves a nullable integer schema when the declared control is numeric', () => {
        const registry = createEmptyResolvedContributionRegistry();
        const projection = buildPluginProjectionV2({
            registry: {
                ...registry,
                settings: [{
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.numeric',
                    definition: {
                        id: 'settings',
                        version: 1,
                        title: 'Numeric settings',
                        target: { kind: 'plugin' },
                        scope: 'account',
                        fields: [{
                            id: 'limit',
                            title: 'Limit',
                            schema: {
                                anyOf: [{ type: 'integer' }, { type: 'null' }],
                            },
                            default: null,
                            presentation: { control: 'number' },
                        }],
                        presentation: { sections: [], subagentSections: [] },
                    },
                }],
            },
            generation: 10,
        });

        expect(projection.settingsById['acme.numeric/settings']?.fields[0]).toMatchObject({
            id: 'limit',
            valueType: 'integer',
            valueSchema: {
                anyOf: [{ type: 'integer' }, { type: 'null' }],
            },
            control: 'number',
            defaultValue: null,
        });
    });

    it('omits an ambiguous settings contribution with contribution and field diagnostics', () => {
        const registry = createEmptyResolvedContributionRegistry();
        const invalidDefinition = {
            id: 'settings',
            version: 1 as const,
            title: 'Ambiguous settings',
            target: { kind: 'plugin' as const },
            scope: 'daemon' as const,
            fields: [{
                id: 'ambiguous',
                title: 'Ambiguous',
                schema: { anyOf: [{ type: 'string' as const }, { type: 'number' as const }] },
            }],
            presentation: { sections: [], subagentSections: [] },
        };

        const projection = buildPluginProjectionV2({
            registry: {
                ...registry,
                settings: [{
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.ambiguous',
                    pluginVersion: '1.0.0',
                    sourceSpec: { kind: 'path', locator: '/plugins/fixture', trustPolicy: 'local_trusted', installPolicy: 'link' },
                    definition: invalidDefinition,
                }],
            },
            generation: 10,
        });
        expect(projection.settingsById).toEqual({});
        expect(projection.diagnostics).toEqual([expect.objectContaining({
            contribution: { pluginId: 'acme.ambiguous', localId: 'settings' },
            data: expect.objectContaining({ code: 'PLUGIN_SETTINGS_PROJECTION_INVALID', details: { fieldId: 'ambiguous' } }),
        })]);
    });

    it.each([
        {
            name: 'schema that AJV cannot compile',
            field: {
                id: 'invalid-pattern',
                title: 'Invalid pattern',
                schema: { type: 'string' as const, pattern: '[' },
            },
        },
        {
            name: 'default that violates its declared schema',
            field: {
                id: 'invalid-default',
                title: 'Invalid default',
                schema: { type: 'boolean' as const },
                default: 'true',
            },
        },
    ])('omits only the invalid settings contribution for a $name', ({ field }) => {
        const registry = createEmptyResolvedContributionRegistry();

        const projection = buildPluginProjectionV2({
            registry: {
                ...registry,
                settings: [{
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.invalid-declaration',
                    pluginVersion: '1.0.0',
                    sourceSpec: { kind: 'path', locator: '/plugins/fixture', trustPolicy: 'local_trusted', installPolicy: 'link' },
                    definition: {
                        id: 'settings',
                        version: 1,
                        title: 'Invalid settings',
                        target: { kind: 'plugin' },
                        scope: 'daemon',
                        fields: [field],
                        presentation: { sections: [], subagentSections: [] },
                    },
                }],
            },
            generation: 10,
        });
        expect(projection.settingsById).toEqual({});
        expect(projection.diagnostics).toEqual([expect.objectContaining({
            contribution: { pluginId: 'acme.invalid-declaration', localId: 'settings' },
            data: expect.objectContaining({ code: expect.stringMatching(/^PLUGIN_SETTINGS_/), details: { fieldId: field.id } }),
        })]);
    });

    it.each([
        {
            name: 'nullable',
            schema: { oneOf: [{ type: 'string' as const }, { type: 'null' as const }] },
        },
        {
            name: 'partially untyped',
            schema: { anyOf: [{ type: 'string' as const }, {}] },
        },
    ])('omits a $name settings schema that accepts values outside its projected scalar type', ({ schema }) => {
        const registry = createEmptyResolvedContributionRegistry();

        const projection = buildPluginProjectionV2({
            registry: {
                ...registry,
                settings: [{
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.lossy',
                    pluginVersion: '1.0.0',
                    sourceSpec: { kind: 'path', locator: '/plugins/fixture', trustPolicy: 'local_trusted', installPolicy: 'link' },
                    definition: {
                        id: 'settings',
                        version: 1,
                        title: 'Lossy settings',
                        target: { kind: 'plugin' },
                        scope: 'daemon',
                        fields: [{ id: 'value', title: 'Value', schema }],
                        presentation: { sections: [], subagentSections: [] },
                    },
                }],
            },
            generation: 10,
        });
        expect(projection.settingsById).toEqual({});
        expect(projection.diagnostics).toEqual([expect.objectContaining({
            contribution: { pluginId: 'acme.lossy', localId: 'settings' },
            data: expect.objectContaining({ code: 'PLUGIN_SETTINGS_PROJECTION_INVALID', details: { fieldId: 'value' } }),
        })]);
    });

    it('omits a settings contribution when allOf narrows a oneOf exclusivity contradiction to no values', () => {
        const registry = createEmptyResolvedContributionRegistry();

        const projection = buildPluginProjectionV2({
            registry: {
                ...registry,
                settings: [{
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.contradictory',
                    pluginVersion: '1.0.0',
                    sourceSpec: { kind: 'path', locator: '/plugins/fixture', trustPolicy: 'local_trusted', installPolicy: 'link' },
                    definition: {
                        id: 'settings',
                        version: 1,
                        title: 'Contradictory settings',
                        target: { kind: 'plugin' },
                        scope: 'daemon',
                        fields: [{
                            id: 'value',
                            title: 'Value',
                            schema: {
                                allOf: [
                                    { oneOf: [{}, { type: 'string' }] },
                                    { type: 'string' },
                                ],
                            },
                        }],
                        presentation: { sections: [], subagentSections: [] },
                    },
                }],
            },
            generation: 10,
        });
        expect(projection.settingsById).toEqual({});
        expect(projection.diagnostics).toEqual([expect.objectContaining({
            contribution: { pluginId: 'acme.contradictory', localId: 'settings' },
            data: expect.objectContaining({ code: 'PLUGIN_SETTINGS_PROJECTION_INVALID', details: { fieldId: 'value' } }),
        })]);
    });

    it('projects settings availability for the canonical UI policy evaluator', () => {
        const registry = createEmptyResolvedContributionRegistry();

        const projection = buildPluginProjectionV2({
            registry: {
                ...registry,
                settings: [{
                    provenance: 'external',
                    source: { kind: 'path' },
                    pluginId: 'acme.conditional',
                    definition: {
                        id: 'settings',
                        version: 1,
                        title: 'Conditional settings',
                        target: { kind: 'plugin' },
                        scope: 'daemon',
                        fields: [{
                            id: 'enabled',
                            title: 'Enabled',
                            schema: { type: 'boolean' },
                            availability: {
                                when: { fact: 'host.feature', operator: 'enabled', value: 'plugin-settings' },
                            },
                        }],
                        presentation: { sections: [], subagentSections: [] },
                    },
                }],
            },
            generation: 10,
        });
        expect(projection.settingsById['acme.conditional/settings']?.fields[0]?.availability).toEqual({
            when: { fact: 'host.feature', operator: 'enabled', value: 'plugin-settings' },
        });
    });

    it('fails closed instead of silently dropping a settings contribution without a plugin owner', () => {
        const registry = createEmptyResolvedContributionRegistry();

        expect(() => buildPluginProjectionV2({
            registry: {
                ...registry,
                settings: [{
                    provenance: 'external',
                    source: { kind: 'path' },
                    definition: {
                        id: 'settings',
                        version: 1,
                        title: 'Unowned settings',
                        target: { kind: 'plugin' },
                        scope: 'daemon',
                        fields: [{ id: 'enabled', title: 'Enabled', schema: { type: 'boolean' } }],
                        presentation: { sections: [], subagentSections: [] },
                    },
                }],
            },
            generation: 10,
        })).toThrowError(expect.objectContaining({
            name: 'PluginSettingsProjectionError',
            code: 'PLUGIN_SETTINGS_PROJECTION_INVALID',
            pluginId: '<missing>',
            contributionId: 'settings',
        }));
    });

});
