import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { describe, expect, it } from 'vitest';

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

    it('preserves the closed configured-path override instance in the canonical projection', () => {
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

        const projection = buildPluginProjectionV2({ registry, generation: 17 });

        expect(projection.agentsById['acme-agent']?.externalSessions?.sources)
            .toEqual(definition.surfaces?.externalSession?.sources);
        expect(PluginProjectionV2Schema.safeParse(projection).success).toBe(true);
    });
});
