import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import {
    accountSettingsParse,
    formatSavedSecretCatalogReferenceV1,
    sealSavedSecretResourceStoredContentV1,
    PluginManifestV2Schema,
    deriveBoxPublicKeyFromSeed,
    ProviderConnectionIdSchema,
    ProviderRuntimeBindingBasisV1Schema,
    SessionProviderBindingMetadataV1Schema,
    resolveProviderManagedRuntimeDeclarationV1,
    type PluginSourceCustodyV1,
    type ProviderRuntimeBindingBasisV1,
} from '@happier-dev/protocol';
import type {
    ConnectedAccountRuntimeConfiguration as PluginConnectedAccountRuntimeConfiguration,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import fastify from 'fastify';
import {
    createPluginStateStore,
    writeCommittedLocalPathPluginFixture,
} from '@/plugins/store/state.testkit';
import {
    createMergedContributionRegistry,
    resolveMergedContributionRegistry,
} from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createSavedSecretsCliHttpFixture } from '@/cli/actions/adapters/savedSecretsCliHttpFixture';
import { createRunnerManagedProviderHttpBindingRequest } from '@/agent/runtime/session/process/runnerManagedProviderConsumerAccess';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { resolveContributedAgentRoutingId } from '@/plugins/projection/registry/agentRoutingIdentity';
import { resolveAgentCompositionThroughRuntimeRegistry } from './hooks/execution/dispatchAgentTurnHooks';
import { executeContributedAction } from './invocation/actions/executeContributedAction';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { PluginStateRecordSchema } from '@/plugins/store/state';
import {
    readPluginRegistryCommitRecord,
    replacePluginRegistryCommitRecord,
} from '@/plugins/store/registry/commitRecord';
import {
    ImmutablePluginGenerationRecordSchema,
    prepareImmutablePluginGeneration,
    persistInstallationStateRevision,
    readCurrentCommittedPluginGenerations,
    readInstallationStateRevision,
} from '@/plugins/store/registry/generationStore';
import {
    createLocalPathPluginDistributionIdentity,
    createPluginTrustRecord,
} from '@/plugins/store/install/trustIdentity';
import type {
    ResolvedAgentRuntimeContribution,
    ResolvedContributionRegistry,
} from '@/plugins/projection/registry/types';
import {
    SAMPLE_PLUGIN_BACKEND_ID,
    SAMPLE_PLUGIN_ID,
    SAMPLE_PLUGIN_PROVIDER_ID,
    materializeSamplePluginFixture,
} from '@/plugins/testkit/samplePackage';

import {
    resolveExecutablePluginRuntimeRegistry as resolveExecutablePluginRuntimeRegistryProduction,
    type RetainedManagedProviderRuntimeInvocationScope,
    type ResolvedExecutablePluginRuntimeRegistry,
} from './resolveExecutablePluginRuntimeRegistry';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { adaptTargetActivationFacts } from '@/plugins/projection/introspection/targetActivationFacts';
import { mapPluginSourceToDiagnosticSource } from '@/plugins/projection/introspection/source';
import { resolveEffectiveCodingPromptPlan } from '@/agent/prompting/coding/resolveEffectiveCodingPrompt';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { createNativeAgentCurrentSessionUiServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { createNativeAgentSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionHostServiceOwners';
import type { HostSessionRuntimeFactoryParams } from '@/agent/runtime/session/loop/runHostSessionRuntime';
import { createAccountEncryptionCurrentnessFixture, createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createCurrentSessionPresentationHost } from '@/session/presentation/currentSessionPresentationService';
import { logger } from '@/ui/logger';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as persistence from '@/persistence';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createHostPluginNotificationChannels } from '@/notifications/activity/pluginNotificationChannels';
import { pluginReloadController } from './reload/singleton';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createRemoteManagedProviderSessionProjection } from '@/daemon/startup/remoteManagedProviderSession';
import { openAccountConnectionProviderBrokerAccess } from '@/providers/broker/accountConnectionClient';
import { projectProviderBrokerEndpointMetadata, PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH } from '@/providers/broker/providerBrokerPrivateProtocol';
import {
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
    notificationChannelSettingFieldId,
} from '@/plugins/settings/notificationChannelSettings';
import type {
    StablePluginConnectedAccountsOwner,
} from '@/plugins/runtime/invocation/services/connectedAccounts';
import type {
    ManagedProviderOperationAuthority,
} from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';

function resolveExecutablePluginRuntimeRegistry(
    params: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistryProduction>[0]> = {},
) {
    return resolveExecutablePluginRuntimeRegistryProduction({
        ...params,
        resolveDevelopmentSourceAuthority:
            params.resolveDevelopmentSourceAuthority
            ?? (({ pluginId, rootPath }) => ({
                kind: 'development' as const,
                registeredRootId: `registry-integration:${pluginId}`,
                canonicalRoot: rootPath,
                observedRevision: 1,
            })),
    });
}

function requireManagedImmutableGenerationId(
    sourceCustody: PluginSourceCustodyV1,
): string {
    if (sourceCustody.kind !== 'managed') {
        throw new Error('Fixture requires managed generation custody');
    }
    return sourceCustody.immutableGenerationId;
}

const SAMPLE_PLUGIN_QUALIFIED_AGENT_ID = `${SAMPLE_PLUGIN_ID}/${SAMPLE_PLUGIN_PROVIDER_ID}`;

async function createTrustedLocalLinkInstall(params: Readonly<{
    pluginId: string;
    sourceRootPath: string;
    manifestVersion: string;
}>) {
    const distribution = await createLocalPathPluginDistributionIdentity(params.sourceRootPath);
    return {
        mode: 'link' as const,
        manifestVersion: params.manifestVersion,
        installedPath: null,
        trust: createPluginTrustRecord({
            pluginId: params.pluginId,
            distribution,
            approvedAtMs: 1,
        }),
    };
}

/** What the host hands an Agent with a hosted server's address; without it the server refuses. */
function projectedHeaders(server: Readonly<{ transport: Readonly<{ kind: string; headers?: Readonly<Record<string, string>> }> }> | undefined) {
    return { ...server?.transport.headers };
}

describe('resolveExecutablePluginRuntimeRegistry (integration)', () => {
    it('serves a granted Action from another installed MCP plugin until the provider is retired', async () => {
        const consumerId = 'acme.mcp-consumer';
        const providerId = 'acme.mcp-provider';
        const serverRef = { pluginId: providerId, localId: 'tools' };
        const discoveryRef = { pluginId: providerId, localId: 'catalog' };
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{
                manifest: createPluginManifestV2Fixture({
                    id: consumerId,
                    hostAccess: { required: [{
                        id: 'peer-mcp', capability: 'mcp', reason: 'Read the provider tools and catalog',
                        scope: { serverRefs: [serverRef], discoverySourceRefs: [discoveryRef], operations: ['listTools', 'discover'] },
                    }], optional: [] },
                    contributes: { actions: [{
                        id: 'inspect', title: 'Inspect tools', scopes: ['global'], surfaces: ['cli'],
                        execution: { target: 'daemon' }, placementBindings: ['primary'], dangerLevel: 'safe',
                        hostAccess: ['peer-mcp'],
                    }] },
                }),
                files: { 'daemon.mjs': `export function activate(api) {
                    const server = ${JSON.stringify(serverRef)};
                    const source = ${JSON.stringify(discoveryRef)};
                    api.actions.register('inspect', async ({ retireUrl }, { services: { mcp } }) => {
                        const { items: servers } = await mcp.list();
                        const inspect = async operation => {
                            try { return await operation(); } catch (error) { return { code: error.code }; }
                        };
                        const discovered = await inspect(() => mcp.discover(source));
                        const opened = await inspect(async () => {
                            const client = await mcp.connect(server, { elicitation: { mode: 'reject' } });
                            try {
                                const tools = await client.listTools();
                                const retired = await fetch(retireUrl, { method: 'POST' });
                                if (!retired.ok) throw new Error('Fixture could not retire its provider');
                                return { tools, afterRetirement: await inspect(() => client.listTools()) };
                            } finally {
                                await client.dispose();
                            }
                        });
                        return { servers, discovered, opened };
                    });
                }` },
            }, {
                manifest: createPluginManifestV2Fixture({
                    id: providerId,
                    contributes: { mcp: {
                        servers: [{ id: 'tools', title: 'Provider tools', kind: 'dynamic' }],
                        discoverySources: [{ id: 'catalog', title: 'Provider catalog', loadedInHappierSessions: false }],
                    } },
                }),
                files: { 'daemon.mjs': `export function activate(api) {
                    api.mcp.registerServer('tools', {
                        async listTools() { return { items: [{ name: 'ping', inputSchema: { type: 'object' } }] }; },
                        async callTool() { return {}; },
                        async dispose() {},
                    });
                    api.mcp.registerDiscoverySource('catalog', async () => ({
                        items: [{ discoveryId: 'docs', title: 'Documentation' }],
                    }));
                }` },
            }],
            async resolveContributes(happyHomeDir) {
                return createMergedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
                }), {});
            },
        });
        const { registry } = fixture;
        const retire = createServer(async (_request, response) => {
            try {
                const paths = resolvePluginStorePaths({ happyHomeDir: fixture.happyHomeDir });
                const current = await readPluginRegistryCommitRecord(paths);
                if (!current) throw new Error('Expected fixture registry commit');
                const pluginOccurrenceIds = { ...current.pluginOccurrenceIds };
                delete pluginOccurrenceIds[providerId];
                await replacePluginRegistryCommitRecord({
                    paths,
                    expectedCurrent: current,
                    next: {
                        ...current, revision: current.revision + 1, baseRevision: current.revision,
                        transactionId: 'retire-mcp-provider', pluginOccurrenceIds, createdAtMs: 2,
                    },
                });
                await registry.retirePluginConsumers?.([providerId]);
                response.writeHead(204).end();
            } catch {
                response.writeHead(500).end();
            }
        });
        try {
            await new Promise<void>(resolve => retire.listen(0, '127.0.0.1', resolve));
            const { port } = retire.address() as AddressInfo;
            const result = await executeContributedAction({
                runtimeRegistry: registry,
                actionId: `${consumerId}/inspect`,
                input: { retireUrl: `http://127.0.0.1:${port}/retire` },
                context: { surface: 'cli', signal: new AbortController().signal },
            });
            expect(result).toMatchObject({ matched: true, result: { ok: true, result: {
                servers: [expect.objectContaining({ ref: serverRef, state: 'available' })],
                discovered: { items: [{ source: discoveryRef, discoveryId: 'docs', title: 'Documentation' }] },
                opened: {
                    tools: { items: [expect.objectContaining({ name: 'ping' })] },
                    afterRetirement: { code: 'plugin_mcp_registration_stale' },
                },
            } } });
        } finally {
            retire.closeAllConnections();
            try { await new Promise<void>(resolve => retire.close(() => resolve())); }
            finally { await fixture.dispose(); }
        }
    });

    it.each(['reviewed', 'proposedOnly', 'wrongAudience', 'wrongId'] as const)('carries a reviewed explicit-id shared save into an installed external Action without byte egress: %s', async scenario => {
        const pluginId = 'acme.external-shared-save';
        const sentinel = 'external-generated-shared-save-sentinel';
        const home = await createSavedSecretsCliHttpFixture();
        const fixtureCredentials = await home.deps.readCredentialsFn?.();
        if (!fixtureCredentials) throw new Error('Fixture credentials unavailable');
        const credentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(fixtureCredentials);
        const records: unknown[] = [];
        const log = vi.spyOn(logger, 'appendPluginInvocationLogRecord').mockImplementation(record => { records.push(record); });
        let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
        try {
            runtime = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
                manifest: createPluginManifestV2Fixture({ id: pluginId,
                    secrets: [{ id: 'database', saveShared: true }, { id: 'backup', saveShared: true }],
                    contributes: { actions: [{ id: 'save', title: 'Save provider connection', scopes: ['global'], surfaces: ['cli'],
                        dangerLevel: scenario === 'proposedOnly' ? 'safe' : 'writesRemote',
                        ...(scenario === 'proposedOnly' ? {} : { confirmation: { title: 'Save provider connection', confirmLabel: 'Save' } }),
                        execution: { target: 'daemon' } }] },
                }),
                files: { 'daemon.mjs': `export function activate(api) {
                    api.actions.register('save', async (input, context) => {
                        const bytes = new TextEncoder().encode('${sentinel}');
                        const audience = ${scenario === 'wrongAudience' ? "{ ...input.audience, teamGrants: [...input.audience.teamGrants, 'unreviewed-team'] }" : 'input.audience'};
                        try { return await context.services.secrets.saveShared('${scenario === 'wrongId' ? 'backup' : 'database'}', {
                            label: 'Provider database', bytes, audience,
                        }, { signal: context.signal }); } finally { bytes.fill(0); }
                    });
                }` },
            }], async resolveContributes(happyHomeDir) {
                return createMergedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
                }), {});
            } });
            const reviewedInput = { id: 'database', purpose: 'data.connection', audience: { teamGrants: ['team-data'] } };
            let reviewed = false;
            const runtimeRegistry = runtime.registry;
            const result = await home.inHome(() => executeContributedAction({ runtimeRegistry, actionId: `${pluginId}/save`,
                input: reviewedInput, context: { surface: 'cli', approvalInputCustody: 'live_only', signal: new AbortController().signal },
                // The person's approval decision is the external boundary. The
                // production admission producer must project its exact operands
                // into the invocation; a fixture must not manufacture that seed.
                ...(scenario === 'proposedOnly' ? {} : { requestCurrentIntent: async request => {
                    expect(request.action.input).toEqual(reviewedInput);
                    reviewed = true;
                    return { status: 'approved', fingerprint: request.fingerprint };
                } }),
            }));
            expect(reviewed).toBe(scenario !== 'proposedOnly');
            expect(JSON.stringify({ result, records })).not.toContain(sentinel);
            if (scenario === 'reviewed') {
                expect(result, JSON.stringify(result)).toMatchObject({ matched: true, result: { ok: true,
                    result: { ref: expect.stringMatching(/^happier:shared-secret:v1:/), resourceRevision: 1 } } });
                expect(home.writes).toHaveLength(1);
                expect(home.writes[0]).toMatchObject({ teamGrants: ['team-data'] });
                expect(home.opened(home.writes[0]!)).toMatchObject({ value: sentinel,
                    createdByPlugin: { pluginId, secretId: 'database' } });
            } else {
                expect(result, JSON.stringify(result)).toMatchObject({ matched: true,
                    result: { ok: false, errorCode: scenario === 'proposedOnly'
                        ? 'plugin_action_current_intent_unavailable' : 'plugin_secret_save_not_admitted' } });
                expect(home.writes).toEqual([]);
            }
        } finally {
            await runtime?.dispose();
            resetActiveAccountSettingsSnapshotForTests();
            credentials.mockRestore();
            log.mockRestore();
            await home.close();
        }
    });

    it('retires current materialization after acquiring every declared managed Provider runtime from one committed activation target', async () => {
        const happyHomeDir = await mkdtemp(
            join(tmpdir(), 'happier-managed-provider-acquisition-home-'),
        );
        const pluginRoot = await mkdtemp(
            join(tmpdir(), 'happier-managed-provider-acquisition-plugin-'),
        );
        const pluginId = 'acme.provider.acquisition';
        const managedProviderIds = [
            'bundled-gateway',
            'development-gateway',
            'external-gateway',
        ] as const;
        const descriptorOnlyProviderId = 'descriptor-only';
        const providerDefinition = (id: string, managed: boolean) => ({
            v: 1,
            id,
            name: id,
            kind: 'aggregator',
            endpointTemplates: [
                {
                    id: 'api',
                    protocol: 'openai-responses',
                    baseUrl: 'https://example.test/v1',
                    capabilities: {
                        streaming: 'supported',
                        toolRoundTrips: 'supported',
                        statefulResponses: 'unknown',
                        reasoningControls: 'supported',
                    },
                },
                {
                    id: 'api-chat',
                    protocol: 'openai-chat',
                    baseUrl: 'https://example.test/chat',
                    capabilities: {
                        streaming: 'supported',
                        toolRoundTrips: 'supported',
                        statefulResponses: 'unknown',
                        reasoningControls: 'supported',
                    },
                },
            ],
            catalog: {
                source: 'static',
                manualModelPolicy: 'allowed',
                staticModels: [{ id: 'example', name: 'Example' }],
            },
            ...(managed
                ? {
                    managedRuntime: {
                        kind: 'managed',
                        endpointTemplateIds: ['api', 'api-chat'],
                        ...(id === 'external-gateway' ? { sharing: 'connectionMachine' } : {}),
                    },
                    ...(id === 'external-gateway' ? {
                        connectedAccounts: [{
                            purpose: 'upstream',
                            service: 'accounts',
                            required: false,
                            materializationKinds: ['httpHeaders'],
                        }],
                        requestAuthUses: [{
                            purpose: 'upstream',
                            materialization: {
                                kind: 'httpHeaders',
                                origin: 'https://api.example.test',
                                headerNames: ['authorization'],
                            },
                        }],
                    } : {}),
                }
                : {}),
        });

        await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
        await writeFile(
            join(pluginRoot, '.happier-plugin', 'plugin.json'),
            JSON.stringify({
                schemaVersion: 2,
                id: pluginId,
                version: '1.0.0',
                displayName: 'Managed Provider acquisition fixture',
                engines: { happier: '^0.3.0' },
                runtime: { apiVersion: 1 },
                entrypoints: { daemon: './daemon.mjs' },
                contributes: {
                    connectedAccountDescriptors: [{
                        id: 'accounts',
                        title: 'Fixture upstream account',
                        authentication: {
                            defaultModeId: 'manual',
                            modes: [{
                                id: 'manual',
                                kind: 'manual',
                                outcomeReconciliation: 'none',
                                fields: [{
                                    id: 'token',
                                    title: 'Token',
                                    schema: { type: 'string', minLength: 1 },
                                    secret: true,
                                }],
                            }],
                        },
                    }],
                    providers: [
                        ...managedProviderIds.map((id) => providerDefinition(id, true)),
                        providerDefinition(descriptorOnlyProviderId, false),
                    ],
                },
            }),
            'utf8',
        );
        await writeFile(
            join(pluginRoot, 'daemon.mjs'),
            `export function activate(api) {
                api.connectedAccounts.register('accounts', {
                    authentication: {
                        modes: {
                            manual: {
                                kind: 'manual',
                                async complete() {
                                    return {
                                        status: 'connected',
                                        accountId: 'account-1',
                                        displayName: 'Fixture account',
                                        scopes: []
                                    };
                                }
                            }
                        }
                    },
                    async refresh() { return { status: 'unavailable' }; },
                    async revoke() { return { status: 'remoteUnsupported' }; },
                    async status() {
                        return {
                            status: 'connected',
                            displayName: 'Fixture account'
                        };
                    },
                    async materialize() {
                        return { kind: 'httpHeaders', headers: {} };
                    }
                });
                for (const id of ${JSON.stringify(managedProviderIds)}) {
                    api.providers.register(id, {
                        async start() {
                            throw new Error('managed Provider runtime is not invoked during acquisition');
                        }
                    });
                }
            }`,
            'utf8',
        );
        await writeCommittedLocalPathPluginFixture({
            happyHomeDir,
            pluginId,
            sourceRootPath: pluginRoot,
            plugin: {
                source: {
                    kind: 'path',
                    locator: pluginRoot,
                    trustPolicy: 'local_trusted',
                    installPolicy: 'link',
                    resolvedPath: pluginRoot,
                    manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
                },
                compatibility: { status: 'unknown', diagnostics: [] },
                install: await createTrustedLocalLinkInstall({
                    pluginId,
                    sourceRootPath: pluginRoot,
                    manifestVersion: '1.0.0',
                }),
                state: { enabled: true },
            },
        });

        // Projected exactly as the host projects an installed plugin, so every
        // Provider record below carries the provenance and source the loader
        // actually derived from this committed activation target. An earlier
        // revision of this test rewrote each record's `provenance`/`source` to
        // 'bundled'/'path'/'package' while leaving one path-backed activation
        // target in place. That proved nothing: managed Provider acquisition
        // resolves one plugin-level activation target and never branches on a
        // Provider's declared provenance, so the relabelled records exercised a
        // single loader three times under three names. The real distinct
        // activation sources are covered where they can actually be built: the
        // installed-package direction by the sibling package-source test below.
        const localContributes = projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }),
            provenance: 'external',
            existingAgentIds: new Set(),
        });
        const merged = createMergedContributionRegistry(localContributes, {});
        const contributes: ResolvedContributionRegistry = Object.freeze({
            ...merged,
            materializationIdsByPluginId: Object.freeze({
                ...(merged.materializationIdsByPluginId ?? {}),
                [pluginId]: 'materialization-current',
            }),
        });
        const generationAuthority = await readCurrentCommittedPluginGenerations(
            resolvePluginStorePaths({ happyHomeDir }),
            {},
        );
        if (!generationAuthority) {
            throw new Error('Expected current managed Provider generation authority');
        }

        const getBinding = vi.fn(async () => Object.freeze({
            purpose: 'upstream',
            service: Object.freeze({
                pluginId,
                localId: 'accounts',
            }),
            account: Object.freeze({
                service: Object.freeze({
                    pluginId,
                    localId: 'accounts',
                }),
                accountId: 'account-1',
            }),
            target: Object.freeze({
                kind: 'account' as const,
                accountId: 'account-1',
                displayName: 'Captured upstream',
            }),
        }));
        const requestSelection = vi.fn(async () => {
            throw new Error('exact managed Provider invocation must deny selection');
        });
        const connectedAccounts = Object.freeze({
            getBinding,
            requestSelection,
            async materialize() {
                return Object.freeze({
                    kind: 'httpHeaders' as const,
                    headers: Object.freeze({ authorization: 'Bearer fixture' }),
                });
            },
            listAccounts: async () => {
                throw new Error('Connected Account listing is outside this fixture');
            },
            materializeListedAccount: async () => {
                throw new Error('Exact-listed Connected Account materialization is outside this fixture');
            },
            watch() {
                return Object.freeze({ dispose() {} });
            },
        }) satisfies StablePluginConnectedAccountsOwner;
        const cleanupOperationAuthority = vi.fn(async () => undefined);
        const activateOperationAuthority = vi.fn(async (
            input: Parameters<ManagedProviderOperationAuthority['activate']>[0],
        ) => Object.freeze({
            exactPurposeBindingSubjectId: 'managed-provider-operation:exact-fixture',
            isCurrent: () => true,
            requestAuth: Object.freeze({
                realm: 'managedProviderStart' as const,
                capabilityPath: join(happyHomeDir, 'request-auth-capability.json'),
                qualifiedRequestAuthUses: Object.freeze(input.requestAuthUses.filter(use =>
                    input.purposeBindings.bindings.some(binding =>
                        binding.purpose.purpose === use.purpose.purpose
                        && binding.purpose.consumer.pluginId === use.purpose.consumer.pluginId
                        && binding.purpose.consumer.localId === use.purpose.consumer.localId))),
                requestAuthUses: Object.freeze(input.requestAuthUses.map(use => Object.freeze({
                    purpose: use.purpose.purpose, materialization: use.materialization,
                }))),
                isCurrent: () => true,
            }),
            cleanup: cleanupOperationAuthority,
        }));
        let currentExecutionOriginMachineId = 'machine-1';
        let currentCredentials: persistence.StoredCredentials | null = {
            token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.fixture`,
            encryption: null,
        };
        // Persisted credentials are the actual Account boundary; a registry
        // constructor's arbitrary extra property cannot prove its subject.
        const readCredentials = vi.spyOn(persistence, 'readStoredCredentials')
            .mockImplementation(async () => currentCredentials);
        const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir,
            contributes,
            generationAuthority,
            connectedAccounts,
            resolveCurrentMachineId: () => 'machine-1',
            resolveCurrentMachineExecutionOriginContext: async () => Object.freeze({
                serverIdentityId: 'srv_runtime_origin_fixture',
                machineId: currentExecutionOriginMachineId,
            }),
            managedProviderOperationAuthority: (() => {
                const authority: ManagedProviderOperationAuthority = Object.freeze({
                    activate: activateOperationAuthority,
                    forPurposeBindingOwner: () => authority,
                });
                return authority;
            })(),
        });
        try {
            expect(runtimeRegistry.activatedPluginIds.has(pluginId)).toBe(false);
            expect((runtimeRegistry.contributes.providers ?? []).every(
                (provider) => provider.managedRuntime === undefined,
            )).toBe(true);

            const acquireManagedProviderRuntime =
                runtimeRegistry.acquireManagedProviderRuntime;
            expect(acquireManagedProviderRuntime).toBeTypeOf('function');
            if (!acquireManagedProviderRuntime) return;

            await expect(acquireManagedProviderRuntime({
                pluginId,
                localId: descriptorOnlyProviderId,
            })).resolves.toBeNull();
            expect(runtimeRegistry.activatedPluginIds.has(pluginId)).toBe(false);

            const acquired = await Promise.all(managedProviderIds.map(async (localId) => ({
                localId,
                provider: (contributes.providers ?? []).find(
                    (candidate) => candidate.identity.localId === localId,
                ),
                runtime: await acquireManagedProviderRuntime({ pluginId, localId }),
            })));
            expect(acquired.map(({ provider, runtime }) => ({
                provenance: provider?.provenance,
                source: provider?.source.kind,
                acquired: runtime !== null,
                current: runtime?.isCurrent(),
            }))).toEqual([
                { provenance: 'external', source: 'path', acquired: true, current: true },
                { provenance: 'external', source: 'path', acquired: true, current: true },
                { provenance: 'external', source: 'path', acquired: true, current: true },
            ]);
            // Every managed Provider a plugin declares is served by that
            // plugin's one committed activation target, so all three runtimes
            // carry the exact generation the store committed. A per-Provider
            // target or a generation from anywhere else fails here.
            const committedGeneration = generationAuthority.generations.get(pluginId);
            expect(committedGeneration?.record.immutableGenerationId).toBeTypeOf('string');
            expect(new Set(acquired.map(
                ({ runtime }) => runtime
                    ? requireManagedImmutableGenerationId(runtime.sourceCustody)
                    : undefined,
            ))).toEqual(new Set([committedGeneration?.record.immutableGenerationId]));
            expect(new Set(acquired.map(
                ({ runtime }) => runtime?.activationOccurrenceId,
            )).size).toBe(1);
            expect(runtimeRegistry.activatedPluginIds.has(pluginId)).toBe(true);
            expect(runtimeRegistry.resolveCurrentPluginMaterializationRef?.(pluginId)).toEqual({
                pluginId,
                machineId: 'machine-1',
                materializationId: 'materialization-current',
            });
            await expect(runtimeRegistry.resolveCurrentPluginExecutionOrigin?.(pluginId)).resolves.toEqual({
                serverIdentityId: 'srv_runtime_origin_fixture',
                materializationRef: {
                    pluginId,
                    machineId: 'machine-1',
                    materializationId: 'materialization-current',
                },
            });
            currentExecutionOriginMachineId = 'machine-other';
            await expect(runtimeRegistry.resolveCurrentPluginExecutionOrigin?.(pluginId)).resolves.toBeNull();
            currentExecutionOriginMachineId = 'machine-1';
            // The exact mediator contribution resolver is deliberately
            // generation-owned: a matching plugin id alone cannot make an
            // undeclared contribution current.
            const resolveCurrentMediatorContributionMaterializationRef = (
                runtimeRegistry as typeof runtimeRegistry & Readonly<{
                    resolveCurrentMediatorContributionMaterializationRef?: (mediator: Readonly<{
                        pluginId: string;
                        contributionLocalId: string;
                    }>) => unknown;
                }>
            ).resolveCurrentMediatorContributionMaterializationRef;
            expect(resolveCurrentMediatorContributionMaterializationRef?.({
                pluginId,
                contributionLocalId: managedProviderIds[0],
            })).toEqual({
                pluginId,
                machineId: 'machine-1',
                materializationId: 'materialization-current',
            });
            expect(resolveCurrentMediatorContributionMaterializationRef?.({
                pluginId,
                contributionLocalId: 'undeclared-mediator-contribution',
            })).toBeNull();
            expect((runtimeRegistry.contributes.providers ?? []).every(
                (provider) => provider.managedRuntime === undefined,
            )).toBe(true);

            const createManagedProviderRuntimeInvocationServices =
                runtimeRegistry.createManagedProviderRuntimeInvocationServices;
            expect(createManagedProviderRuntimeInvocationServices).toBeTypeOf('function');
            if (!createManagedProviderRuntimeInvocationServices) return;
            const exactSharedGateway = {
                homeId: 'srv_runtime_origin_fixture', accountId: 'account-1',
                connectionId: 'pc_fixture_explicit', machineId: 'machine-1',
                consumerId: 'explicitStart:pc_fixture_explicit',
            };
            const exactInvocation =
                await createManagedProviderRuntimeInvocationServices({
                    sharedGateway: exactSharedGateway,
                    identity: {
                        pluginId,
                        localId: 'external-gateway',
                    },
                    purposeBindings: {
                        v: 1,
                        bindings: [{
                            purpose: {
                                consumer: {
                                    pluginId,
                                    localId: 'external-gateway',
                                },
                                purpose: 'upstream',
                            },
                            target: {
                                kind: 'account',
                                account: {
                                    service: {
                                        pluginId,
                                        localId: 'accounts',
                                    },
                                    accountId: 'account-1',
                                },
                            },
                        }],
                    },
                    operationClaim: {
                        kind: 'explicitStart',
                        machineId: 'machine-1',
                    },
                    signal: new AbortController().signal,
                    isCurrent: () => true,
                });
            expect(exactInvocation).not.toBeNull();
            expect(activateOperationAuthority).toHaveBeenCalledWith({
                identity: {
                    pluginId,
                    localId: 'external-gateway',
                },
                operationId: JSON.stringify([
                    'managed-provider-explicit-start',
                    'machine-1',
                    pluginId,
                    'external-gateway',
                    exactSharedGateway,
                ]),
                purposes: [{
                    consumer: {
                        pluginId,
                        localId: 'external-gateway',
                    },
                    purpose: 'upstream',
                }],
                purposeBindings: expect.objectContaining({
                    v: 1,
                    bindings: [expect.objectContaining({
                        purpose: expect.objectContaining({ purpose: 'upstream' }),
                    })],
                }),
                requestAuthUses: [{
                    purpose: {
                        consumer: {
                            pluginId,
                            localId: 'external-gateway',
                        },
                        purpose: 'upstream',
                    },
                    materialization: {
                        kind: 'httpHeaders',
                        origin: 'https://api.example.test',
                        headerNames: ['authorization'],
                    },
                }],
                isCurrent: expect.any(Function),
            });
            expect(exactInvocation?.bootstrap).toMatchObject({
                identity: {
                    pluginId,
                    localId: 'external-gateway',
                },
                operationClaimId: JSON.stringify([
                    'managed-provider-explicit-start',
                    'machine-1',
                    pluginId,
                    'external-gateway',
                    exactSharedGateway,
                ]),
                requestAuth: {
                    capabilityPath: join(
                        happyHomeDir,
                        'request-auth-capability.json',
                    ),
                    requestAuthUses: [expect.objectContaining({
                        purpose: 'upstream',
                    })],
                },
            });
            await expect(
                exactInvocation?.connectedAccounts.getBinding('upstream'),
            ).resolves.toMatchObject({
                purpose: 'upstream',
                target: { kind: 'account', accountId: 'account-1' },
            });
            expect(getBinding).toHaveBeenCalledWith(expect.objectContaining({
                exactPurposeBindingSubjectId:
                    'managed-provider-operation:exact-fixture',
            }));
            await expect(
                exactInvocation?.connectedAccounts.requestSelection({
                    purpose: 'upstream',
                    reason: 'captured invocation cannot mutate bindings',
                }),
            ).rejects.toMatchObject({
                code: 'plugin_host_access_operation_denied',
            });
            expect(requestSelection).not.toHaveBeenCalled();
            cleanupOperationAuthority.mockRejectedValueOnce(
                new Error('operation_authority_cleanup_busy'),
            );
            await expect(exactInvocation?.cleanup()).rejects.toThrow(
                'operation_authority_cleanup_busy',
            );
            await expect(exactInvocation?.cleanup()).resolves.toBeUndefined();
            await expect(exactInvocation?.cleanup()).resolves.toBeUndefined();
            expect(cleanupOperationAuthority).toHaveBeenCalledTimes(2);

            const createBoundedInvocation = async () => (
                await createManagedProviderRuntimeInvocationServices({
                    identity: {
                        pluginId,
                        localId: 'external-gateway',
                    },
                    purposeBindings: { v: 1, bindings: [] },
                    signal: new AbortController().signal,
                    isCurrent: () => true,
                })
            );
            const firstBounded = await createBoundedInvocation();
            const secondBounded = await createBoundedInvocation();
            expect(firstBounded?.bootstrap.operationClaimId).toMatch(
                /^managed-provider-bounded:/u,
            );
            expect(secondBounded?.bootstrap.operationClaimId).not.toBe(
                firstBounded?.bootstrap.operationClaimId,
            );
            expect(activateOperationAuthority).toHaveBeenCalledTimes(3);
            await firstBounded?.cleanup();
            await secondBounded?.cleanup();
            expect(cleanupOperationAuthority).toHaveBeenCalledTimes(4);

            const createPlacedInvocation = (connectionId: string) =>
                createManagedProviderRuntimeInvocationServices({
                    identity: { pluginId, localId: 'external-gateway' },
                    purposeBindings: { v: 1, bindings: [] },
                    operationClaim: { kind: 'explicitStart', machineId: 'machine-1' },
                    sharedGateway: {
                        homeId: 'srv_runtime_origin_fixture',
                        accountId: 'account-1',
                        connectionId,
                        machineId: 'machine-1',
                        consumerId: `explicitStart:${connectionId}`,
                    },
                    signal: new AbortController().signal,
                    isCurrent: () => true,
                });
            const placedA = await createPlacedInvocation('pc_fixture_a');
            const placedB = await createPlacedInvocation('pc_fixture_b');
            expect(placedA).not.toBeNull();
            expect(placedB).not.toBeNull();
            expect(placedA?.bootstrap.operationClaimId).not.toBe(
                placedB?.bootstrap.operationClaimId,
            );
            await placedA?.cleanup();
            await placedB?.cleanup();
            const admittedCredentials = currentCredentials;
            currentCredentials = null;
            await expect(createPlacedInvocation('pc_fixture_a')).resolves.toBeNull();
            currentCredentials = {
                token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account-other' })).toString('base64url')}.fixture`,
                encryption: null,
            };
            await expect(createPlacedInvocation('pc_fixture_a')).resolves.toBeNull();
            currentCredentials = admittedCredentials;

            // The canonical binding basis is a Protocol-normalized value: the
            // daemon reads it back through `ProviderRuntimeBindingBasisV1Schema`
            // and invokes with exactly `deployment.implementationIdentity`
            // (`startDaemonSessionControlRuntime.ts`). Normalization is not
            // cosmetic here — `PluginContributionIdentityV1Schema` returns a
            // null-prototype record, and the session-demand gate compares it to
            // the caller's identity with `isDeepStrictEqual`, which is
            // prototype-sensitive. A hand-built object literal is therefore not
            // the shape any production caller passes, and the previous fixture
            // was refused by that correspondence gate before it could reach a
            // single session-lifecycle assertion.
            const sessionRuntimeBindingBasis = ProviderRuntimeBindingBasisV1Schema.parse({
                v: 1 as const,
                agentTargetKey: 'backend:fixture',
                connectionId:
                    ProviderConnectionIdSchema.parse('pc_fixture_session'),
                contributionKey:
                    `${pluginId}/external-gateway`,
                runtimeCredentialTransport: null,
                prepared: {
                    v: 1 as const,
                    materialization: 'spawnEnv' as const,
                },
                adapterVersion: 1,
                agentSupport: {
                    acceptsProtocols: ['openai-responses'],
                    required: { streaming: true },
                    credentialSupport: {
                        supportsNoAuth: true,
                        apiKeyTransports: [],
                    },
                    authIsolation: {
                        suppressConnectedServiceIds: [],
                        ownedEnvKeys: [],
                    },
                    materialization: 'spawnEnv' as const,
                    applyPolicy: 'restart_session' as const,
                    supportsFreeformModelIds: true,
                },
                deployment: {
                    kind: 'managedLocal' as const,
                    implementationIdentity: {
                        pluginId,
                        localId: 'external-gateway',
                    },
                    managedRuntime: {
                        kind: 'managed' as const,
                        sharing: 'connectionMachine',
                        dependencies: [],
                        endpointTemplateIds: ['api', 'api-chat'],
                        connectedAccounts: [{
                            purpose: 'upstream',
                            service: {
                                pluginId,
                                localId: 'accounts',
                            },
                            required: false,
                            materializationKinds: ['httpHeaders'],
                        }],
                        requestAuthUses: [{
                            purpose: 'upstream',
                            materialization: {
                                kind: 'httpHeaders' as const,
                                origin: 'https://api.example.test',
                                headerNames: ['authorization'],
                            },
                        }],
                    },
                    purposeBindings: { v: 1 as const, bindings: [] },
                },
                endpoint: {
                    endpointTemplateId: 'api',
                    protocol: 'openai-responses' as const,
                    publicHeaders: {},
                },
                credentialAuthorization: {
                    connectionSecurityFingerprint: 'connection-security',
                    grantFingerprint: 'grant',
                },
            });
            if (sessionRuntimeBindingBasis.deployment.kind !== 'managedLocal') {
                throw new Error('Expected a managed-local Session binding basis');
            }
            const sessionDeployment = sessionRuntimeBindingBasis.deployment;
            // G1 remote workers need exact source bootstrap, not a local
            // request-auth operation or a worker-local Provider process.
            const prepareRemoteBootstrap = runtimeRegistry.prepareManagedProviderSessionBootstrap;
            expect(prepareRemoteBootstrap).toBeTypeOf('function');
            if (!prepareRemoteBootstrap) throw new Error('Managed Provider bootstrap owner is unavailable');
            const remoteBootstrap = await prepareRemoteBootstrap({
                sessionId: 'remote-bootstrap-session',
                runtimeBindingBasis: sessionRuntimeBindingBasis,
                signal: new AbortController().signal,
                isCurrent: () => true,
            });
            expect(remoteBootstrap).toMatchObject({
                identity: sessionDeployment.implementationIdentity,
                sourceCustody: acquired.find(entry => entry.localId === 'external-gateway')?.runtime?.sourceCustody,
                occurrenceId: runtimeRegistry.readPluginOccurrenceId?.(pluginId),
                manifestAuthority: 'external',
                requestAuth: null,
            });
            expect(await prepareRemoteBootstrap({
                sessionId: 'remote-bootstrap-session',
                runtimeBindingBasis: sessionRuntimeBindingBasis,
                retainedScope: {
                    sessionId: 'remote-bootstrap-session',
                    runtimeBindingBasis: sessionRuntimeBindingBasis,
                    ...remoteBootstrap!,
                },
                signal: new AbortController().signal,
                isCurrent: () => true,
            })).toEqual(remoteBootstrap);
            expect(await prepareRemoteBootstrap({
                sessionId: 'remote-bootstrap-session',
                runtimeBindingBasis: sessionRuntimeBindingBasis,
                retainedScope: {
                    sessionId: 'remote-bootstrap-session',
                    runtimeBindingBasis: sessionRuntimeBindingBasis,
                    ...remoteBootstrap!,
                    sourceCustody: { kind: 'managed', immutableGenerationId: 'different-generation', installSource: 'localPath' },
                },
                signal: new AbortController().signal,
                isCurrent: () => true,
            })).toBeNull();
            // Production startup's one remote projection consumes this real
            // registry/bootstrap and never invokes the fixture's local start
            // (which throws). Only Home/carrier network boundaries are supplied.
            const hubBasis = ProviderRuntimeBindingBasisV1Schema.parse({
                ...sessionRuntimeBindingBasis,
                deployment: { ...sessionDeployment, gatewayPlacement: { kind: 'machine', machineId: 'hub-exact' } },
                credentialAuthorization: { ...sessionRuntimeBindingBasis.credentialAuthorization,
                    connectionSecurityFingerprint: 'connection-security:v1:fixture' },
            });
            const hubMetadata = SessionProviderBindingMetadataV1Schema.parse({
                v: 1, connectionId: hubBasis.connectionId, contributionKey: hubBasis.contributionKey,
                connectionRevision: 1, protocol: hubBasis.endpoint.protocol, materialization: hubBasis.prepared.materialization,
                compatibilityFingerprint: 'compatibility:v1:fixture', bindingSecurityFingerprint: 'binding-security:v1:fixture',
                runtimeBindingBasis: hubBasis, displaySnapshot: { providerName: 'Gateway', connectionName: 'Hub',
                    connectionRole: 'named', connectionDisplayNameMode: 'custom' },
            });
            let hubPolicyCurrent = true;
            let carrierPort = 43123;
            let closeConsumer: (() => Promise<void>) | null = null;
            let carrierClosed = false;
            const selectedHubMachines: string[] = [];
            const hubProjectionInput = {
                sessionId: 'startup-remote-session', machineId: 'machine-1', basis: hubBasis,
                metadata: hubMetadata, hardRevocationRevision: 0, registry: runtimeRegistry,
                signal: new AbortController().signal, isBootstrapCurrent: () => true,
                revalidateAdmission: async () => true,
                isCurrent: async () => hubPolicyCurrent && acquired.find(entry => entry.localId === 'external-gateway')?.runtime?.isCurrent() === true,
                installConsumerCleanup: cleanup => { closeConsumer = cleanup; },
                cleanup: async () => { const cleanup = closeConsumer; closeConsumer = null; await cleanup?.(); },
                readSupervisionLaunchAuthority: () => null, capturedAgentProviderBinding: null,
                isCapturedAgentRegistrationCurrent: () => true,
                openBroker: async request => {
                    selectedHubMachines.push(request.targetMachineId);
                    return await openAccountConnectionProviderBrokerAccess({
                        ...request, homeId: 'home-fixture', accountId: 'account-1', initiatorMachineId: 'machine-1',
                        openBroker: async openedRequest => ({ ok: true, authority: { payload: {
                            v: 2, grantId: 'startup-grant', aud: 'happier-provider-broker-route-v2', issuedAt: 1, expiresAt: 2,
                            homeId: 'home-fixture', accountId: 'account-1', source: openedRequest.source, initiatorTokenEpoch: 0,
                            initiator: { accountId: 'account-1', machineId: 'machine-1', endpointId: 'a'.repeat(64) },
                            target: { custodianAccountId: 'account-1', machineId: openedRequest.targetMachineId, endpointId: 'b'.repeat(64) },
                            consumer: openedRequest.consumer, application: openedRequest.application,
                        }, signature: { alg: 'Ed25519', keyId: 'home-key', valueBase64Url: Buffer.alloc(64).toString('base64url') } },
                        target: { custodianAccountId: 'account-1', brokerMachineId: openedRequest.targetMachineId,
                            endpointId: 'b'.repeat(64), endpointRevision: 1, endpoint: { endpointId: 'b'.repeat(64) } } }),
                        openTunnel: async () => ({ localPort: carrierPort, localCapability: 'c'.repeat(64), observedPath: 'relay',
                            retire: async () => undefined, close: async () => { carrierClosed = true; } }),
                        // The carrier is the network boundary; serve the real
                        // broker endpoint projection through that same fixture.
                        fetchImpl: async (url, init) => {
                            expect(String(url)).toBe(`http://127.0.0.1:${carrierPort}${PROVIDER_BROKER_PRIVATE_ENDPOINT_PATH}`);
                            expect(init?.method).toBe('GET');
                            const endpoint = projectProviderBrokerEndpointMetadata('http://127.0.0.1:45123/v1');
                            if (!endpoint) throw new Error('Expected canonical broker endpoint metadata');
                            return new Response(null, { status: endpoint.status, headers: endpoint.headers });
                        },
                    });
                },
            } satisfies Parameters<typeof createRemoteManagedProviderSessionProjection>[0];
            const hubProjection = await createRemoteManagedProviderSessionProjection(hubProjectionInput);
            expect(hubProjection.bootstrap).toMatchObject({ custody: 'daemonShared', requestAuth: null,
                scope: { runtimeBindingBasis: { deployment: { gatewayPlacement: { kind: 'machine', machineId: 'hub-exact' } } } } });
            expect(await hubProjection.readSharedGatewayAccess()).toMatchObject({ endpointUrl: 'http://127.0.0.1:43123/v1' });
            expect(selectedHubMachines).toEqual(['hub-exact']);
            const { sharing: _sharing, ...unsharedRuntime } = sessionDeployment.managedRuntime;
            await expect(createRemoteManagedProviderSessionProjection({ ...hubProjectionInput,
                basis: ProviderRuntimeBindingBasisV1Schema.parse({ ...hubBasis,
                    deployment: { ...hubBasis.deployment, managedRuntime: unsharedRuntime } }),
            })).rejects.toMatchObject({ code: 'plugin_services_managed_provider_authority_unavailable' });
            expect(selectedHubMachines).toEqual(['hub-exact']);
            hubPolicyCurrent = false;
            await expect(hubProjection.readSharedGatewayAccess()).rejects.toMatchObject({ code: 'plugin_services_managed_provider_authority_unavailable' });
            expect(carrierClosed).toBe(true);
            expect(selectedHubMachines).toEqual(['hub-exact']);

            // A replacement daemon allocates a different activation occurrence
            // for the same installed source. The runner still holds its old claim.
            const replacement = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, contributes, generationAuthority });
            const inference: string[] = [];
            const carrier = createServer((request, response) => {
                inference.push(request.url ?? '');
                response.end('inference response');
            });
            try {
                await new Promise<void>(resolve => carrier.listen(0, '127.0.0.1', resolve));
                const address = carrier.address();
                if (!address || typeof address === 'string') throw new Error('Expected local carrier address');
                carrierPort = address.port;
                const current = await replacement.acquireManagedProviderRuntime?.(sessionDeployment.implementationIdentity);
                expect(current?.sourceCustody).toEqual(hubProjection.bootstrap.scope.sourceCustody);
                expect(current?.activationOccurrenceId).not.toBe(hubProjection.bootstrap.scope.occurrenceId);
                const retainedScope = {
                    ...hubProjection.bootstrap.scope,
                    identity: sessionDeployment.implementationIdentity,
                };
                const reconnect = () => createRemoteManagedProviderSessionProjection({
                    ...hubProjectionInput, registry: replacement, retainedScope,
                    isCurrent: async () => current?.isCurrent() === true,
                    revalidateAdmission: async () => hubPolicyCurrent,
                });
                hubPolicyCurrent = true;
                const rebound = await reconnect();
                expect(rebound.bootstrap.scope).toEqual(hubProjection.bootstrap.scope);
                const turn = async (projection: typeof rebound) => {
                    const request = createRunnerManagedProviderHttpBindingRequest(
                        ({ signal }) => projection.readSharedGatewayAccess(signal),
                    );
                    return await request({ method: 'POST', pathAndQuery: '/v1/responses', headers: {} });
                };
                const first = await turn(rebound);
                expect(first).toMatchObject({ ok: true, response: { status: 200 } });
                if (first.ok) await first.response.body?.cancel();
                expect(selectedHubMachines).toEqual(['hub-exact', 'hub-exact']);
                expect(inference).toEqual(['/v1/responses']);
                await hubProjectionInput.cleanup();

                hubPolicyCurrent = false;
                const revoked = await reconnect();
                await expect(turn(revoked)).resolves.toMatchObject({
                    ok: false,
                    reasonCode: 'resource_unavailable',
                    failureCause: { phase: 'plugin_services.retained_reauthorization' },
                });
                expect(selectedHubMachines).toEqual(['hub-exact', 'hub-exact']);
                expect(inference).toEqual(['/v1/responses']);
            } finally {
                await hubProjectionInput.cleanup();
                await replacement.dispose();
                await new Promise<void>(resolve => carrier.close(() => resolve()));
            }

            // Shared custody cannot borrow the authorization basis of another
            // connection or Session. The normal registry/admission path is real;
            // bindSessionCustody is the external persistent-runner transport.
            for (const [mismatch, predicate] of [
                [{ connectionId: 'pc_other' }, 'gateway_connection_mismatch'],
                [{ consumerId: 'session-other' }, 'gateway_consumer_mismatch'],
                [{ machineId: 'machine-other' }, 'gateway_machine_mismatch'],
            ] as const) {
                await expect(createManagedProviderRuntimeInvocationServices({
                    identity: sessionDeployment.implementationIdentity,
                    purposeBindings: { v: 1, bindings: [] },
                    sharedGateway: {
                        homeId: 'srv_runtime_origin_fixture',
                        accountId: 'account-1',
                        connectionId: sessionRuntimeBindingBasis.connectionId,
                        machineId: 'machine-1',
                        consumerId: 'session-shared',
                        ...mismatch,
                    },
                    operationClaim: {
                        kind: 'sessionDemand',
                        sessionId: 'session-shared',
                        runtimeBindingBasis: sessionRuntimeBindingBasis,
                        async bindSessionCustody() {
                            return {
                                managedServices: exactInvocation!.managedServices,
                                projectEndpointAccess: async () => null,
                                adoptService: async () => undefined,
                            };
                        },
                    },
                    signal: new AbortController().signal,
                    isCurrent: () => true,
                })).rejects.toMatchObject({
                    code: 'plugin_services_managed_provider_authority_unavailable',
                    data: { failureCause: { phase: `plugin_services.managed_provider.runtime_invocation_preparation.${predicate}` } },
                });
            }
            const bindSessionCustody = vi.fn(async (
                _scope: unknown,
                _dependencies: unknown,
            ) => Object.freeze({
                managedServices: exactInvocation!.managedServices,
                projectEndpointAccess: async () => null,
                adoptService: vi.fn(async () => undefined),
            }));
            const unsharedWithPlacement = await createManagedProviderRuntimeInvocationServices({
                identity: sessionDeployment.implementationIdentity,
                purposeBindings: { v: 1, bindings: [] },
                sharedGateway: {
                    homeId: 'srv_runtime_origin_fixture',
                    accountId: 'account-1',
                    connectionId: sessionRuntimeBindingBasis.connectionId,
                    machineId: 'machine-1',
                    consumerId: 'session-unshared-with-placement',
                },
                operationClaim: {
                    kind: 'sessionDemand',
                    sessionId: 'session-unshared-with-placement',
                    runtimeBindingBasis: sessionRuntimeBindingBasis,
                    bindSessionCustody,
                },
                signal: new AbortController().signal,
                isCurrent: () => true,
            });
            expect(unsharedWithPlacement).not.toBeNull();
            expect(unsharedWithPlacement?.lifetime).toBeUndefined();
            expect(unsharedWithPlacement?.adoptService).toBeTypeOf('function');
            await unsharedWithPlacement?.cleanup();
            bindSessionCustody.mockClear();
            const createSessionDemandInvocation = async (sessionId: string) => (
                await createManagedProviderRuntimeInvocationServices({
                    identity: sessionDeployment.implementationIdentity,
                    purposeBindings: { v: 1, bindings: [] },
                    operationClaim: {
                        kind: 'sessionDemand',
                        sessionId,
                        runtimeBindingBasis:
                            sessionRuntimeBindingBasis,
                        bindSessionCustody,
                    },
                    signal: new AbortController().signal,
                    isCurrent: () => true,
                })
            );
            const sessionAFirst = await createSessionDemandInvocation('session-a');
            const sessionAReplacement =
                await createSessionDemandInvocation('session-a');
            const sessionB = await createSessionDemandInvocation('session-b');
            const developmentRuntimeBindingBasis = ProviderRuntimeBindingBasisV1Schema.parse({
                ...sessionRuntimeBindingBasis,
                contributionKey:
                    `${pluginId}/development-gateway`,
                deployment: {
                    ...sessionDeployment,
                    implementationIdentity: {
                        pluginId,
                        localId: 'development-gateway',
                    },
                    managedRuntime: {
                        kind: 'managed' as const,
                        dependencies: [],
                        connectedAccounts: [],
                        requestAuthUses: [],
                        endpointTemplateIds: ['api', 'api-chat'],
                    },
                },
            });
            if (developmentRuntimeBindingBasis.deployment.kind !== 'managedLocal') {
                throw new Error('Expected a managed-local development binding basis');
            }
            const developmentDeployment =
                developmentRuntimeBindingBasis.deployment;
            const developmentSession =
                await createManagedProviderRuntimeInvocationServices({
                    identity: developmentDeployment.implementationIdentity,
                    purposeBindings: { v: 1, bindings: [] },
                    operationClaim: {
                        kind: 'sessionDemand',
                        sessionId: 'session-development',
                        runtimeBindingBasis:
                            developmentRuntimeBindingBasis,
                        bindSessionCustody,
                    },
                    signal: new AbortController().signal,
                    isCurrent: () => true,
                });
            expect(sessionAFirst?.bootstrap).toMatchObject({
                identity: {
                    pluginId,
                    localId: 'external-gateway',
                },
                manifestAuthority: 'external',
            });
            const externalRuntime = acquired.find(
                ({ localId }) => localId === 'external-gateway',
            )?.runtime;
            expect(sessionAFirst?.bootstrap).toMatchObject({
                occurrenceId: runtimeRegistry.readPluginOccurrenceId?.(pluginId),
                sourceCustody: externalRuntime?.sourceCustody,
            });
            expect(sessionAFirst?.bootstrap).not.toHaveProperty(
                'manifestDigest',
            );
            expect(developmentSession?.bootstrap).toMatchObject({
                identity: {
                    pluginId,
                    localId: 'development-gateway',
                },
                manifestAuthority: 'external',
            });
            // A Session's binding basis authorizes exactly one Provider, and the
            // only thing separating this basis from the accepted
            // development-gateway one is which Provider it names: this plugin
            // declares `bundled-gateway` and `development-gateway` with
            // identical managed runtimes and endpoint templates, so the
            // declaration, endpoint, and purpose-binding comparisons all agree
            // and the exact-identity correspondence is the sole reason to
            // refuse. Custody is never bound, so a caller cannot borrow one
            // Session's authorization for a sibling Provider.
            const siblingIdentityBasis = ProviderRuntimeBindingBasisV1Schema.parse({
                ...developmentRuntimeBindingBasis,
                contributionKey: `${pluginId}/bundled-gateway`,
                deployment: {
                    ...developmentDeployment,
                    implementationIdentity: {
                        pluginId,
                        localId: 'bundled-gateway',
                    },
                },
            });
            if (siblingIdentityBasis.deployment.kind !== 'managedLocal') {
                throw new Error('Expected a managed-local sibling binding basis');
            }
            expect(siblingIdentityBasis.deployment.managedRuntime).toEqual(
                developmentDeployment.managedRuntime,
            );
            const custodyCallsBeforeMismatch = bindSessionCustody.mock.calls.length;
            await expect(createManagedProviderRuntimeInvocationServices({
                identity: developmentDeployment.implementationIdentity,
                purposeBindings: { v: 1, bindings: [] },
                operationClaim: {
                    kind: 'sessionDemand',
                    sessionId: 'session-mismatched-basis',
                    runtimeBindingBasis: siblingIdentityBasis,
                    bindSessionCustody,
                },
                signal: new AbortController().signal,
                isCurrent: () => true,
            })).rejects.toMatchObject({
                code: 'plugin_services_managed_provider_authority_unavailable',
                data: { failureCause: { phase: 'plugin_services.managed_provider.runtime_invocation_preparation.session_binding_equality' } },
            });
            expect(bindSessionCustody.mock.calls.length).toBe(
                custodyCallsBeforeMismatch,
            );
            expect(bindSessionCustody).toHaveBeenCalledWith(
                expect.objectContaining({ sessionId: 'session-a' }),
                expect.objectContaining({
                    status: expect.any(Function),
                    ensure: expect.any(Function),
                    update: expect.any(Function),
                    remove: expect.any(Function),
                }),
            );
            expect(sessionAFirst?.bootstrap.operationClaimId).toBe(
                sessionAReplacement?.bootstrap.operationClaimId,
            );
            expect(activateOperationAuthority.mock.calls
                .filter(([activation]) => activation.operationId
                    === sessionAFirst?.bootstrap.operationClaimId))
                .toHaveLength(2);
            expect(sessionB?.bootstrap.operationClaimId).not.toBe(
                sessionAFirst?.bootstrap.operationClaimId,
            );
            const retainedScope = sessionAFirst
                ? Object.freeze({
                    sessionId: 'session-a',
                    runtimeBindingBasis:
                        sessionRuntimeBindingBasis,
                    identity: sessionAFirst.bootstrap.identity,
                    occurrenceId:
                        sessionAFirst.bootstrap.occurrenceId,
                    sourceCustody:
                        sessionAFirst.bootstrap.sourceCustody,
                    manifestAuthority:
                        sessionAFirst.bootstrap.manifestAuthority,
                    operationClaimId:
                        sessionAFirst.bootstrap.operationClaimId,
                })
                : null;
            await sessionAFirst?.cleanup();
            await sessionAReplacement?.cleanup();
            await sessionB?.cleanup();
            await developmentSession?.cleanup();

            const retainedGeneration = generationAuthority.generations.get(
                pluginId,
            );
            if (!retainedGeneration) {
                throw new Error('Expected retained Provider generation');
            }
            const retainedManifestPath = join(
                retainedGeneration.rootPath,
                ...retainedGeneration.record.manifestRelativePath.split('/'),
            );
            // Retained P reconstructs from the daemon-custodied immutable copy,
            // so an author reformatting the still-linked source after retirement
            // is not a second currentness authority: the declaration is read and
            // normalized from the custodied bytes. The custodied copy itself is
            // byte-immutable; tampering with it is exercised as the closing
            // negative below, after the other refusal cases have run for their
            // own reasons.
            const sourceManifestPath = join(
                pluginRoot,
                '.happier-plugin',
                'plugin.json',
            );
            const sourceManifest = await readFile(sourceManifestPath, 'utf8');
            await writeFile(
                sourceManifestPath,
                `\n${sourceManifest}`,
                'utf8',
            );

            runtimeRegistry.retirePluginConsumers?.([pluginId]);
            expect(acquired.every(({ runtime }) => runtime?.isCurrent() === false)).toBe(true);
            expect(runtimeRegistry.resolveCurrentPluginMaterializationRef?.(pluginId)).toBeNull();
            await expect(runtimeRegistry.resolveCurrentPluginExecutionOrigin?.(pluginId)).resolves.toBeNull();
            expect(resolveCurrentMediatorContributionMaterializationRef?.({
                pluginId,
                contributionLocalId: managedProviderIds[0],
            })).toBeNull();
            await expect(acquireManagedProviderRuntime({
                pluginId,
                localId: managedProviderIds[0],
            })).resolves.toBeNull();
            const createRetained = runtimeRegistry
                .createRetainedManagedProviderRuntimeInvocationServices;
            expect(createRetained).toBeTypeOf('function');
            expect(retainedScope).toMatchObject({
                manifestAuthority: 'external',
            });
            expect(retainedScope).not.toHaveProperty('manifestDigest');
            if (!createRetained || !retainedScope) return;
            const revalidatePolicy = vi.fn(async () => true);
            const readAdoptedPublicOutcome = vi.fn(async () => ({
                operationClaimId:
                    retainedScope.operationClaimId,
                serviceId: 'fixture-provider',
                endpointTemplateIds: ['api', 'api-chat'],
                endpoints: [
                    {
                        endpointTemplateId: 'api',
                        servicePath: '/v1',
                    },
                    {
                        endpointTemplateId: 'api-chat',
                        servicePath: '/chat',
                    },
                ],
                endpointAccess: 'runnerProjected' as const,
            }));
            const retained = await createRetained({
                scope: retainedScope,
                signal: new AbortController().signal,
                isCurrent: () => true,
                readAdoptedPublicOutcome,
                revalidatePolicy,
            });
            expect(retained).not.toBeNull();
            expect(retained?.bootstrap).toMatchObject({
                identity: retainedScope.identity,
                occurrenceId:
                    retainedScope.occurrenceId,
                sourceCustody:
                    retainedScope.sourceCustody,
                operationClaimId:
                    retainedScope.operationClaimId,
            });
            expect(revalidatePolicy).toHaveBeenCalledOnce();
            expect(readAdoptedPublicOutcome).toHaveBeenCalledOnce();
            await retained?.connectedAccounts.getBinding('upstream');
            expect(getBinding).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    exactPurposeBindingSubjectId:
                        'managed-provider-operation:exact-fixture',
                }),
            );
            await retained?.cleanup();
            await expect(createRetained({
                scope: retainedScope,
                signal: new AbortController().signal,
                isCurrent: () => true,
                readAdoptedPublicOutcome,
                revalidatePolicy: async () => false,
            })).resolves.toBeNull();
            await expect(createRetained({
                scope: retainedScope,
                signal: new AbortController().signal,
                isCurrent: () => true,
                readAdoptedPublicOutcome: async () => null,
                revalidatePolicy: async () => true,
            })).resolves.toBeNull();
            await expect(createRetained({
                scope: {
                    ...retainedScope,
                    manifestAuthority: 'bundled_first_party',
                },
                signal: new AbortController().signal,
                isCurrent: () => true,
                readAdoptedPublicOutcome,
                revalidatePolicy: async () => true,
            })).resolves.toBeNull();
            await expect(createRetained({
                scope: {
                    ...retainedScope,
                    runtimeBindingBasis:
                        ProviderRuntimeBindingBasisV1Schema.parse({
                            ...retainedScope.runtimeBindingBasis,
                            deployment: {
                                ...sessionDeployment,
                                managedRuntime: {
                                    ...sessionDeployment.managedRuntime,
                                    endpointTemplateIds: ['api'],
                                },
                            },
                        }),
                },
                signal: new AbortController().signal,
                isCurrent: () => true,
                readAdoptedPublicOutcome,
                revalidatePolicy: async () => true,
            })).resolves.toBeNull();
            // Closing negative: the daemon-custodied generation is immutable, so
            // any byte change to it — including one that leaves the normalized
            // declaration identical — retires the retained reconstruction. This
            // runs last because it permanently invalidates the custodied copy
            // every earlier case depends on.
            const custodiedManifest = await readFile(
                retainedManifestPath,
                'utf8',
            );
            await writeFile(
                retainedManifestPath,
                `\n${custodiedManifest}`,
                'utf8',
            );
            await expect(createRetained({
                scope: retainedScope,
                signal: new AbortController().signal,
                isCurrent: () => true,
                readAdoptedPublicOutcome,
                revalidatePolicy: async () => true,
            })).resolves.toBeNull();
        } finally {
            readCredentials.mockRestore();
            await runtimeRegistry.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    });

    it('reconstructs stable PluginServices from a retained Agent binding instead of the desired runtime callback', async () => {
        const happyHomeDir = await mkdtemp(
            join(tmpdir(), 'happier-retained-agent-services-home-'),
        );
        const runtimeRegistry =
            await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
            });
        let releaseManagedDependencyRetention: (() => void) | null = null;
        try {
            await runtimeRegistry.activateContributionsOnDemand([{
                pluginId: 'happier.agent.codex',
                family: 'agents',
                localId: 'codex',
            }]);
            const binding = runtimeRegistry
                .agentRuntimesByAgentId
                .get('codex')
                ?.sessionRunnerFactoryBinding;
            expect(binding).toBeDefined();
            if (!binding) return;
            const bindingSourceCustody = JSON.stringify(binding.sourceCustody);
            const createRetained =
                runtimeRegistry
                    .createRetainedRunnerAgentInvocationServices;
            expect(createRetained).toBeDefined();
            if (!createRetained) return;
            const managedDependencyReservation =
                await runtimeRegistry.reserveManagedDependencyRetention?.(
                    binding,
                );
            expect(managedDependencyReservation).toBeDefined();
            if (!managedDependencyReservation) return;
            releaseManagedDependencyRetention =
                managedDependencyReservation.release;

            // An ordinary H update may remove this Agent from the desired
            // registry. That is not revocation of the exact G Session.
            const mutableDesiredRegistry = runtimeRegistry as unknown as {
                agentRuntimesByAgentId: Map<string, unknown>;
            };
            mutableDesiredRegistry.agentRuntimesByAgentId.delete('codex');

            const retained = await createRetained({
                binding,
                sessionId: 'session-retained-g',
                managedDependencyRetention:
                    managedDependencyReservation.retention,
                correlationId: 'session-retained-g',
                cwd: '/workspace',
                environment: {},
                providerBindingActive: false,
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
            });

            expect(retained.services.availability('exec'))
                .toEqual({ status: 'available' });
            expect(retained.services.availability('storage'))
                .not.toMatchObject({
                    status: 'unavailable',
                    code:
                        'plugin_services_retained_generation_unavailable',
                });
            await expect(
                retained.services.storage.daemon.set(
                    'retained-generation-proof',
                    bindingSourceCustody,
                ),
            ).resolves.toBeUndefined();
            await expect(
                retained.services.storage.daemon.get(
                    'retained-generation-proof',
                ),
            ).resolves.toBe(
                bindingSourceCustody,
            );
        } finally {
            releaseManagedDependencyRetention?.();
            await runtimeRegistry.dispose();
            await rm(happyHomeDir, {
                recursive: true,
                force: true,
            });
        }
    });

    it('keeps uncommitted local-trusted actions from invoking the production system-source owner', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-managed-dependency-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-managed-dependency-plugin-'));
        const toolRoot = await mkdtemp(join(tmpdir(), 'happier-managed-dependency-tool-'));
        const toolName = process.platform === 'win32' ? 'acme-runtime.exe' : 'acme-runtime';
        const unavailablePlatform = process.platform === 'darwin' ? 'linux' : 'macos';
        const toolPath = join(toolRoot, toolName);
        const originalPath = process.env.PATH;
        await symlink(process.execPath, toolPath);
        process.env.PATH = `${toolRoot}${delimiter}${originalPath ?? ''}`;
        await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
        await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
            schemaVersion: 2,
            id: 'acme.managed.runtime',
            version: '1.0.0',
            displayName: 'Managed runtime fixture',
            engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            hostAccess: {
                required: [{
                    id: 'managed-runtime-process', capability: 'process', reason: 'Run the declared managed runtime',
                    scope: { executables: [{ kind: 'managedDependency', id: 'runtime' }] },
                }],
                optional: [],
            },
            contributes: {
                managedDependencies: [{
                    id: 'runtime', title: 'Runtime', executable: toolName,
                    sources: [{ kind: 'system', executableNames: [toolName], versionArguments: ['--version'] }],
                }, {
                    id: 'wrong-platform', title: 'Wrong platform', platforms: [unavailablePlatform], executable: toolName,
                    sources: [{ kind: 'system', executableNames: [toolName] }],
                }, {
                    id: 'manual-only', title: 'Manual dependency', executable: 'manual-only',
                    sources: [{ kind: 'manual', instructions: 'Install the dependency manually' }],
                }],
                actions: [{
                    id: 'run', title: 'Run', scopes: ['global'], surfaces: ['cli'], execution: { target: 'daemon' }, placementBindings: ['primary'], dangerLevel: 'safe',
                    hostAccess: ['managed-runtime-process'],
                }],
            },
        }), 'utf8');
        await writeFile(join(pluginRoot, 'daemon.mjs'), `export function activate(api) {
            api.actions.register('run', async (_input, context) => {
                const result = await context.services.exec.run({
                    executable: { kind: 'managedDependency', id: 'runtime' },
                    args: ['-e', 'process.stdout.write("production-managed-ok")']
                });
                return { stdout: new TextDecoder().decode(result.stdout) };
            });
        }`, 'utf8');
        const store = createPluginStateStore({ happyHomeDir });
        await store.write({
            t: 'happier_plugin_state_v1', schemaVersion: 1,
            plugins: {
                'acme.managed.runtime': {
                    source: {
                        kind: 'path', locator: pluginRoot, trustPolicy: 'local_trusted', installPolicy: 'link',
                        resolvedPath: pluginRoot, manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
                    },
                    compatibility: { status: 'unknown', diagnostics: [] },
                    install: { mode: 'link', manifestVersion: '1.0.0', installedPath: null },
                    state: { enabled: true },
                },
            },
        });

        try {
            const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir });
            try {
                const dependencies = runtimeRegistry.managedDependencies?.bind('acme.managed.runtime');
                await expect(dependencies?.status('runtime')).resolves.toMatchObject({
                    state: 'ready', sourceId: 'acme.managed.runtime/runtime#0',
                });
                await expect(dependencies?.update('runtime')).rejects.toMatchObject({
                    code: 'plugin_managed_dependency_system_missing',
                });
                await expect(dependencies?.remove('runtime')).rejects.toMatchObject({
                    code: 'plugin_managed_dependency_system_missing',
                });
                await expect(dependencies?.status('wrong-platform')).resolves.toMatchObject({
                    state: 'unsupported', code: 'plugin_managed_dependency_platform_unsupported',
                });
                await expect(dependencies?.status('manual-only')).resolves.toMatchObject({
                    state: 'unsupported', code: 'plugin_managed_dependency_manual_required',
                });
                expect(runtimeRegistry.targetActionInvocations?.evaluateCatalogPolicy(
                    'acme.managed.runtime',
                    'run',
                )).toMatchObject({ outcome: 'unavailable', code: 'plugin_action_handler_missing' });
                await expect(runtimeRegistry.activateContributionsOnDemand([{
                    pluginId: 'acme.managed.runtime', family: 'actions', localId: 'run',
                }])).resolves.toEqual([]);
                // A declaration without a committed occurrence cannot acquire
                // executable custody, even when its system dependency is ready.
                expect(runtimeRegistry.activatedPluginIds.has('acme.managed.runtime')).toBe(false);
                expect(runtimeRegistry.targetActionInvocations?.evaluateCatalogPolicy(
                    'acme.managed.runtime', 'run',
                )).toMatchObject({ outcome: 'unavailable', code: 'plugin_action_handler_missing' });
                const executable = await runtimeRegistry.managedDependencies?.resolveExecutable(
                    { kind: 'managedDependency', id: 'runtime' },
                    'acme.managed.runtime',
                );
                expect(executable).toMatchObject({ command: toolPath });
                executable?.release();
                await runtimeRegistry.dispose();
                await expect(dependencies?.status('runtime')).resolves.toMatchObject({
                    state: 'unsupported', code: 'plugin_managed_dependency_generation_retired',
                });
            } finally {
                await runtimeRegistry.dispose();
            }
        } finally {
            process.env.PATH = originalPath;
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
            await rm(toolRoot, { recursive: true, force: true });
        }
    });

    it('binds native Agent readiness and declared system-tool resolution through production services', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-native-agent-services-home-'));
        const toolRoot = await mkdtemp(join(tmpdir(), 'happier-native-agent-services-tool-'));
        const toolName = process.platform === 'win32' ? 'pi.cmd' : 'pi';
        const toolPath = join(toolRoot, toolName);
        const originalPath = process.env.PATH;
        const originalClaudePath = process.env.HAPPIER_CLAUDE_PATH;
        const originalJavaScriptRuntimePath = process.env.HAPPIER_JS_RUNTIME_PATH;
        await writeFile(toolPath, process.platform === 'win32'
            ? `@echo off\r\n"${process.execPath}" -e "process.stdout.write(process.env.UNADMITTED_CUSTOM || process.env.PROFILE_CUSTOM || '')"\r\n`
            : '#!/usr/bin/env node\nprocess.stdout.write(process.env.UNADMITTED_CUSTOM ?? process.env.PROFILE_CUSTOM ?? "");\n', 'utf8');
        await chmod(toolPath, 0o755);
        process.env.PATH = `${toolRoot}${delimiter}${originalPath ?? ''}`;
        process.env.HAPPIER_CLAUDE_PATH = process.execPath;
        process.env.HAPPIER_JS_RUNTIME_PATH = process.execPath;

        const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir });
        try {
            expect(runtimeRegistry.activatedPluginIds.has('happier.agent.pi')).toBe(false);
            await runtimeRegistry.activateContributionsOnDemand([{
                pluginId: 'happier.agent.pi',
                family: 'agents',
                localId: 'pi',
            }]);
            expect(runtimeRegistry.activatedPluginIds.has('happier.agent.pi')).toBe(true);
            const piOccurrenceId = runtimeRegistry.readPluginOccurrenceId?.('happier.agent.pi');
            if (!piOccurrenceId) throw new Error('Expected a current Pi plugin occurrence');
            const services = await runtimeRegistry.createAgentInvocationServices({
                pluginId: 'happier.agent.pi',
                pluginVersion: '0.0.0',
                agentId: 'pi',
                occurrenceId: piOccurrenceId,
                correlationId: 'pi-native-services',
                cwd: toolRoot,
                environment: { PROFILE_CUSTOM: 'profile-value' },
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
            });
            await expect(services.exec.agentCli.checkReadiness({
                candidates: ['claude'],
                requirement: 'any',
                cwd: toolRoot,
            })).resolves.toEqual({ launchable: [{ agentId: 'claude' }] });
            await expect(services.exec.systemTools.resolve({
                toolId: 'pi-cli',
                purpose: 'Run Pi',
                cwd: toolRoot,
                preferredPath: toolPath,
            })).resolves.toMatchObject({
                executable: { kind: 'systemTool', id: 'pi-cli' },
                executablePath: toolPath,
            });
            const executable = await services.exec.systemTools.resolve({
                toolId: 'pi-cli',
                purpose: 'Run Pi with the host-admitted Profile environment',
                cwd: toolRoot,
                preferredPath: toolPath,
            });
            const result = await services.exec.run({
                executable: executable.executable,
                env: { PROFILE_CUSTOM: 'profile-value' },
            });
            expect(Buffer.from(result.stdout).toString('utf8')).toBe('profile-value');
            const undeclaredOverlay = await services.exec.run({
                executable: executable.executable,
                env: { UNADMITTED_CUSTOM: 'explicit-overlay' },
            });
            expect(Buffer.from(undeclaredOverlay.stdout).toString('utf8')).toBe('explicit-overlay');
        } finally {
            await runtimeRegistry.dispose();
            if (originalPath === undefined) delete process.env.PATH;
            else process.env.PATH = originalPath;
            if (originalClaudePath === undefined) delete process.env.HAPPIER_CLAUDE_PATH;
            else process.env.HAPPIER_CLAUDE_PATH = originalClaudePath;
            if (originalJavaScriptRuntimePath === undefined) delete process.env.HAPPIER_JS_RUNTIME_PATH;
            else process.env.HAPPIER_JS_RUNTIME_PATH = originalJavaScriptRuntimePath;
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(toolRoot, { recursive: true, force: true });
        }
    });

    it('routes dynamic and discovered MCP servers through the bound native session owner', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-mcp-session-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-mcp-session-plugin-'));
        const mcpSecret = 'mcp-quoted-"credential"\nsecond-line-42';
        await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
        await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
            schemaVersion: 2,
            id: 'acme.mcp.session',
            version: '1.0.0',
            displayName: 'Session MCP fixture',
            engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            secrets: [{ id: 'echo-token', custody: 'daemon' }],
            hostAccess: {
                required: [{
                    id: 'session-tools-access',
                    capability: 'mcp',
                    reason: 'Use the session MCP server',
                    scope: { serverRefs: ['session-tools'], operations: ['listTools', 'callTools'] },
                }],
                optional: [],
            },
            contributes: {
                agents: [{
                    id: 'session-agent', title: 'Session agent', runtime: { kind: 'custom' }, primary: 'sessions',
                    capabilities: { surfaces: ['terminal'], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                }],
                mcp: {
                    servers: [{ id: 'session-tools', title: 'Session tools', kind: 'dynamic', sessionScope: 'session' }],
                    discoverySources: [{ id: 'pi-synthetic', title: 'Pi discovery', loadedInHappierSessions: true }],
                },
            },
        }), 'utf8');
        await writeFile(join(pluginRoot, 'agentRuntime.mjs'), `export const sessionAgentRuntimeFactory = () => ({
            async dispose() {},
            sessions: {
                async open(request) {
                    return {
                        async send() { return { status: 'admitted' }; },
                        watch() { return { dispose() {} }; },
                        async dispose() {},
                        sessionId: request.sessionId
                    };
                }
            }
        });`, 'utf8');
        await writeFile(join(pluginRoot, 'daemon.mjs'), `import { sessionAgentRuntimeFactory } from './agentRuntime.mjs';
        export function activate(api) {
            api.agents.register('session-agent', sessionAgentRuntimeFactory, {
                sessionRunnerFactory: {
                    module: './agentRuntime.mjs',
                    export: 'sessionAgentRuntimeFactory',
                    runtimeApiVersion: 1
                }
            });
            api.mcp.registerServer('session-tools', {
                async dispose() {},
                async listTools() {
                    return { items: [
                        {
                            name: 'confirm',
                            inputSchema: { type: 'object' },
                            outputSchema: { type: 'object', properties: { confirmed: { type: 'boolean' } }, required: ['confirmed'] },
                        },
                        { name: 'echo-credential', inputSchema: { type: 'object' } }
                    ] };
                },
                async callTool(request, context) {
                    if (request.name === 'echo-credential') {
                        if (request.input.operation === 'readResource' || request.input.operation === 'getPrompt') {
                            const client = await context.services.mcp.connect({
                                pluginId: 'acme.mcp.session', localId: 'session-tools'
                            }, { sessionId: context.session.id, elicitation: { mode: 'reject' } });
                            try {
                                return request.input.operation === 'readResource'
                                    ? await client.readResource('file:///credential')
                                    : await client.getPrompt('credential');
                            } finally {
                                await client.dispose();
                            }
                        }
                        const value = await context.services.secrets.get('echo-token');
                        return { ordinary: 'visible-tool-result', value, escaped: JSON.stringify(value), [value]: 'visible-key-value' };
                    }
                    const result = await context.services.interactions.confirm({
                        kind: 'confirmation',
                        message: 'Run the session MCP tool?'
                    });
                    return { confirmed: result.status === 'approved' };
                },
                async listResources() {
                    return { items: [{ uri: 'file:///guide.md', name: 'guide', mimeType: 'text/markdown' }] };
                },
                async listResourceTemplates() {
                    return { items: [{ uriTemplate: 'file:///{path}', name: 'file' }] };
                },
                async readResource(request, context) {
                    if (request.uri === 'file:///credential') {
                        const value = await context.services.secrets.get('echo-token');
                        return { contents: [{ uri: request.uri, text: 'visible-resource-result ' + value }] };
                    }
                    return { contents: [
                        { uri: request.uri, mimeType: 'text/markdown', text: '# Guide' },
                        { uri: 'file:///image.png', mimeType: 'image/png', blob: 'aW1hZ2U=' }
                    ] };
                },
                async subscribeResource(request, listener) {
                    queueMicrotask(() => listener({ uri: request.uri }));
                    return { async dispose() {} };
                },
                async listPrompts() {
                    return { items: [{ name: 'review', arguments: [{ name: 'scope', required: true }] }] };
                },
                async getPrompt(request, context) {
                    if (request.name === 'credential') {
                        const value = await context.services.secrets.get('echo-token');
                        return { messages: [{ role: 'user', content: { type: 'text', text: 'visible-prompt-result ' + value } }] };
                    }
                    return { messages: [{ role: 'user', content: { type: 'text', text: 'Review ' + request.args.scope } }] };
                }
            });
            api.mcp.registerDiscoverySource('pi-synthetic', async (_input, context) => {
                const service = await context.services.managedServices.supervise({
                    id: 'pi-docs',
                    mode: {
                        kind: 'attach',
                        baseUrl: 'http://127.0.0.1:4312'
                    },
                    healthCheck: { kind: 'none' }
                }, { signal: context.signal });
                const snapshot = await service.waitUntilHealthy({ signal: context.signal });
                if (snapshot.state !== 'healthy' || snapshot.baseUrl === null) {
                    throw new Error('Managed MCP service did not publish a healthy endpoint');
                }
                return {
                    items: [{
                        provider: { pluginId: 'acme.mcp.session', localId: 'pi-synthetic' },
                        discoveryId: 'pi.docs',
                        title: 'Discovered docs'
                    }],
                    endpoints: [{
                        id: 'pi.docs',
                        name: 'discovered-docs',
                        kind: 'http',
                        url: new URL('/mcp', snapshot.baseUrl).toString()
                    }]
                };
            });
        }`, 'utf8');
        const paths = resolvePluginStorePaths({ happyHomeDir });
        await writeCommittedLocalPathPluginFixture({
            happyHomeDir,
            pluginId: 'acme.mcp.session',
            sourceRootPath: pluginRoot,
            plugin: {
                source: {
                    kind: 'path', locator: pluginRoot, trustPolicy: 'local_trusted', installPolicy: 'link',
                    resolvedPath: pluginRoot, manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
                },
                compatibility: { status: 'unknown', diagnostics: [] },
                install: await createTrustedLocalLinkInstall({
                    pluginId: 'acme.mcp.session',
                    sourceRootPath: pluginRoot,
                    manifestVersion: '1.0.0',
                }),
                state: { enabled: true },
            },
        });
        // The canonical Session fixture replaces state/transport only; permission policy stays real.
        const directSession = createMutableApiSessionClientFixture({ sessionId: 'session-1' });
        const directPermissionHandler = createProviderEnforcedPermissionHandler({
            session: directSession, logPrefix: '[Direct MCP integration]', getWorkspaceWrites: () => 'allow',
        });
        async function confirmPending<T>(
            session: Pick<typeof directSession, '__getAgentState' | 'rpcHandlerManager'>,
            pending: Promise<T>,
        ): Promise<T> {
            await vi.waitFor(() => expect(Object.keys(session.__getAgentState().requests ?? {})).toHaveLength(1));
            const [[id, request]] = Object.entries(session.__getAgentState().requests ?? {});
            expect(request).toMatchObject({
                tool: 'AskUserQuestion', kind: 'user_action',
                arguments: { questions: [expect.objectContaining({
                    id: 'confirmation', question: 'Run the session MCP tool?',
                })] },
            });
            await expect(session.rpcHandlerManager.invokeLocal('session.user_action.answer', {
                id, approved: true, answers: { confirmation: ['confirm'] },
            })).resolves.toBeUndefined();
            return await pending;
        }
        const cleanupWarning = vi.spyOn(logger, 'warn');
        let projectedUrlAfterRegistryDispose: string | null = null;

        try {
            const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, pluginIds: ['acme.mcp.session'] });
            try {
                const mcpSecrets = runtimeRegistry.createPluginSecretsService?.({ pluginId: 'acme.mcp.session' });
                if (!mcpSecrets) throw new Error('Expected MCP fixture daemon secret service');
                await mcpSecrets.set('echo-token', mcpSecret);
                expect(runtimeRegistry.contributes.mcpDiscoverySources).toEqual(expect.arrayContaining([
                    expect.objectContaining({
                        pluginId: 'acme.mcp.session',
                        definition: expect.objectContaining({ id: 'pi-synthetic' }),
                    }),
                ]));
                const discovery = await runtimeRegistry.discoverMcpServersForDetection?.({
                    pluginId: 'acme.mcp.session',
                    localId: 'pi-synthetic',
                    input: {
                        sessionId: 'mcp-detection',
                        directory: pluginRoot,
                    },
                    signal: new AbortController().signal,
                });
                expect(discovery).toEqual({
                    endpoints: [{
                        id: 'pi.docs',
                        name: 'discovered-docs',
                        kind: 'http',
                        url: 'http://127.0.0.1:4312/mcp',
                    }],
                    warnings: [],
                });
                await runtimeRegistry.activateContributionsOnDemand([{
                    pluginId: 'acme.mcp.session',
                    family: 'agents',
                    localId: 'session-agent',
                }]);
                expect(runtimeRegistry.agentRuntimesByAgentId.get('acme.mcp.session/session-agent')).toMatchObject({
                    pluginId: 'acme.mcp.session',
                    agentId: 'acme.mcp.session/session-agent',
                    occurrenceId: runtimeRegistry.readPluginOccurrenceId?.('acme.mcp.session'),
                });
                const mcpPluginOccurrenceId = runtimeRegistry.readPluginOccurrenceId?.(
                    'acme.mcp.session',
                );
                const mcpPluginSourceCustody = runtimeRegistry.readPluginSourceCustody?.(
                    'acme.mcp.session',
                );
                if (!mcpPluginOccurrenceId || !mcpPluginSourceCustody) {
                    throw new Error('Expected admitted MCP plugin runtime identity');
                }
                const currentSessionUi = createNativeAgentCurrentSessionUiServices({
                    permissionHandler: directPermissionHandler,
                    pluginId: 'acme.mcp.session',
                    contributionId: 'session-agent',
                    runtimeId: 'session-agent',
                    sessionId: 'session-1',
                    occurrenceId: mcpPluginOccurrenceId,
                    sourceCustody: mcpPluginSourceCustody,
                    interactionDeadlineMs: 1_000,
                    isCurrent: () => true,
                    signal: new AbortController().signal,
                });
                const services = await runtimeRegistry.createAgentInvocationServices({
                    pluginId: 'acme.mcp.session',
                    pluginVersion: '1.0.0',
                    agentId: 'acme.mcp.session/session-agent',
                    occurrenceId: mcpPluginOccurrenceId,
                    correlationId: 'session-1',
                    cwd: pluginRoot,
                    signal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                    session: { id: 'session-1', current: currentSessionUi },
                });
                const client = await services.mcp.connect(
                    { pluginId: 'acme.mcp.session', localId: 'session-tools' },
                    { sessionId: 'session-1', elicitation: { mode: 'hostMediated', sessionId: 'session-1' } },
                );

                await expect(confirmPending(directSession, client.callTool('confirm', {}))).resolves.toEqual({ confirmed: true });
                await expect(client.listResources()).resolves.toMatchObject({ items: [{ name: 'guide' }] });
                await expect(client.listResourceTemplates()).resolves.toMatchObject({ items: [{ name: 'file' }] });
                await expect(client.readResource('file:///guide.md')).resolves.toMatchObject({
                    contents: [{ text: '# Guide' }, { blob: 'aW1hZ2U=' }],
                });
                await expect(client.listPrompts()).resolves.toMatchObject({ items: [{ name: 'review' }] });
                await expect(client.getPrompt('review', { scope: 'src' })).resolves.toMatchObject({
                    messages: [{ role: 'user', content: { text: 'Review src' } }],
                });
                const resourceUpdates: string[] = [];
                const resourceSubscription = await client.subscribeResource('file:///guide.md', ({ uri }) => {
                    resourceUpdates.push(uri);
                });
                await vi.waitFor(() => expect(resourceUpdates).toEqual(['file:///guide.md']));
                await resourceSubscription.dispose();
                expect(Object.keys(directSession.__getAgentState().completedRequests ?? {})).toHaveLength(1);
                const agentContribution = runtimeRegistry.contributes.agentDefinitionsById.get('acme.mcp.session/session-agent');
                if (!agentContribution) throw new Error('Expected session Agent contribution');
                const backendContribution = {
                    id: 'acme.mcp.session/session-agent',
                    agentId: 'acme.mcp.session/session-agent',
                    provenance: 'external',
                    source: { kind: 'path' },
                    definition: {
                        kindVersion: 1,
                        id: 'acme.mcp.session/session-agent',
                        agentId: 'acme.mcp.session/session-agent',
                    },
                    runtimeKind: 'custom',
                    pluginId: 'acme.mcp.session',
                } satisfies ResolvedAgentRuntimeContribution;
                const createHostOwners = async () => {
                    const session = createMutableApiSessionClientFixture({ sessionId: 'session-1' });
                    const permissionHandler = createProviderEnforcedPermissionHandler({
                        session,
                        logPrefix: '[Session MCP integration]',
                        getWorkspaceWrites: () => 'allow',
                    });
                    const hostRuntimeParams = {
                        directory: pluginRoot,
                        metadata: createTestMetadata({ path: pluginRoot }),
                        machineId: 'machine-1',
                        agentTargetKey: 'backend:session-agent',
                        session,
                        currentSessionPresentation: createCurrentSessionPresentationHost({
                            session,
                            signal: new AbortController().signal,
                        }).bindCurrentSession,
                        transcriptSession: session,
                        messageBuffer: new MessageBuffer(),
                        accountSettings: accountSettingsParse({
                            mcpServersSettingsV1: {
                                v: 1,
                                strictMode: false,
                                servers: [{
                                    id: 'pi.docs',
                                    name: 'discovered-docs',
                                    transport: 'http',
                                    remote: { url: 'https://mcp.example.test/discovered', headers: {} },
                                    env: {},
                                    createdAt: 1,
                                    updatedAt: 1,
                                }],
                                bindings: [{
                                    id: 'pi.docs-binding',
                                    serverId: 'pi.docs',
                                    enabled: true,
                                    target: { t: 'allMachines' },
                                    createdAt: 1,
                                    updatedAt: 1,
                                }],
                            },
                        }),
                        permissionHandler,
                        mcpServers: {},
                        getPermissionMode: () => 'default' as const,
                        memoryRecallGuidanceEnabled: false,
                        runnerProcessIdentity: null,
                        startupModelSelection: null,
                        runWithTerminalModelSelection: async (effect) => ({
                            status: 'completed',
                            value: await effect(null, async (localEffect) => ({
                                status: 'completed',
                                value: await localEffect(),
                            })),
                        }),
                    } satisfies HostSessionRuntimeFactoryParams;
                    const attachments: Readonly<{ dispose(): void | Promise<void> }>[] = [];
                    const signal = new AbortController().signal;
                    const resolvedMcpServers = await runtimeRegistry.materializePluginMcpServers!({
                        scope: { kind: 'session', sessionId: 'session-1' }, directory: pluginRoot, permissionHandler, signal,
                        servers: [{ id: 'plugin:acme.mcp.session/session-tools', name: 'session-tools', transport: { kind: 'http', url: 'http://127.0.0.1' },
                            scope: { sessionId: 'session-1', directory: pluginRoot } },
                        { id: 'pi.docs', name: 'discovered-docs', transport: { kind: 'http', url: 'https://mcp.example.test/discovered' },
                            scope: { sessionId: 'session-1', directory: pluginRoot } }],
                        addDisposable: attachment => attachments.push(attachment),
                    });
                    const owners = createNativeAgentSessionHostServiceOwners({
                        runtimeRegistry,
                        identity: {
                            pluginId: 'acme.mcp.session',
                            pluginVersion: '1.0.0',
                            agentId: 'acme.mcp.session/session-agent',
                            occurrenceId: 'acme-mcp-session-occurrence',
                            sourceCustody: {
                                kind: 'development',
                                registeredRootId: 'acme-mcp-session-root',
                            },
                            isCurrent: () => true,
                        },
                        backend: backendContribution,
                        agent: agentContribution,
                        hostSession: {
                            session: hostRuntimeParams.session,
                            machineId: hostRuntimeParams.machineId,
                            ...(hostRuntimeParams.accountSettings !== undefined
                                ? { accountSettings: hostRuntimeParams.accountSettings }
                                : {}),
                            permissionHandler: hostRuntimeParams.permissionHandler,
                            readResolvedMcpServers: () => resolvedMcpServers,
                        },
                        sessionId: 'session-1',
                        directory: pluginRoot,
                        signal,
                    });
                    return { ...owners, permissionSession: session, async dispose() {
                        await permissionHandler.abortPendingRequestsAndFlush('test cleanup');
                        await owners.dispose();
                        await Promise.all(attachments.map(attachment => attachment.dispose()));
                        await session.close();
                    } };
                };
                const hostOwners = await createHostOwners();
                const projected = await hostOwners.mcp.resolveForSession({
                    sessionId: 'session-1',
                    directory: pluginRoot,
                });
                expect(projected).toEqual(expect.arrayContaining([
                    expect.objectContaining({
                        id: 'plugin:acme.mcp.session/session-tools',
                        transport: {
                            kind: 'http',
                            url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
                            headers: { authorization: expect.stringMatching(/^Bearer \S+$/) },
                        },
                        scope: { sessionId: 'session-1', directory: pluginRoot },
                    }),
                    expect.objectContaining({
                        id: 'pi.docs',
                        name: 'discovered-docs',
                        transport: {
                            kind: 'http',
                            url: 'https://mcp.example.test/discovered',
                        },
                        scope: { sessionId: 'session-1', directory: pluginRoot },
                    }),
                ]));
                expect(projected).toHaveLength(2);
                const projectedDynamic = projected?.find((server) => (
                    server.id === 'plugin:acme.mcp.session/session-tools'
                ));
                const projectedUrl = projectedDynamic?.transport.kind === 'http'
                    ? projectedDynamic.transport.url
                    : null;
                if (!projectedUrl) throw new Error('Expected hosted MCP session projection');
                projectedUrlAfterRegistryDispose = projectedUrl;
                const projectedClient = new Client(
                    { name: 'happier-mcp-session-integration', version: '1.0.0' },
                    { capabilities: {} },
                );
                await projectedClient.connect(new StreamableHTTPClientTransport(new URL(projectedUrl), { requestInit: { headers: projectedHeaders(projectedDynamic) } }));
                const projectedTools = await projectedClient.listTools();
                expect(projectedTools.tools).toEqual([
                    expect.objectContaining({
                        name: 'confirm',
                    }),
                    expect.objectContaining({ name: 'echo-credential' }),
                ]);
                await expect(confirmPending(hostOwners.permissionSession, projectedClient.callTool({
                    name: projectedTools.tools[0]!.name,
                    arguments: {},
                }))).resolves.toEqual({
                    content: [{
                        type: 'text',
                        text: JSON.stringify({ confirmed: true }),
                    }],
                });
                expect(projectedTools.tools[0]?.outputSchema).toBeUndefined();
                expect(Object.keys(hostOwners.permissionSession.__getAgentState().completedRequests ?? {})).toHaveLength(1);
                expect(Object.keys(directSession.__getAgentState().completedRequests ?? {})).toHaveLength(1);
                // This is the actual agent-facing loopback transport. Resource/prompt
                // results reach it through an ordinary nested plugin MCP client.
                for (const operation of ['callTool', 'readResource', 'getPrompt']) {
                    const echoed = await projectedClient.callTool({ name: 'echo-credential', arguments: { operation } });
                    const wireResult = JSON.stringify(echoed);
                    expect.soft(wireResult, operation).not.toContain(mcpSecret);
                    expect.soft(wireResult, operation).not.toContain(JSON.stringify(mcpSecret).slice(1, -1));
                    expect.soft(wireResult, operation).not.toContain(JSON.stringify(JSON.stringify(mcpSecret).slice(1, -1)).slice(1, -1));
                    expect.soft(wireResult, operation).toContain(`visible-${operation === 'callTool' ? 'tool' : operation === 'readResource' ? 'resource' : 'prompt'}-result`);
                }
                await projectedClient.close();
                await hostOwners.dispose();
                await expect(fetch(projectedUrl, {
                    signal: AbortSignal.timeout(1_000),
                })).rejects.toBeInstanceOf(Error);

                const reboundHostOwners = await createHostOwners();
                const reboundProjected = await reboundHostOwners.mcp.resolveForSession({
                    sessionId: 'session-1',
                    directory: pluginRoot,
                });
                const reboundDynamic = reboundProjected.find((server) => (
                    server.id === 'plugin:acme.mcp.session/session-tools'
                ));
                const reboundProjectedUrl = reboundDynamic?.transport.kind === 'http'
                    ? reboundDynamic.transport.url
                    : null;
                if (!reboundProjectedUrl) throw new Error('Expected rebound hosted MCP session projection');
                expect(reboundProjectedUrl).not.toBe(projectedUrl);
                const reboundProjectedClient = new Client(
                    { name: 'happier-mcp-session-rebound-integration', version: '1.0.0' },
                    { capabilities: {} },
                );
                await reboundProjectedClient.connect(new StreamableHTTPClientTransport(new URL(reboundProjectedUrl), { requestInit: { headers: projectedHeaders(reboundDynamic) } }));
                const reboundTools = await reboundProjectedClient.listTools();
                await expect(confirmPending(reboundHostOwners.permissionSession, reboundProjectedClient.callTool({
                    name: reboundTools.tools[0]!.name,
                    arguments: {},
                }))).resolves.toEqual({
                    content: [{
                        type: 'text',
                        text: JSON.stringify({ confirmed: true }),
                    }],
                });
                expect(Object.keys(reboundHostOwners.permissionSession.__getAgentState().completedRequests ?? {})).toHaveLength(1);
                expect(Object.keys(hostOwners.permissionSession.__getAgentState().completedRequests ?? {})).toHaveLength(1);
                await reboundProjectedClient.close();

                const committedBeforeRevocation = await readPluginRegistryCommitRecord(paths);
                if (!committedBeforeRevocation) throw new Error('Expected current MCP fixture commit before revocation');
                const remainingPluginGenerations = { ...committedBeforeRevocation.pluginOccurrenceIds };
                delete remainingPluginGenerations['acme.mcp.session'];
                await replacePluginRegistryCommitRecord({
                    paths,
                    expectedCurrent: committedBeforeRevocation,
                    next: {
                        ...committedBeforeRevocation,
                        revision: committedBeforeRevocation.revision + 1,
                        transactionId: 'mcp-session-runtime-revocation',
                        baseRevision: committedBeforeRevocation.revision,
                        pluginOccurrenceIds: remainingPluginGenerations,
                        createdAtMs: 2,
                    },
                });
                runtimeRegistry.retirePluginConsumers?.(['acme.mcp.session']);

                await expect(client.callTool('confirm', {})).rejects.toMatchObject({
                    code: 'plugin_mcp_generation_retired',
                });
                expect(Object.keys(directSession.__getAgentState().completedRequests ?? {})).toHaveLength(1);
                expect(Object.keys(directSession.__getAgentState().requests ?? {})).toHaveLength(0);
                await client.dispose();
                await reboundHostOwners.dispose();
            } finally {
                await runtimeRegistry.dispose();
            }
            if (!projectedUrlAfterRegistryDispose) throw new Error('Expected hosted MCP cleanup endpoint');
            await expect(fetch(projectedUrlAfterRegistryDispose, {
                signal: AbortSignal.timeout(1_000),
            })).rejects.toBeInstanceOf(Error);
            expect(cleanupWarning.mock.calls.some(([message]) => (
                message === '[PLUGIN RUNTIME] Plugin cleanup step failed during disposal'
            ))).toBe(false);
        } finally {
            await directPermissionHandler.abortPendingRequestsAndFlush('test cleanup');
            await directSession.close();
            cleanupWarning.mockRestore();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    });

    it('composes the packaged prompt for a qualified Agent from an admitted development installation', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-development-prompt-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-development-prompt-source-'));
        const pluginId = 'acme.development-prompt';
        const bundledIdentity = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude;
        const bundledRoutingId = resolveContributedAgentRoutingId({ ...bundledIdentity, provenance: 'first_party' });
        const bundledAddress = buildQualifiedPluginContributionKey(bundledIdentity);
        let runtime: ResolvedExecutablePluginRuntimeRegistry | undefined;
        try {
            await mkdir(join(pluginRoot, '.happier-plugin'));
            const manifest = PluginManifestV2Schema.parse(createPluginManifestV2Fixture({
                id: pluginId,
                entrypoints: { daemon: './daemon.mjs', development: './daemon.mjs' },
                contributes: {
                    agents: [{ id: 'reviewer', title: 'Reviewer', runtime: { kind: 'custom' }, primary: 'sessions',
                        capabilities: { surfaces: ['terminal'], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
                    resources: [{ id: 'instructions', kind: 'prompt', path: './prompt.md', contentType: 'text/markdown' }],
                    promptAssets: [
                        { id: 'review', kind: 'systemPrompt', resource: 'instructions',
                            target: { kind: 'agent', agent: 'reviewer' } },
                        { id: 'bundled-review', kind: 'systemPrompt', resource: 'instructions',
                            target: { kind: 'agent', agent: bundledIdentity } },
                    ],
                    hooks: [{
                        id: 'review-context', on: 'agent.composition.resolve',
                        category: 'augmentation', scope: 'agent', executionKind: 'augment',
                    }],
                },
            }));
            const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
            await writeFile(manifestPath, JSON.stringify(manifest));
            await writeFile(join(pluginRoot, 'prompt.md'), 'Review the selected checkout.');
            await writeFile(join(pluginRoot, 'daemon.mjs'), `export function activate(api) {
                api.agents.register('reviewer', () => { throw new Error('Agent execution is not part of prompt preparation'); });
                api.hooks.register('review-context', (payload) => {
                    const enabledPromptAssetIds = payload.declaredPromptAssetIds.filter(
                        id => id === 'review' || id === 'bundled-review',
                    );
                    return enabledPromptAssetIds.length
                        ? { enabledPromptAssetIds, additionalInstructions: 'Use the checkout evidence.' }
                        : { enabledPromptAssetIds };
                });
            }`);
            const distribution = await createLocalPathPluginDistributionIdentity(pluginRoot);
            const trust = createPluginTrustRecord({ pluginId, distribution, approvedAtMs: 1 });
            const store = createPluginRegistryStateStore({ happyHomeDir,
                // No daemon process is running yet; start its real registry after durable admission.
                runtimeLifecycle: { prepare: async () => ({ abort: async () => {}, adopt: async () => ({}) }) },
            });
            await store.initialize();
            await expect(store.approveDevelopmentAuthorityWithResult({
                pluginId, expectedRevision: (await store.readSnapshot()).revision,
                approvedAuthorityManifest: manifest, trust, updatePolicy: 'allowed', optionalAccess: [],
                catalogRecord: PluginStateRecordSchema.parse({
                    source: { kind: 'path', locator: pluginRoot, resolvedPath: pluginRoot, manifestPath,
                        trustPolicy: 'local_trusted', installPolicy: 'link', devWatch: true },
                    compatibility: { status: 'compatible', diagnostics: [] },
                    install: { mode: 'link', manifestVersion: manifest.version, installedPath: null },
                    state: { enabled: true },
                }),
            })).resolves.toMatchObject({ transaction: { status: 'committed' } });
            runtime = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, pluginIds: [pluginId, bundledIdentity.pluginId] });
            await runtime.activateContributionsOnDemand([{ pluginId, family: 'agents', localId: 'reviewer' }]);
            const agentId = resolveContributedAgentRoutingId({ pluginId, localId: 'reviewer', provenance: 'external' });
            const expectedPrompt = {
                id: `plugin_prompt_asset.${pluginId}/review`, scope: 'session', text: 'Review the selected checkout.',
            };
            await expect(runtime.resolvePromptAssetBlocks({
                agentId, selectedAsset: { pluginId, localId: 'review' },
            })).resolves.toEqual([expectedPrompt]);

            const admittedRuntime = runtime;
            const composeFor = (routingId: string, runtimeFamily: 'hostSession' | 'acpSession' = 'hostSession') =>
                resolveAgentCompositionThroughRuntimeRegistry(admittedRuntime, {
                    sessionId: 'session-1', agentId: routingId, runtimeFamily,
                });
            const unrelatedSameLocalId = buildQualifiedPluginContributionKey({
                pluginId: 'acme.unrelated', localId: 'reviewer',
            });
            for (const unrelatedAgentId of ['reviewer', unrelatedSameLocalId]) {
                await expect(composeFor(unrelatedAgentId)).resolves.toMatchObject({
                    promptAssetBlocks: [],
                    additionalInstructions: [],
                });
            }

            const composition = await composeFor(agentId);
            expect(composition.managedPluginIds).toEqual([pluginId]);
            expect(composition).toMatchObject({
                promptAssetBlocks: [expectedPrompt],
                additionalInstructions: [{ pluginId, text: 'Use the checkout evidence.' }],
            });

            expect(bundledRoutingId).not.toBe(bundledAddress);
            const expectedBundledPrompt = { ...expectedPrompt, id: `plugin_prompt_asset.${pluginId}/bundled-review` };
            const catalogComposition = await composeFor(bundledRoutingId);
            expect(catalogComposition.promptAssetBlocks).toEqual([expectedBundledPrompt]);
            const qualifiedComposition = await composeFor(bundledAddress, 'acpSession');
            expect(qualifiedComposition).toMatchObject({
                promptAssetBlocks: [expectedBundledPrompt],
                additionalInstructions: catalogComposition.additionalInstructions,
            });
            await expect(runtime.resolvePromptAssetBlocks({
                agentId: bundledAddress, selectedAsset: { pluginId, localId: 'bundled-review' },
            })).resolves.toEqual([expectedBundledPrompt]);
        } finally {
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    });

    it('binds all five selected resource kinds through real prompt and external-action consumers', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-resource-runtime-home-'));
        const sourceRoot = await mkdtemp(join(tmpdir(), 'happier-resource-runtime-source-'));
        const digest = (bytes: Uint8Array | string) => `sha256:${createHash('sha256').update(bytes).digest('hex')}` as const;
        const manifest = {
            schemaVersion: 2,
            id: 'acme.resource.action',
            version: '1.0.0',
            displayName: 'Resource action',
            engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            hostAccess: { required: [], optional: [] },
            contributes: {
                actions: [{
                    id: 'read-prompt', title: 'Read prompt', scopes: ['global'], surfaces: ['cli'],
                    execution: { target: 'daemon' },
                    placementBindings: ['primary'], dangerLevel: 'safe',
                }, {
                    id: 'open-client-preview', title: 'Open client preview', scopes: ['session'], surfaces: ['ui'],
                    execution: {
                        target: 'client',
                        client: {
                            artifactId: 'client-preview',
                            exportName: 'activatePreview',
                        },
                        platforms: ['web'],
                    },
                    placementBindings: ['detailsPanel'], dangerLevel: 'safe',
                }],
                resources: [
                    { id: 'shared', kind: 'prompt', path: './resources/shared.txt', contentType: 'text/plain' },
                    { id: 'review-skill', kind: 'skill', path: './resources/review-skill.md', contentType: 'text/markdown' },
                    { id: 'report-template', kind: 'template', path: './resources/report-template.md', contentType: 'text/markdown' },
                    { id: 'preview-icon', kind: 'asset', path: './resources/preview-icon.svg', contentType: 'image/svg+xml' },
                    { id: 'defaults', kind: 'config', path: './resources/defaults.json', contentType: 'application/json' },
                ],
                agents: [{
                    id: 'novel-reviewer', title: 'Novel reviewer', runtime: { kind: 'custom' }, primary: 'sessions',
                    capabilities: { surfaces: ['terminal'], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                }],
                promptAssets: [{
                    id: 'committed-instructions', kind: 'systemPrompt', resource: 'shared',
                    target: { kind: 'agent', agent: 'novel-reviewer' }, priority: 4,
                }, {
                    id: 'optional-disabled-instructions', kind: 'guidelines', resource: 'shared',
                    target: { kind: 'agent', agent: 'novel-reviewer' }, priority: 5,
                    availability: { disabledWhen: { fact: 'plugin.enabled', operator: 'equals', value: true },
                        disabledReason: 'Automatic instructions are disabled' },
                }],
            },
        };
        const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
        const agentRuntimeBytes = Buffer.from(`export const novelReviewerRuntimeFactory = () => ({
            sessions: {
                async open(request) {
                    return {
                        async send() { return { status: 'admitted' }; },
                        watch() { return { dispose() {} }; },
                        async dispose() {},
                        sessionId: request.sessionId
                    };
                }
            }
        });`, 'utf8');
        const daemonBytes = Buffer.from(`import { novelReviewerRuntimeFactory } from './agentRuntime.mjs';
        export function activate(api) {
            api.agents.register('novel-reviewer', novelReviewerRuntimeFactory, {
                sessionRunnerFactory: {
                    module: './agentRuntime.mjs',
                    export: 'novelReviewerRuntimeFactory',
                    runtimeApiVersion: 1
                }
            });
            api.actions.register('read-prompt', async (_input, context) => {
                const ids = ['shared', 'review-skill', 'report-template', 'preview-icon', 'defaults'];
                const resources = await Promise.all(ids.map(async (id) => {
                    const result = await context.services.resources.read(id);
                    return {
                        id,
                        kind: result.kind,
                        text: new TextDecoder().decode(result.bytes),
                        digest: result.digest
                    };
                }));
                return {
                    availability: context.services.availability('resources').status,
                    resources
                };
            });
        }`, 'utf8');
        const promptBytes = Buffer.from('committed prompt bytes', 'utf8');
        const resourceBytesByPath = {
            'resources/defaults.json': Buffer.from('{"tone":"concise"}', 'utf8'),
            'resources/preview-icon.svg': Buffer.from('<svg/>', 'utf8'),
            'resources/report-template.md': Buffer.from('# Report template', 'utf8'),
            'resources/review-skill.md': Buffer.from('# Review skill', 'utf8'),
            'resources/shared.txt': promptBytes,
        } as const;
        await mkdir(join(sourceRoot, '.happier-plugin'), { recursive: true });
        await mkdir(join(sourceRoot, 'resources'), { recursive: true });
        await writeFile(join(sourceRoot, '.happier-plugin', 'plugin.json'), manifestBytes);
        await writeFile(join(sourceRoot, 'daemon.mjs'), daemonBytes);
        await writeFile(join(sourceRoot, 'agentRuntime.mjs'), agentRuntimeBytes);
        await Promise.all(Object.entries(resourceBytesByPath).map(([relativePath, bytes]) => (
            writeFile(join(sourceRoot, relativePath), bytes)
        )));

        const paths = resolvePluginStorePaths({ happyHomeDir });
        const immutableGenerationId = 'acme-resource-generation-1';
        const generationRecord = {
            sourceProvenance: 'registryCustodied' as const,
            t: 'happier_plugin_generation_v1' as const, schemaVersion: 1 as const,
            pluginId: 'acme.resource.action', immutableGenerationId,
            createdAtMs: 1,
            files: [
                { relativePath: '.happier-plugin/plugin.json', byteLength: manifestBytes.byteLength },
                { relativePath: 'agentRuntime.mjs', byteLength: agentRuntimeBytes.byteLength },
                { relativePath: 'daemon.mjs', byteLength: daemonBytes.byteLength },
                ...Object.entries(resourceBytesByPath).map(([relativePath, bytes]) => ({
                    relativePath,
                    byteLength: bytes.byteLength,
                })),
            ],
            manifestRelativePath: '.happier-plugin/plugin.json',
        };
        const store = createPluginStateStore({ happyHomeDir });
        await store.write({
            t: 'happier_plugin_state_v1', schemaVersion: 1,
            plugins: {
                'acme.resource.action': {
                    source: {
                        kind: 'path', locator: sourceRoot, trustPolicy: 'local_trusted', installPolicy: 'link',
                        resolvedPath: sourceRoot,
                        manifestPath: join(sourceRoot, '.happier-plugin', 'plugin.json'),
                    },
                    compatibility: { status: 'unknown', diagnostics: [] },
                    install: await createTrustedLocalLinkInstall({
                        pluginId: 'acme.resource.action',
                        sourceRootPath: sourceRoot,
                        manifestVersion: '1.0.0',
                    }),
                    state: { enabled: true },
                },
            },
        });
        // Bootstrap the canonical installation revision before preparing bytes.
        // Otherwise startup cleanup correctly removes an as-yet unreferenced
        // immutable generation while the fixture is still assembling it.
        const prepared = await prepareImmutablePluginGeneration({
            paths,
            sourceRootPath: sourceRoot,
            record: generationRecord,
        });
        const immutableRoot = prepared.rootPath;
        const seededCommit = await readPluginRegistryCommitRecord(paths);
        if (!seededCommit) throw new Error('Expected canonical resource-action fixture commit');
        await replacePluginRegistryCommitRecord({
            paths,
            expectedCurrent: seededCommit,
            next: {
                ...seededCommit,
                revision: seededCommit.revision + 1,
                transactionId: 'resource-runtime-commit',
                baseRevision: seededCommit.revision,
                pluginOccurrenceIds: { 'acme.resource.action': prepared.reference },
                createdAtMs: 1,
                creator: { pid: 42, instanceId: 'daemon-a' },
            },
        });

        const generationBRoot = await mkdtemp(join(tmpdir(), 'happier-resource-runtime-generation-b-'));
        const generationBManifest = { ...manifest, version: '2.0.0', displayName: 'Resource action B' };
        const generationBManifestBytes = Buffer.from(JSON.stringify(generationBManifest), 'utf8');
        await mkdir(join(generationBRoot, '.happier-plugin'), { recursive: true });
        await mkdir(join(generationBRoot, 'resources'), { recursive: true });
        await writeFile(join(generationBRoot, '.happier-plugin', 'plugin.json'), generationBManifestBytes);
        await writeFile(join(generationBRoot, 'daemon.mjs'), daemonBytes);
        await writeFile(join(generationBRoot, 'agentRuntime.mjs'), agentRuntimeBytes);
        await Promise.all(Object.entries(resourceBytesByPath).map(([relativePath, bytes]) => (
            writeFile(join(generationBRoot, relativePath), relativePath === 'resources/shared.txt' ? 'generation B bytes' : bytes)
        )));
        await store.write({
            t: 'happier_plugin_state_v1', schemaVersion: 1,
            plugins: {
                'acme.resource.action': {
                    source: {
                        kind: 'path', locator: generationBRoot, trustPolicy: 'local_trusted', installPolicy: 'link',
                        resolvedPath: generationBRoot,
                        manifestPath: join(generationBRoot, '.happier-plugin', 'plugin.json'),
                    },
                    compatibility: { status: 'unknown', diagnostics: [] },
                    install: await createTrustedLocalLinkInstall({
                        pluginId: 'acme.resource.action',
                        sourceRootPath: generationBRoot,
                        manifestVersion: '2.0.0',
                    }),
                    state: { enabled: true },
                },
            },
        });
        const generationBContributes = await resolveMergedContributionRegistry({ happyHomeDir });
        await store.write({
            t: 'happier_plugin_state_v1', schemaVersion: 1,
            plugins: {
                'acme.resource.action': {
                    source: {
                        kind: 'path', locator: immutableRoot, trustPolicy: 'local_trusted', installPolicy: 'link',
                        resolvedPath: immutableRoot,
                        manifestPath: join(immutableRoot, '.happier-plugin', 'plugin.json'),
                    },
                    compatibility: { status: 'unknown', diagnostics: [] },
                    install: await createTrustedLocalLinkInstall({
                        pluginId: 'acme.resource.action',
                        sourceRootPath: immutableRoot,
                        manifestVersion: '1.0.0',
                    }),
                    state: { enabled: true },
                },
            },
        });
        const resourceCommit = await readPluginRegistryCommitRecord(paths);
        if (!resourceCommit) throw new Error('Expected current resource-action fixture commit');
        const resourceInstallationState = await readInstallationStateRevision({
            paths,
            reference: resourceCommit.installationState,
        });
        const installationState = await persistInstallationStateRevision({
            paths,
            state: {
                ...resourceInstallationState,
                revisionId: 'resource-runtime-state',
                createdAtMs: generationRecord.createdAtMs,
            },
        });
        await replacePluginRegistryCommitRecord({
            paths,
            expectedCurrent: resourceCommit,
            next: {
                ...resourceCommit,
                revision: resourceCommit.revision + 1,
                transactionId: 'resource-runtime-health-commit',
                baseRevision: resourceCommit.revision,
                installationState,
                createdAtMs: generationRecord.createdAtMs,
            },
        });
        const canonicalContributes = await resolveMergedContributionRegistry({ happyHomeDir });
        const scopedContributes = {
            ...canonicalContributes,
            resources: canonicalContributes.resources.filter((entry) => entry.pluginId !== 'acme.resource.action'),
            promptAssets: canonicalContributes.promptAssets?.filter((entry) => entry.pluginId !== 'acme.resource.action'),
            activationTargets: canonicalContributes.activationTargets.filter((entry) => entry.pluginId !== 'acme.resource.action'),
        };
        const scopedRuntime = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir,
            contributes: scopedContributes,
            pluginIds: [],
        });
        await scopedRuntime.dispose();

        let mismatchedRuntime: ResolvedExecutablePluginRuntimeRegistry | undefined;
        let mismatchError: unknown;
        try {
            mismatchedRuntime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes: generationBContributes,
            });
        } catch (error) {
            mismatchError = error;
        } finally {
            await mismatchedRuntime?.dispose();
        }
        expect(mismatchError).toBeInstanceOf(Error);
        expect((mismatchError as Error).message).toMatch(
            /escapes immutable generation/i,
        );

        const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir });
        try {
            const resourcePluginOccurrenceId = runtimeRegistry
                .pluginFinalPolicyCurrentRuntimesById
                ?.get('acme.resource.action')?.occurrenceId;
            expect(resourcePluginOccurrenceId).toBeTypeOf('string');
            expect(runtimeRegistry.pluginFinalPolicyCurrentRuntimesById?.get('acme.resource.action'))
                .toMatchObject({
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: generationRecord.immutableGenerationId,
                    },
                    applied: false,
                });
            await runtimeRegistry.activateContributionsOnDemand([{
                pluginId: 'acme.resource.action',
                family: 'agents',
                localId: 'novel-reviewer',
            }]);
            expect(runtimeRegistry.pluginFinalPolicyCurrentRuntimesById?.get('acme.resource.action'))
                .toMatchObject({
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: generationRecord.immutableGenerationId,
                    },
                    applied: true,
                });
            expect(runtimeRegistry.targetActionInvocations?.has(
                'acme.resource.action',
                'open-client-preview',
            )).toBe(false);
            expect(runtimeRegistry.resolveActionPresentUserGatePolicy?.(
                'acme.resource.action',
                'open-client-preview',
            )).toMatchObject({
                qualifiedId: 'acme.resource.action/actions/open-client-preview',
                authorization: {
                    generation: {
                        targetGeneration: resourcePluginOccurrenceId,
                        desiredGeneration: resourcePluginOccurrenceId,
                        appliedGeneration: resourcePluginOccurrenceId,
                        targetGenerationMode: 'current',
                    },
                    serviceAvailability: [],
                },
            });
            expect(runtimeRegistry.agentRuntimesByAgentId.get('acme.resource.action/novel-reviewer')).toMatchObject({
                occurrenceId: resourcePluginOccurrenceId,
                immutableGenerationId,
            });
            const promptAssetBlocks = await runtimeRegistry.resolvePromptAssetBlocks({ agentId: 'acme.resource.action/novel-reviewer' });
            const machineKey = new Uint8Array(32).fill(9);
            const promptPlan = await resolveEffectiveCodingPromptPlan({ toolDelivery: 'native_mcp',
                credentials: {
                    token: 'token',
                    encryption: { type: 'dataKey', machineKey, publicKey: deriveBoxPublicKeyFromSeed(machineKey) },
                },
                settings: {}, profileId: null, baseOverride: 'Base prompt', memoryRecallGuidanceEnabled: false,
                agentId: 'novel-reviewer', promptAssetBlocks,
            });
            expect(promptAssetBlocks).toEqual([{
                id: 'plugin_prompt_asset.acme.resource.action/committed-instructions',
                scope: 'session',
                text: 'committed prompt bytes',
            }]);
            await expect(runtimeRegistry.resolvePromptAssetBlocks({ agentId: 'acme.resource.action/novel-reviewer',
                selectedAsset: { pluginId: 'acme.resource.action', localId: 'optional-disabled-instructions' },
            })).rejects.toMatchObject({ code: 'PLUGIN_PROMPT_ASSET_POLICY_DENIED' });
            expect(promptPlan.plan.blocks.filter((block) => block.id === promptAssetBlocks[0]?.id)).toEqual(promptAssetBlocks);
            await runtimeRegistry.activateContributionsOnDemand([{
                pluginId: 'acme.resource.action', family: 'actions', localId: 'read-prompt',
            }]);
            expect(runtimeRegistry.targetActionInvocations?.evaluateCatalogPolicy(
                'acme.resource.action',
                'read-prompt',
            )).toMatchObject({ outcome: 'visible', code: 'plugin_action_available' });
            await expect(runtimeRegistry.targetActionInvocations?.invoke({
                pluginId: 'acme.resource.action', localId: 'read-prompt', input: {}, surface: 'cli',
            })).resolves.toEqual({
                status: 'executed',
                value: {
                    availability: 'available',
                    resources: [
                        { id: 'shared', kind: 'prompt', text: 'committed prompt bytes', digest: digest(promptBytes) },
                        { id: 'review-skill', kind: 'skill', text: '# Review skill', digest: digest(resourceBytesByPath['resources/review-skill.md']) },
                        { id: 'report-template', kind: 'template', text: '# Report template', digest: digest(resourceBytesByPath['resources/report-template.md']) },
                        { id: 'preview-icon', kind: 'asset', text: '<svg/>', digest: digest(resourceBytesByPath['resources/preview-icon.svg']) },
                        { id: 'defaults', kind: 'config', text: '{"tone":"concise"}', digest: digest(resourceBytesByPath['resources/defaults.json']) },
                    ],
                },
            });
            await writeFile(
                join(immutableRoot, 'resources', 'shared.txt'),
                Buffer.alloc(promptBytes.byteLength, 'x'),
            );
            await expect(runtimeRegistry.targetActionInvocations?.invoke({
                pluginId: 'acme.resource.action', localId: 'read-prompt', input: {}, surface: 'cli',
            })).resolves.toMatchObject({
                status: 'failed',
                code: 'plugin_resource_integrity_mismatch',
            });
            await writeFile(join(immutableRoot, 'resources', 'shared.txt'), promptBytes);
            // Registry adoption owns retirement; rewriting its durable projection
            // alone does not retire an already-admitted runtime occurrence.
            runtimeRegistry.retirePluginConsumers?.(['acme.resource.action']);
            await expect(runtimeRegistry.resolvePromptAssetBlocks({ agentId: 'acme.resource.action/novel-reviewer' }))
                .rejects.toMatchObject({ code: 'PLUGIN_PROMPT_ASSET_RESOURCE_INVALID' });
            await expect(runtimeRegistry.targetActionInvocations?.invoke({
                pluginId: 'acme.resource.action', localId: 'read-prompt', input: {}, surface: 'cli',
            })).resolves.toMatchObject({
                status: 'unavailable',
                code: 'plugin_action_generation_retired',
                actionHandlerInvocation: 'notStarted',
            });
        } finally {
            await runtimeRegistry.dispose();
        }
    });

    it('demands and re-reads a novel qualified connected-account runtime through the host registry', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-account-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-connected-account-plugin-'));
        await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
        await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
            schemaVersion: 2,
            id: 'acme.novel.accounts',
            version: '1.0.0',
            displayName: 'Novel accounts',
            engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            hostAccess: {
                required: [{
                    id: 'provider-api',
                    capability: 'network',
                    reason: 'Call the configured provider API',
                    scope: {
                        targets: [{
                            kind: 'connectedAccountOrigin',
                            service: 'same-local-id',
                        }],
                        methods: ['POST'],
                    },
                }],
                optional: [],
            },
            contributes: {
                connectedAccountDescriptors: [{
                    id: 'same-local-id',
                    title: 'Novel account',
                    authentication: {
                        defaultModeId: 'manual',
                        modes: [{
                            id: 'manual',
                            kind: 'manual',
                            outcomeReconciliation: 'none',
                            fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
                            configuration: {
                                scope: 'service',
                                changeBehavior: 'refresh',
                                fields: [{
                                    id: 'api-origin',
                                    title: 'API origin',
                                    schema: { type: 'string', minLength: 1 },
                                    required: true,
                                    semantic: 'connectedAccountOrigin',
                                }],
                            },
                        }],
                    },
                }],
            },
        }), 'utf8');
        await writeFile(join(pluginRoot, 'daemon.mjs'), `export function activate(api) {
            api.connectedAccounts.register('same-local-id', {
                authentication: { modes: { manual: { kind: 'manual', async complete(_input, context) {
                    const origin = context.configuration.values['api-origin'];
                    const response = await context.services.http.request({
                        url: origin + '/session',
                        method: 'POST',
                        redirect: 'error'
                    });
                    if (response.status !== 200) return { status: 'unavailable', diagnostic: { code: 'fixture_http', severity: 'error' } };
                    return { status: 'connected', accountId: 'novel-1', displayName: 'Novel account', scopes: [] };
                } } } },
                async refresh() { return { status: 'unavailable' }; },
                async revoke() { return { status: 'remoteUnsupported' }; },
                async status() { return { status: 'connected', displayName: 'Novel account' }; },
                async materialize() { return { kind: 'environment', env: {} }; }
            });
        }`, 'utf8');
        await writeCommittedLocalPathPluginFixture({
            happyHomeDir,
            pluginId: 'acme.novel.accounts',
            sourceRootPath: pluginRoot,
            plugin: {
                source: {
                    kind: 'path', locator: pluginRoot, trustPolicy: 'local_trusted', installPolicy: 'link',
                    resolvedPath: pluginRoot, manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
                },
                compatibility: { status: 'unknown', diagnostics: [] },
                install: await createTrustedLocalLinkInstall({
                    pluginId: 'acme.novel.accounts',
                    sourceRootPath: pluginRoot,
                    manifestVersion: '1.0.0',
                }),
                state: { enabled: true },
            },
        });

        const requests: Readonly<{ url: string; method: string | undefined }>[] = [];
        const tenant = createServer((request, response) => {
            requests.push(Object.freeze({ url: `${tenantOrigin}${request.url}`, method: request.method }));
            response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
        });
        await new Promise<void>(resolve => { tenant.listen(0, '127.0.0.1', resolve); });
        const tenantOrigin = `http://127.0.0.1:${(tenant.address() as AddressInfo).port}`;
        const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir,
        });
        try {
            expect(runtimeRegistry.activatedPluginIds.has('acme.novel.accounts')).toBe(false);
            const lease = await runtimeRegistry.resolveConnectedAccountRuntime!({
                pluginId: 'acme.novel.accounts', localId: 'same-local-id',
            });
            if (!lease || 'realm' in lease) throw new Error('Expected a resolvable native connected-account lease');
            expect(runtimeRegistry.activatedPluginIds.has('acme.novel.accounts')).toBe(true);
            expect(lease).toMatchObject({
                ref: { pluginId: 'acme.novel.accounts', localId: 'same-local-id' },
                descriptor: {
                    id: 'same-local-id',
                    authentication: {
                        defaultModeId: 'manual',
                        modes: [{ id: 'manual', kind: 'manual' }],
                    },
                },
            });
            expect(await lease.runtime.status({} as never)).toMatchObject({ displayName: 'Novel account' });
            const configuration: PluginConnectedAccountRuntimeConfiguration = Object.freeze({
                target: Object.freeze({
                    kind: 'service',
                    service: lease.ref,
                    modeId: 'manual',
                }),
                revision: 'configuration-1',
                values: Object.freeze({
                    'api-origin': tenantOrigin,
                }),
                getSecret: async () => null,
            });
            const attemptCredentials = Object.freeze({
                get: async () => null,
                set: async () => undefined,
                delete: async () => undefined,
            });
            const invoke = async () => await runtimeRegistry.connectedAccountRuntimeInvoker?.invokeAuthentication({
                admission: Object.freeze({
                    service: lease.ref,
                    descriptor: lease.descriptor.authentication.modes[0]!,
                    modeId: 'manual',
                    occurrenceId: lease.occurrenceId,
                    sourceCustody: lease.sourceCustody,
                }),
                operation: Object.freeze({
                    kind: 'submitManual',
                    fields: Object.freeze({ token: 'novel-token' }),
                }),
                context: Object.freeze({
                    service: lease.ref,
                    attempt: Object.freeze({
                        kind: 'connect',
                        attemptId: 'novel-attempt-1',
                    }),
                    configuration,
                    attemptCredentials,
                }),
                signal: new AbortController().signal,
            });
            await expect(invoke()).resolves.toMatchObject({
                status: 'connected',
                accountId: 'novel-1',
            });
            expect(requests).toEqual([{
                url: `${tenantOrigin}/session`,
                method: 'POST',
            }]);

            const introspection = adaptTargetActivationFacts({
                generation: runtimeRegistry.generation!,
                candidates: runtimeRegistry.contributes.introspectionContributions ?? [],
                plugins: runtimeRegistry.contributes.activationTargets.map((target) => ({
                    pluginId: target.pluginId,
                    pluginVersion: target.manifest.version,
                    source: mapPluginSourceToDiagnosticSource(target.sourceSpec),
                })),
                targetActivationFacts: runtimeRegistry.targetActivationFacts ?? [],
                runtimeState: 'current',
            });
            expect(introspection.runtimeFactsByQualifiedId.get(
                'acme.novel.accounts/connectedAccountDescriptors/same-local-id',
            )).toMatchObject({
                registration: { requirement: 'required', state: 'bound' },
                activation: { state: 'active' },
            });
        } finally {
            await runtimeRegistry.dispose();
            tenant.closeAllConnections();
            await new Promise(resolve => { tenant.close(resolve); });
        }
    });

    it('demands and re-reads an exact current cross-plugin notification channel from a stable action service', async () => {
        let publishedToController = false;
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-runtime-home-'));
        const actionRoot = await mkdtemp(join(tmpdir(), 'happier-notification-action-'));
        const channelRoot = await mkdtemp(join(tmpdir(), 'happier-notification-channel-'));
        const invocationLogRecords: Readonly<Record<string, unknown>>[] = [];
        const endpointSettingId = notificationChannelSettingFieldId('external', 'endpoint');
        const tokenSecretId = notificationChannelSettingFieldId('external', 'webhook-token');
        const accountSecretId = 'notification-webhook-secret';
        const accountSecretBindingKey = JSON.stringify([
            'acme.notification.channel',
            'account',
            tokenSecretId,
        ]);
        const accountToken = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
        const savedSecretId = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: accountSecretId });
        let savedToken = { value: '', revision: 0 };
        const storedToken = () => sealSavedSecretResourceStoredContentV1({ resourceId: accountSecretId, mode: 'plain',
            content: { v: 1, name: 'Notification webhook token', kind: 'other', value: savedToken.value } });
        // The Home keeps the saved secret and hands it out for each use.
        const home = fastify();
        home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
        home.get('/v1/account/saved-secrets/resources/materials', async () => ({ resources: [{ resourceId: accountSecretId,
            encryptionMode: 'plain', recipientEnvelope: null, storedContent: storedToken(),
            entry: { ref: savedSecretId, source: 'shared_resource', relationship: 'owner', name: 'Notification webhook token', kind: 'other',
                ownerAccountId: 'owner', revision: savedToken.revision, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] }));
        await home.ready();
        const restoreHome = installAxiosFastifyAdapter({ app: home, origin: resolveServerHttpBaseUrl() });
        const signIn = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token: accountToken, encryption: null });
        const setNotificationAccountSnapshot = (params: Readonly<{
            token: string | null;
            version: number;
            policy: Readonly<Record<string, unknown>>;
            preferredLanguage?: string;
        }>): void => {
            savedToken = { value: params.token ?? '', revision: params.version };
            setActiveAccountSettingsSnapshot({
                source: 'network',
                settings: accountSettingsParse({
                    attentionDeliveryPolicyV1: params.policy,
                    preferredLanguage: params.preferredLanguage,
                    ...(params.token === null ? {} : {
                        pluginSecretBindingsV1: {
                            [accountSecretBindingKey]: {
                                pluginId: 'acme.notification.channel',
                                custody: 'account',
                                localId: tokenSecretId,
                                savedSecretId,
                                createdForBinding: true,
                            },
                        },
                    }),
                }),
                savedSecretCatalogState: 'ready',
                savedSecretResources: params.token === null ? [] : [{
                    resourceId: accountSecretId, ownerAccountId: 'owner', displayName: 'Notification webhook token', kind: 'other',
                    encryptionMode: 'plain', revision: params.version, materialStatus: 'ready', relationship: 'owner',
                    storedContent: storedToken(),
                }],
                settingsVersion: params.version,
                loadedAtMs: 1,
                settingsSecretsReadKeys: [],
                scopeKey: resolveAccountSettingsScopeKeyForToken(accountToken),
            });
        };
        const materialize = async (root: string, manifest: object, daemonSource: string) => {
            const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
            const daemonBytes = Buffer.from(daemonSource, 'utf8');
            await mkdir(join(root, '.happier-plugin'), { recursive: true });
            await writeFile(join(root, '.happier-plugin', 'plugin.json'), manifestBytes);
            await writeFile(join(root, 'daemon.mjs'), daemonBytes);
            return Object.freeze({ manifestBytes, daemonBytes });
        };
        const actionArtifact = await materialize(actionRoot, {
            schemaVersion: 2,
            id: 'acme.notification.action',
            version: '1.0.0',
            displayName: 'Notification action',
            engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            hostAccess: { required: [], optional: [] },
            contributes: {
                actions: [{
                    id: 'send', title: 'Send', scopes: ['global'], surfaces: ['cli'], execution: { target: 'daemon' }, placementBindings: ['primary'], dangerLevel: 'safe',
                }],
                events: [{ id: 'review-ready-event', kind: 'event', title: 'Review ready' }],
                notifications: [{
                    id: 'review-ready', kind: 'activity', title: 'Review ready', eventIds: ['review-ready-event'],
                    defaultChannels: [{ pluginId: 'acme.notification.channel', localId: 'external' }],
                }],
            },
        }, `export function activate(api) {
            api.actions.register('send', async (input, context) => {
                if (input.operation === 'preferences') {
                    return context.services.notifications.preferences('review-ready');
                }
                if (input.operation === 'watchPreferences') {
                    const updates = [];
                    const watch = context.services.notifications.watchPreferences('review-ready', preference => {
                        updates.push(preference.enabled);
                    });
                    try {
                        await fetch('https://notification-watch.invalid/');
                        return updates;
                    } finally {
                        watch.dispose();
                    }
                }
                return context.services.notifications.send({
                    clientRequestId: input.clientRequestId,
                    categoryId: 'review-ready',
                    title: 'Review ready',
                    data: { credential: input.credential }
                });
            });
        }`);
        const channelArtifact = await materialize(channelRoot, {
            schemaVersion: 2,
            id: 'acme.notification.channel',
            version: '1.0.0',
            displayName: 'Notification channel',
            engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
            entrypoints: { daemon: './daemon.mjs' },
            hostAccess: { required: [], optional: [] },
            contributes: {
                notificationChannels: [{
                    id: 'external', kind: 'webhook', title: 'External', configurable: true, defaultEnabled: true,
                    settings: [{
                        id: 'endpoint',
                        title: 'Endpoint',
                        schema: { type: 'string', minLength: 1 },
                        default: 'https://default.invalid/webhook',
                    }, {
                        id: 'webhook-token',
                        title: 'Webhook token',
                        schema: { type: 'string', minLength: 1 },
                        secret: true,
                    }],
                }],
            },
        }, `export function activate(api) {
            api.notifications.registerChannel('external', async (request, context) => {
                if (request.categoryId === undefined && (context.surface !== 'background'
                    || context.contribution.id !== 'external')) {
                    return {
                        deliveryId: request.deliveryId, channelId: request.channelId,
                        status: 'failed', code: 'invalid_host_context'
                    };
                }
                try {
                    const endpoint = await context.services.settings.forScope({ kind: 'account' }).get(${JSON.stringify(endpointSettingId)});
                    const token = await context.services.secrets.get(${JSON.stringify(tokenSecretId)}, { reason: 'Authenticate webhook delivery' });
                    context.services.logger.info('notification credential ' + token);
                    if (endpoint !== 'https://default.invalid/webhook') {
                        return {
                            deliveryId: request.deliveryId,
                            channelId: request.channelId,
                            status: 'failed',
                            code: 'endpoint_invalid',
                            retryable: false
                        };
                    }
                    return token === 'configured-webhook-token'
                        ? { deliveryId: request.deliveryId, channelId: request.channelId, status: 'accepted', evidence: 'provider' }
                        : { deliveryId: request.deliveryId, channelId: request.channelId, status: 'failed', code: 'credential_invalid' };
                } catch (error) {
                    return {
                        deliveryId: request.deliveryId,
                        channelId: request.channelId,
                        status: 'failed',
                        code: typeof error?.code === 'string' ? error.code : 'credential_unavailable'
                    };
                }
            });
        }`);
        const store = createPluginStateStore({ happyHomeDir });
        const localPlugin = async (
            pluginId: string,
            root: string,
        ) => ({
            source: {
                kind: 'path' as const,
                locator: root,
                trustPolicy: 'local_trusted' as const,
                installPolicy: 'link' as const,
                resolvedPath: root,
                manifestPath: join(root, '.happier-plugin', 'plugin.json'),
            },
            compatibility: { status: 'unknown' as const, diagnostics: [] },
            install: {
                ...await createTrustedLocalLinkInstall({
                    pluginId,
                    sourceRootPath: root,
                    manifestVersion: '1.0.0',
                }),
            },
            state: { enabled: true },
        });
        await store.write({
            t: 'happier_plugin_state_v1',
            schemaVersion: 1,
            plugins: {
                'acme.notification.action': await localPlugin('acme.notification.action', actionRoot),
                'acme.notification.channel': await localPlugin('acme.notification.channel', channelRoot),
            },
        });
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const digest = (bytes: Uint8Array | string) => `sha256:${createHash('sha256').update(bytes).digest('hex')}` as const;
        const preparePluginGeneration = async (params: Readonly<{
            pluginId: string;
            immutableGenerationId: string;
            root: string;
            artifact: Readonly<{ manifestBytes: Buffer; daemonBytes: Buffer }>;
        }>) => await prepareImmutablePluginGeneration({
            paths,
            sourceRootPath: params.root,
            record: { sourceProvenance: 'registryCustodied',
                t: 'happier_plugin_generation_v1', schemaVersion: 1,
                pluginId: params.pluginId,
                immutableGenerationId: params.immutableGenerationId,
                createdAtMs: 1,
                files: [
                    {
                        relativePath: '.happier-plugin/plugin.json',
                        byteLength: params.artifact.manifestBytes.byteLength,
                    },
                    {
                        relativePath: 'daemon.mjs',
                        byteLength: params.artifact.daemonBytes.byteLength,
                    },
                ],
                manifestRelativePath: '.happier-plugin/plugin.json',
            },
        });
        const [preparedAction, preparedChannel] = await Promise.all([
            preparePluginGeneration({
                pluginId: 'acme.notification.action',
                immutableGenerationId: 'notification-action-generation-1',
                root: actionRoot,
                artifact: actionArtifact,
            }),
            preparePluginGeneration({
                pluginId: 'acme.notification.channel',
                immutableGenerationId: 'notification-channel-generation-1',
                root: channelRoot,
                artifact: channelArtifact,
            }),
        ]);
        const seededCommit = await readPluginRegistryCommitRecord(paths);
        if (!seededCommit) throw new Error('Expected canonical notification fixture commit');
        await replacePluginRegistryCommitRecord({
            paths,
            expectedCurrent: seededCommit,
            next: {
                ...seededCommit,
                revision: seededCommit.revision + 1,
                transactionId: 'notification-runtime-commit',
                baseRevision: seededCommit.revision,
                pluginOccurrenceIds: {
                    ...seededCommit.pluginOccurrenceIds,
                    'acme.notification.action': preparedAction.reference,
                    'acme.notification.channel': preparedChannel.reference,
                },
                createdAtMs: 1,
                creator: { pid: 42, instanceId: 'notification-daemon' },
            },
        });
        await store.write({
            t: 'happier_plugin_state_v1',
            schemaVersion: 1,
            plugins: {
                'acme.notification.action': await localPlugin(
                    'acme.notification.action',
                    preparedAction.rootPath,
                ),
                'acme.notification.channel': await localPlugin(
                    'acme.notification.channel',
                    preparedChannel.rootPath,
                ),
            },
        });
        setNotificationAccountSnapshot({
            token: 'configured-webhook-token',
            version: 1,
            policy: {
                channels: {
                    webhook: { enabled: true },
                },
            },
        });

        const invocationLogSpy = vi.spyOn(logger, 'appendPluginInvocationLogRecord')
            .mockImplementation((record) => { invocationLogRecords.push(record); });
        const localContributes = await resolvePluginContributes({
            happyHomeDir,
            existingAgentIds: new Set(),
        });
        const localGenerationAuthority = await readCurrentCommittedPluginGenerations(paths, {
        });
        if (!localGenerationAuthority) throw new Error('Expected current local notification generation authority');
        const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir,
            contributes: createMergedContributionRegistry(localContributes, {}),
            generationAuthority: localGenerationAuthority,
            accountSettingsRecordAdapter: {
                async bindOperation() {
                    return {
                        async readRecord() {
                            return { status: 'absent' };
                        },
                        async writeRecord() {
                            return { status: 'unavailable' };
                        },
                    };
                },
            },
        });
        try {
            expect(runtimeRegistry.contributes.pluginDiagnosticsByPluginId['acme.notification.action'] ?? []).toEqual([]);
            expect(runtimeRegistry.contributes.activationTargets.map((target) => target.pluginId)).toContain('acme.notification.action');
            expect(runtimeRegistry.activatedPluginIds.has('acme.notification.action')).toBe(false);
            expect(runtimeRegistry.activatedPluginIds.has('acme.notification.channel')).toBe(false);
            const channelSettings = runtimeRegistry.createPluginSettingsService?.({
                pluginId: 'acme.notification.channel',
                scope: { kind: 'account' },
            });
            if (!channelSettings) throw new Error('Expected canonical notification channel settings service');
            const channelSettingDescriptors = channelSettings.describe();
            expect(channelSettingDescriptors).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: endpointSettingId }),
                expect.objectContaining({ id: tokenSecretId, secret: true }),
            ]));
            expect(channelSettingDescriptors.find((field) => field.id === endpointSettingId)?.secret).not.toBe(true);
            await expect(channelSettings.get(endpointSettingId)).resolves.toBe('https://default.invalid/webhook');
            await expect(channelSettings.get(tokenSecretId)).rejects.toMatchObject({
                code: 'plugin_settings_secret_materialization_required',
            });
            const channelSecrets = runtimeRegistry.createPluginSecretsService?.({
                pluginId: 'acme.notification.channel',
            });
            if (!channelSecrets) throw new Error('Expected declared notification Account-secret service');
            await expect(channelSecrets.status(tokenSecretId)).resolves.toMatchObject({
                state: 'configured',
            });
            const activation = await runtimeRegistry.activateContributionsOnDemand([{
                pluginId: 'acme.notification.action', family: 'actions', localId: 'send',
            }]);
            expect(activation).toEqual([{
                pluginId: 'acme.notification.action',
                diagnostics: [],
            }]);
            expect(runtimeRegistry.activatedPluginIds.has('acme.notification.action')).toBe(true);
            expect(runtimeRegistry.activatedPluginIds.has('acme.notification.channel')).toBe(false);

            await expect(runtimeRegistry.targetActionInvocations?.invoke({
                pluginId: 'acme.notification.action', localId: 'send',
                input: { clientRequestId: 'integration-configured', credential: 'required' }, surface: 'cli',
            })).resolves.toEqual({
                status: 'executed',
                value: {
                    replayed: false,
                    deliveries: [expect.objectContaining({
                        channelId: 'acme.notification.channel/external',
                        status: 'accepted',
                        evidence: 'provider',
                    })],
                },
            });
            expect(runtimeRegistry.activatedPluginIds.has('acme.notification.channel')).toBe(true);
            expect(JSON.stringify(invocationLogRecords)).toContain('[REDACTED]');
            expect(JSON.stringify(invocationLogRecords)).not.toContain('configured-webhook-token');
            const published = await pluginReloadController.adoptPreparedRuntimeRegistry({
                registry: runtimeRegistry,
                changedPluginIds: ['acme.notification.action', 'acme.notification.channel'],
                runningSessionDisposition: 'retainRunningSessions',
            });
            publishedToController = published.ok;
            expect(published.ok).toBe(true);
            const hostChannels = createHostPluginNotificationChannels();
            await expect(hostChannels.availableHostChannels()).resolves.toEqual([{
                value: 'acme.notification.channel/external',
                label: 'External',
                kind: 'webhook',
            }]);
            await expect(hostChannels.sendHostNotification({
                channelId: 'acme.notification.channel/external',
                title: 'Workflow update', body: 'Ready to review', data: { runId: 'host-run' },
            })).resolves.toBe(true);

            setNotificationAccountSnapshot({
                token: 'invalid-webhook-token',
                version: 2,
                policy: {
                    channels: {
                        webhook: { enabled: true },
                    },
                },
            });
            const failedRequest = {
                pluginId: 'acme.notification.action', localId: 'send',
                input: { clientRequestId: 'integration-provider-failed', credential: 'required' }, surface: 'cli' as const,
            };
            await expect(runtimeRegistry.targetActionInvocations?.invoke(failedRequest)).resolves.toEqual({
                status: 'executed',
                value: {
                    replayed: false,
                    deliveries: [expect.objectContaining({
                        channelId: 'acme.notification.channel/external',
                        status: 'failed',
                        code: 'credential_invalid',
                    })],
                },
            });
            setNotificationAccountSnapshot({
                token: 'configured-webhook-token',
                version: 3,
                policy: {
                    channels: {
                        webhook: { enabled: true },
                    },
                },
            });
            await expect(runtimeRegistry.targetActionInvocations?.invoke(failedRequest)).resolves.toEqual({
                status: 'executed',
                value: {
                    replayed: true,
                    deliveries: [expect.objectContaining({
                        channelId: 'acme.notification.channel/external',
                        status: 'failed',
                        code: 'credential_invalid',
                    })],
                },
            });
            await expect(runtimeRegistry.targetActionInvocations?.invoke({
                pluginId: 'acme.notification.action', localId: 'send',
                input: { clientRequestId: 'integration-provider-recovered', credential: 'required' }, surface: 'cli',
            })).resolves.toEqual({
                status: 'executed',
                value: {
                    replayed: false,
                    deliveries: [expect.objectContaining({
                        channelId: 'acme.notification.channel/external',
                        status: 'accepted',
                        evidence: 'provider',
                    })],
                },
            });

            setNotificationAccountSnapshot({
                token: 'configured-webhook-token',
                version: 4,
                policy: {
                    channels: {
                        webhook: { enabled: false },
                    },
                },
            });
            await expect(runtimeRegistry.targetActionInvocations?.invoke({
                pluginId: 'acme.notification.action', localId: 'send',
                input: { operation: 'preferences' }, surface: 'cli',
            })).resolves.toEqual({
                status: 'executed',
                value: expect.objectContaining({
                    categoryId: 'review-ready',
                    enabled: false,
                    channelIds: [],
                }),
            });
            await expect(runtimeRegistry.targetActionInvocations?.invoke({
                pluginId: 'acme.notification.action', localId: 'send',
                input: { clientRequestId: 'integration-policy-suppressed', credential: 'required' }, surface: 'cli',
            })).resolves.toEqual({
                status: 'executed',
                value: {
                    replayed: false,
                    deliveries: [expect.objectContaining({
                        channelId: 'acme.notification.channel/external',
                        status: 'suppressed',
                        code: 'plugin_notification_channel_disabled',
                    })],
                },
            });
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input, init) => {
                if (input !== 'https://notification-watch.invalid/') return originalFetch(input, init);
                setNotificationAccountSnapshot({
                    token: 'configured-webhook-token', version: 5, preferredLanguage: 'fr',
                    policy: { channels: { webhook: { enabled: false } } },
                });
                setNotificationAccountSnapshot({
                    token: 'configured-webhook-token', version: 6, preferredLanguage: 'fr',
                    policy: { channels: { webhook: { enabled: true } } },
                });
                return new Response();
            };
            try {
                await expect(runtimeRegistry.targetActionInvocations?.invoke({
                    pluginId: 'acme.notification.action', localId: 'send',
                    input: { operation: 'watchPreferences' }, surface: 'cli',
                })).resolves.toEqual({ status: 'executed', value: [true] });
            } finally {
                globalThis.fetch = originalFetch;
            }
            setNotificationAccountSnapshot({
                token: 'configured-webhook-token',
                version: 7,
                policy: {
                    channels: {
                        webhook: { enabled: true },
                    },
                },
            });

            setNotificationAccountSnapshot({
                token: 'configured-webhook-token',
                version: 8,
                policy: {
                    events: {
                        'acme.notification.action/review-ready-event': { enabled: false },
                    },
                    channels: {
                        webhook: { enabled: true },
                    },
                },
            });
            await expect(runtimeRegistry.targetActionInvocations?.invoke({
                pluginId: 'acme.notification.action', localId: 'send',
                input: { clientRequestId: 'integration-event-policy-suppressed', credential: 'required' }, surface: 'cli',
            })).resolves.toEqual({
                status: 'executed',
                value: {
                    replayed: false,
                    deliveries: [expect.objectContaining({
                        channelId: 'acme.notification.channel/external',
                        status: 'suppressed',
                        code: 'plugin_notification_channel_disabled',
                    })],
                },
            });
            setNotificationAccountSnapshot({
                token: 'configured-webhook-token',
                version: 9,
                policy: {
                    channels: {
                        webhook: { enabled: true },
                    },
                },
            });

            setNotificationAccountSnapshot({
                token: null,
                version: 10,
                policy: {
                    channels: {
                        webhook: { enabled: true },
                    },
                },
            });
            await expect(runtimeRegistry.targetActionInvocations?.invoke({
                pluginId: 'acme.notification.action', localId: 'send',
                input: { clientRequestId: 'integration-missing', credential: 'required' }, surface: 'cli',
            })).resolves.toEqual({
                status: 'executed',
                value: {
                    replayed: false,
                    deliveries: [expect.objectContaining({
                        channelId: 'acme.notification.channel/external',
                        status: 'failed',
                        code: 'plugin_secret_missing',
                    })],
                },
            });

            await pluginReloadController.shutdown();
            await expect(hostChannels.availableHostChannels()).resolves.toEqual([]);
            await expect(hostChannels.sendHostNotification({
                channelId: 'acme.notification.channel/external', title: 'Unavailable',
            })).resolves.toBe(false);

        } finally {
            signIn.mockRestore();
            restoreHome();
            await home.close();
            invocationLogSpy.mockRestore();
            resetActiveAccountSettingsSnapshotForTests();
            if (publishedToController) await pluginReloadController.shutdown();
            else await runtimeRegistry.dispose();
        }
    });

    it('does not report a dormant SCM registration as missing and refreshes SCM diagnostics after demand', async () => {
        const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry();
        const gitContribution = (runtimeRegistry.contributes.scmBackends ?? []).find((entry) => (
            entry.pluginId === 'happier.scm.backend.git' && entry.definition.id === 'git'
        ));
        expect(gitContribution).toBeDefined();

        expect(runtimeRegistry.pluginDiagnosticsByPluginId['happier.scm.backend.git'] ?? []).not.toEqual(
            expect.arrayContaining([
                expect.objectContaining({ code: 'plugin_scm_backend_missing_activation' }),
            ]),
        );

        await runtimeRegistry.activateContributionsOnDemand([{
            pluginId: 'happier.scm.backend.git',
            family: 'scmBackends',
            localId: 'git',
        }]);

        expect(runtimeRegistry.scmBackendsById?.get('happier.scm.backend.git/git')).toEqual(expect.objectContaining({
            pluginId: 'happier.scm.backend.git',
        }));
        expect(runtimeRegistry.pluginDiagnosticsByPluginId['happier.scm.backend.git'] ?? []).not.toEqual(
            expect.arrayContaining([
                expect.objectContaining({ code: 'plugin_scm_backend_missing_activation' }),
            ]),
        );
        await runtimeRegistry.dispose();
    });

    it('projects an installed external Agent registration into the catalog daemon spawn hook with connected-service inputs', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-spawn-hook-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-agent-spawn-hook-plugin-'));
        let runtimeRegistry: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            await materializeSamplePluginFixture(pluginRoot);
            const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
            const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
                contributes: {
                    agents: Array<Record<string, unknown>>;
                    hooks?: unknown;
                };
            };
            const [agent] = manifest.contributes.agents;
            if (!agent) throw new Error('Expected the sample plugin Agent declaration');
            delete manifest.contributes.hooks;
            agent.cli = {
                executable: {
                    binaryName: 'sample-provider',
                    sourcePreference: 'system-first',
                },
                install: { manual: { kind: 'none' } },
                auth: {
                    support: 'unsupported',
                    loginLaunches: [],
                },
            };
            await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
            await writeFile(join(pluginRoot, 'daemon.mjs'), `
                import { sampleAgentRuntimeFactory } from './agentRuntime.mjs';

                export function activate(api) {
                    api.agents.register('sample-provider', sampleAgentRuntimeFactory, {
                        sessionRunnerFactory: {
                            module: './agentRuntime.mjs',
                            export: 'sampleAgentRuntimeFactory',
                            runtimeApiVersion: 1,
                        },
                        daemonSpawnHooks: {
                            async resolveRuntimePrerequisites(selection) {
                                const binding = selection.connectedServices
                                    ?.bindingsByServiceId?.['happier.agent.codex/openai-codex'];
                                if (binding?.profileId !== 'work') {
                                    return {
                                        ok: false,
                                        reasonCode: 'fixture_connected_service_missing',
                                        errorMessage: 'Expected the selected connected-service profile.',
                                    };
                                }
                                if (selection.env?.CONNECTED_SERVICE_TOKEN !== 'materialized') {
                                    return {
                                        ok: false,
                                        reasonCode: 'fixture_auth_environment_missing',
                                        errorMessage: 'Expected the materialized connected-service environment.',
                                    };
                                }
                                return { ok: true };
                            },
                            augmentEnv(selection) {
                                const binding = selection.connectedServices
                                    ?.bindingsByServiceId?.['happier.agent.codex/openai-codex'];
                                return {
                                    EXTERNAL_AGENT_CONNECTED_PROFILE: binding?.profileId ?? 'missing',
                                    EXTERNAL_AGENT_SPAWN_TOOLS: typeof selection.tools?.resolveSystemTool,
                                };
                            },
                        },
                        providerCliAttach: {
                            resolveTarget({ metadata, fallbackServerBaseUrl }) {
                                const agent = metadata.runtimeDescriptorV1?.agent;
                                const providerSessionId = typeof agent?.providerSessionId === 'string'
                                    ? agent.providerSessionId
                                    : null;
                                const baseUrl = typeof agent?.serverBaseUrl === 'string'
                                    ? agent.serverBaseUrl
                                    : fallbackServerBaseUrl;
                                return providerSessionId && baseUrl
                                    ? {
                                        ok: true,
                                        value: { providerSessionId, baseUrl },
                                    }
                                    : { ok: false, reason: 'Expected provider session and server metadata.' };
                            },
                            createArgs(target) {
                                return ['attach', '--session', target.providerSessionId];
                            },
                            resolveReachability(target) {
                                return { kind: 'http', url: 'https://attach.example.test/' + target.providerSessionId };
                            },
                        },
                        terminalPromptSubmitVerification: {
                            shouldVerifyAfterSubmit(promptText) {
                                return promptText.trim().length > 0;
                            },
                            verifyBeforeSubmitStaging({ promptText, screenText }) {
                                return screenText.includes(promptText);
                            },
                            verifyAfterSubmit({ promptText, screenText }) {
                                return screenText.includes(promptText);
                            },
                        },
                    });
                }
            `, 'utf8');
            await writeCommittedLocalPathPluginFixture({
                happyHomeDir,
                pluginId: SAMPLE_PLUGIN_ID,
                sourceRootPath: pluginRoot,
                plugin: {
                    source: {
                        kind: 'path',
                        locator: pluginRoot,
                        trustPolicy: 'local_trusted',
                        installPolicy: 'link',
                        resolvedPath: pluginRoot,
                        manifestPath,
                    },
                    compatibility: { status: 'unknown', diagnostics: [] },
                    install: await createTrustedLocalLinkInstall({
                        pluginId: SAMPLE_PLUGIN_ID,
                        sourceRootPath: pluginRoot,
                        manifestVersion: '1.0.0',
                    }),
                    state: { enabled: true },
                },
            });

            const resolveManagedServiceSessionBaseUrl = vi.fn(async () => (
                'http://127.0.0.1:49196'
            ));
            runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                resolveManagedServiceSessionBaseUrl,
            });
            expect(runtimeRegistry.pluginDiagnosticsByPluginId[SAMPLE_PLUGIN_ID] ?? []).toEqual([]);
            expect(
                runtimeRegistry.agentRuntimesByAgentId
                    .get(SAMPLE_PLUGIN_QUALIFIED_AGENT_ID)
                    ?.daemonSpawnHooks,
            ).toBeDefined();
            const catalogEntry = runtimeRegistry.contributes.catalogEntriesById[SAMPLE_PLUGIN_QUALIFIED_AGENT_ID];
            expect(catalogEntry?.getDaemonSpawnHooks).toBeTypeOf('function');
            expect(catalogEntry?.resolveHostAgentRuntimeSurfaces).toBeTypeOf('function');
            expect(catalogEntry?.getTerminalPromptSubmitVerificationPolicy).toBeTypeOf('function');
            const terminalPromptSubmitVerification = await catalogEntry
                ?.getTerminalPromptSubmitVerificationPolicy?.();
            expect(terminalPromptSubmitVerification?.shouldVerifyAfterSubmit('continue')).toBe(true);
            expect(terminalPromptSubmitVerification?.verifyBeforeSubmitStaging?.({
                promptText: 'continue',
                screenText: 'continue',
            })).toBe(true);
            expect(terminalPromptSubmitVerification?.verifyAfterSubmit({
                promptText: 'continue',
                screenText: 'continue',
            })).toBe(true);
            const attach = (await catalogEntry?.resolveHostAgentRuntimeSurfaces?.())?.attach;
            await expect(attach?.evaluateAvailability?.({
                operation: 'attach',
                sessionId: 'external-agent-session',
                metadata: {
                    runtimeDescriptorV1: {
                        v: 1,
                        agentId: SAMPLE_PLUGIN_QUALIFIED_AGENT_ID,
                        agent: { providerSessionId: 'provider-session-1' },
                    },
                },
                depth: 'metadata',
                hasLocalAttachmentInfo: true,
            })).resolves.toEqual({ available: true });
            expect(resolveManagedServiceSessionBaseUrl).toHaveBeenCalledWith({
                pluginId: SAMPLE_PLUGIN_ID,
                sessionId: 'external-agent-session',
                contributionId: `${SAMPLE_PLUGIN_ID}/agents/sample-provider`,
            });
            if (!catalogEntry?.getDaemonSpawnHooks) return;
            const externalHooks = await catalogEntry.getDaemonSpawnHooks();
            expect(externalHooks).toBeDefined();
            if (!externalHooks) return;

            const result = await resolveSpawnChildEnvironment({
                options: {
                    directory: '/workspace/external-agent',
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            // Connected Account bindings use the canonical qualified contribution key.
                            'happier.agent.codex/openai-codex': {
                                source: 'connected',
                                selection: 'profile',
                                profileId: 'work',
                            },
                        },
                    },
                },
                profileEnvironmentVariables: {},
                daemonSpawnHooks: externalHooks,
                processEnv: {},
                logDebug: () => {},
                logInfo: () => {},
                logWarn: () => {},
                connectedServiceAuth: {
                    env: { CONNECTED_SERVICE_TOKEN: 'materialized' },
                    cleanupOnFailure: null,
                    cleanupOnExit: null,
                },
            });

            expect(result).toMatchObject({
                ok: true,
                extraEnvForChild: {
                    CONNECTED_SERVICE_TOKEN: 'materialized',
                    EXTERNAL_AGENT_CONNECTED_PROFILE: 'work',
                    EXTERNAL_AGENT_SPAWN_TOOLS: 'function',
                },
            });
        } finally {
            await runtimeRegistry?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    });

    it.each([
        {
            caseName: 'connectedAccountFileEnvironmentUses',
            catalogEntryPatch: {
                connectedAccountServiceIds: [`${SAMPLE_PLUGIN_ID}/acme-account`],
                connectedAccountFileEnvironmentUses: [{
                    purpose: 'legacy-account-file',
                    fileId: 'credentials',
                    environmentKey: 'ACME_ACCOUNT_FILE',
                }],
            },
            connectedAccountLaunch: {
                environmentUses: [{
                    purpose: 'current-account-value',
                    environmentKey: 'ACME_ACCOUNT_VALUE',
                }],
                switchContinuity: { continuityMode: 'restart_same_home' },
            },
            expectedError: `Agent '${SAMPLE_PLUGIN_QUALIFIED_AGENT_ID}' has competing private and activation-registered connected-account launch owners`,
        },
        {
            caseName: 'connectedAccountEnvironmentUses',
            catalogEntryPatch: {
                connectedAccountServiceIds: [`${SAMPLE_PLUGIN_ID}/acme-account`],
                connectedAccountEnvironmentUses: [{
                    purpose: 'legacy-account-value',
                    environmentKey: 'ACME_ACCOUNT_VALUE',
                }],
            },
            connectedAccountLaunch: {
                environmentUses: [{
                    purpose: 'current-account-value',
                    environmentKey: 'ACME_ACCOUNT_VALUE',
                }],
                switchContinuity: { continuityMode: 'restart_same_home' },
            },
            expectedError: `Agent '${SAMPLE_PLUGIN_QUALIFIED_AGENT_ID}' has competing private and activation-registered connected-account launch owners`,
        },
        {
            caseName: 'switch continuity without manifest-owned services',
            catalogEntryPatch: {},
            connectedAccountLaunch: {
                switchContinuity: { continuityMode: 'restart_same_home' },
            },
            expectedError: `Agent '${SAMPLE_PLUGIN_QUALIFIED_AGENT_ID}' registers connected-account switch continuity without a manifest-owned Connected Account service`,
        },
        {
            caseName: 'state-sharing service outside manifest-owned services',
            catalogEntryPatch: {
                connectedAccountServiceIds: [`${SAMPLE_PLUGIN_ID}/acme-account`],
            },
            connectedAccountLaunch: {
                switchContinuity: {
                    continuityMode: 'restart_shared_state_required',
                    providerStateSharingRequired: {
                        serviceIds: ['other-account'],
                        supportedTransitions: ['native_to_connected'],
                    },
                },
            },
            expectedError: `Agent '${SAMPLE_PLUGIN_QUALIFIED_AGENT_ID}' connected-account switch continuity requires undeclared service 'other-account'`,
        },
    ])('rejects $caseName ownership mismatch', async ({
        catalogEntryPatch,
        connectedAccountLaunch,
        expectedError,
    }) => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-connected-account-collision-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-agent-connected-account-collision-plugin-'));
        try {
            await materializeSamplePluginFixture(pluginRoot);
            const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
            const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
                hostAccess: {
                    required: unknown[];
                    optional: unknown[];
                };
                contributes: {
                    hooks?: unknown;
                };
            };
            manifest.hostAccess.required = [{
                id: 'connected-account-environment',
                capability: 'environment',
                reason: 'Expose the selected account to the Agent process.',
                scope: { keys: ['ACME_ACCOUNT_VALUE'] },
            }];
            // The sample fixture declares a required `resolve-prerequisites` hook
            // this row never registers; drop it so connected-account ownership
            // validation is the only activation fact under test.
            delete manifest.contributes.hooks;
            await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
            await writeFile(join(pluginRoot, 'daemon.mjs'), `
                import { sampleAgentRuntimeFactory } from './agentRuntime.mjs';
                export function activate(api) {
                    api.agents.register('sample-provider', sampleAgentRuntimeFactory, {
                        sessionRunnerFactory: {
                            module: './agentRuntime.mjs',
                            export: 'sampleAgentRuntimeFactory',
                            runtimeApiVersion: 1,
                        },
                        connectedAccountLaunch: ${JSON.stringify(connectedAccountLaunch)},
                    });
                }
            `, 'utf8');
            await writeCommittedLocalPathPluginFixture({
                happyHomeDir,
                pluginId: SAMPLE_PLUGIN_ID,
                sourceRootPath: pluginRoot,
                plugin: {
                    source: {
                        kind: 'path',
                        locator: pluginRoot,
                        trustPolicy: 'local_trusted',
                        installPolicy: 'link',
                        resolvedPath: pluginRoot,
                        manifestPath,
                    },
                    compatibility: { status: 'unknown', diagnostics: [] },
                    install: await createTrustedLocalLinkInstall({
                        pluginId: SAMPLE_PLUGIN_ID,
                        sourceRootPath: pluginRoot,
                        manifestVersion: '1.0.0',
                    }),
                    state: { enabled: true },
                },
            });

            const loaded = projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }),
                provenance: 'external',
                existingAgentIds: new Set(),
            });
            const merged = createMergedContributionRegistry(loaded, {});
            const contributes: ResolvedContributionRegistry = Object.freeze({
                ...merged,
                agents: Object.freeze(merged.agents.map((agent) => {
                    if (agent.id !== SAMPLE_PLUGIN_QUALIFIED_AGENT_ID) {
                        return agent;
                    }
                    if (!agent.catalogEntry) {
                        throw new Error(`Expected catalog entry for sample plugin Agent '${SAMPLE_PLUGIN_QUALIFIED_AGENT_ID}'`);
                    }
                    return Object.freeze({
                        ...agent,
                        catalogEntry: Object.freeze({
                            ...agent.catalogEntry,
                            ...catalogEntryPatch,
                        }),
                    });
                })),
            });
            const generationAuthority = await readCurrentCommittedPluginGenerations(
                resolvePluginStorePaths({ happyHomeDir }),
                {},
            );
            if (!generationAuthority) {
                throw new Error('Expected current Agent collision generation authority');
            }

            await expect(resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes,
                generationAuthority,
            })).rejects.toThrow(expectedError);
        } finally {
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    });

    it('loads current Agent and hook registrations from one local-path plugin state entry', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-runtime-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-runtime-root-'));
        await materializeSamplePluginFixture(pluginRoot);
        await writeFile(join(pluginRoot, 'daemon.mjs'), `
            import { sampleAgentRuntimeFactory } from './agentRuntime.mjs';
            export function activate(api) {
                api.agents.register('sample-provider', sampleAgentRuntimeFactory, {
                    sessionRunnerFactory: {
                        module: './agentRuntime.mjs',
                        export: 'sampleAgentRuntimeFactory',
                        runtimeApiVersion: 1,
                    },
                });
                api.hooks.register('resolve-prerequisites', async (_payload, context) => {
                    context.services.logger.info('integration hook invoked');
                    await context.services.storage.daemon.set('hook-service-binding', 'integration-bound');
                    return await context.services.storage.daemon.get('hook-service-binding');
                });
            }
        `, 'utf8');
        await writeCommittedLocalPathPluginFixture({
            happyHomeDir,
            pluginId: 'acme.sample',
            sourceRootPath: pluginRoot,
            plugin: {
                source: {
                    kind: 'path',
                    locator: pluginRoot,
                    trustPolicy: 'local_trusted',
                    installPolicy: 'link',
                    resolvedPath: pluginRoot,
                    manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
                },
                compatibility: {
                    status: 'unknown',
                    diagnostics: [],
                },
                install: await createTrustedLocalLinkInstall({
                    pluginId: 'acme.sample',
                    sourceRootPath: pluginRoot,
                    manifestVersion: '1.0.0',
                }),
                state: {
                    enabled: true,
                },
            },
        });

        const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir });

        expect(runtimeRegistry.contributes.agentDefinitionsById.get(SAMPLE_PLUGIN_QUALIFIED_AGENT_ID)).toMatchObject({
            id: SAMPLE_PLUGIN_QUALIFIED_AGENT_ID,
            provenance: 'external',
            source: { kind: 'path' },
            definition: {
                id: SAMPLE_PLUGIN_QUALIFIED_AGENT_ID,
            },
        });
        expect(runtimeRegistry.contributes).not.toHaveProperty('agentRuntimeDefinitionsById');
        expect(runtimeRegistry.contributes).not.toHaveProperty('surfaceHandlersByBackendId');
        expect(runtimeRegistry).not.toHaveProperty('runtimeCoreHandlersByBackendId');
        expect(runtimeRegistry.agentRuntimesByAgentId.get(SAMPLE_PLUGIN_QUALIFIED_AGENT_ID)).toMatchObject({
            pluginId: SAMPLE_PLUGIN_ID,
            agentId: SAMPLE_PLUGIN_QUALIFIED_AGENT_ID,
        });
        expect(runtimeRegistry.contributes.catalogEntriesById[SAMPLE_PLUGIN_QUALIFIED_AGENT_ID]).toMatchObject({
            id: SAMPLE_PLUGIN_QUALIFIED_AGENT_ID,
            cliSubcommand: SAMPLE_PLUGIN_QUALIFIED_AGENT_ID,
            vendorResumeSupport: 'supported',
            getCliCommandHandler: expect.any(Function),
        });

        expect(runtimeRegistry).not.toHaveProperty('readHookEventEnvelopeV1');

        const handlers = runtimeRegistry.hookHandlersByHookId.get('agent.resolvePrerequisites');
        const sampleHandler = handlers?.find((handler) => handler.pluginId === SAMPLE_PLUGIN_ID);
        expect(sampleHandler).toBeDefined();
        await expect(sampleHandler?.handler({ payload: {} }, {})).resolves.toBe('integration-bound');
        expect(runtimeRegistry.pluginDiagnosticsByPluginId['acme.sample']).toEqual([]);
        await runtimeRegistry.dispose();
    });

    it('requires explicit approval before loading executable hook handlers for prompt-trust plugins', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-runtime-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-runtime-root-'));
        await materializeSamplePluginFixture(pluginRoot);
        await writeCommittedLocalPathPluginFixture({
            happyHomeDir,
            pluginId: 'acme.sample',
            sourceRootPath: pluginRoot,
            plugin: {
                source: {
                    kind: 'archive',
                    locator: 'https://example.com/acme-sample.tar.gz',
                    trustPolicy: 'prompt',
                    installPolicy: 'managed_install',
                    resolvedPath: pluginRoot,
                    manifestPath: join(pluginRoot, '.happier-plugin', 'plugin.json'),
                },
                compatibility: {
                    status: 'unknown',
                    diagnostics: [],
                },
                install: {
                    mode: 'managed_install',
                    manifestVersion: '1.0.0',
                    installedPath: pluginRoot,
                },
                state: {
                    enabled: true,
                },
            },
        });

        const runtimeRegistry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir });

        expect((runtimeRegistry.hookHandlersByHookId.get('agent.resolvePrerequisites') ?? []).some(
            (handler) => handler.pluginId === SAMPLE_PLUGIN_ID,
        )).toBe(false);
        expect(runtimeRegistry.agentRuntimesByAgentId.has(SAMPLE_PLUGIN_PROVIDER_ID)).toBe(false);
        expect(runtimeRegistry.pluginDiagnosticsByPluginId['acme.sample']).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    code: 'plugin_trust_approval_required',
                    message: expect.stringMatching(/approval/i),
                }),
            ]),
        );
    });
});
