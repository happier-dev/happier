import { PLUGIN_MANIFEST as OPENCODE_PLUGIN_MANIFEST } from '@happier-dev/plugins-opencode/manifest';
import { PLUGIN_MANIFEST as DEVIN_PLUGIN_MANIFEST } from '@happier-dev/plugins-devin/manifest';
import { PLUGIN_MANIFEST as KIRO_PLUGIN_MANIFEST } from '@happier-dev/plugins-kiro/manifest';
import {
    PluginContributesV2Schema} from '@happier-dev/protocol/plugins/contributions/v2';
import {
    PluginProjectionV2Schema,
    projectPluginSettingsContributionV2,
    type PluginProjectionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectedServiceProfileKey } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

installDisconnectedServerSocketBoundary();

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => {
        if (key === 'connectedServicesCollection.accountLabel') return `${params?.service} account`;
        if (key === 'connectedServicesCollection.accountLabelNumbered') return `${params?.service} account ${params?.number}`;
        return key;
    } });
});

const externalSessionBrowseModulePromise = import('./resolveExternalSessionBrowseSourceOptions');
const { createProviderSettingsAccountHarness } = await import('@/dev/testkit/harness/providerSettingsHarness');
const { renderHook } = await import('@/dev/testkit');
const { useExternalSessionBrowseSettings } = await import('./useExternalSessionBrowseSettings');
const { publishDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters');
const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { resolveExternalSessionBrowseLockedSource } = await import('./resolveExternalSessionBrowseLockedSourceOption');

describe('qualified accounting source browse admission', () => {
    it('offers the current requester’s usable Cursor Cloud account with its display name', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const projection = createProjection(['cursor']);
        const agent = projection.agentsById.cursor!;
        const service = { pluginId: 'happier.agent.cursor', localId: 'cursor-account' };
        agent.externalSessions!.sources = [{
            sourceKind: 'cursorCloud',
            schema: { fields: [
                { kind: 'literal', name: 'kind', value: 'cursorCloud' },
                { kind: 'string', name: 'accountId', min: 1 },
            ] },
            key: { segments: [{ kind: 'literal', value: 'cursorCloud' }, { kind: 'field', field: 'accountId' }] },
            instances: [{ kind: 'qualifiedConnectedAccounts', service, field: 'accountId', authenticationModeId: 'api-key',
                purpose: 'cloud-external-history', constants: {},
                materialization: { kind: 'httpHeaders', origin: 'https://api.cursor.com', headerNames: ['authorization'] } }],
        }];
        const key = { ref: { service, accountId: 'qualified-key-private-id' }, authenticationModeId: 'api-key',
            displayName: 'Work history', status: 'connected' as const, configurationReady: true,
            configurationRevision: null, revisionSemantics: 'legacy_unfenced' as const, credentialRevision: null, scopes: [] };
        const profile = { connectedServicesV2: [], connectedAccountsV4: [
            key, { ...key, ref: { service, accountId: 'subscription-id' }, authenticationModeId: 'oauth' },
            { ...key, ref: { service, accountId: 'disconnected-id' }, status: 'needs_reauth' as const },
        ] };
        const source = { kind: 'cursorCloud', accountId: key.ref.accountId };
        const preferenceKey = connectedServiceProfileKey({
            serviceId: buildQualifiedPluginContributionKey(service), profileId: key.ref.accountId,
        });
        expect(resolveExternalSessionBrowseSourceOptions({ projection, providerId: 'cursor', profile, labelsByKey: {} }))
            .toMatchObject([{ source, detail: 'cursor account' }]);
        expect(resolveExternalSessionBrowseSourceOptions({ projection, providerId: 'cursor',
            profile, labelsByKey: { [preferenceKey]: 'Shared work' } }))
            .toMatchObject([{ source, detail: 'Shared work' }]);
        expect(resolveExternalSessionBrowseSourceOptions({ projection, providerId: 'cursor', profile: null, labelsByKey: {} }))
            .toEqual([]);
    });

    it('distinguishes Kiro CLI V3 history from the retained V1 chat store', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const [declaration] = PluginContributesV2Schema.parse(KIRO_PLUGIN_MANIFEST.contributes).agents;
        const projection = createProjection([declaration.id]);
        const agent = projection.agentsById[declaration.id];
        const pluginId = KIRO_PLUGIN_MANIFEST.id;
        projection.installedPackagesById[pluginId] = {
            ...projection.installedPackagesById['happier.external-sessions-fixture']!, id: pluginId,
        };
        agent.externalSessions = { ...agent.externalSessions!, agent: { pluginId, localId: declaration.id },
            sources: declaration.surfaces!.externalSession!.sources! };
        expect(resolveExternalSessionBrowseSourceOptions({ projection, providerId: declaration.id,
            profile: null, labelsByKey: {} })).toMatchObject([
            { source: { kind: 'kiroAcpLocal' }, label: 'externalSessions.browseSourceKiroCliV3' },
            { source: { kind: 'kiroChatStore' }, label: 'externalSessions.browseSourceKiroCliV1' },
        ]);
    });

    it('offers the default native Devin source from its real manifest to qualified Browse', async () => {
        const { listExternalSessionBrowseProviderIds, resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const declaration = PluginContributesV2Schema.parse(DEVIN_PLUGIN_MANIFEST.contributes).agents[0]!;
        const projection = createProjection([declaration.id]);
        const agent = projection.agentsById[declaration.id]!;
        const pluginId = DEVIN_PLUGIN_MANIFEST.id;
        projection.installedPackagesById[pluginId] = {
            ...projection.installedPackagesById['happier.external-sessions-fixture']!, id: pluginId,
        };
        agent.externalSessions = { ...agent.externalSessions!, agent: { pluginId, localId: declaration.id },
            sources: declaration.surfaces!.externalSession!.sources! };
        expect(listExternalSessionBrowseProviderIds({ projection })).toContain(declaration.id);
        expect(resolveExternalSessionBrowseSourceOptions({ projection, providerId: declaration.id,
            profile: null, labelsByKey: {} })).toMatchObject([{ source: { kind: 'devinHome' } }]);
    });

    it('maps the declared qualified identity, not a matching local string, and rejects disabled or resume-only producers', async () => {
        const { resolveExternalSessionBrowseTargetForQualifiedSource } = await externalSessionBrowseModulePromise;
        const projection = createProjection(['codex']);
        const source = { kind: 'codexHome', home: 'user', homePath: '/custom/root' };
        const agent = { pluginId: 'happier.external-sessions-fixture', localId: 'codex' };
        expect(resolveExternalSessionBrowseTargetForQualifiedSource({ agent, source, projection })).toEqual({ agentId: 'codex', source });
        expect(resolveExternalSessionBrowseTargetForQualifiedSource({ agent: { ...agent, pluginId: 'other-plugin' }, source, projection })).toBeNull();
        expect(resolveExternalSessionBrowseTargetForQualifiedSource({ agent, source: { kind: 'guessed-source' }, projection })).toBeNull();
        projection.installedPackagesById[agent.pluginId].enabled = false;
        expect(resolveExternalSessionBrowseTargetForQualifiedSource({ agent, source, projection })).toBeNull();
        const resumeOnly = createProjection(['codex']);
        const descriptor = resumeOnly.agentsById.codex.externalSessions!;
        descriptor.sources = descriptor.sources.map(source => ({ ...source, resumeOnly: true }));
        expect(resolveExternalSessionBrowseTargetForQualifiedSource({ agent, source, projection: resumeOnly })).toBeNull();
    });
});

const CODEX_SOURCE_DECLARATION = {
    sourceKind: 'codexHome',
    schema: {
        fields: [
            { name: 'kind', kind: 'literal', value: 'codexHome' },
            { name: 'home', kind: 'enum', values: ['user', 'connectedService'] },
            { name: 'homePath', kind: 'string', min: 1, optional: true },
            { name: 'connectedServiceId', kind: 'string', min: 1, optional: true },
            { name: 'connectedServiceProfileId', kind: 'string', min: 1, optional: true },
            { name: 'connectedServiceGroupId', kind: 'string', min: 1, optional: true },
        ],
        refinements: [
            { kind: 'requiresWhenEquals', field: 'connectedServiceId', when: { field: 'home', equals: 'connectedService' } },
            { kind: 'forbidsWhenEquals', fields: ['connectedServiceId', 'connectedServiceProfileId', 'connectedServiceGroupId'], when: { field: 'home', equals: 'user' } },
        ],
    },
    key: {
        segments: [
            { kind: 'literal', value: 'codexHome' },
            { kind: 'homeMode', field: 'home' },
            { kind: 'conditionalField', field: 'connectedServiceId', when: { field: 'home', equals: 'connectedService' } },
            { kind: 'connectedServiceScope', groupField: 'connectedServiceGroupId', profileField: 'connectedServiceProfileId', when: { field: 'home', equals: 'connectedService' } },
            { kind: 'field', field: 'homePath' },
        ],
    },
    instances: [
        { kind: 'default', constants: { home: 'user' } },
        {
            kind: 'connectedServiceProfiles',
            serviceId: 'openai-codex',
            constants: { home: 'connectedService' },
            fields: {
                serviceId: 'connectedServiceId',
                profileId: 'connectedServiceProfileId',
            },
        },
    ],
} as const;

function createProjection(
    agentIds: readonly string[],
    resumeOnlyAgentIds: ReadonlySet<string> = new Set(),
): PluginProjectionV2 {
    return PluginProjectionV2Schema.parse({
        v: 2,
        generation: 17,
        installedPackagesById: {
            'happier.external-sessions-fixture': {
                id: 'happier.external-sessions-fixture',
                displayName: 'External sessions fixture',
                enabled: true,
                source: { kind: 'bundled', locator: 'happier.external-sessions-fixture' },
            },
        },
        agentsById: Object.fromEntries(agentIds.map((agentId) => [
            agentId,
            {
                id: agentId,
                title: agentId,
                externalSessions: {
                    agent: {
                        pluginId: 'happier.external-sessions-fixture',
                        localId: agentId.toLowerCase(),
                    },
                    generation: 17,
                    operations: {
                        listCandidates: true,
                        resolveLinkIdentity: true,
                        pageTranscript: true,
                        readAfterTranscript: true,
                    },
                    sources: agentId === 'codex'
                        ? [CODEX_SOURCE_DECLARATION]
                        : [{
                            sourceKind: `${agentId}Archive`,
                            ...(resumeOnlyAgentIds.has(agentId) ? { resumeOnly: true } : {}),
                            schema: {
                                fields: [{ name: 'kind', kind: 'literal', value: `${agentId}Archive` }],
                            },
                            key: { segments: [{ kind: 'literal', value: `${agentId}Archive` }] },
                            instances: [{ kind: 'default', constants: {} }],
                        }],
                },
            },
        ])),
    });
}

function createOpenCodeProjection(): PluginProjectionV2 {
    const contribution = (OPENCODE_PLUGIN_MANIFEST.contributes.agents ?? []).find(
        (candidate) => candidate.id === 'opencode',
    ) as (NonNullable<typeof OPENCODE_PLUGIN_MANIFEST.contributes.agents>[number] & Readonly<{
        surfaces?: Readonly<{
            externalSession?: Readonly<{
                sources?: NonNullable<
                    PluginProjectionV2['agentsById'][string]['externalSessions']
                >['sources'];
            }>;
        }>;
    }>) | undefined;
    return PluginProjectionV2Schema.parse({
        v: 2,
        generation: 21,
        installedPackagesById: {
            'happier.agent.opencode': {
                id: 'happier.agent.opencode',
                displayName: 'OpenCode',
                enabled: true,
                source: { kind: 'bundled', locator: 'happier.agent.opencode' },
            },
        },
        agentsById: {
            opencode: {
                id: 'opencode',
                title: 'OpenCode',
                externalSessions: {
                    agent: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
                    generation: 21,
                    operations: {
                        listCandidates: true,
                        resolveLinkIdentity: true,
                        pageTranscript: true,
                        readAfterTranscript: true,
                    },
                    sources: contribution?.surfaces?.externalSession?.sources ?? [],
                },
            },
        },
    });
}

describe('resolveExternalSessionBrowseSourceOptions', () => {
    it('requires a current positive capability for the exact source before content search', async () => {
        const { resolveExternalSessionBrowseContentSearchCapability, resolveExternalSessionBrowseContentSearchSupported } = await externalSessionBrowseModulePromise;
        const projection = createProjection(['codex']);
        const source = { kind: 'codexHome', home: 'user' } as const;
        expect(resolveExternalSessionBrowseContentSearchSupported({ providerId: 'codex', source, projection })).toBe(false);
        expect(resolveExternalSessionBrowseContentSearchCapability({ providerId: 'codex', source, projection })).toBeUndefined();
        const supported = PluginProjectionV2Schema.parse({
            ...projection,
            agentsById: {
                ...projection.agentsById,
                codex: {
                    ...projection.agentsById.codex,
                    externalSessions: {
                        ...projection.agentsById.codex!.externalSessions,
                        sources: [{ ...CODEX_SOURCE_DECLARATION, contentSearch: true }],
                    },
                },
            },
        });
        expect(resolveExternalSessionBrowseContentSearchSupported({ providerId: 'codex', source, projection: supported })).toBe(true);
        const unsupported = PluginProjectionV2Schema.parse({
            ...supported,
            agentsById: {
                ...supported.agentsById,
                codex: {
                    ...supported.agentsById.codex,
                    externalSessions: {
                        ...supported.agentsById.codex!.externalSessions,
                        sources: [{ ...CODEX_SOURCE_DECLARATION, contentSearch: false }],
                    },
                },
            },
        });
        expect(resolveExternalSessionBrowseContentSearchCapability({ providerId: 'codex', source, projection: unsupported })).toBe(false);
        expect(resolveExternalSessionBrowseContentSearchSupported({ providerId: 'codex', source: { kind: 'unknown' }, projection: supported })).toBe(false);
        expect(resolveExternalSessionBrowseContentSearchSupported({ providerId: 'codex', source, projection: { ...supported, generation: 18 } })).toBe(false);
    });

    it('offers resume-only sources only to the remote-session-id picker', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const projection = createProjection(['fx'], new Set(['fx']));

        expect(resolveExternalSessionBrowseSourceOptions({
            providerId: 'fx', profile: null, labelsByKey: {}, projection,
        })).toEqual([]);
        expect(resolveExternalSessionBrowseSourceOptions({
            providerId: 'fx', profile: null, labelsByKey: {}, projection,
            interaction: 'pickRemoteSessionId',
        })).toEqual([
            expect.objectContaining({ source: { kind: 'fxArchive' } }),
        ]);
    });

    it('admits background follow for a currently declared source and refuses an undeclared or unparsable one', async () => {
        const { supportsExternalSessionBackgroundFollow } = await externalSessionBrowseModulePromise;
        const projection = createProjection(['codex']);

        // Observation-backed background follow depends on the linked source
        // still being declared by the current Agent generation. It does NOT
        // depend on `terminalFollow.userRowClassification`, which gates native
        // terminal-mode transcript projection and writes no rows here.
        expect(supportsExternalSessionBackgroundFollow({
            providerId: 'codex',
            source: { kind: 'codexHome', home: 'user' },
            projection,
        })).toBe(true);

        // A source kind the current projection does not declare stays refused.
        expect(supportsExternalSessionBackgroundFollow({
            providerId: 'codex',
            source: { kind: 'claudeConfig', configDir: '/tmp/claude' } as never,
            projection,
        })).toBe(false);

        // A declared kind whose payload violates the declaration stays refused:
        // `home: 'connectedService'` requires `connectedServiceId`.
        expect(supportsExternalSessionBackgroundFollow({
            providerId: 'codex',
            source: { kind: 'codexHome', home: 'connectedService' } as never,
            projection,
        })).toBe(false);

        // A retired Agent generation stays refused.
        const staleProjection = PluginProjectionV2Schema.parse({
            ...projection,
            generation: projection.generation + 1,
        });
        expect(supportsExternalSessionBackgroundFollow({
            providerId: 'codex',
            source: { kind: 'codexHome', home: 'user' },
            projection: staleProjection,
        })).toBe(false);
    });

    it('refuses background follow for a resume-only source while admitting the same source when it is not resume-only', async () => {
        const { supportsExternalSessionBackgroundFollow } = await externalSessionBrowseModulePromise;

        // A resume-only source declares listing plus "resume in Happier" and
        // nothing else. A retained link to one must never expose observation
        // -backed background follow, even though the source kind still parses.
        expect(supportsExternalSessionBackgroundFollow({
            providerId: 'fx',
            source: { kind: 'fxArchive' } as never,
            projection: createProjection(['fx'], new Set(['fx'])),
        })).toBe(false);

        expect(supportsExternalSessionBackgroundFollow({
            providerId: 'fx',
            source: { kind: 'fxArchive' } as never,
            projection: createProjection(['fx']),
        })).toBe(true);
    });

    it.each(['pageTranscript', 'readAfterTranscript'] as const)(
        'withholds background follow when the projected Agent cannot %s',
        async operation => {
            const { supportsExternalSessionBackgroundFollow } = await externalSessionBrowseModulePromise;
            const projection = createProjection(['codex']);
            projection.agentsById.codex.externalSessions!.operations[operation] = false;
            expect(supportsExternalSessionBackgroundFollow({
                providerId: 'codex',
                source: { kind: 'codexHome', home: 'user' },
                projection: PluginProjectionV2Schema.parse(projection),
            })).toBe(false);
        },
    );

    it('resolves a non-bundled auxiliary-only Agent from the daemon projection without static Agent catalog membership', async () => {
        const { listExternalSessionBrowseProviderIds, resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const projection = PluginProjectionV2Schema.parse({
            v: 2,
            generation: 17,
            installedPackagesById: {
                'acme.external-sessions-ui': {
                    id: 'acme.external-sessions-ui',
                    displayName: 'External Sessions UI fixture',
                    version: '1.0.0',
                    enabled: true,
                    source: { kind: 'path', locator: '/plugins/acme-external-sessions-ui' },
                },
            },
            agentsById: {
                'acme-auxiliary-agent': {
                    id: 'acme-auxiliary-agent',
                    title: 'Synthetic External Agent',
                    channel: 'plugin',
                    isBuiltIn: false,
                    providerOwnedEnvironmentKeys: [],
                    externalSessions: {
                        agent: {
                            pluginId: 'acme.external-sessions-ui',
                            localId: 'acme-auxiliary-agent',
                        },
                        generation: 17,
                        operations: {
                            listCandidates: true,
                            resolveLinkIdentity: true,
                            pageTranscript: true,
                            readAfterTranscript: true,
                        },
                        sources: [{
                            sourceKind: 'syntheticArchive',
                            schema: {
                                fields: [{ name: 'kind', kind: 'literal', value: 'syntheticArchive' }],
                            },
                            key: { segments: [{ kind: 'literal', value: 'syntheticArchive' }] },
                            instances: [{ kind: 'default', constants: {} }],
                        }],
                    },
                },
            },
            actionsById: {},
            resourcesById: {},
            settingsById: {},
            familiesById: {},
            diagnostics: [],
        });

        expect(listExternalSessionBrowseProviderIds({ projection }))
            .toEqual(['acme-auxiliary-agent']);
        expect(resolveExternalSessionBrowseSourceOptions({
            providerId: 'acme-auxiliary-agent',
            profile: null,
            labelsByKey: {},
            projection,
        })).toEqual([{
            key: 'acme-auxiliary-agent:syntheticArchive',
            label: 'Synthetic External Agent',
            source: { kind: 'syntheticArchive' },
        }]);
    });

    it('lists browse providers from registered provider behavior order', async () => {
        const { listExternalSessionBrowseProviderIds } = await externalSessionBrowseModulePromise;
        const projection = createProjection(['antigravity', 'claude', 'codex', 'ohMyPi', 'opencode', 'pi']);
        expect(listExternalSessionBrowseProviderIds({ projection }))
            .toEqual(['codex', 'claude', 'ohMyPi', 'opencode', 'antigravity', 'pi']);
    });

    it('fails closed for stale, uninstalled, mismatched, or unavailable projected browse descriptors', async () => {
        const { listExternalSessionBrowseProviderIds } = await externalSessionBrowseModulePromise;
        const valid = createProjection(['pi']);
        const pi = valid.agentsById.pi!;
        const externalSessions = pi.externalSessions!;
        const invalidProjections: PluginProjectionV2[] = [
            {
                ...valid,
                agentsById: {
                    pi: {
                        ...pi,
                        externalSessions: { ...externalSessions, generation: valid.generation + 1 },
                    },
                },
            },
            { ...valid, installedPackagesById: {} },
            {
                ...valid,
                agentsById: {
                    pi: {
                        ...pi,
                        id: 'other-agent',
                    },
                },
            },
            {
                ...valid,
                agentsById: {
                    pi: {
                        ...pi,
                        externalSessions: undefined,
                    },
                },
            },
            {
                ...valid,
                agentsById: {
                    pi: {
                        ...pi,
                        externalSessions: {
                            ...externalSessions,
                            operations: {
                                ...externalSessions.operations,
                                listCandidates: false,
                            },
                        },
                    },
                },
            },
            {
                ...valid,
                agentsById: {
                    pi: {
                        ...pi,
                        externalSessions: {
                            ...externalSessions,
                            operations: {
                                ...externalSessions.operations,
                                resolveLinkIdentity: false,
                            },
                        },
                    },
                },
            },
        ];

        for (const projection of invalidProjections) {
            expect(listExternalSessionBrowseProviderIds({ projection })).toEqual([]);
        }
    });

    it('uses the canonical built-in catalog title when the daemon projection omits a redundant title', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const projection = createProjection(['pi']);
        projection.agentsById.pi = {
            ...projection.agentsById.pi!,
            title: undefined,
        };

        expect(resolveExternalSessionBrowseSourceOptions({
            providerId: 'pi',
            profile: null,
            labelsByKey: {},
            projection,
        })[0]?.label).toBe('Pi');
    });

    it('returns the codex user home and per-profile connected-service sources when codex profiles exist', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const presentation = {
            labelsByKey: {
                [connectedServiceProfileKey({
                    serviceId: buildQualifiedPluginContributionKey({ pluginId: 'happier.agent.codex', localId: 'openai-codex' }),
                    profileId: 'work',
                })]: 'Work Profile',
            },
            settings: { connectedServicesProfileLabelByKey: { 'openai-codex/work': 'Obsolete Settings label' } },
        };
        const input = {
            ...presentation,
            providerId: 'codex',
            profile: {
                connectedServicesV2: [
                    {
                        serviceId: 'openai-codex',
                        profiles: [
                            {
                                profileId: 'work',
                                status: 'connected',
                                kind: null,
                                providerEmail: 'work@example.com',
                                providerAccountId: null,
                                expiresAt: null,
                                lastUsedAt: null,
                                health: null,
                            },
                            {
                                profileId: 'personal',
                                status: 'needs_reauth',
                                kind: null,
                                providerEmail: null,
                                providerAccountId: null,
                                expiresAt: null,
                                lastUsedAt: null,
                                health: null,
                            },
                        ],
                        groups: [],
                    },
                ],
            },
            projection: createProjection(['codex']),
        } satisfies Parameters<typeof resolveExternalSessionBrowseSourceOptions>[0];
        const options = resolveExternalSessionBrowseSourceOptions(input);

        expect(options).toEqual([
            expect.objectContaining({
                key: 'codex:user',
                source: { kind: 'codexHome', home: 'user' },
            }),
            expect.objectContaining({
                key: 'codex:connected-service:openai-codex:work',
                source: { kind: 'codexHome', home: 'connectedService', connectedServiceId: 'openai-codex', connectedServiceProfileId: 'work' },
                detail: 'Work Profile · wo•••@e•••.com',
            }),
        ]);
        const unnamed = resolveExternalSessionBrowseSourceOptions({ ...input, labelsByKey: {} });
        expect(unnamed[1]?.detail).toBe('wo•••@e•••.com');
        const externalProjection = createProjection(['fx']);
        externalProjection.agentsById.fx!.externalSessions!.sources = createProjection(['codex']).agentsById.codex!.externalSessions!.sources;
        const externalOptions = resolveExternalSessionBrowseSourceOptions({ ...input,
            providerId: 'fx', projection: externalProjection, labelsByKey: {} });
        expect(externalOptions.find(option => option.source.home === 'connectedService')?.detail).toBe('wo•••@e•••.com');
    });

    it('distinguishes unnamed connected History sources without exposing profile ids and keeps names stable when another is added', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const profiles = ['profile-b', 'profile-a'].map(profileId => ({ profileId, status: 'connected' as const,
            kind: null, providerEmail: null, providerAccountId: null, expiresAt: null, lastUsedAt: null, health: null }));
        const input = { providerId: 'codex', labelsByKey: {}, projection: createProjection(['codex']),
            profile: { connectedServicesV2: [{ serviceId: 'openai-codex', profiles, groups: [] }] } };
        const details = (entries: typeof profiles) => resolveExternalSessionBrowseSourceOptions({ ...input,
            profile: { connectedServicesV2: [{ serviceId: 'openai-codex', profiles: entries, groups: [] }] } })
            .filter(option => option.source.home === 'connectedService')
            .map(option => ({ key: option.key, detail: option.detail })).sort((a, b) => a.key.localeCompare(b.key));
        const names = details(profiles);
        expect(names).toHaveLength(2);
        expect(names[0]?.detail).not.toBe(names[1]?.detail);
        expect(names.every(name => name.detail?.includes('account') && !name.detail.includes('profile-'))).toBe(true);
        // The Account lists its oldest first; a later one never takes an earlier one's name, whatever its id.
        const added = { ...profiles[0]!, profileId: 'profile-0' };
        expect(details([...profiles, added]).filter(name => !name.key.endsWith('profile-0'))).toEqual(names);
    });

    it('keeps secondary identities in a single-text History source caption for matching account names', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const profiles = ['work', 'personal'].map(profileId => ({ profileId, status: 'connected' as const,
            kind: null, providerEmail: `${profileId}@example.com`, providerAccountId: null,
            expiresAt: null, lastUsedAt: null, health: null }));
        const serviceId = buildQualifiedPluginContributionKey({ pluginId: 'happier.agent.codex', localId: 'openai-codex' });
        const options = resolveExternalSessionBrowseSourceOptions({ providerId: 'codex',
            labelsByKey: Object.fromEntries(profiles.map(({ profileId }) => [connectedServiceProfileKey({ serviceId, profileId }), 'Shared name'])),
            projection: createProjection(['codex']),
            profile: { connectedServicesV2: [{ serviceId: 'openai-codex', profiles, groups: [] }] },
        }).filter(option => option.source.home === 'connectedService');
        expect(options.map(option => option.detail)).toEqual([
            'Shared name · wo•••@e•••.com', 'Shared name · pe•••@e•••.com',
        ]);
    });

    it('returns only the default source when no codex connected-service profiles exist', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const options = resolveExternalSessionBrowseSourceOptions({
            providerId: 'codex',
            profile: { connectedServicesV2: [] },
            labelsByKey: {},
            projection: createProjection(['codex']),
        });

        expect(options).toEqual([
            expect.objectContaining({
                key: 'codex:user',
                source: { kind: 'codexHome', home: 'user' },
            }),
        ]);
    });

    it('replaces the OpenCode managed default with the attach source bound to the active server setting', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const projection = createOpenCodeProjection();
        const resolve = (settings: Readonly<Record<string, unknown>>) => resolveExternalSessionBrowseSourceOptions({
            providerId: 'opencode',
            profile: null,
            labelsByKey: {},
            agentSettings: settings,
            projection,
            activeServerId: 'cloud',
        });

        const managedDefault = { key: 'opencode:default', source: { kind: 'opencodeServer' } };

        expect(resolve({})).toEqual([expect.objectContaining(managedDefault)]);
        // `agentSettingOverride` is an override, not an addition: an admitted
        // operator-configured server REPLACES the managed default so the user is
        // never offered two competing OpenCode endpoints for one server.
        expect(resolve({
            opencodeServerBaseUrl: 'http://127.0.0.1:9999',
            opencodeServerBaseUrlByServerIdV1: { cloud: 'http://127.0.0.1:4096' },
        })).toEqual([
            expect.objectContaining({
                key: 'opencode:opencodeServer:setting:opencodeServerBaseUrl',
                source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096/' },
                detail: 'http://127.0.0.1:4096/',
            }),
        ]);
        // A server the user runs off this machine is a browsable source when it is
        // reached over TLS.
        expect(resolve({
            opencodeServerBaseUrlByServerIdV1: { cloud: 'https://10.0.0.7:4096' },
        })).toEqual([
            expect.objectContaining({
                key: 'opencode:opencodeServer:setting:opencodeServerBaseUrl',
                source: { kind: 'opencodeServer', baseUrl: 'https://10.0.0.7:4096/' },
                detail: 'https://10.0.0.7:4096/',
            }),
        ]);
        // Plaintext `http:` off loopback is refused by the canonical endpoint rule, so
        // the override never materializes and the managed default stands.
        expect(resolve({
            opencodeServerBaseUrlByServerIdV1: { cloud: 'http://10.0.0.7:4096' },
        })).toEqual([expect.objectContaining(managedDefault)]);
        expect(resolve({ opencodeServerBaseUrl: 'nonsense' })).toEqual([
            expect.objectContaining(managedDefault),
        ]);
        expect(resolve({
            opencodeServerBaseUrlByServerIdV1: { cloud: 'https://opencode:secret@example.com' },
        })).toEqual([expect.objectContaining(managedDefault)]);
    });

    it('reads the OpenCode attach source from its plugin record with the selected Home override', async () => {
        const account = createProviderSettingsAccountHarness();
        const serverIdentityId = 'srv_opencode_browse';
        const path = `/v1/account/plugin-settings/${OPENCODE_PLUGIN_MANIFEST.id}`;
        await account.restore({ machines: [], serverIdentityId });
        account.home.answer(account.serverId, path, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: {
                opencodeServerBaseUrl: 'http://127.0.0.1:9999',
                opencodeServerBaseUrlByServerIdV1: { [serverIdentityId]: 'http://127.0.0.1:4096' },
            } } } },
        });
        const pluginId = OPENCODE_PLUGIN_MANIFEST.id;
        const manifest = PluginContributesV2Schema.parse(OPENCODE_PLUGIN_MANIFEST.contributes);
        const declaration = createOpenCodeProjection();
        const projection = PluginProjectionV2Schema.parse({
            ...declaration,
            agentsById: { opencode: { ...declaration.agentsById.opencode, identity: { pluginId, localId: 'opencode' } } },
            settingsById: Object.fromEntries(manifest.settings.map(definition => [
                buildQualifiedPluginContributionKey({ pluginId, localId: definition.id }),
                projectPluginSettingsContributionV2({ pluginId, definition }),
            ])),
        });
        const projectionInputs = publishDaemonMergedProjectionInputs({ projection });
        const hook = await renderHook(() => useExternalSessionBrowseSettings({
            agentId: 'opencode', serverId: account.serverId, projectionInputs,
        }));
        try {
            await vi.waitFor(() => {
                expect(resolveExternalSessionBrowseLockedSource({
                    accountScope: getActiveServerAccountScope(), serverId: account.serverId, providerId: 'opencode',
                    profile: null, labelsByKey: {}, projection, agentSettings: hook.getCurrent().settings,
                })).toEqual({ kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096/' });
            });
        } finally {
            await hook.unmount();
            await account.reset();
        }
    });

    it('resolves provider-owned link ensure extras through registered browse behavior', async () => {
        const { resolveExternalSessionBrowseLinkEnsureRequestExtras } = await externalSessionBrowseModulePromise;

        const extras = resolveExternalSessionBrowseLinkEnsureRequestExtras({
            providerId: 'codex',
            source: { kind: 'codexHome', home: 'user' },
            candidate: {
                details: {
                    source: { kind: 'codexHome', home: 'user', homePath: '/tmp/custom-home' },
                },
            },
        });
        expect(extras).not.toHaveProperty('codexBackendMode');
        expect(extras.source).toEqual({ kind: 'codexHome', home: 'user', homePath: '/tmp/custom-home' });
        expect(extras).not.toHaveProperty('runtimeDescriptorV1');

        expect(resolveExternalSessionBrowseLinkEnsureRequestExtras({
            providerId: 'opencode',
            source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' },
            candidate: { details: {} },
        })).toEqual({});
    });

    it('resolves compatible link sources through registered provider behavior', async () => {
        const { resolveExternalSessionBrowseCompatibleLinkSource } = await externalSessionBrowseModulePromise;

        expect(resolveExternalSessionBrowseCompatibleLinkSource({
            providerId: 'opencode',
            selectedSource: {
                kind: 'opencodeServer',
                baseUrl: 'http://127.0.0.1:4096',
            },
            candidateSource: {
                kind: 'opencodeServer',
                baseUrl: 'http://127.0.0.1:5000',
                directory: '/tmp/other',
            },
        })).toEqual({
            kind: 'opencodeServer',
            baseUrl: 'http://127.0.0.1:4096',
        });

        expect(resolveExternalSessionBrowseCompatibleLinkSource({
            providerId: 'opencode',
            selectedSource: {
                kind: 'opencodeServer',
                baseUrl: 4096,
                directory: { path: '/tmp/repo' },
            },
            candidateSource: {
                kind: 'opencodeServer',
                baseUrl: 'http://127.0.0.1:4096',
                directory: '/tmp/repo',
            },
        })).toEqual({
            kind: 'opencodeServer',
            baseUrl: 'http://127.0.0.1:4096',
            directory: '/tmp/repo',
        });

        expect(resolveExternalSessionBrowseCompatibleLinkSource({
            providerId: 'codex',
            selectedSource: {
                kind: 'codexHome',
                home: 'connectedService',
                connectedServiceId: 'openai-codex',
                connectedServiceProfileId: 'member-a',
                connectedServiceGroupId: 'primary-pool',
            },
            candidateSource: {
                kind: 'codexHome',
                home: 'connectedService',
                connectedServiceId: 'openai-codex',
                connectedServiceProfileId: 'member-b',
                connectedServiceGroupId: 'primary-pool',
                homePath: '/tmp/member-b',
            },
        })).toEqual({
            kind: 'codexHome',
            home: 'connectedService',
            connectedServiceId: 'openai-codex',
            connectedServiceProfileId: 'member-b',
            connectedServiceGroupId: 'primary-pool',
            homePath: '/tmp/member-b',
        });
    });

});

/**
 * An installed Agent's UI declaration is a fact of ONE machine: two machines can
 * hold different versions of the same Agent. The External Sessions browse screen
 * always knows which machine it is browsing — it fetches that machine's daemon
 * projection — so its Agent-declared browse behavior has to come from that same
 * machine. Reading the machine-blind floor here silently renders machine A's
 * declaration while listing machine B's sessions.
 */
describe('external session browse behavior is a per-machine fact', () => {
    const FIRST_MACHINE_ID = 'machine-a';
    const SECOND_MACHINE_ID = 'machine-b';

    afterEach(async () => {
        const { clearProjectedAgentUiBehaviorDescriptors } = await import('@/agents/registry/agentUiBehaviorProjection');
        clearProjectedAgentUiBehaviorDescriptors();
    });

    async function publishBrowseBehavior(
        machineId: string,
        externalSessionsByAgentId: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
    ): Promise<void> {
        const { publishProjectedAgentUiBehaviorDescriptors } = await import('@/agents/registry/agentUiBehaviorProjection');
        publishProjectedAgentUiBehaviorDescriptors({
            machineId,
            descriptorsByAgentId: Object.fromEntries(
                Object.entries(externalSessionsByAgentId).map(([agentId, externalSessions]) => [agentId, {
                    kind: 'plugin.ui.v1',
                    pluginId: 'acme',
                    agentId,
                    version: 1,
                    behavior: { externalSessions },
                }]),
            ),
        });
    }

    it('orders browse Agents by the declaration held by the browsed machine', async () => {
        const { listExternalSessionBrowseProviderIds } = await externalSessionBrowseModulePromise;
        const projection = createProjection(['alpha', 'beta']);

        await publishBrowseBehavior(FIRST_MACHINE_ID, {
            alpha: { browse: { order: 1 } },
            beta: { browse: { order: 2 } },
        });
        await publishBrowseBehavior(SECOND_MACHINE_ID, {
            alpha: { browse: { order: 2 } },
            beta: { browse: { order: 1 } },
        });

        expect(listExternalSessionBrowseProviderIds({ projection, machineId: FIRST_MACHINE_ID }))
            .toEqual(['alpha', 'beta']);
        expect(listExternalSessionBrowseProviderIds({ projection, machineId: SECOND_MACHINE_ID }))
            .toEqual(['beta', 'alpha']);
    });

    it('presents the source options the browsed machine\'s Agent declares', async () => {
        const { resolveExternalSessionBrowseSourceOptions } = await externalSessionBrowseModulePromise;
        const projection = createProjection(['alpha']);

        await publishBrowseBehavior(FIRST_MACHINE_ID, {
            alpha: {
                browse: {
                    sourceOptions: [{
                        key: 'alpha:alphaArchive',
                        labelKey: 'firstMachineLabel',
                        source: { kind: 'alphaArchive' },
                    }],
                },
            },
        });
        await publishBrowseBehavior(SECOND_MACHINE_ID, {
            alpha: {
                browse: {
                    sourceOptions: [{
                        key: 'alpha:alphaArchive',
                        labelKey: 'secondMachineLabel',
                        source: { kind: 'alphaArchive' },
                    }],
                },
            },
        });

        expect(resolveExternalSessionBrowseSourceOptions({
            providerId: 'alpha',
            profile: null,
            labelsByKey: {},
            projection,
            machineId: SECOND_MACHINE_ID,
        }).map((option) => option.label)).toEqual(['secondMachineLabel']);
    });
});
