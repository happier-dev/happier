import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';
import type { ExternalSessionStatusDemandDaemonMessageV1 } from '@happier-dev/protocol';

const {
    fetchSessionByIdMock,
    fetchSessionRecordsBatchMock,
    readAccountEncryptionCurrentnessForReadMock,
    readStoredCredentialsMock,
    fetchAccountProfileMock,
    acquireRegistryLeaseMock,
    activateAgentRuntimeMock,
    resolveLinkedIdentityMock,
    describeResourceMock,
    canonicalizeSourceMock,
} = vi.hoisted(() => ({
    fetchSessionByIdMock: vi.fn(),
    fetchSessionRecordsBatchMock: vi.fn(),
    readAccountEncryptionCurrentnessForReadMock: vi.fn(),
    readStoredCredentialsMock: vi.fn(),
    fetchAccountProfileMock: vi.fn(),
    acquireRegistryLeaseMock: vi.fn(),
    activateAgentRuntimeMock: vi.fn(),
    resolveLinkedIdentityMock: vi.fn(),
    describeResourceMock: vi.fn(),
    canonicalizeSourceMock: vi.fn(),
}));

vi.mock('@/persistence', () => ({
    readStoredCredentials: readStoredCredentialsMock,
}));

vi.mock('@/session/transport/http/sessionsHttp', () => ({
    fetchSessionById: fetchSessionByIdMock,
    fetchSessionRecordsBatch: fetchSessionRecordsBatchMock,
}));

vi.mock('@/api/client/accountEncryptionCurrentnessObservation', () => ({
    readAccountEncryptionCurrentnessForRead: readAccountEncryptionCurrentnessForReadMock,
}));

vi.mock('@/api/accountProfile', () => ({
    fetchAccountProfile: fetchAccountProfileMock,
}));

vi.mock('@/plugins/runtime/reload/runtimeLease', () => ({
    acquireAuthoritativePluginRuntimeRegistryLease: acquireRegistryLeaseMock,
}));

vi.mock('@/agent/runtime/registry/activationDemand', () => ({
    activateAgentRuntimeContributionOnDemand: activateAgentRuntimeMock,
}));

vi.mock('@/agent/runtime/bridges/session/externalSessionSourceCanonicalization', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agent/runtime/bridges/session/externalSessionSourceCanonicalization')>();
    return {
        ...actual,
        canonicalizeLinkedExternalSessionSource: canonicalizeSourceMock,
    };
});

import { bindExternalSessionStatusDemand } from '@/daemon/machine/externalSessionStatusDemandBinding';
import { applyExternalSessionStatusDemandBatch } from './applyExternalSessionStatusDemandBatch';
import { createExternalSessionStatusDemandReconciler } from './createExternalSessionStatusDemandReconciler';
import { listCurrentExternalSessionPassivePolicies } from './startExternalSessionPassiveObservation';

function makeRawLinkedSession(index: number) {
    const sessionId = `session-${index}`;
    const remoteSessionId = `remote-${index}`;
    const linkedAtMs = 1000 + index;
    const source = {
        kind: 'codexHome',
        home: 'connectedService',
        connectedServiceId: 'openai-codex',
        connectedServiceProfileId: 'profile-1',
    } as const;
    const metadata = {
        path: '/workspace/app',
        externalSessionV1: {
            v: 1,
            agentId: 'codex',
            machineId: 'machine-1',
            remoteSessionId,
            source,
            linkedAtMs,
            qualifiedIdentity: {
                v: 1,
                agent: { pluginId: 'happier.codex', localId: 'codex' },
                source: { kind: 'codexHome', contractVersion: 1 },
            },
            followPolicyV1: {
                v: 1,
                policy: 'background_follow',
                updatedAtMs: linkedAtMs,
            },
        },
    };
    return {
        id: sessionId,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: false,
        activeAt: 0,
        metadata: JSON.stringify(metadata),
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 0,
        dataEncryptionKey: null,
        encryptionMode: 'plain' as const,
        currentStorageState: 'machine_only' as const,
        archivedAt: null,
    };
}

function makeRegistryLease() {
    const agentDefinition = {
        id: 'codex',
        pluginId: 'happier.codex',
        identity: { pluginId: 'happier.codex', localId: 'codex' },
        richDefinition: {
            definition: {
                surfaces: {
                    externalSession: {
                        sources: [{
                            sourceKind: 'codexHome',
                            schema: {
                                fields: [
                                    { name: 'kind', kind: 'literal', value: 'codexHome' },
                                    { name: 'home', kind: 'enum', values: ['user', 'connectedService'] },
                                    { name: 'connectedServiceId', kind: 'string', optional: true },
                                    { name: 'connectedServiceProfileId', kind: 'string', optional: true },
                                    { name: 'homePath', kind: 'string', optional: true },
                                ],
                            },
                            key: {
                                segments: [{ kind: 'literal', value: 'codexHome' }],
                            },
                            instances: [{
                                kind: 'connectedServiceProfiles',
                                serviceId: 'openai-codex',
                                constants: { home: 'connectedService' },
                                fields: {
                                    serviceId: 'connectedServiceId',
                                    profileId: 'connectedServiceProfileId',
                                },
                            }],
                        }],
                    },
                },
            },
        },
    };
    const runtimeLease = {
        agentId: 'codex',
        pluginId: 'happier.codex',
        isCurrent: () => true,
        sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root-1' },
        externalSessions: {
            resolveLinkedIdentity: resolveLinkedIdentityMock,
        },
        externalSessionObservation: {
            describeResource: describeResourceMock,
        },
    };
    return {
        registry: {
            contributes: {
                agentDefinitionsById: new Map([['codex', agentDefinition]]),
            },
            agentRuntimesByAgentId: new Map([['codex', runtimeLease]]),
            readPluginOccurrenceId: () => 'occurrence-1',
            readPluginSourceCustody: () => runtimeLease.sourceCustody,
        },
        release: vi.fn(async () => {}),
    };
}

describe('External Sessions status-demand & passive-observation batching cost contracts', () => {
    const SESSION_COUNT = 50;

    beforeEach(() => {
        vi.clearAllMocks();
        readStoredCredentialsMock.mockResolvedValue({
            token: 'token-1',
            encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        });
        readAccountEncryptionCurrentnessForReadMock.mockResolvedValue({
            mode: 'plain',
            updatedAt: 1,
        });
        fetchAccountProfileMock.mockResolvedValue({
            connectedServicesV2: [{
                serviceId: 'openai-codex',
                profiles: [{ profileId: 'profile-1', status: 'connected' }],
            }],
        });
        const rawById = new Map(
            Array.from({ length: SESSION_COUNT }, (_, index) => {
                const raw = makeRawLinkedSession(index);
                return [raw.id, raw] as const;
            }),
        );
        fetchSessionByIdMock.mockImplementation(async ({ sessionId }: { sessionId: string }) => rawById.get(sessionId) ?? null);
        fetchSessionRecordsBatchMock.mockImplementation(async ({ sessionIds }: { sessionIds: readonly string[] }) =>
            new Map(sessionIds.map((id) => [id, rawById.get(id) ?? null] as const)));
        acquireRegistryLeaseMock.mockImplementation(async () => makeRegistryLease());
        activateAgentRuntimeMock.mockResolvedValue(undefined);
        canonicalizeSourceMock.mockImplementation(async (input: { remoteSessionId: string; source: unknown }) => ({
            remoteSessionId: input.remoteSessionId,
            source: input.source,
        }));
        resolveLinkedIdentityMock.mockImplementation(async (input: { source: unknown; remoteSessionId: string; linkData: Record<string, unknown> }) => ({
            ok: true as const,
            value: {
                source: input.source,
                remoteSessionId: input.remoteSessionId,
                linkData: input.linkData,
            },
        }));
        describeResourceMock.mockImplementation((resolved: { remoteSessionId: string }) => ({
            resourceKey: 'codex:profile-1',
            linkKey: resolved.remoteSessionId,
        }));
    });

    it('batches a 50-session status-demand replace into 1 session batch HTTP call, 1 profile call, and 1 registry lease', async () => {
        const messageListeners: Array<(msg: ExternalSessionStatusDemandDaemonMessageV1) => void> = [];
        const reconcileFallbackDemandBatch = vi.fn(async (_items: ReadonlyArray<unknown>) => {});
        let binding!: ReturnType<typeof bindExternalSessionStatusDemand>;

        binding = bindExternalSessionStatusDemand({
            channel: {
                onExternalSessionStatusDemand: (listener) => {
                    messageListeners.push(listener);
                    return () => {};
                },
                onConnectionStateChange: (_listener: (state: ManagedConnectionState) => void) => () => {},
            },
            machineId: 'machine-1',
            subscribeRuntimeReload: () => () => {},
            onDemandChanges: async (changes) => {
                const result = await applyExternalSessionStatusDemandBatch({
                    machineId: 'machine-1',
                    changes,
                    projection: { reconcileFallbackDemandBatch },
                    loadCurrentLink: binding.loadCurrentLink,
                });
                expect(result).toEqual({ state: 'applied' });
            },
        });

        messageListeners[0]?.({
            v: 1,
            type: 'replace',
            clientConnectionId: 'ui-1',
            revision: 1,
            entries: Array.from({ length: SESSION_COUNT }, (_, index) => ({
                sessionId: `session-${index}`,
                linkGeneration: String(1000 + index),
                demand: 'visible' as const,
            })),
        });
        await binding.flush();

        expect(reconcileFallbackDemandBatch).toHaveBeenCalledOnce();
        expect(reconcileFallbackDemandBatch.mock.calls[0]?.[0]).toHaveLength(SESSION_COUNT);
        // Cost contract: 50 sessions -> 1 batch HTTP fetch, 0 per-session GETs, 1 credential read,
        // 1 encryption currentness read, <=1 account profile fetch, 1 registry lease.
        expect(fetchSessionRecordsBatchMock).toHaveBeenCalledTimes(1);
        expect(fetchSessionByIdMock).toHaveBeenCalledTimes(0);
        expect(readStoredCredentialsMock).toHaveBeenCalledTimes(1);
        expect(readAccountEncryptionCurrentnessForReadMock).toHaveBeenCalledTimes(1);
        expect(fetchAccountProfileMock).toHaveBeenCalledTimes(1);
        expect(acquireRegistryLeaseMock).toHaveBeenCalledTimes(1);

        await binding.dispose();
    });

    it('deduplicates multi-client refreshCurrentDemand across 3 clients x 50 overlapping sessions into 1 wave', async () => {
        const isCurrentLink = vi.fn(async () => true);
        const onDemandChanges = vi.fn(async () => {});
        const reconciler = createExternalSessionStatusDemandReconciler({
            isCurrentLink,
            onDemandChanges,
        });
        const entries = Array.from({ length: SESSION_COUNT }, (_, index) => ({
            sessionId: `session-${index}`,
            linkGeneration: String(1000 + index),
            demand: 'visible' as const,
        }));

        await reconciler.accept({ v: 1, type: 'replace', clientConnectionId: 'client-1', revision: 1, entries });
        await reconciler.accept({ v: 1, type: 'replace', clientConnectionId: 'client-2', revision: 1, entries });
        await reconciler.accept({ v: 1, type: 'replace', clientConnectionId: 'client-3', revision: 1, entries });
        isCurrentLink.mockClear();

        await reconciler.refreshCurrentDemand();

        // Cost contract: 3 clients x 50 overlapping links -> 50 unique checks (not 150!)
        expect(isCurrentLink).toHaveBeenCalledTimes(SESSION_COUNT);
        await reconciler.dispose();
    });

    it('shares 1 registry lease and 1 account profile fetch across 50 passively followed sessions', async () => {
        const sessionIds = Array.from({ length: SESSION_COUNT }, (_, index) => `session-${index}`);
        const policies = await listCurrentExternalSessionPassivePolicies({
            machineId: 'machine-1',
            signal: new AbortController().signal,
            readFollowedSessionIds: async () => ({
                sessionIds,
                prune: () => {},
            }),
        });

        expect(policies).toHaveLength(SESSION_COUNT);
        expect(policies.every((p) => p.observation !== null)).toBe(true);
        // Cost contract: 50 passive sessions -> 1 registry lease and 1 account profile fetch (not 50x!).
        expect(acquireRegistryLeaseMock).toHaveBeenCalledTimes(1);
        expect(fetchAccountProfileMock).toHaveBeenCalledTimes(1);
    });
});
