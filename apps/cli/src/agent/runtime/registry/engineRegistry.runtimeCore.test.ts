import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { startExecutionRun } from '@/agent/runtime/bridges/executionRun/startExecutionRun';
import { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type {
    ExecClientHandleV1,
    JsonRpcClientV1,
} from '@/plugins/runtime/exec/privateContract';
import {
    type AgentExecutionRunEvent,
    type AgentExecutionRunOpenRequest,
    type AgentRuntime,
    type AgentRuntimeContext,
    type AgentSessionHostServices,
    type AgentSessionOpenRequest,
    type AgentSessionRuntimeContext,
    type AgentSessionRuntimeEvent,
    type AgentSessionSendRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
    accountSettingsParse,
    BackendSurfaceOperationCatalogV1,
    buildProviderAccountUsageRecordId,
    type BackendSurfaceDeclarationV1,
    type PluginAgentContributionV2,
    type PluginAgentExecutionRunCapabilitiesV2,
    type PluginAgentSessionCapabilitiesV2,
    type ProviderAccountUsageRecordKeyV1,
    type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';

import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { HostSessionRuntimeFactoryParams } from '@/agent/runtime/session/loop/runHostSessionRuntime';
import type { Metadata } from '@/api/types';
import type { RegisteredSessionStateFieldMutationV1 } from '../../../api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { type Credentials } from '@/persistence';
import type {
    ProviderAccountUsageAdoptionV1,
} from '@/daemon/connectedServices/accountUsage/adoption';
import type {
    ResolvedAgentContribution,
    ResolvedContributionRegistry,
} from '@/plugins/projection/registry/types';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createPluginInteractionsService } from '@/plugins/runtime/invocation/services/interactions';
import { createCurrentSessionPresentationHost } from '@/session/presentation/currentSessionPresentationService';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { CreateAgentInvocationServices } from '@/plugins/runtime/invocation/services/types';
import {
    resolveBackendEngineAdapterResolution,
    resolveCliEngineRegistry,
} from './engineRegistry';
import { resolveEngineAdapterResolutionFromRegistry } from './engineRegistry/resolution';
import { shouldNormalizeManifestOnlyAcpBackend } from './engineRegistry/runtimeCore';
import type {
    ResolveEngineRegistryParams,
    RunnerAgentSessionRuntimeSource,
} from './engineRegistry/types';

// One runtime, one lifetime: the signal must stay stable across calls so
// subscribers do not accumulate against a fresh controller each read.
const TEST_RUNTIME_LIFETIME_SIGNAL = new AbortController().signal;
const placementSessions: Pick<ReturnType<typeof createMutableApiSessionClientFixture>, 'close'>[] = [];
afterEach(async () => {
    await Promise.all(placementSessions.splice(0).map(session => session.close()));
});

const {
    resolveMergedContributionRegistryMock,
    resolveExecutablePluginRuntimeRegistryMock,
    resolvePluginBackendSurfaceHandlersMock,
    pluginReloadControllerStateMock,
    pluginReloadControllerTryAcquireRuntimeRegistryMock,
    readOrCreateInstallationIdentityMock,
    createCliApprovalsArtifactStoreMock,
    getConnectedServiceRuntimeAuthAdapterMock,
    axiosPostMock,
    axiosGetMock,
    axiosPatchMock,
    notifyDaemonProviderAccountUsageAdoptionMock,
    notifyDaemonProviderAccountUsageSnapshotMock,
} = vi.hoisted(() => ({
    resolveMergedContributionRegistryMock: vi.fn<(...args: unknown[]) => unknown>(),
    resolveExecutablePluginRuntimeRegistryMock: vi.fn<(...args: unknown[]) => unknown>(),
    resolvePluginBackendSurfaceHandlersMock: vi.fn<(...args: unknown[]) => unknown>(),
    pluginReloadControllerStateMock: vi.fn<(...args: unknown[]) => unknown>(),
    pluginReloadControllerTryAcquireRuntimeRegistryMock: vi.fn<(...args: unknown[]) => unknown>(),
    readOrCreateInstallationIdentityMock: vi.fn<(...args: unknown[]) => unknown>(),
    createCliApprovalsArtifactStoreMock: vi.fn<(...args: unknown[]) => unknown>(),
    getConnectedServiceRuntimeAuthAdapterMock: vi.fn<(...args: unknown[]) => unknown>(),
    axiosPostMock: vi.fn<(...args: unknown[]) => unknown>(),
    axiosGetMock: vi.fn<(...args: unknown[]) => unknown>(),
    axiosPatchMock: vi.fn<(...args: unknown[]) => unknown>(),
    notifyDaemonProviderAccountUsageAdoptionMock: vi.fn<(...args: unknown[]) => unknown>(),
    notifyDaemonProviderAccountUsageSnapshotMock: vi.fn<(...args: unknown[]) => unknown>(),
}));

vi.mock('../../../plugins/projection/registry/createResolvedContributionRegistry', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../../plugins/projection/registry/createResolvedContributionRegistry')>(),
    resolveMergedContributionRegistry: resolveMergedContributionRegistryMock,
}));

vi.mock('../../../plugins/runtime/resolveExecutablePluginRuntimeRegistry', () => ({
    resolveExecutablePluginRuntimeRegistry: resolveExecutablePluginRuntimeRegistryMock,
}));

vi.mock('../../../plugins/runtime/reload/singleton', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../plugins/runtime/reload/singleton')>();
    return {
        pluginReloadController: {
            ...actual.pluginReloadController,
            getState: pluginReloadControllerStateMock,
            tryAcquireRuntimeRegistry: pluginReloadControllerTryAcquireRuntimeRegistryMock,
        },
    };
});

vi.mock('./resolvePluginBackendSurfaceHandlers', () => ({
    resolvePluginBackendSurfaceHandlers: resolvePluginBackendSurfaceHandlersMock,
}));

vi.mock('@/daemon/identity/store', () => ({
    readOrCreateInstallationIdentity: readOrCreateInstallationIdentityMock,
}));

vi.mock('axios', async (importOriginal) => ({
    default: {
        isAxiosError: (await importOriginal<typeof import('axios')>()).isAxiosError,
        post: axiosPostMock,
        get: axiosGetMock,
        patch: axiosPatchMock,
    },
}));

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/daemon/controlClient')>(),
    notifyDaemonProviderAccountUsageAdoption: notifyDaemonProviderAccountUsageAdoptionMock,
    notifyDaemonProviderAccountUsageSnapshot: notifyDaemonProviderAccountUsageSnapshotMock,
}));

vi.mock('@/session/actions/approvals/artifactStore', () => ({
    createCliApprovalsArtifactStore: createCliApprovalsArtifactStoreMock,
}));

vi.mock('@/daemon/connectedServices/catalogHooks', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/daemon/connectedServices/catalogHooks')>(),
    getConnectedServiceRuntimeAuthAdapter: (...args: unknown[]) =>
        getConnectedServiceRuntimeAuthAdapterMock(...args),
}));

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object';
}

function createLeaseRuntimeRegistry(contributes: unknown): Record<string, unknown> {
    return {
        contributes,
        hookHandlersByHookId: new Map(),
        agentRuntimesByAgentId: new Map(),
        scmHostingProvidersById: new Map(),
        pluginDiagnosticsByPluginId: {},
        activateContributionsOnDemand: vi.fn(async () => []),
        dispose: vi.fn(async () => undefined),
    };
}

function normalizeAgentRuntimeRegistryFixture(value: unknown): ReadonlyMap<string, unknown> {
    if (!(value instanceof Map)) return new Map();
    return new Map([...value.entries()].map(([agentId, candidate]) => {
        if (!isRecord(candidate)) {
            return [agentId, candidate] as const;
        }
        if (typeof candidate.createRuntime === 'function') {
            return [agentId, {
                ...candidate,
                localAgentId: typeof candidate.localAgentId === 'string'
                    ? candidate.localAgentId
                    : typeof candidate.agentId === 'string'
                        ? candidate.agentId
                        : agentId,
                hasPrimaryRuntime: true as const,
                retirementSignal: candidate.retirementSignal instanceof AbortSignal
                    ? candidate.retirementSignal
                    : new AbortController().signal,
            }] as const;
        }
        return [agentId, candidate] as const;
    }));
}

function completeLeaseRuntimeRegistryFixture(
    candidate: unknown,
    fallbackContributes: unknown,
): Record<string, unknown> {
    const overrides = candidate && typeof candidate === 'object'
        ? candidate as Record<string, unknown>
        : {};
    const contributes = overrides.contributes ?? fallbackContributes;
    return {
        ...createLeaseRuntimeRegistry(contributes),
        ...overrides,
        contributes,
        agentRuntimesByAgentId: normalizeAgentRuntimeRegistryFixture(
            overrides.agentRuntimesByAgentId,
        ),
    };
}

async function createInjectedRuntimeRegistryParams(): Promise<ResolveEngineRegistryParams> {
    const registryCandidate = await resolveExecutablePluginRuntimeRegistryMock() ?? null;
    const fallbackContributes = isRecord(registryCandidate) && registryCandidate.contributes
        ? registryCandidate.contributes
        : await resolveMergedContributionRegistryMock();
    return {
        runtimeRegistry: completeLeaseRuntimeRegistryFixture(
            registryCandidate,
            fallbackContributes,
        ) as unknown as NonNullable<ResolveEngineRegistryParams['runtimeRegistry']>,
    };
}

describe('resolveCliEngineRegistry runtimeCore', () => {
    it('admits only the canonical ACP runtime discriminant instead of undeployed structural predecessors', () => {
        expect(shouldNormalizeManifestOnlyAcpBackend({ runtimeKind: 'acp' } as never)).toBe(true);
        expect(shouldNormalizeManifestOnlyAcpBackend({
            runtimeKind: null,
            richDefinition: {
                provenance: 'external',
                definition: { acp: {}, engine: { kind: 'acp' }, runtimeKind: 'acp' },
            },
        } as never)).toBe(false);
    });

    beforeEach(async () => {
        // Owners are imported once above; reset their fixture state rather than
        // re-evaluating the dynamic runtime graph into duplicate module instances.
        resolveMergedContributionRegistryMock.mockReset();
        resolveExecutablePluginRuntimeRegistryMock.mockReset();
        resolvePluginBackendSurfaceHandlersMock.mockReset();
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            diagnostics: [],
        });
        pluginReloadControllerStateMock.mockReset();
        pluginReloadControllerTryAcquireRuntimeRegistryMock.mockReset();
        readOrCreateInstallationIdentityMock.mockReset();
        createCliApprovalsArtifactStoreMock.mockReset();
        getConnectedServiceRuntimeAuthAdapterMock.mockReset();
        axiosPostMock.mockReset();
        axiosGetMock.mockReset();
        axiosPatchMock.mockReset();
        notifyDaemonProviderAccountUsageAdoptionMock.mockReset();
        notifyDaemonProviderAccountUsageAdoptionMock.mockResolvedValue({
            ok: true,
            result: {
                status: 'adopted',
                fromRecordId: 'paug_v1_from',
                toRecordId: 'paug_v1_to',
                persisted: true,
            },
        });
        notifyDaemonProviderAccountUsageSnapshotMock.mockReset();
        notifyDaemonProviderAccountUsageSnapshotMock.mockResolvedValue({
            ok: true,
            result: { status: 'snapshot_advanced', recordId: 'paug_v1_placeholder', persisted: true },
        });
        pluginReloadControllerStateMock.mockReturnValue({
            generation: 0,
            activeRegistry: null,
            lastResult: null,
        });
        pluginReloadControllerTryAcquireRuntimeRegistryMock.mockImplementation(() => {
            const state = pluginReloadControllerStateMock();
            const activeRegistry = isRecord(state) ? state.activeRegistry : null;
            return activeRegistry ? {
                registry: activeRegistry,
                source: 'active',
                release: vi.fn(async () => undefined),
            } : null;
        });
        // Vitest's canonical Home setup provides disposable real persistence.
        await updateMachineRegistration(() => ({ machineId: 'machine-1' }));
        setActiveAccountSettingsSnapshot({
            source: 'none',
            settings: accountSettingsParse({ schemaVersion: 6 }),
            settingsVersion: 0,
            loadedAtMs: 0,
            settingsSecretsReadKeys: [],
            scopeKey: 'test-scope',
        });
        readOrCreateInstallationIdentityMock.mockResolvedValue({
            installationId: 'installation-1',
            privateKey: Buffer.from(new Uint8Array(64).fill(7)).toString('base64url'),
        });
    });

    function createReviewCommentFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
        return {
            v: 1,
            id: 'comment-1',
            accountId: 'account-1',
            projectId: 'project-1',
            anchor: { kind: 'file', filePath: 'src/a.ts' },
            snapshot: { kind: 'too_large', filePath: 'src/a.ts', sizeBytes: 2, capBytes: 1, capturedAt: 1 },
            body: 'Fix this.',
            bodyVersion: 1,
            edits: [],
            author: { kind: 'plugin', pluginId: 'acme.sample' },
            state: 'proposed',
            flags: {},
            dispositions: {},
            threadId: 'comment-1',
            transitions: [{
                transitionId: 'transition-1',
                toState: 'proposed',
                transitionedAt: 1,
                transitionedBy: { kind: 'plugin', pluginId: 'acme.sample' },
                serverRevision: 1,
            }],
            createdAt: 1,
            updatedAt: 1,
            serverRevision: 1,
            ...overrides,
        };
    }

    function createTestCredentials(): Credentials {
        return {
            token: 'test-token',
            encryption: {
                type: 'legacy',
                secret: new Uint8Array(32).fill(1),
            },
        };
    }

    function createSessionRuntimeParams(
        overrides: Record<string, unknown> = {},
    ): Record<string, unknown> & Readonly<{ credentials: Credentials }> {
        return {
            credentials: createTestCredentials(),
            ...overrides,
        };
    }

    function createRuntimePlacementSessionClient(sessionId: string) {
        const metadata: Metadata = {
            path: '/tmp/runtime-placement',
            host: 'test',
            homeDir: '/tmp',
            happyHomeDir: '/tmp/.happier',
            happyLibDir: '/tmp/.happier/lib',
            happyToolsDir: '/tmp/.happier/tools',
        };
        const session = createMutableApiSessionClientFixture({ sessionId, metadata });
        placementSessions.push(session);
        return Object.assign(session, {
            updateMetadata: session.updateMetadata.bind(session),
            updateAgentState: session.updateAgentState.bind(session),
            getMetadataSnapshot: session.getMetadataSnapshot.bind(session),
        });
    }

    function createProviderAccountUsageSnapshotForTest(accountSubjectId = 'acct_123'): ProviderAccountUsageSnapshotV1 {
        const recordKey: ProviderAccountUsageRecordKeyV1 = {
            providerId: 'openai-codex',
            accountSubjectId,
            subjectKind: 'account',
            quotaScope: 'account',
        };
        return {
            v: 1,
            recordId: buildProviderAccountUsageRecordId(recordKey),
            recordKey,
            providerId: 'openai-codex',
            accountSubject: { kind: 'providerSubject', id: accountSubjectId },
            observedAtMs: 1,
            fetchedAtMs: 1,
            staleAfterMs: 60_000,
            source: 'runtimeSignal',
            confidence: 'confirmed',
            state: 'loaded_data',
            accountLabel: null,
            planLabel: null,
            meters: [],
        };
    }

    type ProviderAccountUsageAdoptionForTest = ProviderAccountUsageAdoptionV1;

    function createProviderAccountUsageAdoptionForTest(): ProviderAccountUsageAdoptionForTest {
        const fromKey: ProviderAccountUsageRecordKeyV1 = {
            providerId: 'openai-codex',
            accountSubjectId: 'provisional:native',
            subjectKind: 'unknown',
            quotaScope: 'account',
        };
        const stableRecordKey: ProviderAccountUsageRecordKeyV1 = {
            providerId: 'openai-codex',
            accountSubjectId: 'acct_123',
            subjectKind: 'account',
            quotaScope: 'account',
        };
        return {
            providerId: 'openai-codex',
            fromRecordId: buildProviderAccountUsageRecordId(fromKey),
            toRecordId: buildProviderAccountUsageRecordId(stableRecordKey),
            stableRecordKey,
            proof: { kind: 'id_token_account_id', issuer: 'chatgpt' },
            observedAtMs: 1,
        };
    }

    function createSurfaceHandler(
        kind: BackendSurfaceDeclarationV1['kind'],
        operation: BackendSurfaceDeclarationV1['operation'],
    ): BackendSurfaceDeclarationV1 {
        return {
            surfaceApiVersion: 1,
            id: `${kind}.${operation}`,
            kind,
            operation,
            support: 'supported',
            handler: {
                target: 'daemon',
                exportName: operation,
            },
        };
    }

    type ObservedPluginRuntimeContext = Readonly<{
        fetch?: unknown;
        config?: Readonly<{
            values?: Readonly<{
                currentCliVersion?: string;
            }>;
        }>;
        logger?: Readonly<{
            debug?: unknown;
        }>;
        features?: Readonly<{
            isEnabled?: unknown;
        }>;
        permissions?: Readonly<{
            isGranted?: (permission: string) => boolean;
            list?: () => readonly string[];
        }>;
        sessions?: Readonly<{
            subagents?: unknown;
            external?: unknown;
        }>;
        notifications?: Readonly<{
            send?: unknown;
            listCategories?: unknown;
            listChannels?: unknown;
            getUserPreferences?: unknown;
        }>;
        projects?: Readonly<{
            listAll?: unknown;
            listForCurrentMachine?: unknown;
            listForMachine?: unknown;
            get?: unknown;
            getActive?: unknown;
            watch?: unknown;
        }>;
        account?: Readonly<{
            settings?: Readonly<{
                get?: unknown;
                set?: unknown;
                onChange?: unknown;
            }>;
        }>;
        abort?: Readonly<{
            signal?: unknown;
        }>;
        storage?: Readonly<{
            ephemeral?: unknown;
            session?: unknown;
            local?: unknown;
            synced?: unknown;
        }>;
        settings?: Readonly<{
            get?: unknown;
            set?: unknown;
            onChange?: unknown;
            describeFields?: unknown;
            projectForm?: unknown;
        }>;
        secrets?: Readonly<{
            get?: unknown;
            set?: unknown;
            delete?: unknown;
            list?: unknown;
        }>;
        events?: Readonly<{
            emit?: unknown;
            subscribe?: unknown;
        }>;
        auth?: Readonly<{
            getIdentity?: unknown;
            onChange?: unknown;
            services?: Readonly<{
                materialize?: unknown;
            }>;
        }>;
        mcp?: Readonly<{
            list?: unknown;
            resolveForSession?: unknown;
        }>;
        agentRuntime?: Readonly<{
            terminalHost?: Readonly<{
                resolve?: unknown;
                createOrAttachHost?: unknown;
                injectUserPrompt?: unknown;
            }>;
        }>;
        actions?: Readonly<{
            approvals?: Readonly<{
                request?: unknown;
                get?: unknown;
                list?: unknown;
            }>;
            scm?: Readonly<{
                diffSummary?: Readonly<{
                    generate?: unknown;
                }>;
            }>;
        }>;
        reviews?: Readonly<{
            comments?: Readonly<{
                create?: unknown;
            }>;
        }>;
    }>;

    type PermissionContextForTest = Readonly<{
        sessions: Readonly<{
            current: Readonly<{
                permissions: Readonly<{
                    requestDecision: (
                        input: unknown,
                        options?: Readonly<{ signal?: AbortSignal }>,
                    ) => Promise<unknown>;
                }>;
            }>;
        }>;
    }>;

    type SessionScopedContextForTest = Readonly<{
        agentRuntime: Readonly<{
            sessionHooks: Readonly<{
                startServer: (input: unknown) => Promise<Readonly<{
                    port: number;
                    stop(): void;
                    dispose(): Promise<void>;
                }>>;
            }>;
            accountUsage: Readonly<{
                resolveSourceContext: AgentSessionHostServices['accountUsage']['resolveSourceContext'];
                recordSnapshot: (input: unknown) => Promise<unknown>;
                adoptProvisionalRecord: (input: unknown) => Promise<unknown>;
            }>;
            transcripts: Readonly<{
                append: (input: unknown) => Promise<void> | void;
                fileFollow: Readonly<{
                    follow: (input: Readonly<{
                        path: string;
                        startAt: 'beginning' | 'end';
                        onLine: (line: Readonly<{ line: string }>) => void | Promise<void>;
                    }>) => Promise<Readonly<{
                        drainNow(): Promise<void>;
                        close(): Promise<void>;
                    }>>;
                }>;
            }>;
        }>;
        sessions: Readonly<{
            current: Readonly<{
                subscribe: (input: unknown, onEvent: (event: unknown) => void) => Readonly<{ unsubscribe: () => void }>;
                mcp: Readonly<{
                    elicit: (input: unknown, options?: Readonly<{ signal?: AbortSignal }>) => Promise<unknown>;
                }>;
                auth: Readonly<{
                    services: Readonly<{
                        refreshRuntimeAuth: (
                            input: unknown,
                            options?: Readonly<{ signal?: AbortSignal }>,
                        ) => Promise<unknown>;
                    }>;
                }>;
                permissions: Readonly<{
                    requestDecision: (
                        input: unknown,
                        options?: Readonly<{ signal?: AbortSignal }>,
                    ) => Promise<unknown>;
                }>;
            }>;
            send: (input: unknown) => Promise<unknown>;
            writeMetadata: (input: unknown) => Promise<void>;
            writeAgentState: (input: unknown) => Promise<void>;
            writeStateField: (input: unknown) => Promise<void>;
        }>;
        experimental: Readonly<{
            telemetry: Readonly<{
                emit: (input: unknown) => void;
            }>;
            artifacts: Readonly<{
                write: (input: unknown) => Promise<void>;
            }>;
        }>;
    }>;

    type HostSessionRuntimePlanForTest = Readonly<{
        config: Readonly<{
            createSessionRuntime: (input: unknown) => Promise<unknown>;
        }>;
    }>;

    async function loadOpenCodeExtensionActivate(): Promise<(api: unknown) => unknown> {
        // Import extension source directly (not dist) so this test doesn't depend on build outputs.
        const moduleUrl = new URL(
            '../../../../../../packages/plugins/opencode/src/activate.ts',
            import.meta.url,
        );
        const namespace: unknown = await import(/* @vite-ignore */ moduleUrl.href);
        if (!isRecord(namespace) || typeof namespace.activate !== 'function') {
            throw new Error('Expected OpenCode extension module to export activate(api)');
        }
        return namespace.activate as (api: unknown) => unknown;
    }

    async function postSessionHook(params: Readonly<{
        port: number;
        body: unknown;
        sessionHookSecret?: string;
    }>): Promise<Readonly<{ status: number; text: string }>> {
        const res = await fetch(`http://127.0.0.1:${params.port}/hook/session-start`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(params.sessionHookSecret ? { 'x-happier-hook-secret': params.sessionHookSecret } : {}),
            },
            body: JSON.stringify(params.body),
        });
        return { status: res.status, text: await res.text() };
    }

    function seedCodexBuiltInRegistry(params: Readonly<{
        runtimeCoreFactory: (params: unknown) => unknown;
    }>): void {
        const catalogEntry = {
            id: 'codex',
            cliSubcommand: 'codex',
            getRuntimeCore: async () => params.runtimeCoreFactory,
        };

        resolveMergedContributionRegistryMock.mockResolvedValue({
            agents: [],
                        catalogEntriesById: {
                codex: catalogEntry,
            },
            agentDefinitionsById: new Map([
                ['codex', {
                    id: 'codex',
                    provenance: 'first_party',
                    source: { kind: 'bundled' },
                    definition: {
                        kindVersion: 1,
                        id: 'codex',
                        ownedBackendIds: ['codex'],
                    },
                    richDefinition: {
                        source: 'built_in',
                        definition: {
                            id: 'codex',
                        },
                    },
                    runtimeSpec: null,
                    catalogEntry,
                }],
            ]),
            agentRuntimeDefinitionsById: new Map([
                ['codex', {
                    id: 'codex',
                    agentId: 'codex',
                    provenance: 'first_party',
                    source: { kind: 'bundled' },
                    definition: {
                        kindVersion: 1,
                        id: 'codex',
                        agentId: 'codex',
                    },
                    richDefinition: {
                        source: 'built_in',
                        definition: {
                            id: 'codex',
                            agentId: 'codex',
                        },
                    },
                    getRuntimeCore: async () => params.runtimeCoreFactory,
                }],
            ]),
            pluginDiagnosticsByPluginId: {},
        });
    }

    function createDeniedRunPermissionHandler() {
        return {
            handleToolCall: vi.fn(async () => ({ decision: 'denied' as const })),
            // This boundary never leaves a permission prompt pending, so exact cancellation is settled.
            abortPendingRequestAndFlush: vi.fn(async () => undefined),
        };
    }

    function createRuntimeRegistry(params: Readonly<{
        contributes: unknown;
        backendId: string;
        agentId?: string;
        pluginId: string;
        sourceCustody?: RunnerAgentSessionRuntimeSource['identity']['sourceCustody'];
        createRuntime?: () => Promise<AgentRuntime> | AgentRuntime;
    }>): Record<string, unknown> {
        return {
            contributes: params.contributes,
            hookHandlersByHookId: new Map(),
            agentRuntimesByAgentId: params.createRuntime
                ? new Map([
                    [params.backendId, {
                        pluginId: params.pluginId,
                        pluginVersion: '0.0.0',
                        agentId: params.agentId ?? params.backendId,
                        occurrenceId: 'runtime-occurrence-1',
                        sourceCustody: params.sourceCustody ?? {
                            kind: 'managed',
                            immutableGenerationId: '1',
                            installSource: 'localPath',
                        },
                        hasPrimaryRuntime: true,
                        isCurrent: () => true,
                        createRuntime: params.createRuntime,
                    }],
                ])
                : new Map(),
            pluginDiagnosticsByPluginId: {},
            activateContributionsOnDemand: vi.fn(async () => []),
            dispose: vi.fn(async () => undefined),
        };
    }

    type SessionOpenCapabilityEntry = PluginAgentSessionCapabilitiesV2['open'][number];
    type ExecutionRunOpenCapabilityEntry = PluginAgentExecutionRunCapabilitiesV2['open'][number];

    function seedExternalPrimaryAgentRegistry(params: Readonly<{
        sessions: boolean;
        executionRuns: boolean;
        externalSessions?: boolean;
        sessionOpen?: ReadonlyArray<SessionOpenCapabilityEntry>;
        sessionDelivery?: ReadonlyArray<PluginAgentSessionCapabilitiesV2['delivery'][number]>;
        executionRunOpen?: ReadonlyArray<ExecutionRunOpenCapabilityEntry>;
    }>) {
        const agentId = 'primary-agent';
        const backendId = agentId;
        const pluginId = 'acme.primary';
        const commonDefinition = {
            id: agentId,
            title: {
                key: 'plugins.acme.primary.title',
                fallback: 'Acme Primary',
            },
            description: {
                key: 'plugins.acme.primary.description',
                fallback: 'Acme Primary',
            },
            runtime: { kind: 'custom' as const },
            ...(params.externalSessions
                ? {
                    surfaces: {
                        externalSession: { sources: [] },
                    },
                }
                : {}),
        };
        let richDefinition: PluginAgentContributionV2;
        if (params.sessions) {
            richDefinition = {
                ...commonDefinition,
                primary: 'sessions',
                capabilities: {
                    sessions: {
                        open: [...(params.sessionOpen ?? ['create'])],
                        delivery: [...(params.sessionDelivery ?? ['newTurn'])],
                        cancel: true,
                    },
                    ...(params.externalSessions
                        ? { surfaces: ['externalSessions' as const] }
                        : {}),
                },
            };
        } else if (params.executionRuns) {
            richDefinition = {
                ...commonDefinition,
                primary: 'executionRuns',
                capabilities: {
                    executionRuns: {
                        open: [...(params.executionRunOpen ?? ['create'])],
                        checkpoint: true,
                        stop: true,
                    },
                    ...(params.externalSessions
                        ? { surfaces: ['externalSessions' as const] }
                        : {}),
                },
            };
        } else {
            throw new Error('External primary Agent fixture requires a primary runtime capability');
        }
        const agent = {
            id: agentId,
            identity: { pluginId, localId: agentId },
            provenance: 'external' as const,
            source: { kind: 'path' as const },
            definition: {
                kindVersion: 1 as const,
                id: agentId,
                ownedBackendIds: [backendId],
            },
            richDefinition: {
                provenance: 'external' as const,
                definition: richDefinition,
            },
            runtimeSpec: null,
            pluginId,
            daemonEntryPath: '/tmp/acme.primary/daemon.mjs',
        } satisfies ResolvedAgentContribution;
        const contributes = createResolvedContributionRegistry({
            agents: [agent],
            actions: [],
            resources: [],
            activationTargets: [],
            pluginDiagnosticsByPluginId: {},
        });
        resolveMergedContributionRegistryMock.mockResolvedValue(contributes);
        return { agentId, backendId, pluginId, agent, contributes };
    }

    function createRunnerSessionRuntimeSourceFixture(params: Readonly<{
        agent: ResolvedAgentContribution;
        backendId: string;
        pluginId: string;
        generation: string;
    }>): RunnerAgentSessionRuntimeSource {
        return {
            identity: {
                pluginId: params.pluginId,
                pluginVersion: '1.0.0',
                agentId: params.agent.id,
                backendId: params.backendId,
                occurrenceId: `occurrence:${params.generation}`,
                sourceCustody: {
                    kind: 'managed',
                    immutableGenerationId: params.generation,
                    installSource: 'localPath',
                },
                isCurrent: () => true,
            },
            agentContribution: params.agent,
            createRuntime: async (): Promise<AgentRuntime> => ({
                sessions: {
                    open: async () => {
                        throw new Error('not invoked during resolution');
                    },
                },
            }),
            createInvocationServices: () => ({}) as never,
            authorizeNewTurn: async () => ({ status: 'admitted' as const }),
        };
    }

    function seedFirstPartyOwnerRegistry(params: Readonly<{
        backendId?: string;
        agentId?: string;
        pluginId?: string;
        runtimeCoreFactory?: (params: unknown) => unknown;
    }>): ResolvedContributionRegistry {
        const backendId = params.backendId ?? 'acme.firstparty.backend';
        const agentId = params.agentId ?? 'claude';
        const pluginId = params.pluginId ?? 'happier.agent.acme';
        const agent = {
            id: agentId,
            provenance: 'first_party' as const,
            source: { kind: 'bundled' as const },
            definition: {
                kindVersion: 1 as const,
                id: agentId,
                ownedBackendIds: [backendId],
            },
            richDefinition: undefined,
            runtimeSpec: null,
            pluginId,
            manifestPath: `bundled:${pluginId}`,
            daemonEntryPath: '@happier-dev/plugins-acme',
        } satisfies ResolvedAgentContribution;
        const registry = createResolvedContributionRegistry({
            agents: [agent],
            actions: [],
            resources: [],
            activationTargets: [],
            pluginDiagnosticsByPluginId: {},
        });
        resolveMergedContributionRegistryMock.mockResolvedValue(registry);
        return registry;
    }

    function seedPluginRegistry(params: Readonly<{
        runtimeCoreFactory: (params: unknown) => unknown;
    }>) {
	        const registry = {
	            agents: [{
	                id: 'acme.sample.provider',
	                provenance: 'external',
	                source: { kind: 'path' },
	                definition: {
	                    kindVersion: 1,
	                    id: 'acme.sample.provider',
	                    ownedBackendIds: ['acme.sample.backend'],
                },
                richDefinition: {
                    source: 'plugin',
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.provider',
                        ownedBackendIds: ['acme.sample.backend'],
                        display: {
                            name: 'Acme Sample Provider',
                            tags: ['plugin'],
                        },
                    },
                },
                runtimeSpec: {
                    kindVersion: 1,
                    id: 'acme.sample.provider',
                    title: 'Acme Sample CLI',
                    binaryName: 'acme-sample',
                    sourcePreferenceDefault: 'system-first',
                    managedInstall: {
                        kind: 'managed_package',
                        packageName: '@acme/sample-cli',
                        binaryName: 'acme-sample',
                    },
                    manualInstallKind: 'command',
                    manualInstallRecipes: null,
                    acceptsJavaScriptFileOverride: false,
                },
                pluginId: 'acme.sample',
                daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
            }],
	            agentRuntimes: [{
	                id: 'acme.sample.backend',
	                agentId: 'acme.sample.provider',
	                provenance: 'external',
	                source: { kind: 'path' },
	                definition: {
	                    kindVersion: 1,
	                    id: 'acme.sample.backend',
	                    agentId: 'acme.sample.provider',
                },
                richDefinition: {
                    source: 'plugin',
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.backend',
                        agentId: 'acme.sample.provider',
                        runtimeKind: 'native',
                        capabilities: {},
                        surfaceHandlers: [],
                    },
                },
                runtimeKind: 'native',
                surfaceHandlers: [],
                pluginId: 'acme.sample',
                daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
            }],
            actions: [],
                        catalogEntriesById: {},
	            agentRuntimeDefinitionsById: new Map([
	                ['acme.sample.backend', {
	                    id: 'acme.sample.backend',
	                    agentId: 'acme.sample.provider',
	                    provenance: 'external',
	                    source: { kind: 'path' },
	                    definition: {
	                        kindVersion: 1,
	                        id: 'acme.sample.backend',
	                        agentId: 'acme.sample.provider',
                    },
                    richDefinition: {
                        source: 'plugin',
                        definition: {
                            kindVersion: 1,
                            id: 'acme.sample.backend',
                            agentId: 'acme.sample.provider',
                            runtimeKind: 'native',
                            capabilities: {},
                            surfaceHandlers: [],
                        },
                    },
                    runtimeKind: 'native',
                    surfaceHandlers: [],
                    pluginId: 'acme.sample',
                    daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
                    getRuntimeCore: async () => params.runtimeCoreFactory,
                }],
            ]),
	            agentDefinitionsById: new Map([
	                ['acme.sample.provider', {
	                    id: 'acme.sample.provider',
	                    provenance: 'external',
	                    source: { kind: 'path' },
	                    definition: {
	                        kindVersion: 1,
	                        id: 'acme.sample.provider',
	                        ownedBackendIds: ['acme.sample.backend'],
                    },
                    richDefinition: {
                        source: 'plugin',
                        definition: {
                            kindVersion: 1,
                            id: 'acme.sample.provider',
                            title: {
                                key: 'plugins.acme.sample.title',
                                fallback: 'Acme Sample Provider',
                            },
                            ownedBackendIds: ['acme.sample.backend'],
                            display: {
                                name: 'Acme Sample Provider',
                                tags: ['plugin'],
                            },
                        },
                    },
                    runtimeSpec: {
                        kindVersion: 1,
                        id: 'acme.sample.provider',
                        title: 'Acme Sample CLI',
                        binaryName: 'acme-sample',
                        sourcePreferenceDefault: 'system-first',
                        managedInstall: {
                            kind: 'managed_package',
                            packageName: '@acme/sample-cli',
                            binaryName: 'acme-sample',
                        },
                        manualInstallKind: 'command',
                        manualInstallRecipes: null,
                        acceptsJavaScriptFileOverride: false,
                    },
                    pluginId: 'acme.sample',
                    daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
                }],
            ]),
            pluginDiagnosticsByPluginId: {},
        };
        resolveMergedContributionRegistryMock.mockResolvedValue(registry);
        return registry;
    }

    it('does not resolve unknown execution-run backends through legacy descriptor fallback', async () => {
        resolveMergedContributionRegistryMock.mockResolvedValue({
            agents: [],
                        actions: [],
                        catalogEntriesById: {},
            agentDefinitionsById: new Map(),
                        pluginDiagnosticsByPluginId: {},
        });

        await expect(resolveBackendEngineAdapterResolution(
            ['code', 'rabbit'].join(''),
            await createInjectedRuntimeRegistryParams(),
        ))
            .resolves
            .toBeNull();
    });

    it('adapts a native Agent execution-run factory through the canonical host runtime', async () => {
        seedPluginRegistryWithoutRuntimeCore();
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            surfaces: {
                terminalRuntime: null,
                externalSession: null,
                attach: null,
                handoff: null,
                fork: null,
                checkpoint: null,
            },
            diagnostics: [],
        });

        let publish!: (event: AgentExecutionRunEvent) => void;
        const disposeWatch = vi.fn();
        const send = vi.fn(async () => ({ status: 'admitted' as const }));
        const stop = vi.fn(async () => ({ status: 'requested' as const }));
        const dispose = vi.fn(async () => undefined);
        const open = vi.fn(async (
            _request: AgentExecutionRunOpenRequest,
            _context: AgentRuntimeContext,
        ) => ({
            send,
            stop,
            watch(listener: (event: AgentExecutionRunEvent) => void) {
                publish = listener;
                return { dispose: disposeWatch };
            },
            dispose,
        }));
        const nativeRuntime: AgentRuntime = Object.freeze({
            executionRuns: Object.freeze({ open }),
        });
        const operationServices = createUnavailablePluginServices();
        const createAgentInvocationServices = vi.fn(async () => operationServices);
        const contributes = await resolveMergedContributionRegistryMock();
        resolveExecutablePluginRuntimeRegistryMock.mockResolvedValue({
            contributes,
            hookHandlersByHookId: new Map(),
            agentRuntimesByAgentId: new Map([
                ['acme.sample.backend', {
                    pluginId: 'acme.sample',
                    pluginVersion: '1.2.3',
                    agentId: 'acme.sample.backend',
                    occurrenceId: 'runtime-occurrence-1',
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: 'generation-1',
                        installSource: 'localPath',
                    },
                    isCurrent: () => true,
                    createRuntime: vi.fn(async () => nativeRuntime),
                }],
            ]),
            pluginDiagnosticsByPluginId: {},
            createAgentInvocationServices,
            activateContributionsOnDemand: vi.fn(async () => []),
            dispose: vi.fn(async () => undefined),
        });

        const resolution = await resolveBackendEngineAdapterResolution(
            'acme.sample.backend',
            await createInjectedRuntimeRegistryParams(),
        );
        const runtime = resolution!.engineAdapter.runtimeCore.createExecutionRunBackend({
            cwd: '/repo',
            scope: 'detached',
            runId: 'run-1',
            backendId: 'acme.sample.backend',
            permissionMode: 'read_only',
            start: {
                intent: 'review',
                profileId: 'review',
                intentInput: { scope: 'changed-files' },
            },
        });
        const messages: unknown[] = [];
        runtime.subscribeMessages((message) => messages.push(message));

        await expect(runtime.provisionRuntime()).resolves.toEqual({ runtimeId: 'run-1' });
        expect(open).not.toHaveBeenCalled();
        await expect(runtime.deliverInput('run-1', { text: 'Review these changes' })).resolves.toEqual({ status: 'admitted' });
        expect(open).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'create',
            runId: 'run-1',
            cwd: '/repo',
            profile: { pluginId: 'acme.sample', localId: 'review' },
            stateSharing: {
                configMode: 'linked',
                stateMode: 'shared',
            },
            input: {
                text: 'Review these changes',
                structuredInput: { scope: 'changed-files' },
            },
        }), expect.objectContaining({
            plugin: { id: 'acme.sample', version: '1.2.3' },
            contribution: {
                id: 'acme.sample.backend',
                qualifiedId: 'acme.sample/agents/acme.sample.backend',
            },
            surface: 'agent',
            agent: { id: 'acme.sample.backend' },
            services: operationServices,
            ui: expect.any(Object),
            protocols: expect.any(Object),
        }));
        expect(createAgentInvocationServices).toHaveBeenCalledWith(expect.objectContaining({
            pluginId: 'acme.sample',
            pluginVersion: '1.2.3',
            agentId: 'acme.sample.backend',
            occurrenceId: 'runtime-occurrence-1',
            correlationId: 'run-1',
            cwd: '/repo',
            signal: expect.any(AbortSignal),
            isOccurrenceCurrent: expect.any(Function),
        }));
        const finiteOnlyContext = open.mock.calls[0]?.[1];
        expect(finiteOnlyContext).toMatchObject({
            services: operationServices,
            protocols: { acp: { open: expect.any(Function) } },
        });
        // Detached Run: no host Session scope exists, so no context.session is
        // fabricated from the run id.
        expect(finiteOnlyContext?.session).toBeUndefined();
        expect(finiteOnlyContext).not.toHaveProperty('workState');

        publish({ sequence: 1, runId: 'run-1', emittedAtMs: 10, kind: 'run-start' });
        publish({
            sequence: 2,
            runId: 'run-1',
            emittedAtMs: 11,
            kind: 'output-delta',
            channel: 'assistant',
            text: 'Looks good',
        });
        publish({
            sequence: 3,
            runId: 'run-1',
            emittedAtMs: 12,
            kind: 'checkpoint',
            checkpointId: 'checkpoint-1',
        });
        publish({ sequence: 4, runId: 'run-1', emittedAtMs: 13, kind: 'run-complete' });

        expect(messages).toEqual([
            { type: 'status', status: 'running' },
            { type: 'model-output', textDelta: 'Looks good' },
            { type: 'event', name: 'provider_session_id', payload: { sessionId: 'checkpoint-1' } },
            { type: 'status', status: 'stopped' },
        ]);
        await expect(runtime.cancel('run-1')).resolves.toBeUndefined();
        expect(stop).toHaveBeenCalledOnce();
        await expect(runtime.dispose()).resolves.toBeUndefined();
        expect(disposeWatch).toHaveBeenCalledOnce();
        expect(dispose).toHaveBeenCalledOnce();
        expect(send).not.toHaveBeenCalled();
    });

    it('projects a declared native Agent terminal launch plan without replacing its execution-run runtime', async () => {
        seedPluginRegistryWithoutRuntimeCore({ agentSurfaceCapabilities: ['terminal'] });
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            surfaces: {
                terminalRuntime: null,
                externalSession: null,
                attach: null,
                handoff: null,
                fork: null,
                checkpoint: null,
            },
            diagnostics: [],
        });

        const resolveLaunch = vi.fn(async () => ({
            argv: ['--terminal'],
            process: { stdio: 'inherit' as const, windowsHide: true },
        }));
        const nativeRuntime: AgentRuntime = Object.freeze({
            executionRuns: Object.freeze({
                open: vi.fn(async () => ({
                    send: vi.fn(async () => ({ status: 'admitted' as const })),
                    stop: vi.fn(async () => ({ status: 'requested' as const })),
                    watch: vi.fn(() => ({ dispose: vi.fn() })),
                    dispose: vi.fn(async () => undefined),
                })),
            }),
            surfaces: Object.freeze({
                terminal: Object.freeze({ resolveLaunch }),
            }),
        });
        const contributes = await resolveMergedContributionRegistryMock();
        resolveExecutablePluginRuntimeRegistryMock.mockResolvedValue({
            contributes,
            hookHandlersByHookId: new Map(),
            agentRuntimesByAgentId: new Map([
                ['acme.sample.backend', {
                    pluginId: 'acme.sample',
                    pluginVersion: '1.2.3',
                    agentId: 'acme.sample.backend',
                    occurrenceId: 'runtime-occurrence-1',
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: 'generation-1',
                        installSource: 'localPath',
                    },
                    isCurrent: () => true,
                    createRuntime: vi.fn(async () => nativeRuntime),
                }],
            ]),
            pluginDiagnosticsByPluginId: {},
            activateContributionsOnDemand: vi.fn(async () => []),
            dispose: vi.fn(async () => undefined),
        });

        const resolution = await resolveBackendEngineAdapterResolution(
            'acme.sample.backend',
            await createInjectedRuntimeRegistryParams(),
        );

        expect(resolution?.diagnostics).toEqual([]);
        expect(resolution?.executionSurfaces.terminalRuntime?.launch).toEqual(expect.any(Function));
        expect(resolution?.engineAdapter.runtimeCore.createExecutionRunBackend).toEqual(expect.any(Function));
        expect(resolveLaunch).not.toHaveBeenCalled();
    });

    function seedPluginRegistryWithoutRuntimeCore(params?: Readonly<{
        surfaceHandlers?: readonly BackendSurfaceDeclarationV1[];
        agentSurfaceCapabilities?: readonly 'terminal'[];
    }>): void {
        const surfaceHandlers = params?.surfaceHandlers ?? [];
        const registry = {
            agents: [{
                id: 'acme.sample.provider',
                provenance: 'external',
                source: { kind: 'path' },
                definition: {
                    kindVersion: 1,
                    id: 'acme.sample.provider',
                    ownedBackendIds: ['acme.sample.backend'],
                    catalogAgentId: 'claude',
                },
                richDefinition: {
                    provenance: 'external',
                    source: 'plugin',
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.provider',
                        title: {
                            key: 'plugins.acme.sample.title',
                            fallback: 'Acme Sample Provider',
                        },
                        ownedBackendIds: ['acme.sample.backend'],
                        catalogAgentId: 'claude',
                        runtime: { kind: 'custom' },
                        primary: 'executionRuns',
                        capabilities: {
                            executionRuns: { open: ['create'], checkpoint: true, stop: true },
                            ...(params?.agentSurfaceCapabilities
                                ? { surfaces: params.agentSurfaceCapabilities }
                                : {}),
                        },
                        display: {
                            name: 'Acme Sample Provider',
                            tags: ['plugin'],
                        },
                    },
                },
                runtimeSpec: null,
                pluginId: 'acme.sample',
                daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
            }],
            agentRuntimes: [{
                id: 'acme.sample.backend',
                agentId: 'acme.sample.provider',
                provenance: 'external',
                source: { kind: 'path' },
                definition: {
                    kindVersion: 1,
                    id: 'acme.sample.backend',
                    agentId: 'acme.sample.provider',
                    catalogAgentId: 'claude',
                },
                richDefinition: {
                    provenance: 'external',
                    source: 'plugin',
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.backend',
                        agentId: 'acme.sample.provider',
                        catalogAgentId: 'claude',
                        runtimeKind: 'native',
                        capabilities: {},
                        surfaceHandlers,
                    },
                },
                runtimeKind: 'native',
                surfaceHandlers,
                pluginId: 'acme.sample',
                daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
            }],
            actions: [],
                        catalogEntriesById: {},
            agentRuntimeDefinitionsById: new Map([
                ['acme.sample.backend', {
                    id: 'acme.sample.backend',
                    agentId: 'acme.sample.provider',
                    provenance: 'external',
                    source: { kind: 'path' },
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.backend',
                        agentId: 'acme.sample.provider',
                        catalogAgentId: 'claude',
                    },
                    richDefinition: {
                        provenance: 'external',
                        source: 'plugin',
                        definition: {
                            kindVersion: 1,
                            id: 'acme.sample.backend',
                            agentId: 'acme.sample.provider',
                            catalogAgentId: 'claude',
                            runtimeKind: 'native',
                            capabilities: {},
                            surfaceHandlers,
                        },
                    },
                    runtimeKind: 'native',
                    surfaceHandlers,
                    pluginId: 'acme.sample',
                    daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
                }],
            ]),
            agentDefinitionsById: new Map([
                ['acme.sample.provider', {
                    id: 'acme.sample.provider',
                    provenance: 'external',
                    source: { kind: 'path' },
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.provider',
                        ownedBackendIds: ['acme.sample.backend'],
                        catalogAgentId: 'claude',
                    },
                    richDefinition: {
                        provenance: 'external',
                        source: 'plugin',
                        definition: {
                            kindVersion: 1,
                            id: 'acme.sample.provider',
                            title: {
                                key: 'plugins.acme.sample.title',
                                fallback: 'Acme Sample Provider',
                            },
                            ownedBackendIds: ['acme.sample.backend'],
                            catalogAgentId: 'claude',
                            runtime: { kind: 'custom' },
                            primary: 'executionRuns',
                            capabilities: {
                                executionRuns: { open: ['create'], checkpoint: true, stop: true },
                                ...(params?.agentSurfaceCapabilities
                                    ? { surfaces: params.agentSurfaceCapabilities }
                                    : {}),
                            },
                            display: {
                                name: 'Acme Sample Provider',
                                tags: ['plugin'],
                            },
                        },
                    },
                    runtimeSpec: null,
                    pluginId: 'acme.sample',
                    daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
                }],
            ]),
            pluginDiagnosticsByPluginId: {},
        };
        resolveMergedContributionRegistryMock.mockResolvedValue(registry);
    }

    function seedManifestOnlyAcpPluginRegistry(params?: Readonly<{
        backendDefinition?: Record<string, unknown>;
    }>) {
        const backendDefinition = params?.backendDefinition ?? {
            kindVersion: 1,
            id: 'acme.manifest.acp',
            agentId: 'acme.manifest.provider',
            runtime: {
                kind: 'acp',
                transport: {
                    kind: 'stdio',
                    executable: { kind: 'systemTool', id: 'acme-agent' },
                    args: ['acp'],
                },
                ux: {
                    title: 'Manifest ACP Agent',
                },
                mcp: {
                    policy: 'drop',
                },
            },
            capabilities: {},
            surfaceHandlers: [],
        };
        const registry = {
            agents: [{
                id: 'acme.manifest.provider',
                provenance: 'external',
                source: { kind: 'path' },
                definition: {
                    kindVersion: 1,
                    id: 'acme.manifest.provider',
                    ownedBackendIds: ['acme.manifest.acp'],
                },
                richDefinition: {
                    provenance: 'external',
                    definition: {
                        kindVersion: 1,
                        id: 'acme.manifest.provider',
                        ownedBackendIds: ['acme.manifest.acp'],
                    },
                },
                runtimeSpec: null,
                pluginId: 'acme.manifest',
                daemonEntryPath: null,
            }],
            agentRuntimes: [{
                id: 'acme.manifest.acp',
                agentId: 'acme.manifest.provider',
                provenance: 'external',
                source: { kind: 'path' },
                definition: {
                    kindVersion: 1,
                    id: 'acme.manifest.acp',
                    agentId: 'acme.manifest.provider',
                },
                richDefinition: {
                    provenance: 'external',
                    definition: backendDefinition,
                },
                runtimeKind: 'acp',
                surfaceHandlers: [],
                pluginId: 'acme.manifest',
                daemonEntryPath: null,
            }],
            actions: [],
                        catalogEntriesById: {},
            agentRuntimeDefinitionsById: new Map([
                ['acme.manifest.acp', {
                    id: 'acme.manifest.acp',
                    agentId: 'acme.manifest.provider',
                    provenance: 'external',
                    source: { kind: 'path' },
                    definition: {
                        kindVersion: 1,
                        id: 'acme.manifest.acp',
                        agentId: 'acme.manifest.provider',
                    },
                    richDefinition: {
                        provenance: 'external',
                        definition: backendDefinition,
                    },
                    runtimeKind: 'acp',
                    surfaceHandlers: [],
                    pluginId: 'acme.manifest',
                    daemonEntryPath: null,
                }],
            ]),
            agentDefinitionsById: new Map([
                ['acme.manifest.provider', {
                    id: 'acme.manifest.provider',
                    provenance: 'external',
                    source: { kind: 'path' },
                    definition: {
                        kindVersion: 1,
                        id: 'acme.manifest.provider',
                        ownedBackendIds: ['acme.manifest.acp'],
                    },
                    richDefinition: {
                        provenance: 'external',
                        definition: {
                            kindVersion: 1,
                            id: 'acme.manifest.provider',
                            ownedBackendIds: ['acme.manifest.acp'],
                        },
                    },
                    runtimeSpec: null,
                    pluginId: 'acme.manifest',
                    daemonEntryPath: null,
                }],
            ]),
            pluginDiagnosticsByPluginId: {},
        };
        resolveMergedContributionRegistryMock.mockResolvedValue(registry);
        return registry;
    }

    function seedFirstPartyOpenCodeRegistryWithoutRuntimeCore(): void {
        const backendId = 'opencode';
        const agentId = 'opencode';

        const registry = {
            agents: [{
                id: agentId,
                provenance: 'first_party',
                source: { kind: 'bundled' },
                definition: {
                    kindVersion: 1,
                    id: agentId,
                    ownedBackendIds: [backendId],
                },
                richDefinition: undefined,
                runtimeSpec: null,
                catalogEntry: {
                    id: agentId,
                    cliSubcommand: agentId,
                    vendorResumeSupport: 'unsupported',
                },
            }],
            agentRuntimes: [{
                id: backendId,
                agentId,
                provenance: 'first_party',
                source: { kind: 'bundled' },
                definition: {
                    kindVersion: 1,
                    id: backendId,
                    agentId,
                },
                richDefinition: undefined,
                runtimeKind: 'server',
                surfaceHandlers: [],
            }],
            actions: [],
                        catalogEntriesById: {
                [agentId]: {
                    id: agentId,
                    cliSubcommand: agentId,
                    vendorResumeSupport: 'unsupported',
                },
            },
            agentRuntimeDefinitionsById: new Map([
                [backendId, {
                    id: backendId,
                    agentId,
                    provenance: 'first_party',
                    source: { kind: 'bundled' },
                    definition: {
                        kindVersion: 1,
                        id: backendId,
                        agentId,
                    },
                    richDefinition: undefined,
                    runtimeKind: 'server',
                    surfaceHandlers: [],
                }],
            ]),
            agentDefinitionsById: new Map([
                [agentId, {
                    id: agentId,
                    provenance: 'first_party',
                    source: { kind: 'bundled' },
                    definition: {
                        kindVersion: 1,
                        id: agentId,
                        ownedBackendIds: [backendId],
                    },
                    richDefinition: undefined,
                    runtimeSpec: null,
                    catalogEntry: {
                        id: agentId,
                        cliSubcommand: agentId,
                        vendorResumeSupport: 'unsupported',
                    },
                }],
            ]),
            pluginDiagnosticsByPluginId: {},
        };
        resolveMergedContributionRegistryMock.mockResolvedValue(registry);
    }

    it('prefers a built-in catalog runtimeCore factory over the legacy fallback runtimeCore path', async () => {
        const customRuntimeCore = {
            createSessionRuntime: vi.fn(async (params: unknown) => ({
                source: 'custom-runtimeCore',
                params,
            })),
            createExecutionRunBackend: vi.fn((params: unknown) => ({
                source: 'custom-runtimeCore',
                provisionRuntime: vi.fn(async () => ({ runtimeId: 'run-runtime-1' })),
                readResumeSupport: vi.fn(async () => false),
                deliverInput: vi.fn(async () => ({ status: 'admitted' as const })),
                getRuntimeLifetimeSignal: vi.fn(() => TEST_RUNTIME_LIFETIME_SIGNAL),
                cancel: vi.fn(async () => undefined),
                subscribeMessages: vi.fn(() => () => undefined),
                dispose: vi.fn(async () => undefined),
                params,
            })),
        };
        const runtimeCoreFactory = vi.fn(async (params: unknown) => {
            expect(params).toEqual(expect.objectContaining({
                backend: expect.objectContaining({
                    id: 'codex',
                    agentId: 'codex',
                    provenance: 'first_party',
                    source: { kind: 'bundled' },
                }),
                agent: expect.objectContaining({
                    id: 'codex',
                    provenance: 'first_party',
                    source: { kind: 'bundled' },
                }),
                executionSurfaces: expect.objectContaining({
                    terminalRuntime: expect.any(Object),
                    externalSession: expect.any(Object),
                    attach: null,
                    handoff: expect.any(Object),
                    fork: expect.any(Object),
                    checkpoint: null,
                }),
            }));
            return {
                runtimeCore: customRuntimeCore,
            };
        });
        seedCodexBuiltInRegistry({ runtimeCoreFactory });

        const registry = await resolveCliEngineRegistry(
            await createInjectedRuntimeRegistryParams(),
        );
        const resolution = await registry.resolveForBackendId('codex');

        expect(runtimeCoreFactory).not.toHaveBeenCalled();
        await expect(
            resolution?.engineAdapter.runtimeCore.createSessionRuntime({ cwd: '/tmp/codex' }),
        ).rejects.toThrow(/bound host runtimeCore/i);
        expect(() =>
            resolution?.engineAdapter.runtimeCore.createExecutionRunBackend({
                cwd: '/tmp/codex',
                scope: 'detached',
                backendId: 'codex',
                permissionMode: 'read_only',
            }),
        ).toThrow(/bound host runtimeCore/i);
        expect(customRuntimeCore.createSessionRuntime).not.toHaveBeenCalled();
        expect(customRuntimeCore.createExecutionRunBackend).not.toHaveBeenCalled();
    });

    it('selects the legacy host runtime owner when no plugin engine is registered', async () => {
        const backendId = 'acme.firstparty.backend';
        const pluginId = 'happier.agent.acme';
        const hostRuntimeCore = {
            createSessionRuntime: vi.fn(async () => ({ owner: 'legacy-host-session' })),
            createExecutionRunBackend: vi.fn(() => ({
                owner: 'legacy-host-execution',
                provisionRuntime: vi.fn(async () => ({ runtimeId: 'run-runtime-1' })),
                readResumeSupport: vi.fn(async () => false),
                deliverInput: vi.fn(async () => ({ status: 'admitted' as const })),
                getRuntimeLifetimeSignal: vi.fn(() => TEST_RUNTIME_LIFETIME_SIGNAL),
                cancel: vi.fn(async () => undefined),
                subscribeMessages: vi.fn(() => () => undefined),
                dispose: vi.fn(async () => undefined),
            })),
        };
        const runtimeCoreFactory = vi.fn(async () => ({ runtimeCore: hostRuntimeCore }));
        const contributes = seedFirstPartyOwnerRegistry({
            backendId,
            pluginId,
            runtimeCoreFactory,
        });
        resolveExecutablePluginRuntimeRegistryMock.mockResolvedValue(createRuntimeRegistry({
            contributes,
            backendId,
            pluginId,
        }));

        const resolution = await resolveBackendEngineAdapterResolution(
            backendId,
            await createInjectedRuntimeRegistryParams(),
        );

        expect(resolution?.runtimeOwner).toEqual({
            backendId,
            selected: null,
            candidates: [],
        });
        expect(resolution?.selectedSource).toBeUndefined();
        await expect(resolution?.engineAdapter.runtimeCore.createSessionRuntime({ cwd: '/repo' }))
            .rejects.toThrow(/bound host runtimeCore/i);
        expect(() => resolution?.engineAdapter.runtimeCore.createExecutionRunBackend({
            cwd: '/repo',
            scope: 'detached',
            backendId,
            permissionMode: 'read_only',
        })).toThrow(/bound host runtimeCore/i);
        expect(runtimeCoreFactory).not.toHaveBeenCalled();
        expect(hostRuntimeCore.createSessionRuntime).not.toHaveBeenCalled();
        expect(hostRuntimeCore.createExecutionRunBackend).not.toHaveBeenCalled();
    });

    it('reports a missing executable registry for bundled and external Agents through the same fail-closed boundary', async () => {
        const firstPartyBackendId = 'acme.firstparty.backend';
        const firstPartyContributions = seedFirstPartyOwnerRegistry({
            backendId: firstPartyBackendId,
        });
        const {
            backendId: externalBackendId,
            contributes: externalContributions,
        } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
        });

        const [firstPartyResolution, externalResolution] = await Promise.all([
            resolveEngineAdapterResolutionFromRegistry({
                backendId: firstPartyBackendId,
                contributions: firstPartyContributions,
                runtimeRegistry: null,
            }),
            resolveEngineAdapterResolutionFromRegistry({
                backendId: externalBackendId,
                contributions: externalContributions,
                runtimeRegistry: null,
            }),
        ]);

        for (const resolution of [firstPartyResolution, externalResolution]) {
            expect(resolution?.runtimeOwner.selected).toBeNull();
            expect(resolution).not.toHaveProperty('selectedSource');
            expect(resolution?.diagnostics).toEqual([
                expect.objectContaining({
                    code: 'engine_backend_missing',
                    backendId: resolution?.backendId,
                    agentId: resolution?.agentId,
                }),
            ]);
        }
    });

    it('projects executable-registry diagnostics for a bundled Agent exactly like an external Agent', async () => {
        const backendId = 'acme.firstparty.backend';
        const pluginId = 'happier.agent.acme';
        const contributes = seedFirstPartyOwnerRegistry({
            backendId,
            pluginId,
        });
        const runtimeRegistry = createRuntimeRegistry({
            contributes,
            backendId,
            pluginId,
        });
        const diagnostic = {
            code: 'engine_plugin_registry_diagnostic' as const,
            message: 'Bundled Agent activation failed',
            detailCode: 'plugin_activation_failed',
            backendId,
            agentId: 'claude',
            pluginId,
        };
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            diagnostics: [diagnostic],
        });

        const resolution = await resolveEngineAdapterResolutionFromRegistry({
            backendId,
            contributions: contributes,
            runtimeRegistry: runtimeRegistry as never,
        });

        expect(resolvePluginBackendSurfaceHandlersMock).toHaveBeenCalledWith({
            backend: expect.objectContaining({ id: backendId }),
            agent: expect.objectContaining({ id: 'claude' }),
            runtimeRegistry,
            hasRegisteredAgentRuntime: false,
        });
        expect(resolution?.diagnostics).toEqual([diagnostic]);
    });

    it('normalizes a bundled declarative ACP Agent as a manifest-owned plugin runtime', async () => {
        const backendId = 'acme.firstparty.acp';
        const pluginId = 'happier.agent.acme-acp';
        const seeded = seedFirstPartyOwnerRegistry({
            backendId,
            pluginId,
        });
        const seededAgent = seeded.agentDefinitionsById.get('claude')!;
        const agent = {
            ...seededAgent,
            richDefinition: {
                provenance: 'first_party' as const,
                definition: {
                    id: seededAgent.id,
                    title: {
                        key: 'plugins.acme.acp.title',
                        fallback: 'Acme ACP',
                    },
                    description: {
                        key: 'plugins.acme.acp.description',
                        fallback: 'Acme ACP',
                    },
                    runtime: {
                        kind: 'acp' as const,
                        transport: {
                            kind: 'stdio' as const,
                            executable: {
                                kind: 'systemTool' as const,
                                id: 'acme-acp',
                            },
                            args: [],
                        },
                    },
                    primary: 'sessions' as const,
                    capabilities: {
                        sessions: {
                            open: ['create'] as const,
                            delivery: ['newTurn'] as const,
                            cancel: true,
                        },
                    },
                },
            },
        } satisfies ResolvedAgentContribution;
        const contributes = {
            ...seeded,
            agents: [agent],
            agentDefinitionsById: new Map([[agent.id, agent]]),
        } satisfies ResolvedContributionRegistry;
        const runtimeRegistry = createRuntimeRegistry({
            contributes,
            backendId,
            pluginId,
        });

        const resolution = await resolveEngineAdapterResolutionFromRegistry({
            backendId,
            contributions: contributes,
            runtimeRegistry: runtimeRegistry as never,
        });

        expect(resolution?.runtimeOwner).toEqual({
            backendId,
            selected: {
                kind: 'plugin_engine',
                ownerId: pluginId,
                provenance: 'first_party',
                pluginId,
            },
            candidates: [{
                kind: 'plugin_engine',
                ownerId: pluginId,
                provenance: 'first_party',
                pluginId,
            }],
        });
        expect(resolution?.selectedSource).toBe('plugin');
    });

    it('selects a bundled plugin engine for a first-party backend after the legacy host owner is removed', async () => {
        const backendId = 'acme.firstparty.backend';
        const pluginId = 'happier.agent.acme';
        const contributes = seedFirstPartyOwnerRegistry({
            backendId,
            pluginId,
        });
        const createPluginRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            sessions: { open: async () => { throw new Error('not invoked'); } },
        }));
        resolveExecutablePluginRuntimeRegistryMock.mockResolvedValue(createRuntimeRegistry({
            contributes,
            backendId,
            pluginId,
            sourceCustody: {
                kind: 'bundled_first_party',
                packagedRuntime: {
                    kind: 'cli_version_root',
                    versionRootId: 'test-cli-version-root',
                },
            },
            createRuntime: createPluginRuntime,
        }));

        const resolution = await resolveBackendEngineAdapterResolution(
            backendId,
            await createInjectedRuntimeRegistryParams(),
        );

        expect(resolution?.runtimeOwner).toEqual({
            backendId,
            selected: {
                kind: 'plugin_engine',
                ownerId: pluginId,
                provenance: 'first_party',
                pluginId,
            },
            candidates: [{
                kind: 'plugin_engine',
                ownerId: pluginId,
                provenance: 'first_party',
                pluginId,
            }],
        });
        expect(resolution?.selectedSource).toBe('plugin');
        await expect(resolution?.engineAdapter.runtimeCore.createSessionRuntime(createSessionRuntimeParams({ cwd: '/repo' })))
            .resolves
            .toMatchObject({
                kind: 'hostSessionRuntimePlan',
                agentId: backendId,
                config: {
                    createSessionRuntime: expect.any(Function),
                    policyAgentId: 'claude',
                },
            });
        // Selecting the Session runtime does not grant its undeclared detached Run facet.
        expect(() => resolution?.engineAdapter.runtimeCore.createExecutionRunBackend({
            cwd: '/repo',
            scope: 'detached',
            runId: 'run-plugin-owner',
            backendId,
            permissionMode: 'read_only',
            start: { intent: 'review' },
        })).toThrow(expect.objectContaining({
            executionRunErrorCode: 'execution_run_protocol_unsupported',
        }));
        expect(createPluginRuntime).toHaveBeenCalledTimes(1);
    });

    it('fails closed before child activation when a daemon-spawned native backend has no runner runtime source', async () => {
        const backendId = 'acme.firstparty.backend';
        const pluginId = 'happier.agent.acme';
        seedFirstPartyOwnerRegistry({
            backendId,
            pluginId,
        });

        const registry = await resolveCliEngineRegistry({
            requireRunnerAgentSessionRuntimeSource: true,
        });

        await expect(registry.resolveForBackendId(backendId))
            .rejects
            .toMatchObject({ code: 'RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING' });
        expect(resolveExecutablePluginRuntimeRegistryMock).not.toHaveBeenCalled();
        expect(resolveMergedContributionRegistryMock).toHaveBeenCalledTimes(1);
    });

    it('fails closed before child activation when the runner runtime source belongs to another backend', async () => {
        const backendId = 'acme.firstparty.backend';
        const pluginId = 'happier.agent.acme';
        const contributes = seedFirstPartyOwnerRegistry({
            backendId,
            pluginId,
        });
        const agent = contributes.agentDefinitionsById.get(backendId)!;

        const registry = await resolveCliEngineRegistry({
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource: {
                agentContribution: agent,
                identity: {
                    pluginId,
                    pluginVersion: '0.0.0',
                    agentId: 'claude',
                    backendId: 'acme.other.backend',
                    occurrenceId: 'occurrence:1',
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: '1',
                        installSource: 'localPath',
                    },
                    isCurrent: () => true,
                },
                createRuntime: async () => ({
                    sessions: {
                        open: async () => {
                            throw new Error('mismatched runtime source must not be invoked');
                        },
                    },
                }),
                createInvocationServices: () => {
                    throw new Error('mismatched source services unavailable');
                },
                authorizeNewTurn: async () => {
                    throw new Error('mismatched source must not authorize');
                },
            },
        });

        await expect(registry.resolveForBackendId(backendId))
            .rejects
            .toMatchObject({ code: 'RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING' });
        expect(resolveExecutablePluginRuntimeRegistryMock).not.toHaveBeenCalled();
    });

    it('uses the matching runner-owned runtime source for a daemon-spawned native backend', async () => {
        const agentId = 'claude';
        const backendId = agentId;
        const pluginId = 'happier.agent.acme';
        const contributes = seedFirstPartyOwnerRegistry({
            backendId,
            agentId,
            pluginId,
        });
        const carriedRuntime: AgentRuntime = {
            sessions: { open: async () => { throw new Error('not invoked'); } },
        };

        const registry = await resolveCliEngineRegistry({
            contributes,
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource: {
                agentContribution:
                    contributes.agentDefinitionsById.get(agentId)!,
                identity: {
                    pluginId,
                    pluginVersion: '0.0.0',
                    agentId,
                    backendId,
                    get occurrenceId(): never {
                        throw new Error('Runner Agent canonical session authority has not been claimed');
                    },
                    get sourceCustody(): never {
                        throw new Error('Runner Agent canonical session authority has not been claimed');
                    },
                    isCurrent: () => false,
                },
                createRuntime: async () => carriedRuntime,
                createInvocationServices: () => {
                    throw new Error('services are not invoked during resolution');
                },
                authorizeNewTurn: async () => ({
                    status: 'admitted' as const,
                }),
                externalSessionHostOperations: {
                    bindSession() {
                        throw new Error(
                            'runner host operations are not invoked during resolution',
                        );
                    },
                },
            },
        });

        await expect(registry.resolveForBackendId(backendId)).resolves.toMatchObject({
            selectedSource: 'plugin',
            runtimeOwner: {
                selected: {
                    kind: 'plugin_engine',
                    ownerId: pluginId,
                },
            },
        });
        expect(resolveExecutablePluginRuntimeRegistryMock).not.toHaveBeenCalled();
    });

    it('selects a matching runner-owned session runtime source without constructing it during resolution', async () => {
        const agentId = 'claude';
        const backendId = agentId;
        const pluginId = 'happier.agent.acme';
        const contributes = seedFirstPartyOwnerRegistry({
            backendId,
            agentId,
            pluginId,
        });
        const createRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            sessions: {
                open: async () => {
                    throw new Error('not invoked during resolution');
                },
            },
        }));
        const daemonTurnContributionsBridge = {
            resolvePrompt: vi.fn(),
            resolveAgentComposition: vi.fn(),
            resolveComposerReference: vi.fn(async () => {
                throw new Error('not invoked while selecting the runtime source');
            }),
            resolveComposerAttachment: vi.fn(async () => {
                throw new Error('not invoked while selecting the runtime source');
            }),
            afterComposerAttachmentMessageAccepted: vi.fn(async () => {
                throw new Error('not invoked while selecting the runtime source');
            }),
            transformAgentContext: vi.fn(),
            transformSessionInput: vi.fn(),
            transformAgentRequest: vi.fn(),
        };
        const daemonModelTransitionAuthorizer = vi.fn();

        const registry = await resolveCliEngineRegistry({
            contributes,
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource: {
                agentContribution:
                    contributes.agentDefinitionsById.get(agentId)!,
                identity: {
                    pluginId,
                    pluginVersion: '0.0.0',
                    agentId,
                    backendId,
                    occurrenceId: 'occurrence:1',
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: '1',
                        installSource: 'localPath',
                    },
                    isCurrent: () => true,
                },
                createRuntime,
                createInvocationServices: () => ({}) as never,
                authorizeNewTurn: async () => ({
                    status: 'admitted' as const,
                }),
                daemonTurnContributionsBridge,
                daemonModelTransitionAuthorizer,
            },
        });

        const resolution = await registry.resolveForBackendId(backendId);

        expect(resolution).toMatchObject({
            selectedSource: 'plugin',
            runtimeOwner: {
                selected: {
                    kind: 'plugin_engine',
                    ownerId: pluginId,
                },
            },
        });
        expect(createRuntime).not.toHaveBeenCalled();
        await expect(
            resolution?.engineAdapter.runtimeCore.createSessionRuntime(
                createSessionRuntimeParams({ cwd: '/repo' }),
            ),
        ).resolves.toMatchObject({
            kind: 'hostSessionRuntimePlan',
            config: {
                createSessionRuntime: expect.any(Function),
            },
            deps: {
                daemonModelTransitionAuthorizer,
                sessionLoopLifecycleDeps: {
                    daemonTurnContributionsBridge,
                },
            },
        });
        expect(createRuntime).not.toHaveBeenCalled();
        expect(resolveExecutablePluginRuntimeRegistryMock).not.toHaveBeenCalled();
    });

    it('keeps a pinned G runner Session resolvable when desired H removes the Agent', async () => {
        const {
            agent,
            backendId,
            pluginId,
            contributes: generationGContributes,
        } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
        });
        const desiredHWithoutAgent = {
            ...generationGContributes,
            agents: [],
            agentDefinitionsById: new Map(),
        };
        const runnerAgentSessionRuntimeSource =
            createRunnerSessionRuntimeSourceFixture({
                agent,
                backendId,
                pluginId,
                generation: 'generation-g',
            });

        const registry = await resolveCliEngineRegistry({
            contributes: desiredHWithoutAgent,
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource,
        });

        const resolution = await registry.resolveForBackendId(backendId);

        expect(resolution?.agent).toBe(agent);
        expect(resolution?.engineAdapter.runtimeCore.createSessionRuntime)
            .toEqual(expect.any(Function));
        expect(pluginReloadControllerTryAcquireRuntimeRegistryMock)
            .not.toHaveBeenCalled();
    });

    it('constructs a pinned G runner Session from G declarations after desired H mutates them', async () => {
        const {
            agent: generationGAgent,
            backendId,
            pluginId,
            contributes: generationGContributes,
        } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
        });
        const generationGDefinition = generationGAgent.richDefinition?.definition;
        if (
            !generationGDefinition
            || !('primary' in generationGDefinition)
            || generationGDefinition.primary !== 'sessions'
        ) {
            throw new Error(
                'Expected the generation G Agent fixture to retain its Session-primary rich definition',
            );
        }
        const generationHAgent = {
            ...generationGAgent,
            richDefinition: {
                provenance: 'external' as const,
                definition: {
                    ...generationGDefinition,
                    capabilities: {
                        ...generationGDefinition.capabilities,
                        sessions: {
                            open: ['resume'] as const,
                            delivery: ['newTurn'] as const,
                            cancel: true,
                        },
                    },
                },
            },
        } satisfies ResolvedAgentContribution;
        const desiredHContributes = {
            ...generationGContributes,
            agents: [generationHAgent],
            agentDefinitionsById: new Map([[generationHAgent.id, generationHAgent]]),
        };
        const runnerAgentSessionRuntimeSource =
            createRunnerSessionRuntimeSourceFixture({
                agent: generationGAgent,
                backendId,
                pluginId,
                generation: 'generation-g',
            });

        const registry = await resolveCliEngineRegistry({
            contributes: desiredHContributes,
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource,
        });

        const resolution = await registry.resolveForBackendId(backendId);

        expect(resolution?.agent).toBe(generationGAgent);
        const resolvedCapabilities =
            resolution?.agent.richDefinition?.definition.capabilities;
        expect(
            resolvedCapabilities && 'sessions' in resolvedCapabilities
                ? resolvedCapabilities.sessions?.open
                : undefined,
        ).toEqual(['create']);
        expect(pluginReloadControllerTryAcquireRuntimeRegistryMock)
            .not.toHaveBeenCalled();
    });

    it('constructs an unpinned new Session from desired H declarations', async () => {
        const {
            agent: generationHAgent,
            agentId,
            backendId,
            pluginId,
            contributes: generationHContributes,
        } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
        });
        const runtimeRegistry = completeLeaseRuntimeRegistryFixture(
            createRuntimeRegistry({
                contributes: generationHContributes,
                backendId,
                agentId,
                pluginId,
                createRuntime: async () => ({
                    sessions: {
                        open: async () => {
                            throw new Error('not invoked during resolution');
                        },
                    },
                }),
            }),
            generationHContributes,
        );
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            diagnostics: [],
        });

        const registry = await resolveCliEngineRegistry({
            runtimeRegistry: runtimeRegistry as NonNullable<
                ResolveEngineRegistryParams['runtimeRegistry']
            >,
        });

        const resolution = await registry.resolveForBackendId(backendId);

        expect(resolution?.agent).toBe(generationHAgent);
        expect(resolution?.engineAdapter.runtimeCore.createSessionRuntime)
            .toEqual(expect.any(Function));
    });

    it('selects a matching runner-owned external Session without acquiring the daemon process-local registry', async () => {
        const {
            agentId,
            backendId,
            pluginId,
            contributes,
        } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
        });
        pluginReloadControllerStateMock.mockReturnValue({
            generation: 1,
            activeRegistry: null,
            lastResult: null,
        });
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            surfaces: {
                terminalRuntime: null,
                externalSession: null,
                attach: null,
                handoff: null,
                fork: null,
                checkpoint: null,
            },
            diagnostics: [],
        });
        const runnerCreateRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            sessions: {
                open: async () => {
                    throw new Error('not invoked while selecting the runtime source');
                },
            },
        }));
        const daemonTurnContributionsBridge = {
            resolvePrompt: vi.fn(),
            resolveAgentComposition: vi.fn(),
            resolveComposerReference: vi.fn(async () => {
                throw new Error('not invoked while selecting the runtime source');
            }),
            resolveComposerAttachment: vi.fn(async () => {
                throw new Error('not invoked while selecting the runtime source');
            }),
            afterComposerAttachmentMessageAccepted: vi.fn(async () => {
                throw new Error('not invoked while selecting the runtime source');
            }),
            transformAgentContext: vi.fn(),
            transformSessionInput: vi.fn(),
            transformAgentRequest: vi.fn(),
        };

        const registry = await resolveCliEngineRegistry({
            contributes,
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource: {
                agentContribution:
                    contributes.agentDefinitionsById.get(agentId)!,
                identity: {
                    pluginId,
                    pluginVersion: '0.0.0',
                    agentId,
                    backendId,
                    occurrenceId: 'runner-occurrence-1',
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: 'runner-generation-1',
                        installSource: 'localPath',
                    },
                    isCurrent: () => true,
                },
                createRuntime: runnerCreateRuntime,
                createInvocationServices: () => ({}) as never,
                authorizeNewTurn: async () => ({ status: 'admitted' as const }),
                daemonTurnContributionsBridge,
            },
        });
        const resolution = await registry.resolveForBackendId(backendId);

        expect(pluginReloadControllerTryAcquireRuntimeRegistryMock).not.toHaveBeenCalled();
        expect(runnerCreateRuntime).not.toHaveBeenCalled();
        await expect(
            resolution?.engineAdapter.runtimeCore.createSessionRuntime(
                createSessionRuntimeParams({
                    directory: '/tmp/runtime-placement',
                    backendTarget: { kind: 'backend', backendId },
                }),
            ),
        ).resolves.toMatchObject({
            kind: 'hostSessionRuntimePlan',
            deps: {
                sessionLoopLifecycleDeps: {
                    daemonTurnContributionsBridge,
                },
            },
        });
        expect(runnerCreateRuntime).not.toHaveBeenCalled();
    });

    it('composes the retained exact-generation External Sessions surface without acquiring the executable registry', async () => {
        const {
            agentId,
            backendId,
            pluginId,
            contributes,
        } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
            externalSessions: true,
        });
        pluginReloadControllerStateMock.mockReturnValue({
            generation: 1,
            activeRegistry: null,
            lastResult: null,
        });
        // The retained runner owns exactly one External Sessions authority for
        // its own Session: the immutable generation that admitted it. Nothing
        // the daemon's current generation exposes may reach this composition.
        const retainedExternalSessionProviderOps = {
            externalLinkedTakeoverWriterSafety: 'unsupported' as const,
            validateSource: vi.fn(),
            listCandidates: vi.fn(),
            resolveLinkIdentity: vi.fn(),
            canonicalizeLinkedSession: vi.fn(),
            pageTranscript: vi.fn(),
            readAfterTranscript: vi.fn(),
        };
        const createRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            sessions: {
                open: async () => {
                    throw new Error('not invoked during resolution');
                },
            },
        }));

        const registry = await resolveCliEngineRegistry({
            contributes,
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource: {
                agentContribution:
                    contributes.agentDefinitionsById.get(agentId)!,
                identity: {
                    pluginId,
                    pluginVersion: '0.0.0',
                    agentId,
                    backendId,
                    occurrenceId: 'runner-occurrence-1',
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: 'runner-generation-1',
                        installSource: 'localPath',
                    },
                    isCurrent: () => true,
                },
                createRuntime,
                createInvocationServices: () => ({}) as never,
                authorizeNewTurn: async () => ({
                    status: 'admitted' as const,
                }),
                retainedExternalSessionProviderOps,
            },
        });
        const resolution = await registry.resolveForBackendId(backendId);

        expect(resolution?.executionSurfaces.externalSession)
            .toBe(retainedExternalSessionProviderOps);
        expect(createRuntime).not.toHaveBeenCalled();
        expect(pluginReloadControllerTryAcquireRuntimeRegistryMock)
            .not.toHaveBeenCalled();
        expect(resolveExecutablePluginRuntimeRegistryMock)
            .not.toHaveBeenCalled();
    });

    it('composes the retained exact-generation External Sessions surface for a bundled first-party Agent', async () => {
        const {
            agentId,
            backendId,
            pluginId,
            agent,
            contributes: seededContributes,
        } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
            externalSessions: true,
        });
        // Every bundled Agent that ships External Sessions (codex, claude) is
        // `first_party`, and `backend.provenance` mirrors the Agent, so a
        // retained runner for one resolves through a different registry branch
        // than the external fixture above. Both branches must reach the same
        // exact-generation authority; covering only one leaves the branch the
        // feature actually ships on unguarded.
        const firstPartyAgent = {
            ...agent,
            provenance: 'first_party',
            source: { kind: 'bundled' },
            richDefinition: {
                ...agent.richDefinition!,
                provenance: 'first_party',
            },
        } as unknown as ResolvedAgentContribution;
        const contributes = {
            ...seededContributes,
            agents: [firstPartyAgent],
            agentDefinitionsById: new Map([[agentId, firstPartyAgent]]),
        };
        resolveMergedContributionRegistryMock.mockResolvedValue(contributes);
        pluginReloadControllerStateMock.mockReturnValue({
            generation: 1,
            activeRegistry: null,
            lastResult: null,
        });
        const retainedExternalSessionProviderOps = {
            externalLinkedTakeoverWriterSafety: 'unsupported' as const,
            validateSource: vi.fn(),
            listCandidates: vi.fn(),
            resolveLinkIdentity: vi.fn(),
            canonicalizeLinkedSession: vi.fn(),
            pageTranscript: vi.fn(),
            readAfterTranscript: vi.fn(),
        };
        const createRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            sessions: {
                open: async () => {
                    throw new Error('not invoked during resolution');
                },
            },
        }));

        const registry = await resolveCliEngineRegistry({
            contributes,
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource: {
                agentContribution: firstPartyAgent,
                identity: {
                    pluginId,
                    pluginVersion: '0.0.0',
                    agentId,
                    backendId,
                    occurrenceId: 'runner-occurrence-1',
                    sourceCustody: {
                        kind: 'bundled_first_party',
                        packagedRuntime: {
                            kind: 'cli_version_root',
                            versionRootId: 'test-cli-version-root',
                        },
                    },
                    isCurrent: () => true,
                },
                createRuntime,
                createInvocationServices: () => ({}) as never,
                authorizeNewTurn: async () => ({
                    status: 'admitted' as const,
                }),
                retainedExternalSessionProviderOps,
            },
        });
        const resolution = await registry.resolveForBackendId(backendId);

        expect(resolution?.executionSurfaces.externalSession)
            .toBe(retainedExternalSessionProviderOps);
        expect(createRuntime).not.toHaveBeenCalled();
    });

    it('leaves the retained External Sessions composition unresolved when the retained generation has no companion', async () => {
        const {
            agentId,
            backendId,
            pluginId,
            contributes,
        } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
            externalSessions: true,
        });
        pluginReloadControllerStateMock.mockReturnValue({
            generation: 1,
            activeRegistry: null,
            lastResult: null,
        });
        const createRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            sessions: {
                open: async () => {
                    throw new Error('not invoked during resolution');
                },
            },
        }));

        const registry = await resolveCliEngineRegistry({
            contributes,
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource: {
                agentContribution:
                    contributes.agentDefinitionsById.get(agentId)!,
                identity: {
                    pluginId,
                    pluginVersion: '0.0.0',
                    agentId,
                    backendId,
                    occurrenceId: 'runner-occurrence-1',
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: 'runner-generation-1',
                        installSource: 'localPath',
                    },
                    isCurrent: () => true,
                },
                createRuntime,
                createInvocationServices: () => ({}) as never,
                authorizeNewTurn: async () => ({
                    status: 'admitted' as const,
                }),
                retainedExternalSessionProviderOps: null,
            },
        });
        const resolution = await registry.resolveForBackendId(backendId);

        expect(resolution?.executionSurfaces.externalSession).toBeNull();
    });

    it.each([
        ['missing', null],
        ['mismatched', 'acme.other.backend'],
    ] as const)(
        'fails an external Session Agent with a %s runner source before daemon runtime effects',
        async (_label, runnerBackendId) => {
            const {
                agentId,
                backendId,
                pluginId,
                contributes,
            } = seedExternalPrimaryAgentRegistry({
                sessions: true,
                executionRuns: false,
            });
            const daemonCreateRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
                sessions: {
                    open: async () => {
                        throw new Error('daemon must not open the primary Session runtime');
                    },
                },
            }));
            const runtimeRegistry = completeLeaseRuntimeRegistryFixture(
                createRuntimeRegistry({
                    contributes,
                    backendId,
                    agentId,
                    pluginId,
                    createRuntime: daemonCreateRuntime,
                }),
                contributes,
            );
            pluginReloadControllerStateMock.mockReturnValue({
                generation: 1,
                activeRegistry: runtimeRegistry,
                lastResult: null,
            });
            const runnerCreateRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
                sessions: {
                    open: async () => {
                        throw new Error('mismatched runner must not be invoked');
                    },
                },
            }));

            const registry = await resolveCliEngineRegistry({
                contributes,
                requireRunnerAgentSessionRuntimeSource: true,
                ...(runnerBackendId
                    ? {
                        runnerAgentSessionRuntimeSource: {
                            agentContribution:
                                contributes.agentDefinitionsById.get(agentId)!,
                            identity: {
                                pluginId,
                                pluginVersion: '0.0.0',
                                agentId,
                                backendId: runnerBackendId,
                                occurrenceId: 'runner-occurrence-1',
                                sourceCustody: {
                                    kind: 'managed',
                                    immutableGenerationId:
                                        'runner-generation-1',
                                    installSource: 'localPath',
                                },
                                isCurrent: () => true,
                            },
                            createRuntime: runnerCreateRuntime,
                            createInvocationServices: () => ({}) as never,
                            authorizeNewTurn: async () => ({ status: 'admitted' as const }),
                        },
                    }
                    : {}),
            });

            await expect(registry.resolveForBackendId(backendId))
                .rejects
                .toMatchObject({
                    code: 'RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING',
                });
            expect(pluginReloadControllerTryAcquireRuntimeRegistryMock).not.toHaveBeenCalled();
            expect(daemonCreateRuntime).not.toHaveBeenCalled();
            expect(runnerCreateRuntime).not.toHaveBeenCalled();
        },
    );

    it('binds retained Run services to their own live admitted turn', async () => {
        const { agentId, backendId, pluginId, contributes } = seedExternalPrimaryAgentRegistry({
            sessions: true, executionRuns: false, sessionOpen: ['create', 'resume'],
        });
        const seeds: Parameters<CreateAgentInvocationServices>[0][] = [];
        const createAgentInvocationServices: CreateAgentInvocationServices = async (seed) => {
            seeds.push(seed);
            return createUnavailablePluginServices();
        };
        const inputs: AgentSessionSendRequest[] = [];
        const eventSource: { emit?: (event: AgentSessionRuntimeEvent) => void } = {};
        const runtime: AgentRuntime = { sessions: { async open() { return {
            async send(request) { inputs.push(request); return { status: 'admitted' as const }; },
            async cancel() { return { status: 'notRunning' as const }; },
            watch(handler) { eventSource.emit = handler; return { dispose() {} }; },
            async dispose() {},
        }; } } };
        const runtimeRegistry = completeLeaseRuntimeRegistryFixture({
            ...createRuntimeRegistry({ contributes, backendId, agentId, pluginId, createRuntime: () => runtime }),
            createAgentInvocationServices,
        }, contributes);
        const registry = await resolveCliEngineRegistry({
            contributes,
            runtimeRegistry: runtimeRegistry as unknown as NonNullable<ResolveEngineRegistryParams['runtimeRegistry']>,
        });
        const resolution = await registry.resolveForBackendId(backendId);
        const parentSession = {
            ...createRuntimePlacementSessionClient('parent-context'),
            enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: false }),
        };
        const host = resolution!.engineAdapter.runtimeCore.createExecutionRunBackend({
            cwd: '/repo', runId: 'run-context', controllerOccurrenceId: 'run-context-controller-1',
            scope: 'session_owned', backendId, permissionMode: 'read_only',
            start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' },
            sessionInteractionHost: { session: parentSession, machineId: 'machine-1',
                permissionHandler: createDeniedRunPermissionHandler() },
        });
        try {
            await host.provisionRuntime();
            await host.deliverInput('run-context', { text: 'One exact Run input' }, { localId: 'run-local-input' });
            const seed = seeds.find((entry) => entry.correlationId === 'run-context' && entry.session?.id === 'parent-context');
            expect(seed?.readActiveTurnAdmissionWitness?.()).toMatchObject({
                inputId: 'run-local-input', turnId: inputs[0]!.delivery.turnId,
            });
            eventSource.emit?.({ kind: 'input-accepted', sessionId: 'parent-context', sequence: 1,
                emittedAtMs: 1, inputIds: inputs[0]!.inputIds, delivery: inputs[0]!.delivery });
            eventSource.emit?.({ kind: 'turn-start', sessionId: 'parent-context', sequence: 2,
                emittedAtMs: 2, turnId: inputs[0]!.delivery.turnId, startedBy: 'host' });
            eventSource.emit?.({ kind: 'turn-complete', sessionId: 'parent-context', sequence: 3,
                emittedAtMs: 3, turnId: inputs[0]!.delivery.turnId });
            expect(seed?.readActiveTurnAdmissionWitness?.()).toBeNull();
        } finally {
            await host.dispose();
        }
    });

    it('keeps an external execution-run-only Agent on its daemon-owned runtime', async () => {
        const {
            agentId,
            backendId,
            pluginId,
            contributes,
        } = seedExternalPrimaryAgentRegistry({
            sessions: false,
            executionRuns: true,
            executionRunOpen: ['create', 'resume'],
        });
        const openExecutionRun = vi.fn(async (
            _request: AgentExecutionRunOpenRequest,
            context: AgentRuntimeContext,
        ) => {
            return ({
                send: vi.fn(async () => ({ status: 'admitted' as const })),
                stop: vi.fn(async () => ({ status: 'requested' as const })),
                watch: () => ({ dispose: () => {} }),
                dispose: vi.fn(async () => undefined),
            });
        });
        const daemonCreateRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            executionRuns: { open: openExecutionRun },
        }));
        const { resolveExecutablePluginRuntimeRegistry } = await vi.importActual<
            typeof import('../../../plugins/runtime/resolveExecutablePluginRuntimeRegistry')
        >('../../../plugins/runtime/resolveExecutablePluginRuntimeRegistry');
        const baseRuntimeRegistry = await resolveExecutablePluginRuntimeRegistry({
            contributes: createResolvedContributionRegistry({}),
            pluginIds: [],
        });
        const runtimeRegistry = {
            ...baseRuntimeRegistry,
            ...completeLeaseRuntimeRegistryFixture({
                ...createRuntimeRegistry({
                    contributes,
                    backendId,
                    agentId,
                    pluginId,
                    createRuntime: daemonCreateRuntime,
                }),
                createAgentInvocationServices: vi.fn(async (
                    seed: Parameters<CreateAgentInvocationServices>[0],
                ) => {
                    const unavailable = createUnavailablePluginServices();
                    return Object.freeze({
                        ...unavailable,
                        interactions: createPluginInteractionsService({
                            currentSession: seed.currentSession ?? null,
                            signal: seed.signal,
                            isOccurrenceCurrent: seed.isOccurrenceCurrent,
                        }),
                    });
                }) satisfies CreateAgentInvocationServices,
            }, contributes),
            dispose: baseRuntimeRegistry.dispose,
        };
        const { pluginReloadController } = await vi.importActual<
            typeof import('../../../plugins/runtime/reload/singleton')
        >('../../../plugins/runtime/reload/singleton');
        onTestFinished(() => pluginReloadController.shutdown());
        await pluginReloadController.adoptPreparedRuntimeRegistry({
            registry: runtimeRegistry,
            changedPluginIds: [pluginId],
            runningSessionDisposition: 'retainRunningSessions',
        });
        pluginReloadControllerStateMock.mockImplementation(pluginReloadController.getState);
        pluginReloadControllerTryAcquireRuntimeRegistryMock.mockImplementation(pluginReloadController.tryAcquireRuntimeRegistry);
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            surfaces: {
                terminalRuntime: null,
                externalSession: null,
                attach: null,
                handoff: null,
                fork: null,
                checkpoint: null,
            },
            diagnostics: [],
        });

        const registry = await resolveCliEngineRegistry({
            contributes,
        });
        const resolution = await registry.resolveForBackendId(backendId);
        const permissionRequestStore = {
            publishRequest: vi.fn(),
            registerResponseTargetHandler: vi.fn(() => () => undefined),
            readOutstandingRequest: vi.fn(() => null),
            completeRequest: vi.fn(async () => true),
        };
        const executionRuntime = resolution?.engineAdapter.runtimeCore
            .createExecutionRunBackend({
                cwd: '/repo',
                runId: 'execution-only-run',
                controllerOccurrenceId: 'execution-only-occurrence',
                callId: 'execution-only-call',
                sidechainId: 'execution-only-sidechain',
                scope: 'detached',
                backendId,
                permissionMode: 'default',
                start: {
                    intent: 'delegate',
                    runClass: 'bounded',
                    ioMode: 'request_response',
                    retentionPolicy: 'ephemeral',
                },
                getPermissionRequestStore: () => permissionRequestStore as never,
            });

        await expect(executionRuntime?.readResumeSupport()).resolves.toBe(true);
        expect(daemonCreateRuntime).toHaveBeenCalledOnce();
        await expect(executionRuntime?.provisionRuntime({
            resumeRuntimeId: 'finite-provider-session-1',
        })).resolves.toEqual({
            runtimeId: 'execution-only-run',
        });
        expect(openExecutionRun).toHaveBeenCalledWith(
            expect.objectContaining({
                kind: 'resume',
                checkpointId: 'finite-provider-session-1',
            }),
            expect.any(Object),
        );
        await expect(
            executionRuntime?.deliverInput(
                'execution-only-run',
                { text: 'Review these changes' },
            ),
        ).resolves.toEqual({ status: 'admitted' });
        expect(openExecutionRun).toHaveBeenCalledOnce();
        const executionContext = openExecutionRun.mock.calls[0]?.[1];
        expect(executionContext?.session).toBeUndefined();
        if (!executionContext) throw new Error('Expected execution-only runtime context');
        const approval = executionContext.services.interactions.requestApproval({
            kind: 'approval',
            title: 'Allow external write?',
            subject: { kind: 'tool', name: 'Write', input: { path: '/repo/a.txt' } },
        });
        await expect(Promise.race([
            vi.waitFor(() => expect(permissionRequestStore.publishRequest).toHaveBeenCalledOnce())
                .then(() => 'published'),
            approval,
        ])).resolves.toBe('published');
        const published = permissionRequestStore.publishRequest.mock.calls[0]![0] as {
            responseTarget: { providerRequestId: string };
        };
        await expect(executionRuntime?.respondToPermission?.(
            published.responseTarget.providerRequestId,
            true,
        )).resolves.toEqual({ delivered: true });
        await expect(approval).resolves.toMatchObject({
            kind: 'approval',
            status: 'approved',
        });
        await expect(executionRuntime?.respondToPermission?.(
            published.responseTarget.providerRequestId,
            true,
        )).resolves.toEqual({ delivered: false, reason: 'unknown_request' });
        await executionRuntime?.dispose();
    });

    it('refuses a Session-derived Run when the Agent cannot admit a new turn', async () => {
        const { agentId, backendId, pluginId, contributes } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
            sessionDelivery: ['followUp'],
        });
        const open = vi.fn<NonNullable<AgentRuntime['sessions']>['open']>();
        resolveExecutablePluginRuntimeRegistryMock.mockResolvedValue(createRuntimeRegistry({
            contributes, backendId, agentId, pluginId,
            createRuntime: async () => ({ sessions: { open } }),
        }));
        const registry = await resolveCliEngineRegistry(await createInjectedRuntimeRegistryParams());
        const resolution = await registry.resolveForBackendId(backendId);
        if (!resolution) throw new Error('Expected the Agent runtime to resolve');
        const parentSession = createRuntimePlacementSessionClient('parent-session');
        expect(() => resolution.engineAdapter.runtimeCore.createExecutionRunBackend({
            cwd: '/repo',
            runId: 'session-derived-run',
            controllerOccurrenceId: 'controller',
            callId: 'call',
            sidechainId: 'sidechain',
            scope: 'session_owned',
            backendId,
            permissionMode: 'read_only',
            start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' },
            sessionInteractionHost: {
                session: parentSession,
                machineId: 'machine-1',
                permissionHandler: createDeniedRunPermissionHandler(),
            },
        })).toThrow(expect.objectContaining({
            executionRunErrorCode: 'execution_run_protocol_unsupported',
            message: expect.stringContaining('newTurn'),
        }));
        expect(open).not.toHaveBeenCalled();
    });

    it.each([
        {
            label: 'resume-capable Session',
            start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral' } as const,
            sessionOpen: ['create', 'resume'] as const,
            supportsResume: true,
            resumeSessionId: 'provider-session-42',
        },
        {
            label: 'create-only Session with one initial input and no follow-up',
            start: { intent: 'review' } as const,
            sessionOpen: ['create'] as const,
            supportsResume: false,
            resumeSessionId: null,
        },
    ])('delivers an answer from an external $label Agent through the admitted parent Session', async ({
        sessionOpen,
        start,
        supportsResume,
        resumeSessionId,
    }) => {
        const {
            agentId,
            backendId,
            pluginId,
            contributes,
        } = seedExternalPrimaryAgentRegistry({
            sessions: true,
            executionRuns: false,
            sessionOpen,
        });
        let publishSessionEvent: ((event: AgentSessionRuntimeEvent) => void) | null = null;
        let openedSessionContext: Parameters<NonNullable<AgentRuntime['sessions']>['open']>[1] | null = null;
        const modelSourceDispose = vi.fn();
        const sessionRuntimeDispose = vi.fn(async () => undefined);
        const daemonSessionOpen = vi.fn(async (
            _request: AgentSessionOpenRequest,
            context: AgentSessionRuntimeContext,
        ) => {
            openedSessionContext = context;
            context.session.services.models.bind({
                read: () => ({ models: null }),
                subscribe: () => ({ dispose: modelSourceDispose }),
            });
            return {
                async send(request: AgentSessionSendRequest) {
                    publishSessionEvent?.({
                        sequence: 1,
                        sessionId: context.session.id,
                        emittedAtMs: 8,
                        kind: 'input-accepted',
                        inputIds: request.inputIds,
                        delivery: request.delivery,
                    });
                    publishSessionEvent?.({
                        sequence: 2,
                        sessionId: context.session.id,
                        emittedAtMs: 9,
                        turnId: request.delivery.turnId,
                        kind: 'turn-start',
                        startedBy: 'host',
                    });
                    publishSessionEvent?.({
                        sequence: 3,
                        sessionId: context.session.id,
                        emittedAtMs: 10,
                        turnId: request.delivery.turnId,
                        kind: 'message-delta',
                        channel: 'assistant',
                        text: 'Session-derived result',
                    });
                    publishSessionEvent?.({
                        sequence: 4,
                        sessionId: context.session.id,
                        emittedAtMs: 11,
                        turnId: request.delivery.turnId,
                        kind: 'turn-complete',
                    });
                    return { status: 'admitted' as const };
                },
                cancel: vi.fn(async () => ({ status: 'notRunning' as const })),
                watch(listener: (event: AgentSessionRuntimeEvent) => void) {
                    publishSessionEvent = listener;
                    return {
                        dispose() {
                            if (publishSessionEvent === listener) publishSessionEvent = null;
                        },
                    };
                },
                dispose: sessionRuntimeDispose,
            };
        });
        const daemonCreateRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            sessions: { open: daemonSessionOpen },
        }));
        const runtimeRegistry = completeLeaseRuntimeRegistryFixture(
            {
                ...createRuntimeRegistry({
                    contributes,
                    backendId,
                    agentId,
                    pluginId,
                    createRuntime: daemonCreateRuntime,
                }),
                createAgentInvocationServices: vi.fn(async () => createUnavailablePluginServices()),
            },
            contributes,
        );
        pluginReloadControllerStateMock.mockReturnValue({
            generation: 1,
            activeRegistry: null,
            lastResult: null,
        });
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            surfaces: {
                terminalRuntime: null,
                externalSession: null,
                attach: null,
                handoff: null,
                fork: null,
                checkpoint: null,
            },
            diagnostics: [],
        });
        const runnerSessionDispose = vi.fn(async () => undefined);
        const runnerSessionOpen = vi.fn(async () => ({
            send: vi.fn(async () => ({ status: 'admitted' as const })),
            cancel: vi.fn(async () => ({ status: 'notRunning' as const })),
            watch: () => ({ dispose: () => {} }),
            dispose: runnerSessionDispose,
        }));
        const runnerCreateRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            sessions: { open: runnerSessionOpen },
        }));

        const registry = await resolveCliEngineRegistry({
            contributes,
            requireRunnerAgentSessionRuntimeSource: true,
            runnerAgentSessionRuntimeSource: {
                agentContribution:
                    contributes.agentDefinitionsById.get(agentId)!,
                identity: {
                    pluginId,
                    pluginVersion: '0.0.0',
                    agentId,
                    backendId,
                    occurrenceId: 'runner-occurrence-1',
                    sourceCustody: {
                        kind: 'managed',
                        immutableGenerationId: 'runner-generation-1',
                        installSource: 'localPath',
                    },
                    isCurrent: () => true,
                },
                createRuntime: runnerCreateRuntime,
                createInvocationServices: async () => createUnavailablePluginServices(),
                authorizeNewTurn: async () => ({ status: 'admitted' as const }),
            },
        });
        const resolution = await registry.resolveForBackendId(backendId);

        expect(pluginReloadControllerTryAcquireRuntimeRegistryMock).not.toHaveBeenCalled();
        expect(daemonCreateRuntime).not.toHaveBeenCalled();
        expect(runnerCreateRuntime).not.toHaveBeenCalled();
        const plan = await resolution?.engineAdapter.runtimeCore
            .createSessionRuntime(
                createSessionRuntimeParams({
                    directory: '/tmp/runtime-placement',
                    backendTarget: { kind: 'backend', backendId },
                }),
            ) as HostSessionRuntimePlanForTest | undefined;
        if (!plan?.config.createSessionRuntime) {
            throw new Error('Expected runner-owned Agent host Session runtime plan');
        }
        const placementSession = createRuntimePlacementSessionClient('session-placement');
        const presentation = createCurrentSessionPresentationHost({
            session: placementSession, signal: new AbortController().signal,
        });
        const createdSessionRuntime = await plan.config.createSessionRuntime({
            directory: '/tmp/runtime-placement',
            metadata: {},
            machineId: 'machine-1',
            agentTargetKey: `plugin:${pluginId}:${agentId}`,
            session: placementSession,
            currentSessionPresentation: presentation.bindCurrentSession,
            transcriptSession: {},
            messageBuffer: {},
            mcpServers: {},
            permissionHandler: {},
            getPermissionMode: () => 'default',
            memoryRecallGuidanceEnabled: false,
            runnerProcessIdentity: null,
            startupModelSelection: null,
        } as never) as Readonly<{
            operations: Readonly<{ resetOrDisposeRuntime(): Promise<void> }>;
        }>;

        expect(runnerCreateRuntime).toHaveBeenCalledOnce();
        expect(runnerSessionOpen).toHaveBeenCalledOnce();
        expect(daemonSessionOpen).not.toHaveBeenCalled();

        const daemonRegistry = await resolveCliEngineRegistry({
            contributes,
            runtimeRegistry:
                runtimeRegistry as unknown as NonNullable<ResolveEngineRegistryParams['runtimeRegistry']>,
        });
        const daemonResolution = await daemonRegistry.resolveForBackendId(
            backendId,
        );
        expect(() => daemonResolution?.engineAdapter.runtimeCore
            .createExecutionRunBackend({
                cwd: '/repo',
                runId: 'session-derived-detached-run',
                scope: 'detached',
                backendId,
                permissionMode: 'read_only',
                start: { intent: 'review' },
            })).toThrow(expect.objectContaining({
                executionRunErrorCode: 'execution_run_protocol_unsupported',
            }));
        // Runtime factory construction is side-effect-free capability discovery;
        // provider open remains forbidden for an undeclared detached facet.
        expect(daemonCreateRuntime).toHaveBeenCalledOnce();
        expect(daemonSessionOpen).not.toHaveBeenCalled();
        expect(openedSessionContext).toBeNull();

        const parentSession = {
            ...createRuntimePlacementSessionClient('parent-session'),
            enqueueAgentMessageCommitted: vi.fn(async () => ({ persisted: true, delivered: false })),
        };
        const permissionHandler = createDeniedRunPermissionHandler();
        const createRun = () => daemonResolution?.engineAdapter.runtimeCore
            .createExecutionRunBackend({
                cwd: '/repo',
                runId: 'session-derived-run',
                controllerOccurrenceId: 'session-derived-controller-1',
                callId: 'session-derived-call-1',
                sidechainId: 'session-derived-sidechain-1',
                scope: 'session_owned',
                backendId,
                permissionMode: 'read_only',
                start,
                sessionInteractionHost: {
                    session: parentSession,
                    machineId: 'machine-1',
                    permissionHandler,
                },
            });
        const executionRuntime = createRun();
        const messages: unknown[] = [];
        executionRuntime?.subscribeMessages((message) => messages.push(message));

        await expect(executionRuntime?.readResumeSupport()).resolves.toBe(supportsResume);
        expect(executionRuntime?.steerInput).toBeUndefined();
        await expect(executionRuntime?.provisionRuntime(
            resumeSessionId ? { resumeRuntimeId: resumeSessionId } : undefined,
        )).resolves.toEqual({
            runtimeId: 'session-derived-run',
        });
        await executionRuntime?.deliverInput(
            'session-derived-run',
            { text: 'Review these changes' },
        );
        await executionRuntime?.waitForTurnCompletion?.();

        expect(daemonSessionOpen).toHaveBeenCalledOnce();
        expect(daemonSessionOpen.mock.calls[0]?.[0]).toMatchObject({
            kind: resumeSessionId ? 'resume' : 'create',
            sessionId: 'parent-session',
            cwd: '/repo',
            ...(resumeSessionId ? { providerSessionId: resumeSessionId } : {}),
        });
        expect(openedSessionContext).toMatchObject({
            plugin: { id: pluginId, version: '0.0.0' },
            contribution: {
                id: agentId,
                qualifiedId: `${pluginId}/agents/${agentId}`,
            },
            surface: 'agent',
            agent: { id: agentId },
            session: {
                id: 'parent-session',
                services: {
                    features: { isEnabled: expect.any(Function) },
                    models: { bind: expect.any(Function) },
                    activeInput: {
                        bind: expect.any(Function),
                        publishStatus: expect.any(Function),
                    },
                    sessionHooks: { startServer: expect.any(Function) },
                    transcripts: {
                        publishSessionEvent: expect.any(Function),
                        markSourceFactConsumed: expect.any(Function),
                        fileFollow: { follow: expect.any(Function) },
                    },
                    accountUsage: {
                        resolveSourceContext: expect.any(Function),
                        recordSnapshot: expect.any(Function),
                        adoptProvisionalRecord: expect.any(Function),
                    },
                    mcp: { resolveServers: expect.any(Function) },
                    workflowActivity: expect.any(Object),
                    toolExecution: { before: expect.any(Function) },
                },
            },
            workState: { publisher: expect.any(Function) },
            protocols: { acp: { open: expect.any(Function) } },
        });
        expect(messages).toEqual([
            { type: 'status', status: 'running' },
            { type: 'model-output', textDelta: 'Session-derived result' },
            { type: 'status', status: 'stopped' },
        ]);

        await executionRuntime?.dispose();
        await executionRuntime?.dispose();
        if (!supportsResume) {
            const unsupportedResume = createRun();
            if (!unsupportedResume) throw new Error('Expected the external Agent Run host');
            const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Unexpected Voice Run'); } });
            try {
                const backendTarget = { kind: 'configuredAcpBackend', backendId } as const;
                const finishRun = vi.fn<Parameters<typeof startExecutionRun>[0]['finishRun']>(async () => {});
                const result = await startExecutionRun({
                    params: { sessionId: 'parent-session', backendTarget, intent: 'agent', permissionMode: 'read_only',
                        instructions: 'Continue the earlier conversation', runClass: 'bounded', retentionPolicy: 'resumable',
                        ioMode: 'request_response', resumeHandle: { kind: 'provider_session.v1',
                            backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId: 'old-provider-conversation' } },
                    parentProvider: 'claude', createRuntime: () => unsupportedResume,
                    runs: new Map(), controllers: new Map(), getNowMs: Date.now, budgetRegistry: null,
                    sendAcp: async () => {}, streamedTranscriptSession: null, enqueueMarkerWrite: async () => {},
                    writeActivityMarker: async () => {}, finishRun, executeBoundedRun: async () => {},
                    send: async () => ({ ok: true }), voiceAgentManager,
                });
                await vi.waitFor(() => expect(finishRun).toHaveBeenCalledWith(result.runId, expect.objectContaining({
                    status: 'failed', error: expect.objectContaining({
                        code: 'execution_run_protocol_unsupported', message: expect.stringContaining('Session resume'),
                    }),
                }), expect.objectContaining({ isError: true })));
                expect(daemonSessionOpen).toHaveBeenCalledOnce();
            } finally {
                await voiceAgentManager.dispose();
                await unsupportedResume.dispose();
            }
        }
        await createdSessionRuntime.operations.resetOrDisposeRuntime();
        expect(sessionRuntimeDispose).toHaveBeenCalledOnce();
        expect(modelSourceDispose).toHaveBeenCalledOnce();
        expect(runnerSessionDispose).toHaveBeenCalledOnce();
    });

    it('allows an explicit legacy host runtimeCore in a daemon-spawned child without a runner runtime source', async () => {
        const backendId = 'acme.firstparty.backend';
        const pluginId = 'happier.agent.acme';
        const runtimeCoreFactory = vi.fn(async () => ({
            runtimeCore: {
                createSessionRuntime: vi.fn(async () => ({ owner: 'legacy-host-session' })),
                createExecutionRunBackend: vi.fn(() => ({ owner: 'legacy-host-execution' })),
            },
        }));
        const contributes = seedFirstPartyOwnerRegistry({
            backendId,
            pluginId,
            runtimeCoreFactory,
        });

        const registry = await resolveCliEngineRegistry({
            contributes,
            requireRunnerAgentSessionRuntimeSource: true,
        });

        await expect(registry.resolveForBackendId(backendId))
            .rejects.toMatchObject({
                code:
                    'RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING',
            });
        expect(runtimeCoreFactory).not.toHaveBeenCalled();
        expect(resolveExecutablePluginRuntimeRegistryMock).not.toHaveBeenCalled();
    });

    it('fails closed when legacy host and plugin runtime owners both exist', async () => {
        const backendId = 'acme.firstparty.backend';
        const pluginId = 'happier.agent.acme';
        const hostRuntimeCore = {
            createSessionRuntime: vi.fn(async () => ({ owner: 'legacy-host-session' })),
            createExecutionRunBackend: vi.fn(() => ({ owner: 'legacy-host-execution' })),
        };
        const runtimeCoreFactory = vi.fn(async () => ({ runtimeCore: hostRuntimeCore }));
        const contributes = seedFirstPartyOwnerRegistry({
            backendId,
            pluginId,
            runtimeCoreFactory,
        });
        const createPluginRuntime = vi.fn(async (): Promise<AgentRuntime> => ({
            sessions: { open: async () => { throw new Error('not invoked'); } },
        }));
        resolveExecutablePluginRuntimeRegistryMock.mockResolvedValue(createRuntimeRegistry({
            contributes,
            backendId,
            pluginId,
            createRuntime: createPluginRuntime,
        }));

        const resolution = await resolveBackendEngineAdapterResolution(
            backendId,
            await createInjectedRuntimeRegistryParams(),
        );

        expect(resolution?.runtimeOwner).toEqual({
            backendId,
            selected: {
                kind: 'plugin_engine',
                ownerId: pluginId,
                provenance: 'first_party',
                pluginId,
            },
            candidates: [{
                kind: 'plugin_engine',
                ownerId: pluginId,
                provenance: 'first_party',
                pluginId,
            }],
        });
        expect(resolution?.diagnostics).toEqual([]);
        expect(runtimeCoreFactory).not.toHaveBeenCalled();
        expect(createPluginRuntime).toHaveBeenCalledOnce();
        expect(hostRuntimeCore.createSessionRuntime).not.toHaveBeenCalled();
        expect(hostRuntimeCore.createExecutionRunBackend).not.toHaveBeenCalled();
    });

     it('proves built-in parity: SessionHostBridge and createExecutionRunBackend both route through EngineRegistry runtimeCore for codex', async () => {
        const createdPlan = {
            kind: 'hostSessionRuntimePlan',
            agentId: 'codex',
            opts: { cwd: '/tmp/codex', resume: 'resume-1' },
            config: {},
        };
        const createSessionRuntime = vi.fn(async (_params: unknown) => createdPlan);
        const executionBackend = {
            provisionRuntime: vi.fn(async () => ({ runtimeId: 'run-runtime-1' })),
            readResumeSupport: vi.fn(async () => false),
            deliverInput: vi.fn(async () => ({ status: 'admitted' as const })),
            getRuntimeLifetimeSignal: vi.fn(() => TEST_RUNTIME_LIFETIME_SIGNAL),
            cancel: vi.fn(async () => undefined),
            subscribeMessages: vi.fn(() => () => undefined),
            dispose: vi.fn(async () => undefined),
        };
        const createExecutionRunBackend = vi.fn(() => executionBackend);
        const runtimeCore = {
            createSessionRuntime,
            createExecutionRunBackend,
        };
        const runtimeCoreFactory = vi.fn(async () => ({ runtimeCore }));
        seedCodexBuiltInRegistry({ runtimeCoreFactory });
        const { runtimeRegistry } = await createInjectedRuntimeRegistryParams();
        pluginReloadControllerStateMock.mockReturnValue({
            generation: 1,
            activeRegistry: runtimeRegistry,
            lastResult: null,
        });

        const { SessionHostBridge } = await import('@/agent/runtime/bridges/session/SessionHostBridge');
        const bridge = new SessionHostBridge();

        await expect(
            bridge.createSessionRuntime(
                'codex',
                { cwd: '/tmp/codex', resume: 'resume-1' },
            ),
        ).rejects.toThrow(/bound host runtimeCore/i);

        const resolution =
            await resolveBackendEngineAdapterResolution(
                'codex',
                { runtimeRegistry },
            );
        expect(() =>
            resolution?.engineAdapter.runtimeCore
                .createExecutionRunBackend({
                    cwd: '/tmp/codex',
                    scope: 'detached',
                    backendId: 'codex',
                    permissionMode: 'read_only',
                }),
        ).toThrow(/bound host runtimeCore/i);

        expect(runtimeCoreFactory).not.toHaveBeenCalled();
        expect(createSessionRuntime).not.toHaveBeenCalled();
        expect(createExecutionRunBackend).not.toHaveBeenCalled();
    });

    it('preserves a first-class plugin backend runtimeCore factory instead of rebuilding a plugin-only fallback core', async () => {
        const createdPlan = {
            kind: 'hostSessionRuntimePlan',
            agentId: 'acme.sample.backend',
            opts: { cwd: '/tmp/plugin', resume: 'resume-1' },
            config: {},
        };
        const executionBackend = {
            provisionRuntime: vi.fn(async () => ({ runtimeId: 'plugin-run-runtime-1' })),
            readResumeSupport: vi.fn(async () => false),
            deliverInput: vi.fn(async () => ({ status: 'admitted' as const })),
            getRuntimeLifetimeSignal: vi.fn(() => TEST_RUNTIME_LIFETIME_SIGNAL),
            cancel: vi.fn(async () => undefined),
            subscribeMessages: vi.fn(() => () => undefined),
            dispose: vi.fn(async () => undefined),
        };
        const runtimeCore = {
            createSessionRuntime: vi.fn(async () => createdPlan),
            createExecutionRunBackend: vi.fn(() => executionBackend),
        };
        const runtimeCoreEnvelope = {
            runtimeCore,
            facets: {
                transcriptSource: {
                    supported: true,
                },
            },
        };
        const runtimeCoreFactory = vi.fn(async () => runtimeCoreEnvelope);
        const seededRegistry = seedPluginRegistry({ runtimeCoreFactory });

        resolveExecutablePluginRuntimeRegistryMock.mockResolvedValue({
            contributes: seededRegistry,
            hookHandlersByHookId: new Map(),
            pluginDiagnosticsByPluginId: {},
            dispose: vi.fn(async () => undefined),
        });
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            diagnostics: [],
        });
        const registry = await resolveCliEngineRegistry(
            await createInjectedRuntimeRegistryParams(),
        );
        const resolution = await registry.resolveForBackendId('acme.sample.backend');

        await expect(
            resolution?.engineAdapter.runtimeCore.createSessionRuntime({ cwd: '/tmp/plugin', resume: 'resume-1' }),
        ).rejects.toThrow(/bound host runtimeCore/i);
        expect(() =>
            resolution?.engineAdapter.runtimeCore.createExecutionRunBackend({
                cwd: '/tmp/plugin',
                scope: 'detached',
                backendId: 'acme.sample.backend',
                permissionMode: 'read_only',
            }),
        ).toThrow(/bound host runtimeCore/i);
        expect(runtimeCore.createSessionRuntime).not.toHaveBeenCalled();
        expect(runtimeCore.createExecutionRunBackend).not.toHaveBeenCalled();
        expect(runtimeCoreFactory).not.toHaveBeenCalled();
    });

    it('resolves plugin backends from the authoritative active runtime registry when merged contributions are stale', async () => {
        const createdPlan = {
            kind: 'hostSessionRuntimePlan',
            agentId: 'acme.sample.backend',
            opts: { cwd: '/tmp/plugin', resume: 'resume-1' },
            config: {},
        };
        const runtimeCore = {
            createSessionRuntime: vi.fn(async () => createdPlan),
            createExecutionRunBackend: vi.fn(() => ({
                provisionRuntime: vi.fn(async () => ({ runtimeId: 'plugin-run-runtime-2' })),
                readResumeSupport: vi.fn(async () => false),
                deliverInput: vi.fn(async () => ({ status: 'admitted' as const })),
                getRuntimeLifetimeSignal: vi.fn(() => TEST_RUNTIME_LIFETIME_SIGNAL),
                cancel: vi.fn(async () => undefined),
                subscribeMessages: vi.fn(() => () => undefined),
                dispose: vi.fn(async () => undefined),
            })),
        };
        const runtimeCoreFactory = vi.fn(async () => ({ runtimeCore }));

        resolveMergedContributionRegistryMock.mockResolvedValue({
            agents: [],
                        actions: [],
                        catalogEntriesById: {},
            agentDefinitionsById: new Map(),
                        pluginDiagnosticsByPluginId: {},
        });

        const authoritativeContributions = {
            agents: [{
                id: 'acme.sample.provider',
                provenance: 'external',
                source: { kind: 'path' },
                definition: {
                    kindVersion: 1,
                    id: 'acme.sample.provider',
                    ownedBackendIds: ['acme.sample.backend'],
                },
                richDefinition: {
                    source: 'plugin',
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.provider',
                        ownedBackendIds: ['acme.sample.backend'],
                        display: {
                            name: 'Acme Sample Provider',
                            tags: ['plugin'],
                        },
                    },
                },
                runtimeSpec: null,
                pluginId: 'acme.sample',
                daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
            }],
            agentRuntimes: [{
                id: 'acme.sample.backend',
                agentId: 'acme.sample.provider',
                provenance: 'external',
                source: { kind: 'path' },
                definition: {
                    kindVersion: 1,
                    id: 'acme.sample.backend',
                    agentId: 'acme.sample.provider',
                },
                richDefinition: {
                    source: 'plugin',
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.backend',
                        agentId: 'acme.sample.provider',
                        runtimeKind: 'native',
                        capabilities: {},
                        surfaceHandlers: [],
                    },
                },
                runtimeKind: 'native',
                surfaceHandlers: [],
                pluginId: 'acme.sample',
                daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
                getRuntimeCore: async () => runtimeCoreFactory,
            }],
            actions: [],
                        catalogEntriesById: {},
            agentRuntimeDefinitionsById: new Map([
                ['acme.sample.backend', {
                    id: 'acme.sample.backend',
                    agentId: 'acme.sample.provider',
                    provenance: 'external',
                    source: { kind: 'path' },
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.backend',
                        agentId: 'acme.sample.provider',
                    },
                    richDefinition: {
                        source: 'plugin',
                        definition: {
                            kindVersion: 1,
                            id: 'acme.sample.backend',
                            agentId: 'acme.sample.provider',
                            runtimeKind: 'native',
                            capabilities: {},
                            surfaceHandlers: [],
                        },
                    },
                    runtimeKind: 'native',
                    surfaceHandlers: [],
                    pluginId: 'acme.sample',
                    daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
                    getRuntimeCore: async () => runtimeCoreFactory,
                }],
            ]),
            agentDefinitionsById: new Map([
                ['acme.sample.provider', {
                    id: 'acme.sample.provider',
                    provenance: 'external',
                    source: { kind: 'path' },
                    definition: {
                        kindVersion: 1,
                        id: 'acme.sample.provider',
                        ownedBackendIds: ['acme.sample.backend'],
                    },
                    richDefinition: {
                        source: 'plugin',
                        definition: {
                            kindVersion: 1,
                            id: 'acme.sample.provider',
                            ownedBackendIds: ['acme.sample.backend'],
                            display: {
                                name: 'Acme Sample Provider',
                                tags: ['plugin'],
                            },
                        },
                    },
                    runtimeSpec: null,
                    pluginId: 'acme.sample',
                    daemonEntryPath: '/tmp/acme.sample/daemon.mjs',
                }],
            ]),
            pluginDiagnosticsByPluginId: {},
        };

        const authoritativeRuntimeRegistry = completeLeaseRuntimeRegistryFixture({
            contributes: authoritativeContributions,
            hookHandlersByHookId: new Map(),
            pluginDiagnosticsByPluginId: {},
            dispose: vi.fn(async () => undefined),
        }, authoritativeContributions);
        pluginReloadControllerStateMock.mockReturnValue({
            generation: 2,
            activeRegistry: authoritativeRuntimeRegistry,
            lastResult: null,
        });
        resolvePluginBackendSurfaceHandlersMock.mockResolvedValue({
            surfaces: {
                terminalRuntime: null,
                externalSession: null,
                attach: null,
                handoff: null,
                fork: null,
                checkpoint: null,
            },
            diagnostics: [],
        } as unknown);

        const registry = await resolveCliEngineRegistry();
        const resolution = await registry.resolveForBackendId('acme.sample.backend');

        expect(resolution?.backend.id).toBe('acme.sample.backend');
        await expect(
            resolution?.engineAdapter.runtimeCore.createSessionRuntime({ cwd: '/tmp/plugin', resume: 'resume-1' }),
        ).rejects.toThrow(/bound host runtimeCore/i);
        expect(runtimeCoreFactory).not.toHaveBeenCalled();
        expect(resolveExecutablePluginRuntimeRegistryMock).not.toHaveBeenCalled();
    });
});
