import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { describe, expect, it } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { RpcHandler } from '@/api/rpc/types';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';

import {
    PluginContributesV2Schema,
    PluginProjectionV2Schema,
    createPluginContributionIdentity,
    ingestPluginManifestV2,
} from '@happier-dev/protocol';

import { readIndexedBundledDeclarationManifest } from '../builtIn/declarationAssetFormat.mjs';
import { projectManifestAgentContribution } from '../projectManifestAgentContribution';
import type { ResolvedContributionRegistry } from '../types';
import { buildPluginProjectionV2 } from './v2';

function createEmptyResolvedContributionRegistry(): ResolvedContributionRegistry {
    return createResolvedContributionRegistry({});
}

describe('buildPluginProjectionV2 external sessions', () => {
    it('admits the bundled Cursor Cloud history source to the strict daemon roster', () => {
        const path = new URL('../../../../../assets/bundled-plugin-manifests/cursor.json', import.meta.url);
        const ingress = ingestPluginManifestV2(readIndexedBundledDeclarationManifest(path));
        if (!ingress.ok) throw new Error('The bundled Cursor declaration failed manifest admission');
        const definition = ingress.manifest.contributes.agents[0]!;
        const agent = projectManifestAgentContribution({ definition, provenance: 'first_party',
            source: { kind: 'bundled' }, pluginId: ingress.manifest.id });
        const registry = createResolvedContributionRegistry({ agents: [agent] });

        const roster = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry, generation: 1 }));

        expect(roster.agentsById[agent.id]?.cloudSession).toBe(true);
        expect(roster.agentsById[agent.id]?.externalSessions?.sources.find(source => source.sourceKind === 'cursorCloud'))
            .toMatchObject({ instances: [{
                kind: 'qualifiedConnectedAccounts',
                service: { pluginId: ingress.manifest.id, localId: 'cursor-account' },
                field: 'accountId',
                authenticationModeId: 'api-key',
                purpose: 'cloud-external-history',
                materialization: { kind: 'httpHeaders', origin: 'https://api.cursor.com', headerNames: ['authorization'] },
            }] });
    });

    it('preserves the configured-path override and only advertises native Import to readers that opt in', async () => {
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
                            nativeImportFrom: [{ agent: { pluginId: 'happier.agent.claude', localId: 'claude' }, sourceKind: 'claudeConfig' }],
                            schema: {
                                fields: [
                                    { name: 'kind', kind: 'literal', value: 'acmeArchive' },
                                    { name: 'archivePath', kind: 'string', min: 1 },
                                ],
                            },
                            key: { segments: [{ kind: 'literal', value: 'acmeArchive' }] },
                            instances: [
                                { kind: 'default', constants: { archivePath: '/archives/default' } },
                                {
                                    kind: 'agentSettingOverride',
                                    settingId: 'acmeArchivePath',
                                    field: 'archivePath',
                                    normalization: 'configuredPath',
                                    constants: {},
                                },
                            ],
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

        const handlers = new Map<string, RpcHandler>();
        registerDaemonContributionRegistryProjectionHandler({
            registerHandler(method, handler) { handlers.set(method, handler); },
        }, { resolveRegistry: async () => registry, resolveGeneration: async () => 17 });
        const describe = handlers.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
        if (!describe) throw new Error('Describe RPC is unavailable');
        const base = { machineId: 'fixture-machine', selection: 'agents' };
        const read = async (input: unknown) => {
            const response = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(await describe(input));
            return response.projection.agentsById['acme-agent']?.externalSessions?.sources;
        };
        const released = await read(base);
        expect(released?.[0]).toMatchObject({ instances: [{ kind: 'default' }, { kind: 'agentSettingOverride' }] });
        expect(released?.[0]).not.toHaveProperty('nativeImportFrom');
        expect(await read({ ...base, externalSessionNativeImport: true })).toEqual(definition.surfaces?.externalSession?.sources);
        expect(await read(base)).toEqual(released);
    });
});
