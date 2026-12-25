import { copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import fastify, { type FastifyInstance } from 'fastify';
import axios, { AxiosHeaders } from 'axios';
import {
    accountSettingsParse,
    ProviderConnectionIdSchema,
    type ProviderRuntimeBindingBasisV1,
    type PluginSourceCustodyV1,
} from '@happier-dev/protocol';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { isActivatedExecutionRunFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import type {
    ManagedDependenciesService,
    ManagedServiceHandle,
    ManagedServiceSnapshot,
    ManagedServiceSpec,
    ManagedServices } from '@happier-dev/plugin-sdk/managed-services';
import type {
    ConnectedAccountMaterialization as PluginConnectedAccountMaterialization,
} from '@happier-dev/plugin-sdk/connected-accounts';
import {
    PluginError,
    type PluginServices,
} from '@happier-dev/plugin-sdk';
import { assertAgentSessionRealtimeRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentInvocationTurnAdmissionWitness } from './invocation/services/types';

import {
    RunnerAgentDaemonFacetOperationV1Schema,
} from '@/agent/runtime/session/process/agentRuntimeDaemonFacetProtocol';
import {
    createRunnerAgentDaemonFacets,
} from '@/agent/runtime/session/process/runnerAgentDaemonFacets';
import {
    AgentRuntimeDaemonServiceRequestV1Schema,
    AgentRuntimeDaemonServiceResponseV1Schema,
    type AgentRuntimeDaemonServiceResponseV1,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import {
    RunnerDaemonPluginServiceResultV1Schema,
    RunnerDaemonPluginServiceOperationV1Schema,
    decodeRunnerDaemonPluginServiceWireValueV1,
    type RunnerDaemonPluginServiceOperationV1,
} from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import {
    createRunnerManagedServicesClient,
    createRunnerManagedServicesCustodyPort,
    type RunnerManagedProviderCustodyClaimV1,
    type RunnerManagedProviderCustodyScopeV1,
} from '@/agent/runtime/session/process/runnerManagedServicesCustody';
import {
    prepareRunnerDaemonPluginServices,
} from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import {
    createRunnerAgentDaemonFacetService,
    type RunnerAgentDaemonFacetService,
} from '@/daemon/agentRuntime/runnerAgentDaemonFacetService';
import {
    createRunnerDaemonPluginServicesHost,
    type RunnerDaemonCurrentGlobalActionExecutor,
    type RunnerDaemonCurrentGlobalExternalSessionsOwner,
    type RunnerDaemonCurrentGlobalMcpOwner,
} from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import {
    createLocalPathPluginDistributionIdentity,
    createPluginTrustRecord,
} from '@/plugins/store/install/trustIdentity';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import {
    PluginStateRecordSchema,
} from '@/plugins/store/state';
import {
    writeCommittedLocalPathPluginFixture,
} from '@/plugins/store/state.testkit';
import {
    readCurrentCommittedPluginGenerations,
} from '@/plugins/store/registry/generationStore';
import {
    resolveMergedContributionRegistry,
} from '@/plugins/projection/registry/createResolvedContributionRegistry';
import {
    createManagedPluginSourceCustody,
} from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import {
    createUnavailablePluginServices,
} from '@/plugins/runtime/invocation/services/unavailable';
import {
    resolveRetainedAgentSessionRealtimeVoiceAuthority,
} from '@/agent/runtime/session/realtime/resolveAgentSessionRealtimeVoiceAuthority';
import {
    loadRetainedAgentRuntimeLeaf,
} from '@/plugins/runtime/runner/loadRetainedAgentRuntimeLeaf';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createBoundedAgentExternalSessionsContribution } from '@/session/external/agentExternalSessionsInvocation';
import { createAgentExternalSessionsExecutionSurface } from '@/agent/runtime/registry/agentExternalSessionsExecutionSurface';
import { resolveAgentContributionQualifiedId } from '@/plugins/projection/registry/agentRoutingIdentity';
import type {
    StablePluginConnectedAccountsOwner,
} from '@/plugins/runtime/invocation/services/connectedAccounts';
import {
    createExternalSessionHostOperationOwner,
    type ExternalSessionHostOperationSet,
} from '@/session/external/hostOperationOwner';
import type {
    ExternalSessionFollowHostOperation,
} from '@/session/external/followHostOperation';

import {
    resolveExecutablePluginRuntimeRegistry as resolveExecutablePluginRuntimeRegistryProduction,
    type ResolvedExecutablePluginRuntimeRegistry,
} from './resolveExecutablePluginRuntimeRegistry';
import { createPluginReloadController } from './reload/controller';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import {
    normalizeServerHttpBaseUrl,
    runWithServerHttpBaseUrl,
} from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';

function resolveExecutablePluginRuntimeRegistry(
    params: NonNullable<Parameters<typeof resolveExecutablePluginRuntimeRegistryProduction>[0]> = {},
) {
    return resolveExecutablePluginRuntimeRegistryProduction({
        ...params,
        resolveDevelopmentSourceAuthority:
            params.resolveDevelopmentSourceAuthority
            ?? (({ pluginId, rootPath }) => ({
                kind: 'development' as const,
                registeredRootId: `retained-routing-integration:${pluginId}`,
                canonicalRoot: rootPath,
                observedRevision: 1,
            })),
    });
}

/** A signed-in computer admits its plugins from the Account's list; this Home switched none off. */
function serveAccountPluginList(home: FastifyInstance): void {
    const path = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
    home.post(path, async request => readBundledPluginAvailabilityHttpFixture(path, request.body));
}

const externalSessionsBoundary = vi.hoisted(() => ({
    readStoredCredentials: vi.fn(async () => ({
        token: 'current-global-routing-token',
        encryption: null,
    })),
}));

vi.mock('@/persistence', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readStoredCredentials: externalSessionsBoundary.readStoredCredentials,
}));

const PLUGIN_ID = 'acme.retained-service-routing';
const AGENT_ID = 'routing-agent';
const QUALIFIED_AGENT_ID = `${PLUGIN_ID}/${AGENT_ID}`;
const SESSION_ID = 'session-retained-routing';
const DEPENDENCY_ID = 'routing-tool';
const MCP_SERVER_ID = 'routing-tools';
const MCP_CURRENT_ONLY_SERVER_ID = 'routing-current-only';
const MCP_DISCOVERY_SOURCE_ID = 'routing-discovery';
const VOICE_PROVIDER_ID = 'routing-realtime-voice';
const SOURCE = Object.freeze({ kind: 'retainedRoutingFixture' as const });
type TurnWitness = Readonly<{
    turnId: string;
    inputId: string;
    userMessageSeq: number | null;
    userMessageSeqs: readonly number[];
}>;
const FIRST_WITNESS = Object.freeze({
    turnId: 'turn-g-before-h',
    inputId: 'input-g-before-h',
    userMessageSeq: 1,
    userMessageSeqs: Object.freeze([1]),
}) satisfies TurnWitness;
const LATER_WITNESS = Object.freeze({
    turnId: 'turn-g-after-h',
    inputId: 'input-g-after-h',
    userMessageSeq: 2,
    userMessageSeqs: Object.freeze([2]),
}) satisfies TurnWitness;

function sameWitness(
    left: TurnWitness | undefined,
    right: TurnWitness,
): boolean {
    return Boolean(
        left
        && left.turnId === right.turnId
        && left.inputId === right.inputId
        && left.userMessageSeq === right.userMessageSeq
        && JSON.stringify(left.userMessageSeqs)
            === JSON.stringify(right.userMessageSeqs),
    );
}

async function createTrustedLocalLinkInstall(input: Readonly<{
    pluginRoot: string;
    version: string;
}>) {
    const distribution =
        await createLocalPathPluginDistributionIdentity(
            input.pluginRoot,
        );
    return Object.freeze({
        distribution,
        trust: createPluginTrustRecord({
            pluginId: PLUGIN_ID,
            distribution,
            approvedAtMs: Date.now(),
        }),
        install: Object.freeze({
            mode: 'link' as const,
            manifestVersion: input.version,
            installedPath: null,
            trust: createPluginTrustRecord({
                pluginId: PLUGIN_ID,
                distribution,
                approvedAtMs: Date.now(),
            }),
            updatePolicy: 'allowed' as const,
            optionalAccess: Object.freeze([]),
        }),
    });
}

function pluginManifest(input: Readonly<{
    version: 'G' | 'H' | 'I';
    accountServiceId: string;
    toolName: string;
    policyOrigin?: string;
}>) {
    const policyOrigin = input.policyOrigin ?? 'https://policy.example.test';
    const manifestVersion = input.version === 'G'
        ? '1.0.0'
        : input.version === 'H'
            ? '2.0.0'
            : '3.0.0';
    return {
        schemaVersion: 2,
        id: PLUGIN_ID,
        version: manifestVersion,
        displayName: `Retained routing ${input.version}`,
        engines: { happier: '^0.3.0' },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './daemon.mjs' },
        activation: { events: [{ kind: 'startup' }] },
        hostAccess: {
            required: [{
                id: 'routing-process',
                capability: 'process',
                reason: 'Run the exact retained managed dependency.',
                scope: {
                    executables: [{
                        kind: 'managedDependency',
                        id: DEPENDENCY_ID,
                    }],
                },
            }, {
                id: 'routing-mcp',
                capability: 'mcp',
                reason: 'Use the retained Agent admitted MCP maximum.',
                scope: {
                    serverRefs: [
                        MCP_SERVER_ID,
                    ],
                    discoverySourceRefs: [
                        MCP_DISCOVERY_SOURCE_ID,
                    ],
                    operations: [
                        'listTools',
                        'callTools',
                        'discover',
                    ],
                },
            }, {
                id: 'routing-network',
                capability: 'network',
                reason: 'Use the retained Agent declared HTTP endpoint.',
                scope: {
                    targets: [{
                        kind: 'fixedOrigin',
                        origin: policyOrigin,
                    }],
                    methods: ['GET'],
                },
            }, {
                id: 'routing-sessions-read',
                capability: 'sessions',
                reason: 'Read the current external-session projection.',
                scope: {
                    access: ['read'],
                },
            }],
            optional: [],
        },
        contributes: {
            settings: [{
                id: 'runner-preferences',
                title: 'Runner preferences',
                target: { kind: 'agent', agent: AGENT_ID },
                scope: 'daemon',
                fields: [{
                    id: 'retained-generation',
                    title: 'Retained generation',
                    schema: {
                        type: 'string',
                        enum: [input.version],
                    },
                    default: input.version,
                }],
            }],
            connectedAccountDescriptors: [{
                id: input.accountServiceId,
                title: `Account ${input.version}`,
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
            managedDependencies: [{
                id: DEPENDENCY_ID,
                title: `Routing tool ${input.version}`,
                executable: input.toolName,
                sources: [{
                    kind: 'system',
                    executableNames: [input.toolName],
                }],
            }],
            mcp: {
                servers: [{
                    id: MCP_SERVER_ID,
                    title: `Routing tools ${input.version}`,
                    kind: 'dynamic',
                    sessionScope: 'session',
                }, ...(input.version === 'G' ? [] : [{
                    id: MCP_CURRENT_ONLY_SERVER_ID,
                    title: 'Current-only routing tools',
                    kind: 'dynamic' as const,
                    sessionScope: 'session' as const,
                }])],
                discoverySources: [{
                    id: MCP_DISCOVERY_SOURCE_ID,
                    title: 'Routing discovery',
                    loadedInHappierSessions: true,
                }],
            },
            requestInterceptors: input.version === 'G' ? [] : [{
                id: 'deny-retained-http',
                origins: [policyOrigin],
                methods: ['GET'],
            }],
            agents: [{
                id: AGENT_ID,
                title: `Routing Agent ${input.version}`,
                runtime: { kind: 'custom' },
                primary: 'sessions',
                connectedAccounts: [{
                    purpose: 'stable-account',
                    service: input.accountServiceId,
                    required: true,
                    materializationKinds: ['environment'],
                }],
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
                        externalLinkedTakeover: {
                            writerSafety: 'unsupported',
                        },
                        sources: [{
                            sourceKind: SOURCE.kind,
                            terminalFollow: {
                                userRowClassification: 'explicitV1',
                            },
                            schema: {
                                fields: [{
                                    kind: 'literal',
                                    name: 'kind',
                                    value: SOURCE.kind,
                                }],
                            },
                            key: {
                                segments: [{
                                    kind: 'literal',
                                    value: SOURCE.kind,
                                }],
                            },
                            instances: [{
                                kind: 'default',
                                constants: {},
                            }],
                        }],
                    },
                },
            }],
            voiceProviders: [{
                id: VOICE_PROVIDER_ID,
                title: `Routing realtime ${input.version}`,
                kind: 'conversation',
                roles: ['realtime_conversation'],
                platforms: ['web'],
                capabilities: {
                    turn: { cancelResponse: false, bargeIn: false },
                },
                execution: {
                    kind: 'experimental_agent_session_realtime',
                    agent: AGENT_ID,
                    supportedRuntimeVersions: ['1.0.0'],
                },
                client: {
                    artifactId: 'routing-realtime-client',
                    exportName: 'activate',
                },
            }],
        },
    };
}

async function writePluginSource(input: Readonly<{
    pluginRoot: string;
    version: 'G' | 'H' | 'I';
    accountServiceId: string;
    toolName: string;
    policyOrigin?: string;
}>): Promise<void> {
    await mkdir(join(input.pluginRoot, '.happier-plugin'), {
        recursive: true,
    });
    await writeFile(
        join(input.pluginRoot, '.happier-plugin', 'plugin.json'),
        JSON.stringify(pluginManifest(input)),
        'utf8',
    );
    await writeFile(
        join(input.pluginRoot, 'agentRuntime.mjs'),
        `const version = ${JSON.stringify(input.version)};
        export const routingAgentRuntimeFactory = () => ({
            sessions: {
                async open(request) {
                    return {
                        sessionId: request.sessionId,
                        async send() { return { status: 'admitted' }; },
                        watch() { return { dispose() {} }; },
                        async dispose() {},
                        realtimeConversation: {
                            async inspect() {
                                return version === 'G'
                                    ? { status: 'available', transport: 'webrtc' }
                                    : {
                                        status: 'unavailable',
                                        reason: 'feature_unavailable',
                                        diagnostic: {
                                            code: 'current_generation_voice',
                                            severity: 'info',
                                        },
                                    };
                            },
                            async start() {
                                return {
                                    status: 'unavailable',
                                    diagnostic: {
                                        code: 'routing_realtime_not_started',
                                        severity: 'info',
                                    },
                                };
                            },
                        },
                    };
                }
            },
            async dispose() {}
        });
        export const routingExternalSessions = Object.freeze({
            async resolveSource(request) {
                return { ok: true, value: { source: request.source } };
            },
            async listCandidates(request) {
                return { ok: true, value: {
                    candidates: [{
                        remoteSessionId: request.cursor
                            ? 'current-' + version + '-page-2'
                            : 'current-' + version,
                        title: request.cursor
                            ? 'Current ' + version + ' page 2'
                            : 'Current ' + version,
                        updatedAtMs: version === 'H' ? 2 : 1,
                        linkData: { ownerVersion: version }
                    }],
                    nextCursor: request.cursor ? null : 'native-' + version + '-page-2'
                } };
            },
            async resolveLinkIdentity(request) {
                return { ok: true, value: {
                    source: request.source,
                    remoteSessionId: request.remoteSessionId,
                    linkData: { ...(request.linkData ?? {}), ownerVersion: version }
                } };
            },
            async resolveLinkedIdentity(request) {
                return { ok: true, value: {
                    source: request.source,
                    remoteSessionId: request.remoteSessionId,
                    linkData: { ...request.linkData, ownerVersion: version }
                } };
            },
            async pageTranscript() {
                return { ok: true, value: {
                    items: [], nextCursor: null, tailCursor: 'native-' + version,
                    hasMore: false, truncated: false
                } };
            },
            async readAfterTranscript() {
                return { ok: true, value: { outcome: 'already_current' } };
            }
        });\n`,
        'utf8',
    );
    await writeFile(
        join(input.pluginRoot, 'voice.mjs'),
        'export function activate() {}\n',
        'utf8',
    );
    await writeFile(
        join(input.pluginRoot, 'daemon.mjs'),
        `import {
            routingAgentRuntimeFactory,
            routingExternalSessions
        } from './agentRuntime.mjs';
        const version = ${JSON.stringify(input.version)};
        export function activate(api) {
            api.connectedAccounts.register(
                ${JSON.stringify(input.accountServiceId)},
                {
                    authentication: {
                        modes: {
                            manual: {
                                kind: 'manual',
                                async complete() {
                                    return {
                                        status: 'connected',
                                        accountId: 'fixture-account',
                                        displayName: 'Fixture account',
                                        scopes: []
                                    };
                                }
                            }
                        }
                    },
                    async refresh() {
                        return { status: 'unavailable' };
                    },
                    async revoke() {
                        return { status: 'remoteUnsupported' };
                    },
                    async status() {
                        return {
                            status: 'connected',
                            displayName: 'Fixture account'
                        };
                    },
                    async materialize() {
                        return {
                            kind: 'environment',
                            env: { ROUTING_ACCOUNT_VERSION: version }
                        };
                    }
                }
            );
            api.agents.register(
                ${JSON.stringify(AGENT_ID)},
                routingAgentRuntimeFactory,
                { sessionRunnerFactory: {
                    module: './agentRuntime.mjs',
                    export: 'routingAgentRuntimeFactory',
                    externalSessionsExport: 'routingExternalSessions',
                    runtimeApiVersion: 1
                } }
            );
            api.agents.registerExternalSessions(
                ${JSON.stringify(AGENT_ID)},
                routingExternalSessions
            );
            const createMcpRuntime = (id) => ({
                async dispose() {},
                async listTools() {
                    return { items: [{
                        name: id + '-' + version,
                        inputSchema: { type: 'object' }
                    }] };
                },
                async callTool(request) {
                    return {
                        generation: version,
                        serverId: id,
                        name: request.name
                    };
                },
                async listResources() { return { items: [] }; },
                async listResourceTemplates() { return { items: [] }; },
                async readResource(request) {
                    return { contents: [{
                        uri: request.uri,
                        text: version
                    }] };
                },
                async subscribeResource() {
                    return { async dispose() {} };
                },
                async listPrompts() { return { items: [] }; },
                async getPrompt() { return { messages: [] }; }
            });
            api.mcp.registerServer(
                ${JSON.stringify(MCP_SERVER_ID)},
                createMcpRuntime(${JSON.stringify(MCP_SERVER_ID)})
            );
            if (version !== 'G') {
                api.mcp.registerServer(
                    ${JSON.stringify(MCP_CURRENT_ONLY_SERVER_ID)},
                    createMcpRuntime(${JSON.stringify(MCP_CURRENT_ONLY_SERVER_ID)})
                );
            }
            api.mcp.registerDiscoverySource(
                ${JSON.stringify(MCP_DISCOVERY_SOURCE_ID)},
                async () => ({
                    items: [{
                        provider: {
                            pluginId: ${JSON.stringify(PLUGIN_ID)},
                            localId: ${JSON.stringify(MCP_DISCOVERY_SOURCE_ID)}
                        },
                        discoveryId: 'routing-' + version,
                        title: 'Routing discovery ' + version,
                        metadata: { generation: version }
                    }]
                })
            );
            if (version !== 'G') {
                api.interceptors.register(
                    'deny-retained-http',
                    async (request) => {
                        if (request.url.endsWith('/blocked')) {
                            return {
                                decision: 'deny',
                                code: 'retained_policy_blocked',
                            };
                        }
                        if (
                            request.headers.authorization !== 'Bearer runner-caller-value'
                            || request.headers['x-tenant-label'] !== 'caller-visible'
                        ) {
                            return {
                                decision: 'deny',
                                code: 'retained_policy_unexpected_headers',
                            };
                        }
                        return {
                            decision: 'continue',
                            request: {
                                ...request,
                                headers: {
                                    ...request.headers,
                                    'x-tenant-label': 'rewritten-by-current-policy',
                                },
                            },
                        };
                    }
                );
            }
        }\n`,
        'utf8',
    );
}

async function installCurrentSource(input: Readonly<{
    happyHomeDir: string;
    pluginRoot: string;
    version: string;
    retainedCurrentHostGenerationIds?: readonly string[];
}>): Promise<void> {
    const identity = await createTrustedLocalLinkInstall(input);
    const catalogRecord = PluginStateRecordSchema.parse({
        source: {
            kind: 'path',
            locator: input.pluginRoot,
            trustPolicy: 'local_trusted',
            installPolicy: 'link',
            resolvedPath: input.pluginRoot,
            manifestPath: join(
                input.pluginRoot,
                '.happier-plugin',
                'plugin.json',
            ),
        },
        compatibility: { status: 'compatible', diagnostics: [] },
        install: identity.install,
        state: { enabled: true },
    });
    await writeCommittedLocalPathPluginFixture({
        happyHomeDir: input.happyHomeDir,
        pluginId: PLUGIN_ID,
        sourceRootPath: input.pluginRoot,
        plugin: catalogRecord,
        ...(input.retainedCurrentHostGenerationIds
            ? {
                retainedCurrentHostGenerationIds:
                    input.retainedCurrentHostGenerationIds,
            }
            : {}),
    });
}

async function readCurrentFixtureGenerationAuthority(input: Readonly<{
    happyHomeDir: string;
    expectedVersion: 'H' | 'I';
}>) {
    const generationAuthority =
        await readCurrentCommittedPluginGenerations(
            resolvePluginStorePaths({
                happyHomeDir: input.happyHomeDir,
            }),
            { isolateInvalidInstalledGenerations: true },
        );
    if (!generationAuthority?.commit || !generationAuthority.generations.has(PLUGIN_ID)) {
        throw new Error(
            `Expected current ${input.expectedVersion} generation authority`,
        );
    }
    return { ...generationAuthority, commit: generationAuthority.commit };
}

function responseErrorCode(error: unknown): string {
    const explicit = error && typeof error === 'object'
        ? Reflect.get(error, 'code')
        : undefined;
    if (typeof explicit === 'string' && explicit.trim()) {
        return explicit;
    }
    if (error instanceof Error && error.message.trim()) {
        return error.message;
    }
    return 'agent_runtime_daemon_service_unavailable';
}

function facetLoopback(
    service: RunnerAgentDaemonFacetService,
    responses: AgentRuntimeDaemonServiceResponseV1[],
): NonNullable<
    Parameters<typeof createRunnerAgentDaemonFacets>[0]['dispatch']
> {
    return async (input) => {
        const request = AgentRuntimeDaemonServiceRequestV1Schema.parse(
            JSON.parse(JSON.stringify(
                input.createRequest('A'.repeat(43)),
            )),
        );
        let response: AgentRuntimeDaemonServiceResponseV1;
        try {
            const result = await service.dispatch({
                sessionId: input.authority.sessionId,
                runner: input.authority.runner,
                retainedAgent: input.authority.retainedAgent,
                operation:
                    RunnerAgentDaemonFacetOperationV1Schema.parse(
                        request.operation,
                    ),
                ...(input.signal ? { signal: input.signal } : {}),
            });
            response = { ok: true, result };
        } catch (error) {
            response = {
                ok: false,
                error: {
                    code: responseErrorCode(error),
                    message: error instanceof Error
                        ? error.message
                        : 'Daemon facet unavailable',
                },
            };
        }
        const parsed = AgentRuntimeDaemonServiceResponseV1Schema.parse(
            JSON.parse(JSON.stringify(response)),
        );
        responses.push(parsed);
        return parsed;
    };
}

function snapshot(id: string): ManagedServiceSnapshot {
    return Object.freeze({
        id,
        state: 'healthy',
        mode: 'attach',
        baseUrl: 'http://127.0.0.1:4312',
        startedAtMs: 1_000,
        lastHealthyAtMs: 1_001,
        diagnostics: Object.freeze([]),
        diagnosticsTruncated: false,
    });
}

function managedServiceHandle(id: string): ManagedServiceHandle {
    const current = snapshot(id);
    return Object.freeze({
        snapshot: () => current,
        observe(
            listener: Parameters<ManagedServiceHandle['observe']>[0],
        ) {
            listener(current);
            return Object.freeze({ dispose() {} });
        },
        waitUntilHealthy: async () => current,
        async request() {
            throw new Error('Unexpected managed service request');
        },
        stop: async () => Object.freeze({ status: 'stopped' as const }),
        async dispose() {},
    });
}

function providerRuntimeBindingBasis(): ProviderRuntimeBindingBasisV1 {
    return {
        v: 1,
        deployment: {
            kind: 'managedLocal',
            implementationIdentity: {
                pluginId: 'acme.provider-p',
                localId: 'gateway',
            },
            managedRuntime: {
                kind: 'managed',
                dependencies: [],
                endpointTemplateIds: ['messages'],
                connectedAccounts: [],
                requestAuthUses: [],
            },
            purposeBindings: { v: 1, bindings: [] },
            gatewayPlacement: { kind: 'sessionMachine' },
        },
        agentTargetKey: 'backend:routing-agent',
        connectionId:
            ProviderConnectionIdSchema.parse('connection-provider-p'),
        contributionKey: 'acme.provider-p/gateway',
        endpoint: {
            endpointTemplateId: 'messages',
            protocol: 'anthropic',
            publicHeaders: {},
        },
        runtimeCredentialTransport: null,
        prepared: { v: 1, materialization: 'spawnEnv' },
        adapterVersion: 1,
        credentialAuthorization: {
            connectionSecurityFingerprint: 'connection-security-p',
            grantFingerprint: 'provider-grant-p',
        },
        agentSupport: {
            acceptsProtocols: ['anthropic'],
            required: { streaming: true },
            credentialSupport: {
                supportsNoAuth: true,
                apiKeyTransports: [],
            },
            authIsolation: {
                suppressConnectedServiceIds: [],
                ownedEnvKeys: [],
            },
            materialization: 'spawnEnv',
            applyPolicy: 'restart_session',
            supportsFreeformModelIds: true,
        },
    };
}

function providerScope(): RunnerManagedProviderCustodyScopeV1 {
    return Object.freeze({
        v: 1,
        sessionId: SESSION_ID,
        runtimeBindingBasis: providerRuntimeBindingBasis(),
        pluginId: 'acme.provider-p',
        providerLocalId: 'gateway',
        occurrenceId: 'provider-p-occurrence',
        sourceCustody: createManagedPluginSourceCustody(
            'provider-p-generation',
            'npm',
        ),
        manifestAuthority: 'external',
        operationClaimId: 'session-demand:provider-p',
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

function providerClaim(
    scope: RunnerManagedProviderCustodyScopeV1,
): RunnerManagedProviderCustodyClaimV1 {
    return Object.freeze({ ...scope });
}

describe('retained Agent composed daemon-service routing (integration)', () => {
    it('lists through the bound runtime Account across input authors and rejects disabled or retired admission', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retained-list-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-retained-list-plugin-'));
        const home = fastify();
        const homeUrl = new URL(
            normalizeServerHttpBaseUrl(configuration.apiServerUrl),
        ).origin;
        const credentials = { token: 'retained-list-alice', encryption: null } as const;
        const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: homeUrl });
        const publishPolicy = (token: string, enabled: boolean, version: number) => setActiveAccountSettingsSnapshot({
            scopeKey: resolveAccountSettingsScopeKeyForToken(token),
            settingsVersion: version,
            loadedAtMs: version,
            source: 'network',
            settingsSecretsReadKeys: [],
            settings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions: { 'session.list': { enabled } } } }),
        });
        serveAccountPluginList(home);
        const domainRequests: string[] = [];
        const originalAxiosGet = axios.get.bind(axios);
        const currentnessGet = vi.spyOn(axios, 'get').mockImplementation(
            async (url, config) => String(url).endsWith(
                '/v1/account/encryption/currentness',
            )
                ? {
                    data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
                    status: 200,
                    statusText: 'OK',
                    headers: Object.freeze({}),
                    config: { headers: new AxiosHeaders() },
                }
                : await originalAxiosGet(url, config),
        );
        home.get(`/v2/sessions/${SESSION_ID}`, async (request) => {
            domainRequests.push(String(request.headers.authorization));
            return {
                session: createSessionRecordFixture({
                    id: SESSION_ID,
                    encryptionMode: 'plain',
                    metadata: JSON.stringify({
                        summary: { text: 'Runtime Account work' },
                    }),
                }),
            };
        });
        let registry: ResolvedExecutablePluginRuntimeRegistry | null = null;
        vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
        vi.stubEnv('HAPPIER_ACTIONS_SETTINGS_V1', '');
        resetInMemoryAccountSettingsContextForTests();
        externalSessionsBoundary.readStoredCredentials.mockResolvedValue(
            credentials,
        );
        publishPolicy(credentials.token, true, 1);
        try {
            await writePluginSource({ pluginRoot, version: 'G', accountServiceId: 'account-g', toolName: process.execPath });
            await installCurrentSource({ happyHomeDir, pluginRoot, version: '1.0.0' });
            const resolvedContributes = await resolveMergedContributionRegistry({
                happyHomeDir,
            });
            const contributes = Object.freeze({
                ...resolvedContributes,
                // Production obtains this from the current Machine
                // materialization. The fixture projects that same host-owned
                // fact; retained plugin input cannot supply or replace it.
                materializationIdsByPluginId: Object.freeze({
                    ...(resolvedContributes.materializationIdsByPluginId ?? {}),
                    [PLUGIN_ID]: 'materialization-retained-list-current',
                }),
            });
            registry = await runWithServerHttpBaseUrl(homeUrl, () => (
                resolveExecutablePluginRuntimeRegistry({
                    happyHomeDir,
                    contributes,
                    resolveCurrentMachineId: () => 'machine-retained-list',
                })
            ));
            await registry.activateContributionsOnDemand([{ pluginId: PLUGIN_ID, family: 'agents', localId: AGENT_ID }]);
            const binding = registry.agentRuntimesByAgentId.get(QUALIFIED_AGENT_ID)?.sessionRunnerFactoryBinding;
            if (!binding || !registry.createRetainedRunnerAgentCurrentGlobalActionsService) throw new Error('Retained Agent binding unavailable');
            let current = true;
            // Input/turn witnesses carry causal facts only; alternating human inputs never supply credentials.
            let witness: AgentInvocationTurnAdmissionWitness = {
                ...FIRST_WITNESS,
                inputId: 'alice-input',
                callerPermissionMode: 'default',
            };
            const actions = await registry.createRetainedRunnerAgentCurrentGlobalActionsService({
                binding, sessionId: SESSION_ID, correlationId: 'retained-list',
                signal: new AbortController().signal,
                readActiveTurnAdmissionWitness: () => witness,
                isOccurrenceCurrent: () => current,
            });
            const invoke = () => runWithServerHttpBaseUrl(homeUrl, () => actions.execute('session.list', { view: 'awareness' }));
            const awarenessResult = await invoke();
            expect(awarenessResult).toMatchObject({
                view: 'awareness',
                sessions: [{ sessionId: SESSION_ID }],
            });
            expect(Object.keys(awarenessResult).sort()).toEqual([
                'hasNext', 'nextCursor', 'projectionVersion', 'sessions', 'view',
            ]);
            witness = { ...LATER_WITNESS, inputId: 'bob-input', callerPermissionMode: 'default' };
            await expect(invoke()).resolves.toMatchObject({ sessions: [{ sessionId: SESSION_ID }] });
            expect(domainRequests).toEqual([`Bearer ${credentials.token}`, `Bearer ${credentials.token}`]);
            publishPolicy(credentials.token, false, 2);
            await expect(invoke()).rejects.toMatchObject({ code: 'action_disabled' });
            publishPolicy(credentials.token, true, 3);
            current = false;
            await expect(invoke()).rejects.toMatchObject({ code: 'plugin_action_generation_retired' });
            expect(domainRequests).toHaveLength(2);
        } finally {
            restoreHttp();
            currentnessGet.mockRestore();
            vi.unstubAllEnvs();
            resetActiveAccountSettingsSnapshotForTests();
            resetInMemoryAccountSettingsContextForTests();
            externalSessionsBoundary.readStoredCredentials.mockResolvedValue({ token: 'current-global-routing-token', encryption: null });
            await registry?.dispose();
            await home.close();
            await Promise.all([rm(happyHomeDir, { recursive: true, force: true }), rm(pluginRoot, { recursive: true, force: true })]);
        }
    }, 60_000);

    it('routes retained G through stable/current/private owners without H aliasing or replay and keeps adopted P distinct', async () => {
        const happyHomeDir = await mkdtemp(join(
            tmpdir(),
            'happier-retained-routing-home-',
        ));
        const pluginRoot = await mkdtemp(join(
            tmpdir(),
            'happier-retained-routing-plugin-',
        ));
        const toolRoot = await mkdtemp(join(
            tmpdir(),
            'happier-retained-routing-tools-',
        ));
        const toolSuffix = process.platform === 'win32' ? '.exe' : '';
        const gToolName = `retained-routing-g${toolSuffix}`;
        const hToolName = `retained-routing-h${toolSuffix}`;
        const gToolPath = join(toolRoot, gToolName);
        const hToolPath = join(toolRoot, hToolName);
        await Promise.all([
            process.platform === 'win32'
                ? copyFile(process.execPath, gToolPath)
                : symlink(process.execPath, gToolPath),
            process.platform === 'win32'
                ? copyFile(process.execPath, hToolPath)
                : symlink(process.execPath, hToolPath),
        ]);
        const originalPath = process.env.PATH;
        process.env.PATH = `${toolRoot}${delimiter}${originalPath ?? ''}`;

        const connectedAccountGetBinding = vi.fn<
            StablePluginConnectedAccountsOwner['getBinding']
        >(async (input) => Object.freeze({
            purpose: input.purpose.purpose,
            service: input.serviceRefs[0]!,
            account: Object.freeze({
                service: input.serviceRefs[0]!,
                accountId: 'account-retained-routing',
            }),
            target: Object.freeze({
                kind: 'group' as const,
                displayName: 'Live owner after H',
            }),
        }));
        const stableConnectedAccountsOwner = Object.freeze({
            getBinding: connectedAccountGetBinding,
            requestSelection: vi.fn<
                StablePluginConnectedAccountsOwner['requestSelection']
            >(async (input) => Object.freeze({
                purpose: input.purpose.purpose,
                service: input.serviceRefs[0]!,
                account: Object.freeze({
                    service: input.serviceRefs[0]!,
                    accountId: 'account-retained-routing',
                }),
                target: Object.freeze({
                    kind: 'group' as const,
                    displayName: 'Live owner after H',
                }),
            })),
            materialize: vi.fn<
                StablePluginConnectedAccountsOwner['materialize']
            >(async (input): Promise<
                PluginConnectedAccountMaterialization
            > => input.request.kind === 'environment'
                ? Object.freeze({
                    kind: 'environment',
                    env: Object.freeze({}),
                })
                : input.request.kind === 'httpHeaders'
                    ? Object.freeze({
                        kind: 'httpHeaders',
                        headers: Object.freeze({}),
                    })
                    : Object.freeze({
                        kind: 'files',
                        files: Object.freeze({}),
                    })),
            listAccounts: async () => {
                throw new Error('Connected Account listing is outside this fixture');
            },
            materializeListedAccount: async () => {
                throw new Error('Exact-listed Connected Account materialization is outside this fixture');
            },
            watch: vi.fn<StablePluginConnectedAccountsOwner['watch']>(
                () => Object.freeze({ dispose() {} }),
            ),
        }) satisfies StablePluginConnectedAccountsOwner;

        let gRegistry: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let hRegistry: ResolvedExecutablePluginRuntimeRegistry | null = null;
        let pluginServicesHost: ReturnType<
            typeof createRunnerDaemonPluginServicesHost
        > | null = null;
        let reloadController: ReturnType<
            typeof createPluginReloadController
        > | null = null;
        const facetServices: RunnerAgentDaemonFacetService[] = [];
        const facetOwners: ReturnType<
            typeof createExternalSessionHostOperationOwner
        >[] = [];
        let providerCustody: ReturnType<
            typeof createRunnerManagedServicesCustodyPort
        > | null = null;
        let releaseGManagedDependencyRetention:
            (() => void) | null = null;
        const pluginServicesLifetime = new AbortController();
        const currentGlobalFollowOwner =
            createExternalSessionHostOperationOwner();
        const currentGlobalFollowSubscriptionDispose = vi.fn(async () => {});
        const currentGlobalFollowOperation:
            ExternalSessionFollowHostOperation = Object.freeze({
                async execute() {
                    return Object.freeze({
                        status: 'following' as const,
                        startingCursor: 'current-global-follow-cursor',
                        subscription: Object.freeze({
                            async dispose() {
                                await currentGlobalFollowSubscriptionDispose();
                            },
                        }),
                    });
                },
            });
        const currentGlobalFollowInstallation =
            await currentGlobalFollowOwner.install({
                followOperation: currentGlobalFollowOperation,
            });
        facetOwners.push(currentGlobalFollowOwner);
        const home = fastify();
        serveAccountPluginList(home);
        const restoreHttp = installAxiosFastifyAdapter({ app: home,
            origin: new URL(normalizeServerHttpBaseUrl(configuration.apiServerUrl)).origin });
        const policyServer = fastify();
        const httpRequests: Array<Readonly<{
            path: string;
            authorization: string | undefined;
            tenantLabel: string | string[] | undefined;
        }>> = [];
        policyServer.addHook('onRequest', async request => {
            httpRequests.push({ path: request.url, authorization: request.headers.authorization,
                tenantLabel: request.headers['x-tenant-label'] });
        });
        policyServer.get('/allowed', async () => 'allowed');
        try {
            const policyOrigin = await policyServer.listen({ host: '127.0.0.1', port: 0 });
            await writePluginSource({
                pluginRoot,
                version: 'G',
                policyOrigin,
                accountServiceId: 'account-g',
                toolName: gToolName,
            });
            await installCurrentSource({
                happyHomeDir,
                pluginRoot,
                version: '1.0.0',
            });
            const gContributes = await resolveMergedContributionRegistry({
                happyHomeDir,
            });
            expect(
                gContributes.pluginDiagnosticsByPluginId[PLUGIN_ID] ?? [],
            ).toEqual([]);
            expect(gContributes.activationTargets).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ pluginId: PLUGIN_ID }),
                ]),
            );
            reloadController = createPluginReloadController({
                resolveRuntimeRegistry: async () => gRegistry!,
            });
            gRegistry = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                generation: 1,
                connectedAccounts: stableConnectedAccountsOwner,
                currentGlobalExternalSessionsRouter:
                    reloadController.currentGlobalExternalSessions,
            });
            await gRegistry.activateContributionsOnDemand([{
                pluginId: PLUGIN_ID,
                family: 'agents',
                localId: AGENT_ID,
            }]);
            expect(gRegistry.targetActivationFacts).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        pluginId: PLUGIN_ID,
                        status: 'active',
                        diagnostics: [],
                    }),
                ]),
            );
            expect(gRegistry.contributes.agents).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        pluginId: PLUGIN_ID,
                        id: QUALIFIED_AGENT_ID,
                    }),
                ]),
            );
            const gAgent = gRegistry.agentRuntimesByAgentId.get(QUALIFIED_AGENT_ID);
            expect(gAgent).toMatchObject({
                hasPrimaryRuntime: true,
                sessionRunnerFactoryBinding: {
                    normalizedModulePath: 'agentRuntime.mjs',
                },
            });
            const binding = gAgent?.sessionRunnerFactoryBinding;
            expect(binding).toBeDefined();
            if (!binding) return;
            const bindingImmutableGenerationId =
                requireManagedImmutableGenerationId(binding.sourceCustody);
            const runner = Object.freeze({
                pid: process.pid,
                processStartTimeMs: 1,
                processCommandHash: 'a'.repeat(64),
                snapshotIdentity: 'retained-routing-runner',
            });
            const reserveManagedDependencyRetention =
                gRegistry.reserveManagedDependencyRetention;
            expect(reserveManagedDependencyRetention).toBeTypeOf('function');
            if (!reserveManagedDependencyRetention) return;
            const gManagedDependencyReservation =
                await reserveManagedDependencyRetention(
                    binding,
                );
            releaseGManagedDependencyRetention =
                gManagedDependencyReservation.release;
            const managedDependencyRetention =
                gManagedDependencyReservation.retention;
            expect(managedDependencyRetention).toMatchObject({
                qualifiedDependencyIds: [
                    `${PLUGIN_ID}/${DEPENDENCY_ID}`,
                ],
                sourceCustodies: [binding.sourceCustody],
            });
            expect(gRegistry.generation).toBe(1);

            const initialRegistryLease =
                await reloadController.acquireRuntimeRegistry();
            expect(initialRegistryLease.registry).toBe(gRegistry);
            await initialRegistryLease.release();

            let activeWitness: TurnWitness | null = null;
            let invocationAuthorityCurrent = true;
            const createRetainedInvocation = vi.fn(async (input: Readonly<{
                binding: typeof binding;
                sessionId: string;
                correlationId: string;
                cwd: string;
                environment: Readonly<Record<string, string>>;
                providerBindingActive: boolean;
                signal: AbortSignal;
                isOccurrenceCurrent(): boolean;
                managedDependencyRetention:
                    typeof managedDependencyRetention;
            }>) => {
                const lease = await reloadController!
                    .acquireRuntimeRegistry();
                const createRetained = lease.registry
                    .createRetainedRunnerAgentInvocationServices;
                if (!createRetained) {
                    await lease.release();
                    throw new Error(
                        'retained service factory unavailable',
                    );
                }
                try {
                    const projection = await createRetained(input);
                    await lease.release();
                    return projection;
                } catch (error) {
                    await lease.release();
                    throw error;
                }
            });
            const authorizedLaunchCommands: string[] = [];
            const daemonPluginOperations:
                RunnerDaemonPluginServiceOperationV1[] = [];
            const completedDaemonPluginOperations:
                RunnerDaemonPluginServiceOperationV1[] = [];
            pluginServicesHost = createRunnerDaemonPluginServicesHost({
                async createInvocation(input) {
                    if (isActivatedExecutionRunFactoryBinding(input.retainedAgent)) throw new Error('Expected the retained Session runner');
                    const retained = await createRetainedInvocation({
                        binding: input.retainedAgent,
                        sessionId: input.sessionId,
                        correlationId: input.invocationId,
                        cwd: pluginRoot,
                        environment: {},
                        providerBindingActive: false,
                        signal: input.signal,
                        isOccurrenceCurrent: () =>
                            invocationAuthorityCurrent,
                        managedDependencyRetention,
                    });
                    const currentGlobalMcp:
                        RunnerDaemonCurrentGlobalMcpOwner = Object.freeze({
                        async list(query) {
                            const currentLease = await reloadController!
                                .acquireRuntimeRegistry();
                            try {
                                const createCurrent = currentLease.registry
                                    .createRetainedRunnerAgentCurrentGlobalMcpService;
                                if (!createCurrent) {
                                    throw new Error(
                                        'current MCP service unavailable',
                                    );
                                }
                                return await (await createCurrent({
                                    binding: input.retainedAgent,
                                    sessionId: input.sessionId,
                                    correlationId: input.invocationId,
                                    signal: input.signal,
                                    isOccurrenceCurrent: () =>
                                        invocationAuthorityCurrent,
                                })).list(query);
                            } finally {
                                await currentLease.release();
                            }
                        },
                        async discover(provider, query, options) {
                            const currentLease = await reloadController!
                                .acquireRuntimeRegistry();
                            try {
                                const createCurrent = currentLease.registry
                                    .createRetainedRunnerAgentCurrentGlobalMcpService;
                                if (!createCurrent) {
                                    throw new Error(
                                        'current MCP service unavailable',
                                    );
                                }
                                return await (await createCurrent({
                                    binding: input.retainedAgent,
                                    sessionId: input.sessionId,
                                    correlationId: input.invocationId,
                                    signal: input.signal,
                                    isOccurrenceCurrent: () =>
                                        invocationAuthorityCurrent,
                                })).discover(provider, query, options);
                            } finally {
                                await currentLease.release();
                            }
                        },
                        async connect(ref, options) {
                            const currentLease = await reloadController!
                                .acquireRuntimeRegistry();
                            let transferred = false;
                            try {
                                const createCurrent = currentLease.registry
                                    .createRetainedRunnerAgentCurrentGlobalMcpService;
                                if (!createCurrent) {
                                    throw new Error(
                                        'current MCP service unavailable',
                                    );
                                }
                                const client = await (await createCurrent({
                                    binding: input.retainedAgent,
                                    sessionId: input.sessionId,
                                    correlationId: input.invocationId,
                                    signal: input.signal,
                                    isOccurrenceCurrent: () =>
                                        invocationAuthorityCurrent,
                                })).connect(ref, options);
                                let disposal: Promise<void> | null = null;
                                const dispose = () => {
                                    disposal ??= (async () => {
                                        await client.dispose();
                                        await currentLease.release();
                                    })();
                                    return disposal;
                                };
                                transferred = true;
                                return Object.freeze({
                                    listTools: client.listTools,
                                    callTool: client.callTool,
                                    listResources: client.listResources,
                                    listResourceTemplates:
                                        client.listResourceTemplates,
                                    readResource: client.readResource,
                                    subscribeResource:
                                        client.subscribeResource,
                                    listPrompts: client.listPrompts,
                                    getPrompt: client.getPrompt,
                                    dispose,
                                });
                            } finally {
                                if (!transferred) {
                                    await currentLease.release();
                                }
                            }
                        },
                    });
                    const withCurrentExternalSessions = async <T>(
                        operation: (
                            service:
                                RunnerDaemonCurrentGlobalExternalSessionsOwner,
                        ) => Promise<T>,
                    ): Promise<T> => {
                        const currentLease = await reloadController!
                            .acquireRuntimeRegistry();
                        try {
                            const createCurrent = currentLease.registry
                                .createRetainedRunnerAgentCurrentGlobalExternalSessionsService;
                            if (!createCurrent) {
                                throw new Error(
                                    'current External Sessions service unavailable',
                                );
                            }
                            return await operation(await createCurrent({
                                binding: input.retainedAgent,
                                sessionId: input.sessionId,
                                correlationId: input.invocationId,
                                signal: input.signal,
                                isOccurrenceCurrent: () =>
                                    invocationAuthorityCurrent,
                            }));
                        } finally {
                            await currentLease.release();
                        }
                    };
                    const currentGlobalExternalSessions:
                        RunnerDaemonCurrentGlobalExternalSessionsOwner =
                        Object.freeze({
                            async capabilities(options) {
                                return await withCurrentExternalSessions(
                                    async (service) =>
                                        await service.capabilities(options),
                                );
                            },
                            async list(query, options) {
                                return await withCurrentExternalSessions(
                                    async (service) =>
                                        await service.list(query, options),
                                );
                            },
                            async closeList(cursor, options) {
                                await withCurrentExternalSessions(
                                    async (service) =>
                                        await service.closeList(cursor, options),
                                );
                            },
                            async attach(ref, options) {
                                return await withCurrentExternalSessions(
                                    async (service) =>
                                        await service.attach(ref, options),
                                );
                            },
                            async readTranscript(ref, query, options) {
                                return await withCurrentExternalSessions(
                                    async (service) =>
                                        await service.readTranscript(
                                            ref,
                                            query,
                                            options,
                                        ),
                                );
                            },
                            async followTranscript(
                                ref,
                                options,
                                listener,
                            ) {
                                return await withCurrentExternalSessions(
                                    async (service) =>
                                        await service.followTranscript(
                                            ref,
                                            options,
                                            listener,
                                        ),
                                );
                            },
                            async takeover(ref, request, options) {
                                return await withCurrentExternalSessions(
                                    async (service) =>
                                        await service.takeover(
                                            ref,
                                            request,
                                            options,
                                        ),
                                );
                            },
                        });
                    return Object.freeze({
                        ...retained,
                        dispose() {},
                        authorizeOperation(witness, options) {
                            if (!invocationAuthorityCurrent) {
                                return false;
                            }
                            if (!witness) {
                                return options?.requireActiveTurn
                                    !== true;
                            }
                            return activeWitness
                                ? sameWitness(
                                    witness,
                                    activeWitness,
                                )
                                : false;
                        },
                        executeCurrentGlobalAction: async (
                            actionId,
                            actionInput,
                            options,
                        ) => {
                            const currentLease =
                                await reloadController!
                                    .acquireRuntimeRegistry();
                            try {
                                const createCurrent =
                                    currentLease.registry
                                        .createRetainedRunnerAgentCurrentGlobalActionsService;
                                if (!createCurrent) {
                                    throw new Error(
                                        'current Action service unavailable',
                                    );
                                }
                                const actions = await createCurrent({
                                    binding: input.retainedAgent,
                                    sessionId: input.sessionId,
                                    correlationId:
                                        input.invocationId,
                                    signal: input.signal,
                                    isOccurrenceCurrent: () =>
                                        invocationAuthorityCurrent,
                                });
                                const executeCurrentAction =
                                    actions.execute as (
                                        action: Parameters<
                                            RunnerDaemonCurrentGlobalActionExecutor
                                        >[0],
                                        actionInput: Parameters<
                                            RunnerDaemonCurrentGlobalActionExecutor
                                        >[1],
                                        actionOptions: Parameters<
                                            RunnerDaemonCurrentGlobalActionExecutor
                                        >[2],
                                    ) => Promise<unknown>;
                                return await executeCurrentAction(
                                    actionId,
                                    actionInput,
                                    options,
                                );
                            } finally {
                                await currentLease.release();
                            }
                        },
                        currentGlobalMcp,
                        currentGlobalExternalSessions,
                    });
                },
            });
            const daemonPluginDispatch: Parameters<
                typeof prepareRunnerDaemonPluginServices
            >[0]['dispatch'] = async (operation, options) => {
                daemonPluginOperations.push(operation);
                if (!pluginServicesHost) {
                    throw new Error('PluginServices host unavailable');
                }
                const hostedResult =
                    await pluginServicesHost.dispatch({
                        sessionId: SESSION_ID,
                        runner,
                        retainedAgent: binding,
                        // Mirror the real daemon network admission before dispatch.
                        operation: RunnerDaemonPluginServiceOperationV1Schema.parse(JSON.parse(JSON.stringify(operation))),
                        ...(options?.signal
                            ? { signal: options.signal }
                            : {}),
                    });
                completedDaemonPluginOperations.push(operation);
                const result = RunnerDaemonPluginServiceResultV1Schema.parse(
                    JSON.parse(JSON.stringify(
                        hostedResult,
                    )),
                );
                const decoded =
                    decodeRunnerDaemonPluginServiceWireValueV1(
                        result.value,
                    );
                if (
                    operation.kind
                        === 'plugin_exec.launch.authorize_v1'
                    && decoded
                    && typeof decoded === 'object'
                    && !Array.isArray(decoded)
                    && !(decoded instanceof Uint8Array)
                ) {
                    const launch = Reflect.get(decoded, 'launch');
                    if (
                        launch
                        && typeof launch === 'object'
                        && typeof Reflect.get(launch, 'command')
                            === 'string'
                    ) {
                        authorizedLaunchCommands.push(
                            Reflect.get(launch, 'command'),
                        );
                    }
                }
                return decoded;
            };
            const unavailable = createUnavailablePluginServices();
            const runnerServices =
                await prepareRunnerDaemonPluginServices({
                    invocationId: 'retained-routing-invocation',
                    signal: pluginServicesLifetime.signal,
                    dispatch: daemonPluginDispatch,
                    readActiveTurnAdmissionWitness: () =>
                        activeWitness,
                    local: {
                        availability: unavailable.availability,
                        logger: unavailable.logger,
                        sessions: unavailable.sessions,
                        deploymentSource: unavailable.deploymentSource,
                        managedServices:
                            unavailable.managedServices,
                        machineProvisioners: unavailable.machineProvisioners,
                        exec: unavailable.exec,
                        interactions: unavailable.interactions,
                        targetedContributions: unavailable.targetedContributions,
                        composerContent: unavailable.composerContent,
                        backgroundServices: unavailable.backgroundServices,
                    },
                });

            await runnerServices.storage.daemonSession.set(
                'retained-before-h',
                { generation: 'G' },
            );
            await expect(runnerServices.storage.daemonSession.get(
                'retained-before-h',
            )).resolves.toEqual({ generation: 'G' });
            await expect(runnerServices.settings.forScope({ kind: 'daemon' }).get(
                'retained-generation',
            )).resolves.toBe('G');
            const idleSettingsWatch = runnerServices.settings.forScope({ kind: 'daemon' }).watch(
                () => {},
            );
            await vi.waitFor(() => expect(
                daemonPluginOperations.some((operation) =>
                    operation.kind
                        === 'plugin_settings.watch.open_v1'),
            ).toBe(true));
            await expect(
                runnerServices.connectedAccounts.getBinding(
                    'stable-account',
                ),
            ).resolves.toMatchObject({
                service: {
                    pluginId: PLUGIN_ID,
                    localId: 'account-g',
                },
            });

            await writePluginSource({
                pluginRoot,
                version: 'H',
                policyOrigin,
                accountServiceId: 'account-h',
                toolName: hToolName,
            });
            await installCurrentSource({
                happyHomeDir,
                pluginRoot,
                version: '2.0.0',
            });
            const hGenerationAuthority =
                await readCurrentFixtureGenerationAuthority({
                    happyHomeDir,
                    expectedVersion: 'H',
                });
            const resolvedHRegistry =
                await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                generation: 1,
                generationAuthority: hGenerationAuthority,
                connectedAccounts: stableConnectedAccountsOwner,
                stableEventsBroker:
                    gRegistry.stableEventsBroker,
                externalSessionHostOperationOwner:
                    currentGlobalFollowOwner,
                currentGlobalExternalSessionsRouter:
                    reloadController.currentGlobalExternalSessions,
                resolveExternalSessionCurrentMachineId: () =>
                    'machine-current-global-routing',
            });
            await resolvedHRegistry.activateContributionsOnDemand([{
                pluginId: PLUGIN_ID,
                family: 'agents',
                localId: AGENT_ID,
            }]);
            const createActualHCurrentExternalSessions =
                resolvedHRegistry
                    .createRetainedRunnerAgentCurrentGlobalExternalSessionsService;
            expect(createActualHCurrentExternalSessions).toBeDefined();
            if (!createActualHCurrentExternalSessions) return;
            const actualHCurrentExternalSessions =
                await createActualHCurrentExternalSessions({
                    binding,
                    sessionId: SESSION_ID,
                    correlationId: 'current-global-owner-preservation',
                    signal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                });
            const firstCurrentPage = await actualHCurrentExternalSessions.list({
                agentId: QUALIFIED_AGENT_ID,
            });
            const firstCurrentRef = firstCurrentPage.items[0]?.ref;
            const firstCurrentCursor = firstCurrentPage.nextCursor;
            if (!firstCurrentRef || !firstCurrentCursor) {
                throw new Error('Expected the published current-G first page and continuation');
            }
            expect(firstCurrentRef.remoteSessionId).toBe('current-G');
            await expect(actualHCurrentExternalSessions.list({ agentId: QUALIFIED_AGENT_ID, cursor: firstCurrentCursor })).resolves.toMatchObject({
                items: [{
                    ref: {
                        agentId: QUALIFIED_AGENT_ID,
                        remoteSessionId: 'current-G-page-2',
                    },
                }],
                nextCursor: null,
            });
            expect(currentGlobalFollowSubscriptionDispose)
                .not.toHaveBeenCalled();
            const hFollowTranscript = vi.fn(async () => Object.freeze({
                status: 'unavailable' as const,
                code: 'plugin_external_follow_unavailable',
            }));
            const hExternalSessions = Object.freeze({
                    async capabilities() {
                        const available = Object.freeze({
                            status: 'available' as const,
                        });
                        return Object.freeze({
                            list: available,
                            attach: available,
                            transcript: available,
                            follow: available,
                            takeover: Object.freeze({
                                status: 'unavailable' as const,
                                code: 'plugin_external_takeover_unavailable',
                            }),
                        });
                    },
                    async list(query) {
                        if (query?.sourceId === 'unavailable') {
                            throw new PluginError({
                                code:
                                    'plugin_external_sources_unavailable',
                                message:
                                    'Current External Sessions source is unavailable',
                            });
                        }
                        return Object.freeze({
                            items: Object.freeze([Object.freeze({
                                ref: Object.freeze({
                                    agentId: QUALIFIED_AGENT_ID,
                                    sourceId: 'default',
                                    remoteSessionId: 'current-H',
                                }),
                                title: 'Current H',
                                capabilities: Object.freeze([
                                    'attach' as const,
                                    'transcript' as const,
                                    'follow' as const,
                                ]),
                                takeover: Object.freeze({
                                    status: 'unavailable' as const,
                                    code:
                                        'plugin_external_takeover_unavailable',
                                }),
                            })]),
                            nextCursor: null,
                        });
                    },
                    async closeList() {},
                    async attach() {
                        throw new PluginError({
                            code: 'plugin_external_attach_unavailable',
                            message: 'attach unavailable',
                        });
                    },
                    async readTranscript() {
                        throw new PluginError({
                            code:
                                'plugin_external_transcript_unavailable',
                            message: 'transcript unavailable',
                        });
                    },
                    followTranscript: hFollowTranscript,
                    async takeover() {
                        throw new PluginError({
                            code:
                                'plugin_external_takeover_unavailable',
                            message: 'takeover unavailable',
                        });
                    },
                } satisfies PluginServices['sessions']['external']);
            const createHCurrentExternalSessions = vi.fn(
                async () => hExternalSessions,
            );
            hRegistry = Object.freeze({
                ...resolvedHRegistry,
                createRetainedRunnerAgentCurrentGlobalExternalSessionsService:
                    createHCurrentExternalSessions,
            });
            expect(hRegistry.stableEventsBroker)
                .toBe(gRegistry.stableEventsBroker);
            await hRegistry.activateContributionsOnDemand([{
                pluginId: PLUGIN_ID,
                family: 'agents',
                localId: AGENT_ID,
            }]);
            const hAgent =
                hRegistry.agentRuntimesByAgentId.get(QUALIFIED_AGENT_ID);
            expect(hRegistry.generation).toBe(1);
            expect(hAgent).toMatchObject({
                pluginVersion: '2.0.0',
                sourceCustody: {
                    kind: 'managed',
                    immutableGenerationId: expect.any(String),
                    installSource: 'localPath',
                },
            });
            if (!hAgent) {
                throw new Error(
                    'Current H Agent runtime is unavailable',
                );
            }
            const hAgentImmutableGenerationId =
                requireManagedImmutableGenerationId(
                    hAgent.sourceCustody,
                );
            expect(hAgentImmutableGenerationId)
                .not.toBe(bindingImmutableGenerationId);
            const voiceProvider = Object.freeze({
                pluginId: PLUGIN_ID,
                localId: VOICE_PROVIDER_ID,
            });
            expect(hRegistry.contributes.voiceProviders).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        identity: voiceProvider,
                        definition: expect.objectContaining({
                            title: 'Routing realtime H',
                        }),
                    }),
                ]),
            );
            expect(
                hRegistry.resolveVoiceProviderRuntimeLifecycle?.(
                    voiceProvider,
                )?.occurrenceId,
            ).toBe(hRegistry.readPluginOccurrenceId?.(PLUGIN_ID));
            expect(JSON.parse(await readFile(join(
                resolvePluginStorePaths({ happyHomeDir })
                    .generationsDir,
                bindingImmutableGenerationId,
                '.happier-plugin',
                'plugin.json',
            ), 'utf8')) as unknown).toMatchObject({
                version: '1.0.0',
                contributes: {
                    managedDependencies: [{
                        id: DEPENDENCY_ID,
                        sources: [{
                            kind: 'system',
                            executableNames: [gToolName],
                        }],
                    }],
                },
            });
            const reserveHManagedDependencyRetention =
                hRegistry.reserveManagedDependencyRetention;
            expect(reserveHManagedDependencyRetention).toBeTypeOf('function');
            if (!reserveHManagedDependencyRetention) return;
            const hReservation = await reserveHManagedDependencyRetention(
                hAgent.sessionRunnerFactoryBinding!,
            );
            expect(hReservation?.retention).toMatchObject({
                qualifiedDependencyIds: [
                    `${PLUGIN_ID}/${DEPENDENCY_ID}`,
                ],
                sourceCustodies: [hAgent.sourceCustody],
            });
            expect(hReservation?.retention)
                .not.toEqual(managedDependencyRetention);
            hReservation?.release();

            await reloadController.adoptPreparedRuntimeRegistry({
                registry: hRegistry,
                changedPluginIds: [PLUGIN_ID],
                durableRevision: hGenerationAuthority.commit.revision,
                runningSessionDisposition: 'retainRunningSessions',
            });
            expect(reloadController.getState().activeRegistry)
                .toBe(hRegistry);

            await hRegistry.activateContributionsOnDemand([{
                pluginId: PLUGIN_ID,
                family: 'requestInterceptors',
                localId: 'deny-retained-http',
            }]);
            const retainedCurrentPolicyServices =
                await prepareRunnerDaemonPluginServices({
                    invocationId: 'retained-routing-current-http-policy',
                    signal: pluginServicesLifetime.signal,
                    dispatch: daemonPluginDispatch,
                    readActiveTurnAdmissionWitness: () =>
                        activeWitness,
                    local: {
                        availability: unavailable.availability,
                        logger: unavailable.logger,
                        sessions: unavailable.sessions,
                        deploymentSource: unavailable.deploymentSource,
                        managedServices:
                            unavailable.managedServices,
                        machineProvisioners: unavailable.machineProvisioners,
                        exec: unavailable.exec,
                        interactions: unavailable.interactions,
                        targetedContributions:
                            unavailable.targetedContributions,
                        composerContent: unavailable.composerContent,
                        backgroundServices: unavailable.backgroundServices,
                    },
                });
            const blockedUrl = `${policyOrigin}/blocked`;
            const allowedUrl = `${policyOrigin}/allowed`;
            await expect(retainedCurrentPolicyServices.http.request({
                url: blockedUrl,
                method: 'GET',
                redirect: 'error',
            })).rejects.toMatchObject({
                code: 'plugin_fetch_interceptor_denied',
            });
            await expect(retainedCurrentPolicyServices.http.request({
                url: allowedUrl,
                method: 'GET',
                headers: {
                    authorization: 'Bearer runner-caller-value',
                    'x-tenant-label': 'caller-visible',
                },
                redirect: 'error',
            })).resolves.toMatchObject({
                status: 200,
                body: new TextEncoder().encode('allowed'),
            });
            for (const url of [blockedUrl, allowedUrl]) {
                expect(daemonPluginOperations).toContainEqual(
                    expect.objectContaining({
                        kind: 'plugin_fetch.request_v1',
                        invocationId: 'retained-routing-current-http-policy',
                        request: expect.objectContaining({ url, method: 'GET' }),
                    }),
                );
            }
            expect(httpRequests).toEqual([{
                path: '/allowed',
                authorization: 'Bearer runner-caller-value',
                tenantLabel: 'rewritten-by-current-policy',
            }]);

            await expect(
                runnerServices.sessions.external.capabilities(),
            ).resolves.toMatchObject({
                list: { status: 'available' },
                attach: { status: 'available' },
                transcript: { status: 'available' },
                follow: { status: 'available' },
                takeover: {
                    status: 'unavailable',
                    code: 'plugin_external_takeover_unavailable',
                },
            });
            await expect(runnerServices.sessions.external.list({
                agentId: QUALIFIED_AGENT_ID,
            })).resolves.toMatchObject({
                items: [{
                    ref: {
                        agentId: QUALIFIED_AGENT_ID,
                        remoteSessionId: 'current-H',
                    },
                    title: 'Current H',
                }],
            });
            expect(createHCurrentExternalSessions).toHaveBeenCalledWith(
                expect.objectContaining({
                    binding: expect.objectContaining({
                        sourceCustody: {
                            kind: 'managed',
                            immutableGenerationId:
                                bindingImmutableGenerationId,
                            installSource: 'localPath',
                        },
                    }),
                    sessionId: SESSION_ID,
                }),
            );
            await expect(runnerServices.sessions.external.list({
                agentId: QUALIFIED_AGENT_ID,
                sourceId: 'unavailable',
            })).rejects.toMatchObject({
                code: 'plugin_external_sources_unavailable',
            });

            await expect(runnerServices.storage.daemonSession.get(
                'retained-before-h',
            )).resolves.toEqual({ generation: 'G' });
            await expect(runnerServices.settings.forScope({ kind: 'daemon' }).get(
                'retained-generation',
            )).resolves.toBe('G');
            await idleSettingsWatch.dispose();
            await expect(
                runnerServices.connectedAccounts.getBinding(
                    'stable-account',
                ),
            ).resolves.toMatchObject({
                service: {
                    pluginId: PLUGIN_ID,
                    localId: 'account-g',
                },
            });
            activeWitness = FIRST_WITNESS;

            const deliveredHostEvents: unknown[] = [];
            const hostEventSubscription =
                runnerServices.events.host.subscribe({
                    eventId: '@happier/runtime/turn-complete',
                    scope: {
                        kind: 'session',
                        sessionId: SESSION_ID,
                    },
                }, async (event) => {
                    deliveredHostEvents.push(event);
                });
            await vi.waitFor(() => expect(
                completedDaemonPluginOperations.some((operation) =>
                    operation.kind
                        === 'plugin_events.host.subscribe.open_v1'),
            ).toBe(true));
            const hostEvent = Object.freeze({
                sequence: 1,
                sessionId: SESSION_ID,
                emittedAtMs: 2,
                kind: 'turn-complete' as const,
                turnId: 'turn-host-event-g',
            });
            hRegistry.publishHostEvent?.(hostEvent);
            await vi.waitFor(() => expect(deliveredHostEvents)
                .toEqual([{
                    eventId: '@happier/runtime/turn-complete',
                    scope: {
                        kind: 'session',
                        sessionId: SESSION_ID,
                    },
                    payload: hostEvent,
                }]));
            await hostEventSubscription.dispose();
            hRegistry.publishHostEvent?.({
                ...hostEvent,
                sequence: 2,
            });
            await new Promise((resolve) => setTimeout(resolve, 25));
            expect(deliveredHostEvents).toHaveLength(1);

            await expect(
                runnerServices.connectedAccounts.getBinding(
                    'stable-account',
                ),
            ).resolves.toMatchObject({
                purpose: 'stable-account',
                service: {
                    pluginId: PLUGIN_ID,
                    localId: 'account-g',
                },
            });
            activeWitness = LATER_WITNESS;
            await expect(
                runnerServices.connectedAccounts.getBinding(
                    'stable-account',
                ),
            ).resolves.toMatchObject({
                service: {
                    pluginId: PLUGIN_ID,
                    localId: 'account-g',
                },
            });
            expect(connectedAccountGetBinding).toHaveBeenCalledTimes(4);
            expect(connectedAccountGetBinding.mock.calls.map(
                ([call]) => call.purpose,
            )).toEqual([
                {
                    consumer: {
                        pluginId: PLUGIN_ID,
                        localId: AGENT_ID,
                    },
                    purpose: 'stable-account',
                },
                {
                    consumer: {
                        pluginId: PLUGIN_ID,
                        localId: AGENT_ID,
                    },
                    purpose: 'stable-account',
                },
                {
                    consumer: {
                        pluginId: PLUGIN_ID,
                        localId: AGENT_ID,
                    },
                    purpose: 'stable-account',
                },
                {
                    consumer: {
                        pluginId: PLUGIN_ID,
                        localId: AGENT_ID,
                    },
                    purpose: 'stable-account',
                },
            ]);

            expect(runnerServices.availability('mcp')).toEqual({
                status: 'available',
            });
            await expect(runnerServices.mcp.list({
                sessionId: SESSION_ID,
            })).resolves.toEqual({
                items: [{
                    ref: {
                        pluginId: PLUGIN_ID,
                        localId: MCP_SERVER_ID,
                    },
                    title: 'Routing tools H',
                    state: 'available',
                }],
            });
            await expect(runnerServices.mcp.discover({
                pluginId: PLUGIN_ID,
                localId: MCP_DISCOVERY_SOURCE_ID,
            })).resolves.toEqual({
                items: [{
                    source: {
                        pluginId: PLUGIN_ID,
                        localId: MCP_DISCOVERY_SOURCE_ID,
                    },
                    discoveryId: 'routing-H',
                    title: 'Routing discovery H',
                    metadata: { generation: 'H' },
                }],
            });
            const establishedHMcpClient =
                await runnerServices.mcp.connect({
                    pluginId: PLUGIN_ID,
                    localId: MCP_SERVER_ID,
                }, {
                    sessionId: SESSION_ID,
                    elicitation: {
                        mode: 'hostMediated',
                        sessionId: SESSION_ID,
                    },
                });
            await expect(establishedHMcpClient.listTools())
                .resolves.toMatchObject({
                    items: [{ name: `${MCP_SERVER_ID}-H` }],
                });
            await expect(runnerServices.mcp.connect({
                pluginId: PLUGIN_ID,
                localId: MCP_CURRENT_ONLY_SERVER_ID,
            }, {
                sessionId: SESSION_ID,
                elicitation: {
                    mode: 'hostMediated',
                    sessionId: SESSION_ID,
                },
            })).rejects.toMatchObject({
                code: 'plugin_final_resource_not_selected',
            });

            const execResult = await runnerServices.exec.run({
                executable: {
                    kind: 'managedDependency',
                    id: DEPENDENCY_ID,
                },
                cwd: pluginRoot,
                args: [
                    '-e',
                    'process.stdout.write(JSON.stringify({ tool: process.argv0, cwd: process.cwd() }))',
                ],
            });
            const execStderr = new TextDecoder().decode(
                execResult.stderr,
            );
            expect(
                execResult.termination.observed,
                execStderr,
            ).toEqual({
                kind: 'exit',
                exitCode: 0,
            });
            expect(execStderr).toBe('');
            expect(JSON.parse(new TextDecoder().decode(execResult.stdout)))
                .toEqual({ tool: gToolPath, cwd: await realpath(pluginRoot) });
            expect(authorizedLaunchCommands).toEqual([gToolPath]);
            expect(authorizedLaunchCommands).not.toContain(hToolPath);

            const positiveOwner =
                createExternalSessionHostOperationOwner();
            facetOwners.push(positiveOwner);
            const exactGSubscriptionDispose = vi.fn(async () => {});
            const exactGFollow = vi.fn<
                NonNullable<
                    ExternalSessionHostOperationSet['followOperation']
                >['execute']
            >(async (request) => {
                expect(request.isCurrent()).toBe(true);
                expect(request.occurrenceId.length).toBeGreaterThan(0);
                if (!request.providerOps || !retainedExternalSurface.pageTranscript) {
                    throw new Error('Expected exact retained-provider transcript callbacks');
                }
                const pageRequest = {
                    source: request.source,
                    remoteSessionId: request.ref.remoteSessionId,
                    direction: 'newer' as const,
                    maxBytes: 1024,
                    maxItems: 10,
                    signal: request.options.signal,
                };
                // The admitted G owner qualifies native cursors with its
                // retained identity. The daemon roundtrip must preserve that
                // exact producer output, rather than leak a raw native cursor
                // or substitute the current H companion's cursor.
                const retainedGPage = await retainedExternalSurface.pageTranscript(pageRequest);
                await expect(request.providerOps.pageTranscript(pageRequest))
                    .resolves.toEqual(retainedGPage);
                return Object.freeze({
                    status: 'following' as const,
                    startingCursor: request.options.cursor ?? null,
                    subscription: Object.freeze({
                        dispose: exactGSubscriptionDispose,
                    }),
                });
            });
            await positiveOwner.install({
                followOperation: { execute: exactGFollow },
                followTargetOperation: null,
            });
            const exactGVoiceLookup = vi.fn<
                NonNullable<
                    Parameters<
                        typeof createRunnerAgentDaemonFacetService
                    >[0]['snapshotVoiceAuthority']
                >
            >(async ({ retainedAgent }) => {
                const voiceAuthority =
                    resolveRetainedAgentSessionRealtimeVoiceAuthority({
                        runtimeRegistry: hRegistry,
                        retainedAgent,
                    });
                const declaration = voiceAuthority?.resolveDeclaration(
                    voiceProvider,
                );
                const providerGeneration =
                    voiceAuthority?.resolveProviderOccurrenceId(voiceProvider);
                return voiceAuthority && declaration && providerGeneration
                    ? Object.freeze({
                        agentSourceCustody: retainedAgent.sourceCustody,
                        providers: Object.freeze([Object.freeze({
                            provider: voiceProvider,
                            providerGeneration,
                            declaration,
                        })]),
                    })
                    : null;
            });
            let retireExactGVoice!: () => void;
            const exactGVoiceRetirement = new Promise<void>((resolve) => {
                retireExactGVoice = resolve;
            });
            const waitExactGVoiceRetired = vi.fn<
                NonNullable<
                    Parameters<
                        typeof createRunnerAgentDaemonFacetService
                    >[0]['waitVoiceAuthorityRetired']
                >
            >(async () => {
                await exactGVoiceRetirement;
            });
            const positiveFacetService =
                createRunnerAgentDaemonFacetService({
                    externalSessionHostOperationOwner: positiveOwner,
                    machineId: 'machine-routing',
                    authorizeCurrent: async () => true,
                    authorizeActiveTurn: async ({ witness }) =>
                        activeWitness
                            ? sameWitness(witness, activeWitness)
                            : false,
                    snapshotVoiceAuthority: exactGVoiceLookup,
                    waitVoiceAuthorityRetired: waitExactGVoiceRetired,
                });
            facetServices.push(positiveFacetService);
            const facetResponses: AgentRuntimeDaemonServiceResponseV1[] = [];
            const authority = {
                happyHomeDir,
                publicReleaseRing: 'stable' as const,
                path: join(happyHomeDir, 'authority.json'),
                sessionId: SESSION_ID,
                runner,
                retainedAgent: binding,
            };
            const retainedLeaf = await loadRetainedAgentRuntimeLeaf({
                paths: resolvePluginStorePaths({ happyHomeDir }),
                binding,
            });
            const retainedCompanion = retainedLeaf.externalSessions;
            if (!retainedCompanion) throw new Error('Expected the attested retained-G External Sessions companion');
            const retainedExternalSurface = createAgentExternalSessionsExecutionSurface(
                createBoundedAgentExternalSessionsContribution({
                    contribution: retainedCompanion,
                    identity: {
                        pluginId: binding.pluginId,
                        agentId: binding.agentId,
                        occurrenceId: createPluginRuntimeOccurrenceId(binding.pluginId),
                        contributionQualifiedId: resolveAgentContributionQualifiedId({
                            pluginId: binding.pluginId,
                            localId: binding.localAgentId,
                        }),
                        sourceCustody: binding.sourceCustody,
                    },
                    isCurrent: () => !pluginServicesLifetime.signal.aborted,
                    retirementSignal: pluginServicesLifetime.signal,
                    createInvocationExec: async () => createUnavailablePluginServices().exec,
                }),
            );
            const positiveFacets = await createRunnerAgentDaemonFacets({
                authority,
                dispatch: facetLoopback(
                    positiveFacetService,
                    facetResponses,
                ),
                readActiveTurnAdmissionWitness: () =>
                    activeWitness,
                resolveRetainedExternalSessionProviderOps: async () => {
                    const { validateSource, resolveLinkIdentity, pageTranscript, readAfterTranscript } = retainedExternalSurface;
                    if (!validateSource || !resolveLinkIdentity || !pageTranscript || !readAfterTranscript) {
                        throw new Error('Expected the retained-G private follow callbacks');
                    }
                    return { validateSource, resolveLinkIdentity, pageTranscript, readAfterTranscript };
                },
            });
            const retainedVoiceAuthority =
                positiveFacets.agentSessionRealtimeVoiceAuthority;
            expect(retainedVoiceAuthority).not.toBeNull();
            expect(retainedVoiceAuthority?.occurrenceId)
                .toBe(JSON.stringify(binding.sourceCustody));
            expect(retainedVoiceAuthority?.resolveDeclaration(
                voiceProvider,
            )).toMatchObject({
                id: VOICE_PROVIDER_ID,
                title: 'Routing realtime H',
            });
            expect(retainedVoiceAuthority?.resolveProviderOccurrenceId(
                voiceProvider,
            )).toBe(hRegistry.readPluginOccurrenceId?.(PLUGIN_ID));
            expect(retainedVoiceAuthority?.isCurrent(voiceProvider)).toBe(true);
            const hVoiceProviderOccurrenceId =
                hRegistry.readPluginOccurrenceId?.(PLUGIN_ID);
            expect(facetResponses).toContainEqual(expect.objectContaining({
                ok: true,
                result: expect.objectContaining({
                    kind: 'voice.authority.snapshot',
                    agentSourceCustody: binding.sourceCustody,
                    providers: [expect.objectContaining({
                        provider: voiceProvider,
                        providerGeneration:
                            hVoiceProviderOccurrenceId,
                        declaration: expect.objectContaining({
                            title: 'Routing realtime H',
                        }),
                    })],
                }),
            }));
            await vi.waitFor(() => expect(waitExactGVoiceRetired)
                .toHaveBeenCalledWith(expect.objectContaining({
                    retainedAgent: binding,
                    provider: voiceProvider,
                    providerGeneration:
                        hVoiceProviderOccurrenceId,
                })));
            const retainedRuntime = await retainedLeaf.factory({
                plugin: {
                    id: binding.pluginId,
                    version: binding.pluginVersion,
                },
                agent: { id: binding.localAgentId },
                signal: new AbortController().signal,
            });
            if (!retainedRuntime.sessions) {
                throw new Error('Expected the retained G Agent session runtime');
            }
            const retainedSession = await retainedRuntime.sessions.open({
                kind: 'create',
                sessionId: `${SESSION_ID}-voice-g`,
                cwd: pluginRoot,
            }, {} as never);
            try {
                const retainedConversation =
                    retainedVoiceAuthority?.resolveConversation({
                        provider: voiceProvider,
                        runtime: {
                            readAgentSessionRealtimeConversation: () =>
                                assertAgentSessionRealtimeRuntime(retainedSession).realtimeConversation,
                        },
                    });
                expect(retainedConversation).not.toBeNull();
                await expect(
                    retainedConversation?.conversation.inspect(),
                ).resolves.toEqual({
                    status: 'available',
                    transport: 'webrtc',
                });
            } finally {
                await retainedSession.dispose();
            }
            retireExactGVoice();
            await vi.waitFor(() => expect(
                retainedVoiceAuthority?.isCurrent(voiceProvider),
            ).toBe(false));
            const positiveFollow = await positiveFacets
                .externalSessionHostOperations
                .bindSession(SESSION_ID)
                .executeFollow({
                    ref: {
                        agentId: AGENT_ID,
                        sourceId: 'default',
                        remoteSessionId: 'remote-g',
                    },
                    source: SOURCE,
                    options: { cursor: 'cursor-g' },
                    listener: async () => {},
                });
            expect(positiveFollow, JSON.stringify(positiveFollow)).toMatchObject({
                status: 'following',
                startingCursor: 'cursor-g',
            });
            expect(exactGFollow).toHaveBeenCalledOnce();
            expect(exactGFollow).toHaveBeenCalledWith(
                expect.objectContaining({
                    pluginId: PLUGIN_ID,
                    contributionId: AGENT_ID,
                    occurrenceId: expect.any(String),
                    sessionId: SESSION_ID,
                }),
            );
            expect(hFollowTranscript).not.toHaveBeenCalled();
            expect(exactGSubscriptionDispose).not.toHaveBeenCalled();

            const missingOwner =
                createExternalSessionHostOperationOwner();
            facetOwners.push(missingOwner);
            await missingOwner.install({
                followOperation: null,
                followTargetOperation: null,
            });
            const missingFacetService =
                createRunnerAgentDaemonFacetService({
                    externalSessionHostOperationOwner: missingOwner,
                    machineId: 'machine-routing',
                    authorizeCurrent: async () => true,
                    authorizeActiveTurn: async ({ witness }) =>
                        activeWitness
                            ? sameWitness(witness, activeWitness)
                            : false,
                    snapshotVoiceAuthority: exactGVoiceLookup,
                    waitVoiceAuthorityRetired: async () => {},
                });
            facetServices.push(missingFacetService);
            const missingFacets = await createRunnerAgentDaemonFacets({
                authority,
                dispatch: facetLoopback(missingFacetService, []),
                readActiveTurnAdmissionWitness: () =>
                    activeWitness,
            });
            await expect(missingFacets
                .externalSessionHostOperations
                .bindSession(SESSION_ID)
                .executeFollow({
                    ref: {
                        agentId: AGENT_ID,
                        sourceId: 'default',
                        remoteSessionId: 'remote-g-missing',
                    },
                    source: SOURCE,
                    options: {},
                    listener: async () => {},
                })).resolves.toEqual({
                    status: 'unavailable',
                    code: 'plugin_external_follow_unavailable',
                    retryable: false,
                });
            expect(exactGVoiceLookup.mock.calls.every(
                ([calledAuthority]) => calledAuthority.retainedAgent
                    .sourceCustody.kind === 'managed'
                    && calledAuthority.retainedAgent.sourceCustody
                        .immutableGenerationId
                        === bindingImmutableGenerationId,
            )).toBe(true);

            const providerSupervise = vi.fn<
                ManagedServices['supervise']
            >(async (specification) =>
                managedServiceHandle(specification.id));
            const providerDependencies = Object.freeze({
                status: vi.fn<ManagedDependenciesService['status']>(),
                ensure: vi.fn<ManagedDependenciesService['ensure']>(),
                update: vi.fn<ManagedDependenciesService['update']>(),
                remove: vi.fn<ManagedDependenciesService['remove']>(),
            }) satisfies ManagedDependenciesService;
            const admittedProviderScopes:
                RunnerManagedProviderCustodyScopeV1[] = [];
            providerCustody = createRunnerManagedServicesCustodyPort({
                resolveAuthorizedServicesForSupervise(scope) {
                    admittedProviderScopes.push(scope);
                    return Object.freeze({
                        services: Object.freeze({
                            dependencies: providerDependencies,
                            supervise: providerSupervise,
                            observeWorkload: createUnavailablePluginServices().managedServices.observeWorkload,
                        }),
                        providerPluginHardRevocationRevisionAtAdmission: 0,
                    });
                },
                readCurrentProviderPluginHardRevocationRevision: () => 0,
                readCurrentProviderSourceCustodyIntegrityCurrentness:
                    () => true,
            });
            const pScope = providerScope();
            const pClient = createRunnerManagedServicesClient({
                scope: pScope,
                dependencies: providerDependencies,
                dispatch: providerCustody.dispatch,
            });
            const providerSpec = Object.freeze({
                id: 'provider-wrapper',
                mode: Object.freeze({
                    kind: 'attach' as const,
                    baseUrl: 'http://127.0.0.1:4312',
                }),
                healthCheck: Object.freeze({ kind: 'none' as const }),
            }) satisfies ManagedServiceSpec;
            await pClient.services.supervise(providerSpec);
            const retainedPClient = createRunnerManagedServicesClient({
                claim: providerClaim(pScope),
                dependencies: providerDependencies,
                dispatch: providerCustody.dispatch,
            });
            await expect(retainedPClient.adopt(providerSpec.id))
                .resolves.toMatchObject({
                    snapshot: expect.any(Function),
                });
            expect(admittedProviderScopes).toEqual([
                expect.objectContaining({
                    pluginId: 'acme.provider-p',
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId:
                            'provider-p-generation',
                        installSource: 'npm',
                    },
                }),
            ]);
            expect(admittedProviderScopes[0]?.sourceCustody)
                .not.toEqual(binding.sourceCustody);

            expect(connectedAccountGetBinding).toHaveBeenCalledTimes(4);
            expect(exactGFollow).toHaveBeenCalledOnce();
            expect(providerSupervise).toHaveBeenCalledOnce();
            expect(authorizedLaunchCommands).toEqual([gToolPath]);

            await Promise.all([
                positiveFacets.dispose(),
                missingFacets.dispose(),
            ]);
            expect(exactGSubscriptionDispose).toHaveBeenCalledOnce();
            const exactGFollowRequest = exactGFollow.mock.calls[0]?.[0];
            if (!exactGFollowRequest) throw new Error('Expected the admitted retained follow binding');
            // Closing this follow releases its subscription. The daemon keeps
            // the exact Session binding until its own authority retires.
            expect(exactGFollowRequest.isCurrent()).toBe(true);
            await positiveFacets.dispose();
            expect(exactGSubscriptionDispose).toHaveBeenCalledOnce();
            await positiveFacetService.dispose();
            expect(exactGFollowRequest.isCurrent()).toBe(false);
            expect(exactGSubscriptionDispose).toHaveBeenCalledOnce();

            await writePluginSource({
                pluginRoot,
                version: 'I',
                policyOrigin,
                accountServiceId: 'account-i',
                toolName: hToolName,
            });
            await installCurrentSource({
                happyHomeDir,
                pluginRoot,
                version: '3.0.0',
                retainedCurrentHostGenerationIds: [
                    bindingImmutableGenerationId,
                ],
            });
            const iGenerationAuthority =
                await readCurrentFixtureGenerationAuthority({
                    happyHomeDir,
                    expectedVersion: 'I',
                });
            const successorRegistry =
                await resolveExecutablePluginRuntimeRegistry({
                    happyHomeDir,
                    generation: 2,
                    generationAuthority: iGenerationAuthority,
                    connectedAccounts:
                        stableConnectedAccountsOwner,
                    stableEventsBroker:
                        hRegistry.stableEventsBroker,
                    currentGlobalExternalSessionsRouter:
                        reloadController.currentGlobalExternalSessions,
                });
            await successorRegistry.activateContributionsOnDemand([{
                pluginId: PLUGIN_ID,
                family: 'agents',
                localId: AGENT_ID,
            }]);
            await reloadController.adoptPreparedRuntimeRegistry({
                registry: successorRegistry,
                changedPluginIds: [PLUGIN_ID],
                durableRevision: iGenerationAuthority.commit.revision,
                runningSessionDisposition: 'retainRunningSessions',
            });
            expect(hRegistry.retirementSignal?.aborted).toBe(false);
            await expect(runnerServices.mcp.list({
                sessionId: SESSION_ID,
            })).resolves.toMatchObject({
                items: [{
                    ref: {
                        pluginId: PLUGIN_ID,
                        localId: MCP_SERVER_ID,
                    },
                    title: 'Routing tools I',
                    state: 'available',
                }],
            });
            await expect(runnerServices.mcp.discover({
                pluginId: PLUGIN_ID,
                localId: MCP_DISCOVERY_SOURCE_ID,
            })).resolves.toMatchObject({
                items: [{
                    discoveryId: 'routing-I',
                    metadata: { generation: 'I' },
                }],
            });
            const currentIMcpClient =
                await runnerServices.mcp.connect({
                    pluginId: PLUGIN_ID,
                    localId: MCP_SERVER_ID,
                }, {
                    sessionId: SESSION_ID,
                    elicitation: {
                        mode: 'hostMediated',
                        sessionId: SESSION_ID,
                    },
                });
            await expect(currentIMcpClient.listTools())
                .resolves.toMatchObject({
                    items: [{ name: `${MCP_SERVER_ID}-I` }],
                });
            await expect(establishedHMcpClient.listTools())
                .rejects.toMatchObject({
                    code: 'plugin_final_generation_retired',
                });
            await Promise.all([
                currentIMcpClient.dispose(),
                establishedHMcpClient.dispose(),
            ]);
            expect(hRegistry.retirementSignal?.aborted).toBe(true);
            expect(currentGlobalFollowSubscriptionDispose)
                .not.toHaveBeenCalled();
            await expect(runnerServices.storage.daemonSession.get(
                'retained-before-h',
            )).resolves.toEqual({ generation: 'G' });
            await expect(runnerServices.settings.forScope({ kind: 'daemon' }).get(
                'retained-generation',
            )).resolves.toBe('G');
            const postHRetirementHostEvents: unknown[] = [];
            const hostEventSubscriptionOpenCount =
                completedDaemonPluginOperations.filter((operation) =>
                    operation.kind
                        === 'plugin_events.host.subscribe.open_v1')
                    .length;
            const postHRetirementSubscription =
                runnerServices.events.host.subscribe({
                    eventId: '@happier/runtime/turn-complete',
                    scope: {
                        kind: 'session',
                        sessionId: SESSION_ID,
                    },
                }, async (event) => {
                    postHRetirementHostEvents.push(event);
                });
            await vi.waitFor(() => expect(
                completedDaemonPluginOperations.filter((operation) =>
                    operation.kind
                        === 'plugin_events.host.subscribe.open_v1')
                    .length,
            ).toBe(hostEventSubscriptionOpenCount + 1));
            const postHRetirementHostEvent = Object.freeze({
                sequence: 3,
                sessionId: SESSION_ID,
                emittedAtMs: 4,
                kind: 'turn-complete' as const,
                turnId: 'turn-host-event-after-h-retirement',
            });
            successorRegistry.publishHostEvent?.(
                postHRetirementHostEvent,
            );
            await vi.waitFor(() => expect(
                postHRetirementHostEvents,
            ).toEqual([{
                eventId: '@happier/runtime/turn-complete',
                scope: {
                    kind: 'session',
                    sessionId: SESSION_ID,
                },
                payload: postHRetirementHostEvent,
            }]));
            await postHRetirementSubscription.dispose();

            invocationAuthorityCurrent = false;
            await expect(
                runnerServices.sessions.external.capabilities(),
            ).resolves.toEqual({
                list: {
                    status: 'unavailable',
                    code: 'plugin_generation_retired',
                },
                attach: {
                    status: 'unavailable',
                    code: 'plugin_generation_retired',
                },
                takeover: {
                    status: 'unavailable',
                    code: 'plugin_generation_retired',
                },
                transcript: {
                    status: 'unavailable',
                    code: 'plugin_generation_retired',
                },
                follow: {
                    status: 'unavailable',
                    code: 'plugin_generation_retired',
                },
            });
            await expect(runnerServices.storage.daemonSession.set(
                'after-hard-revoke',
                { shouldNotPersist: true },
            )).rejects.toMatchObject({
                code: 'plugin_services_turn_authority_unavailable',
            });
            await expect(runnerServices.sessions.external.list({
                agentId: QUALIFIED_AGENT_ID,
            })).rejects.toMatchObject({
                code: 'plugin_services_turn_authority_unavailable',
            });
            pluginServicesLifetime.abort();
            await vi.waitFor(() => expect(
                completedDaemonPluginOperations.some((operation) =>
                    operation.kind === 'plugin_services.close_v1'),
            ).toBe(true));
            await expect(pluginServicesHost.dispatch({
                sessionId: SESSION_ID,
                runner,
                retainedAgent: binding,
                operation: {
                    kind: 'plugin_storage.get_v1',
                    requestId: 'request-after-session-close',
                    invocationId: 'retained-routing-invocation',
                    scope: 'daemonSession',
                    key: 'retained-before-h',
                },
            })).rejects.toMatchObject({
                code: 'plugin_services_invocation_unavailable',
            });

            const retainedManifestPath = join(
                resolvePluginStorePaths({ happyHomeDir })
                    .generationsDir,
                bindingImmutableGenerationId,
                '.happier-plugin',
                'plugin.json',
            );
            const originalRetainedManifest =
                await readFile(retainedManifestPath);
            await writeFile(
                retainedManifestPath,
                Buffer.concat([
                    originalRetainedManifest,
                    Buffer.from('\n'),
                ]),
            );
            const createRetainedAfterTamper =
                successorRegistry
                    .createRetainedRunnerAgentInvocationServices;
            expect(createRetainedAfterTamper).toBeDefined();
            if (!createRetainedAfterTamper) return;
            await expect(createRetainedAfterTamper({
                binding,
                sessionId: SESSION_ID,
                correlationId: 'retained-tampered',
                cwd: pluginRoot,
                environment: {},
                providerBindingActive: false,
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                managedDependencyRetention,
            })).rejects.toMatchObject({
                code:
                    'plugin_services_retained_managed_dependency_unavailable',
            });
            expect(authorizedLaunchCommands).toEqual([gToolPath]);
            await writeFile(
                retainedManifestPath,
                originalRetainedManifest,
            );
            const retainedGenerationRoot = join(
                resolvePluginStorePaths({ happyHomeDir })
                    .generationsDir,
                bindingImmutableGenerationId,
            );
            const temporarilyRemovedGenerationRoot =
                `${retainedGenerationRoot}.removed-for-test`;
            await rename(
                retainedGenerationRoot,
                temporarilyRemovedGenerationRoot,
            );
            try {
                await expect(createRetainedAfterTamper({
                    binding,
                    sessionId: SESSION_ID,
                    correlationId: 'retained-removed',
                    cwd: pluginRoot,
                    environment: {},
                    providerBindingActive: false,
                    signal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                    managedDependencyRetention,
                })).rejects.toMatchObject({
                    code:
                        'plugin_services_retained_managed_dependency_unavailable',
                });
                expect(authorizedLaunchCommands).toEqual([gToolPath]);
            } finally {
                await rename(
                    temporarilyRemovedGenerationRoot,
                    retainedGenerationRoot,
                );
            }
        } finally {
            pluginServicesLifetime.abort();
            await policyServer.close();
            restoreHttp();
            await home.close();
            await currentGlobalFollowInstallation.dispose();
            await Promise.allSettled(
                facetServices.map((service) => service.dispose()),
            );
            await Promise.allSettled(
                facetOwners.map((owner) => owner.retire()),
            );
            await providerCustody?.dispose();
            await pluginServicesHost?.dispose();
            releaseGManagedDependencyRetention?.();
            await reloadController?.shutdown();
            if (originalPath === undefined) delete process.env.PATH;
            else process.env.PATH = originalPath;
            await Promise.all([
                rm(happyHomeDir, { recursive: true, force: true }),
                rm(pluginRoot, { recursive: true, force: true }),
                rm(toolRoot, { recursive: true, force: true }),
            ]);
        }
    }, 60_000);
});
