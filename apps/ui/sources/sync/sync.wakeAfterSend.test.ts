import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainAccountEncryptionCurrentnessHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineReadHttpResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';

// Sync imports persistence, which instantiates MMKV. Mock it for deterministic tests.
const kvStore = vi.hoisted(() => new Map<string, string>());
vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return kvStore.get(key);
        }
        set(key: string, value: string) {
            kvStore.set(key, value);
        }
        delete(key: string) {
            kvStore.delete(key);
        }
        getAllKeys() {
            return [...kvStore.keys()];
        }
        clearAll() {
            kvStore.clear();
        }
    }

    return { MMKV };
});

const appStateAddListener = vi.hoisted(() => vi.fn(() => ({ remove: vi.fn() })));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                            Platform: {
                                OS: 'web',
                            },
                            AppState: {
                                addEventListener: appStateAddListener as any,
                            },
                        }
    );
});

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/voice/context/voiceHooks', () => ({
    voiceHooks: {
        onSessionFocus: vi.fn(),
        onSessionOffline: vi.fn(),
        onSessionOnline: vi.fn(),
        onMessages: vi.fn(),
        reportContextualUpdate: vi.fn(),
    },
}));

vi.mock('@/voice/registry/generatedBundledVoiceEntries', () => ({
    BUNDLED_FIRST_PARTY_VOICE_UI_ENTRIES: Object.freeze([]),
    BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS: Object.freeze([]),
    BUNDLED_FIRST_PARTY_VOICE_PRESENTATIONS: Object.freeze([]),
}));

// Socket.IO is the daemon boundary; scoped Home admission and RPC serialization stay real.
const machineRpcSpy = vi.hoisted(() =>
    vi.fn<(..._args: unknown[]) => Promise<unknown>>(async () => ({ type: 'success' as const })),
);
vi.mock('socket.io-client', async (importOriginal) => {
    const actual = await importOriginal<typeof import('socket.io-client')>();
    const { createSocketIoBoundaryStub } = await import('@/dev/testkit/mocks/socketIo');
    const { RPC_METHODS, RPC_ERROR_CODES } = await import('@happier-dev/protocol/rpc');
    const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
    return {
        ...actual,
        io: (serverUrl: string, options: { auth?: { token?: string } }) => {
            const { socket } = createSocketIoBoundaryStub();
            socket.emitWithAck.mockImplementation(async (event, payload) => {
                if (event !== SOCKET_RPC_EVENTS.CALL || !payload || typeof payload !== 'object') {
                    return { v: 1, ok: true, admittedSessionIds: [] };
                }
                const request = payload as { method: string; params: unknown };
                const separator = request.method.indexOf(':');
                const method = request.method.slice(separator + 1);
                if (method !== RPC_METHODS.SPAWN_HAPPY_SESSION
                    && method !== RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                    return { ok: false, error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
                }
                return { ok: true, result: await machineRpcSpy({
                    machineId: request.method.slice(0, separator),
                    payload: request.params,
                    serverUrl,
                    token: options.auth?.token,
                }) };
            });
            return socket;
        },
    };
});

import { storage } from './domains/state/storage';
import type { Machine, Session } from './domains/state/storageTypes';
import { settingsParse } from '@/sync/domains/settings/settings';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { apiSocket } from '@/sync/api/session/apiSocket';
import {
    primeServerFeaturesSnapshot,
    resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import {
    applyAcknowledgedAcpCatalog,
    resetAcpCatalogSnapshotsForTests,
} from '@/sync/store/settings/acpCatalogSnapshot';
import { getActiveServerAccountScope } from './domains/scope/activeServerAccountScope';
import {
    captureActiveServerAccountScopeLifetime,
    retireActiveServerAccountScopeLifetime,
} from './domains/scope/activeServerAccountScope';
import { readPersistedSessionViewport } from './domains/state/sessionViewportPersistence';
import { activatePendingQueueScope, currentPendingEnqueueAck } from './engine/pending/pendingQueueV2.testHelpers';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { loadPendingOutboxForSession } from '@/sync/domains/state/pendingOutboxPersistence';
import { setRuntimeFetch, type RuntimeFetch } from '@/utils/system/runtimeFetch';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { admitHomeCredential } from '@/sync/runtime/orchestration/homeAccountChange';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { serverScopedRpcSocketPool } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { resetScopedMachineTransportCacheForTests } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool';
import type { SessionSubmitPort } from '@/sync/domains/session/input/types';
import { recordMachineRequestFailed, recordMachineRequestSucceeded, clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';

// Sync initializes native Markdown bindings, but these transport tests never render them.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected Markdown rendering in Sync test'); },
}));

const initialStorageState = storage.getState();

function createPlainSession(params: { sessionId: string }): Session {
    const now = Date.now();
    return createSessionFixture({
        id: params.sessionId,
        seq: 0,
        createdAt: now,
        updatedAt: now,
        active: false,
        activeAt: now,
        metadata: {
            machineId: 'm1',
            path: '/tmp/project',
            host: 'test.local',
            homeDir: '/Users/test',
            flavor: 'codex',
            codexSessionId: 'codex-1',
        },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        optimisticThinkingAt: null,
        encryptionMode: 'plain',
    });
}

function createMachine(params: {
    id: string;
    active?: boolean;
    replacedByMachineId?: string | null;
    replacedAt?: number | null;
}): Machine {
    const now = Date.now();
    const machine = createMachineFixture({
        id: params.id,
        seq: 1,
        createdAt: now,
        updatedAt: now,
        active: params.active ?? true,
        storageMode: 'plain',
        activeAt: now,
        metadata: {
            host: params.id,
            platform: 'darwin',
            happyCliVersion: '0.0.0-test',
            happyHomeDir: '/tmp/happier',
            homeDir: '/Users/test',
        },
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 1,
        replacedByMachineId: params.replacedByMachineId ?? null,
        replacedAt: params.replacedAt ?? null,
    });
    // The Home has answered this row's presence; an unanswered row stays unknown.
    publishMachineActivityForTest([machine]);
    return machine;
}

function createRpcMethodNotAvailableError(): RpcError {
    return new RpcError('RPC method not available', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
}

describe('sync.sendMessage wake-after-send', () => {
    let homeFetch: RuntimeFetch;
    it('uses exact Account request reachability in the real Sync submit port', async () => {
        const { sync } = await import('./syncEngine');
        // Test-only access to the incumbent factory; its production caller is submitMessage.
        const submitOwner = sync as unknown as { createSessionSubmitPort(): SessionSubmitPort };
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        expect(accountLifetime).not.toBeNull();
        if (!accountLifetime) throw new Error('Missing test Account lifetime');
        const machine = createMachine({ id: 'submit-reachability' });
        storage.setState({ machines: { [machine.id]: machine } });
        const port = submitOwner.createSessionSubmitPort();
        const options = { serverId: accountLifetime.scope.serverId, accountLifetime };
        try {
            expect(port.isMachineReachable?.(machine.id, options)).toBe(true);
            recordMachineRequestFailed({ ...accountLifetime.scope, machineId: machine.id });
            expect(port.isMachineReachable?.(machine.id, options)).toBe(false);
            storage.setState({ machines: { [machine.id]: { ...machine, activeAt: Date.now() + 1 } } });
            expect(port.isMachineReachable?.(machine.id, options)).toBe(false);
            recordMachineRequestSucceeded({ ...accountLifetime.scope, machineId: machine.id });
            expect(port.isMachineReachable?.(machine.id, options)).toBe(true);
        } finally { clearMachineRequestReachabilityForTest(); }
    });
    beforeEach(async () => {
        vi.stubGlobal('indexedDB', new IDBFactory());
        storage.setState(initialStorageState, true);
        kvStore.clear();
        const activeScope = {
            serverId: getActiveServerSnapshot().serverId,
            accountId: 'wake-after-send-account',
        };
        // App entry loads the Sync implementation before applying the selected Home.
        await loadSyncSingletonForTests();
        const { sync } = await import('./syncEngine');
        // The Home answers before anything asks it, and knows this sign-in before anything runs under it.
        homeFetch = async (url, init) => {
            const path = new URL(String(url)).pathname;
            const exactSession = /^\/v2\/sessions\/([^/]+)$/.exec(path)?.[1];
            const heldSession = exactSession ? storage.getState().sessions[decodeURIComponent(exactSession)] : undefined;
            if (heldSession && (init?.method ?? 'GET') === 'GET') return Response.json(createPlainSessionByIdResponseFixture(heldSession));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            const currentness = createPlainAccountEncryptionCurrentnessHttpResponse(path);
            if (currentness) return currentness;
            if (path === '/v1/auth/ping') return Response.json({});
            const machineRow = (machine: Machine) => ({
                ...createPlainMachineRowFixture({ id: machine.id, accountId: activeScope.accountId }),
                active: machine.active,
                activeAt: machine.activeAt,
                revokedAt: machine.revokedAt ?? null,
                replacedByMachineId: machine.replacedByMachineId ?? null,
            });
            if (path === '/v1/machines') {
                const machines = Object.values(storage.getState().machines);
                return Response.json((machines.length > 0 ? machines : [createMachine({ id: 'm1' })]).map(machineRow));
            }
            // Exact Machine reads answer from the same Home rows as the census, so a replaced Machine reads as replaced.
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, id => {
                const machine = storage.getState().machines[id];
                return machine ? machineRow(machine) : createPlainMachineRowFixture({ id, accountId: activeScope.accountId });
            });
            const machineResponse = createPlainMachineReadHttpResponseFixture(path, init, activeScope.accountId);
            if (machineResponse) return machineResponse;
            return Response.json({}, { status: 404 });
        };
        setRuntimeFetch(createSessionReadBatchFetchBoundary(homeFetch));
        const token = createAccountTokenForTests(activeScope.accountId, { currentAccount: true });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        admitHomeCredential(activeScope.serverId, { token });
        await activatePendingQueueScope(activeScope);
        // These direct Sync tests bypass restore; bind its applied transport and Account.
        Reflect.set(sync, 'appliedServerTarget', getActiveServerSnapshot());
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        Reflect.set(sync, 'serverID', activeScope.accountId);
        resetServerFeaturesClientForTests();
        primeServerFeaturesSnapshot({
            serverId: getActiveServerSnapshot().serverId,
            snapshot: {
                status: 'ready',
                features: FeaturesResponseSchema.parse({
                    features: {},
                    capabilities: {
                        session: {
                            runtimeActivity: { protocolVersion: 2 },
                            pendingInput: { protocolVersion: 1 },
                        },
                    },
                }),
            },
        });
        storage.getState().applySettings(settingsParse({
            ...storage.getState().settings,
            codexBackendMode: 'appServer',
        }), 1);
        appStateAddListener.mockClear();
        machineRpcSpy.mockReset();
        machineRpcSpy.mockResolvedValue({ type: 'success' });
        Reflect.set(sync, 'credentials', { token });
    });

    afterEach(async () => {
        const { sync } = await import('./sync');
        sync.disconnectServer();
        await serverScopedRpcSocketPool.stopAll();
        serverScopedRpcSocketPool.resetForTests();
        resetScopedMachineTransportCacheForTests();
        await resetServerReachabilitySupervisors();
        // A probe that ends late still finds this file's Home, never the real one.
        setRuntimeFetch(async () => Response.json({}, { status: 404 }));
        vi.unstubAllGlobals();
        resetServerFeaturesClientForTests();
        vi.restoreAllMocks();
    });

    it('clears detached restore state before the first optimistic mutation for an own send without SessionView', async () => {
        const sessionId = 's_cross_mount_own_send';
        storage.getState().applySessions([createPlainSession({ sessionId })]);

        const { sync } = await import('./sync');
        sync.onSessionViewportChange(sessionId, {
            isPinned: false,
            offsetY: 420,
            shouldRestoreViewport: true,
            anchor: {
                kind: 'message',
                messageId: 'message-1',
                seq: 1,
                itemId: 'msg:message-1',
                itemOffsetPx: 12,
                capturedAtMs: 1_000,
            },
        });
        expect(readPersistedSessionViewport(sessionId, getActiveServerAccountScope())).toMatchObject({
            isPinned: false,
            offsetY: 420,
        });

        const markLiveTailIntent = vi.spyOn(sync, 'markSessionLiveTailIntent');
        const originalMarkOptimisticThinking = storage.getState().markSessionOptimisticThinking;
        const markOptimisticThinking = vi
            .spyOn(storage.getState(), 'markSessionOptimisticThinking')
            .mockImplementation((candidateSessionId) => {
                expect(candidateSessionId).toBe(sessionId);
                expect(markLiveTailIntent).toHaveBeenCalledTimes(1);
                expect(sync.getSessionViewport(sessionId)).toMatchObject({
                    isPinned: true,
                    offsetY: 0,
                    source: 'default',
                    anchor: null,
                });
                expect(readPersistedSessionViewport(sessionId, getActiveServerAccountScope())).toBeNull();
                originalMarkOptimisticThinking(candidateSessionId);
            });

        sync.setMessageTransport({
            // Boundary fixture: this transport only needs to acknowledge the accepted submit.
            emitWithAck: vi.fn(async (_event: string, payload: { localId: string }) => ({
                ok: true,
                id: 'message-1',
                seq: 1,
                localId: payload.localId,
                didWrite: true,
            })) as any,
            send: vi.fn(),
        });

        await sync.sendMessage(sessionId, 'first prompt before SessionView mounts');

        expect(markLiveTailIntent).toHaveBeenCalledTimes(1);
        expect(markLiveTailIntent.mock.invocationCallOrder[0]).toBeLessThan(
            markOptimisticThinking.mock.invocationCallOrder[0]!,
        );
        // The committed prompt starts a real background daemon wake. Observe its
        // boundary before cleanup so it cannot complete in the next test's scope.
        await vi.waitFor(() => expect(machineRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({ sessionId }),
        })));
    });

    it('holds the user-request lease for the whole send, so a tab hidden mid-send tears down only after the send settles', async () => {
        const sessionId = 's_lease';
        storage.getState().applySessions([{ ...createPlainSession({ sessionId }),
            metadata: { machineId: 'm1', path: '/tmp/project', flavor: 'codex' } as any }]);
        const { sync } = await import('./sync');
        const { userRequestLeaseOwner } = await import('@/sync/runtime/connectivity/userRequestLease');
        vi.spyOn(apiSocket, 'sessionRPC').mockRejectedValue(createRpcMethodNotAvailableError());
        const teardown = vi.fn();
        let deferredAtHide: boolean | null = null;
        sync.setMessageTransport({
            emitWithAck: vi.fn(async (_event: string, payload: { localId: string }) => {
                // The tab is hidden while the send is on the wire (a routine background report).
                deferredAtHide = userRequestLeaseOwner.deferRoutineTeardown(teardown);
                expect(teardown).not.toHaveBeenCalled();
                return { ok: true, id: 'm1', seq: 37, localId: payload.localId, didWrite: true };
            }) as any,
            send: vi.fn(),
        });
        try {
            await sync.sendMessage(sessionId, 'hello');
            expect(deferredAtHide).toBe(true);
            expect(teardown).toHaveBeenCalledTimes(1);
        } finally {
            userRequestLeaseOwner.cancelDeferredRoutineTeardown();
        }
    });

    it('wakes the daemon after sending a message via the server commit path', async () => {
        const sessionId = 's_test';
        const connectedServices = {
            v: 1,
            bindingsByServiceId: {
                openai: { source: 'connected', selection: 'profile', profileId: 'openai-work' },
            },
        } as const;
        const runtimeDescriptorV1 = {
            v: 1,
            agentId: 'codex',
            agent: {
                backendMode: 'appServer',
                providerSessionId: 'codex-1',
            },
        } as const;
        storage.getState().applySessions([{
            ...createPlainSession({ sessionId }),
            metadata: {
                machineId: 'm1',
                path: '/tmp/project',
                flavor: 'codex',
                codexSessionId: 'codex-1',
                connectedServices,
                connectedServicesUpdatedAt: 12345,
                runtimeDescriptorV1,
            } as any,
        }]);

        const { sync } = await import('./sync');

        vi.spyOn(apiSocket, 'sessionRPC').mockRejectedValue(createRpcMethodNotAvailableError());
        sync.setMessageTransport({
            emitWithAck: vi.fn(async (_event: string, payload: { localId: string }) => ({
                ok: true,
                id: 'm1',
                seq: 37,
                localId: payload.localId,
                didWrite: true,
            })) as any,
            send: vi.fn(),
        });

        await sync.sendMessage(sessionId, 'hello');

        await vi.waitFor(() => expect(machineRpcSpy).toHaveBeenCalledTimes(1));
        expect(machineRpcSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                machineId: 'm1',
                payload: expect.objectContaining({
                    sessionId,
                    directory: '/tmp/project',
                    initialTranscriptAfterSeq: 36,
                    connectedServices,
                    connectedServicesUpdatedAt: 12345,
                    runtimeDescriptorV1: {
                        v: 1,
                        agentId: 'codex',
                        agent: {
                            backendMode: 'appServer',
                            providerSessionId: 'codex-1',
                        },
                    },
                    resume: 'codex-1',
                }),
            }),
        );
    });

    it('wakes the replacement machine when inactive session metadata points at a stale machine', async () => {
        const sessionId = 's_replaced_machine';
        storage.getState().applyMachines([
            createMachine({
                id: 'm-old',
                active: false,
                replacedByMachineId: 'm-new',
                replacedAt: Date.now(),
            }),
            createMachine({ id: 'm-new', active: true }),
        ], true);
        storage.getState().applySessions([{
            ...createPlainSession({ sessionId }),
            metadata: {
                machineId: 'm-old',
                path: '/tmp/project',
                flavor: 'codex',
                codexSessionId: 'codex-1',
            } as any,
        }]);

        const { sync } = await import('./sync');

        vi.spyOn(apiSocket, 'sessionRPC').mockRejectedValue(createRpcMethodNotAvailableError());
        sync.setMessageTransport({
            emitWithAck: vi.fn(async (_event: string, payload: { localId: string }) => ({
                ok: true,
                id: 'm1',
                seq: 37,
                localId: payload.localId,
                didWrite: true,
            })) as any,
            send: vi.fn(),
        });

        await sync.sendMessage(sessionId, 'hello');

        await vi.waitFor(() => expect(machineRpcSpy).toHaveBeenCalledTimes(1));
        expect(machineRpcSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                machineId: 'm-new',
                payload: expect.objectContaining({
                    sessionId,
                    directory: '/tmp/project',
                    initialTranscriptAfterSeq: 36,
                }),
            }),
        );
    });

    it('threads exact Account authority into post-commit wake and rejects a replaced exact target', async () => {
        const sessionId = 's_exact_wake';
        const activeServerId = getActiveServerSnapshot().serverId;
        const exactSession: Session = {
            ...createPlainSession({ sessionId }),
            serverId: activeServerId,
            metadata: {
                machineId: 'm-exact',
                path: '/exact/project',
                flavor: 'codex',
                codexSessionId: 'codex-exact',
            } as any,
        };
        storage.getState().applyMachines([
            createMachine({ id: 'm-exact', active: true }),
            createMachine({ id: 'm-ambient', active: true }),
        ], true);
        storage.getState().applySessions([exactSession]);
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        expect(accountLifetime).not.toBeNull();

        const { sync } = await import('./sync');
        vi.spyOn(apiSocket, 'sessionRPC').mockRejectedValue(createRpcMethodNotAvailableError());
        sync.setMessageTransport({
            emitWithAck: vi.fn(async (_event: string, payload: { localId: string }) => ({
                ok: true,
                id: 'm1',
                seq: 37,
                localId: payload.localId,
                didWrite: true,
            })) as any,
            send: vi.fn(),
        });

        await sync.sendMessage(sessionId, 'hello', undefined, undefined, {
            serverId: activeServerId,
            accountLifetime: accountLifetime!,
            session: exactSession,
        });

        await vi.waitFor(() => expect(machineRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'm-exact',
            serverUrl: new URL(getActiveServerSnapshot().serverUrl).href,
            token: createAccountTokenForTests(accountLifetime!.scope.accountId, { currentAccount: true }),
            payload: expect.objectContaining({ sessionId, directory: '/exact/project' }),
        })), { timeout: 5_000 });
        const callsBeforeReplacement = machineRpcSpy.mock.calls.length;
        storage.getState().applyMachines([
            createMachine({ id: 'm-exact', active: false, replacedByMachineId: 'm-ambient' }),
            createMachine({ id: 'm-ambient', active: true }),
        ], true);
        const { getPendingQueueWakeResumeOptions } = await import('./domains/pending/pendingQueueWake');
        const { ensureSessionRuntimeForPendingInput } = await import('./ops/sessions');
        const resumeOptions = getPendingQueueWakeResumeOptions({ sessionId, session: exactSession, resumeCapabilityOptions: {},
            resumeTargetOverride: { machineId: 'm-exact', directory: '/exact/project' } });
        if (!resumeOptions) throw new Error('Expected a resumable exact Session');
        await expect(ensureSessionRuntimeForPendingInput({ ...resumeOptions,
            serverId: activeServerId, accountLifetime: accountLifetime!,
        })).resolves.toMatchObject({ type: 'error' });
        expect(machineRpcSpy).toHaveBeenCalledTimes(callsBeforeReplacement);
        retireActiveServerAccountScopeLifetime();
    });

    it('rejects direct sends to inactive replay forks that cannot resume before creating local or server state', async () => {
        const sessionId = 's_consumed_replay_fork';
        storage.getState().applySessions([{
            ...createPlainSession({ sessionId }),
            metadata: {
                machineId: 'm1',
                path: '/tmp/project',
                flavor: 'claude',
                claudeSessionId: '',
                forkV1: {
                    v: 1,
                    parentSessionId: 'parent-session',
                    parentCutoffSeqInclusive: 7,
                    createdAtMs: 1000,
                    strategy: 'replay',
                    providerHint: { providerId: 'claude' },
                },
                replaySeedV1: {
                    v: 1,
                    seedText: '',
                    sourceSessionId: 'parent-session',
                    sourceCutoffSeqInclusive: 7,
                    createdAtMs: 1000,
                    appliedToLocalId: 'local-1',
                    appliedAtMs: 2000,
                },
            } as any,
        }]);

        const { sync } = await import('./sync');

        const rpcSpy = vi.spyOn(apiSocket, 'sessionRPC').mockRejectedValue(createRpcMethodNotAvailableError());
        const emitWithAck = vi.fn(async () => ({
            ok: true,
            id: 'm1',
            seq: 37,
            localId: null,
            didWrite: true,
        }));
        sync.setMessageTransport({
            emitWithAck: emitWithAck as any,
            send: vi.fn(),
        });

        await expect(sync.sendMessage(sessionId, 'do not strand me')).rejects.toMatchObject({
            code: 'SESSION_NOT_RESUMABLE',
        });

        expect(rpcSpy).not.toHaveBeenCalled();
        expect(emitWithAck).not.toHaveBeenCalled();
        expect(machineRpcSpy).not.toHaveBeenCalled();
        expect(storage.getState().sessionPending[sessionId]).toBeUndefined();
    });


    it('rejects submitMessage when the session cannot be hydrated instead of falling back to direct send', async () => {
        const sessionId = 's_missing_pending_submit';
        storage.getState().applySettings({
            ...storage.getState().settings,
            sessionMessageSendMode: 'server_pending',
        }, 1);

        const { sync } = await import('./sync');
        sync.resetMessageTransport();
        const emitWithAck = vi.spyOn(apiSocket, 'emitWithAck');
        const send = vi.spyOn(apiSocket, 'send');
        const requestSpy = vi.spyOn(apiSocket, 'request').mockRejectedValue(new Error('session unavailable'));

        await expect(sync.submitMessage(sessionId, 'should stay queued')).rejects.toThrowError(new Error('request_failed'));

        expect(requestSpy).toHaveBeenCalled();
        expect(emitWithAck).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        expect(storage.getState().sessions[sessionId]).toBeUndefined();
        expect(storage.getState().sessionPending[sessionId]).toBeUndefined();
    });

    it('cancels pending Composer preparation before enqueue when the sending view retires, then permits retry', async () => {
        const sessionId = 's_composer_view_cancellation';
        storage.getState().applySessions([{ ...createPlainSession({ sessionId }), active: true, pendingVersion: 2 }]);
        const attachment = {
            v: 1, instanceId: 'issue-42', attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42', value: {}, presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        } as const;
        const controller = new AbortController();
        let requestSignal: AbortSignal | undefined;
        const rpc = vi.spyOn(apiSocket, 'sessionRPC').mockImplementation(async (_id, method, _payload, options) => {
            if (method !== SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1) return { ok: true };
            requestSignal = options?.signal;
            return new Promise((_resolve, reject) => requestSignal?.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), { once: true }));
        });
        const originalRequest = apiSocket.request.bind(apiSocket);
        const enqueue = vi.fn(currentPendingEnqueueAck);
        vi.spyOn(apiSocket, 'request').mockImplementation(async (path, init) => {
            if (path === `/v2/sessions/${sessionId}/pending` && init?.method === 'POST') return enqueue(init);
            return originalRequest(path, init);
        });
        const { sync } = await import('./sync');
        const input = { happierStructuredInputV1: { v: 1, composerAttachments: [attachment] } };
        const submit = sync.enqueuePendingMessage(sessionId, 'queue', undefined, input, { localId: 'cancelled-composer', signal: controller.signal });
        const settlement = submit.catch(error => error);
        await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
        controller.abort();
        expect(requestSignal?.aborted).toBe(true);
        await expect(settlement).resolves.toMatchObject({ name: 'AbortError' });
        expect(enqueue).not.toHaveBeenCalled();
        rpc.mockImplementation(async (_id, method) => method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1
            ? { ok: true, text: 'queue', structuredInput: input.happierStructuredInputV1, stagedMediaHandles: [] } : { ok: true });
        await expect(sync.enqueuePendingMessage(sessionId, 'queue', undefined, input, { localId: 'cancelled-composer', signal: new AbortController().signal }))
            .resolves.toMatchObject({ accepted: true });
        expect(enqueue).toHaveBeenCalledTimes(1);
    });

    it('retires background Composer settlement on a Home credential change while preserving accepted Pending custody', async () => {
        const sessionId = 's_composer_settlement_retirement';
        storage.getState().applySessions([{ ...createPlainSession({ sessionId }), active: true, pendingVersion: 2 }]);
        const attachment = {
            v: 1, instanceId: 'issue-42', attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42', value: {}, presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        } as const;
        const structuredInput = { v: 1, composerAttachments: [attachment] };
        let settlementIssued = false;
        let settlementSignal: AbortSignal | undefined;
        vi.spyOn(apiSocket, 'sessionRPC').mockImplementation(async (_id, method, _payload, options) => {
            if (method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1)
                return { ok: true, text: 'queue', structuredInput, stagedMediaHandles: [] };
            settlementIssued = true;
            settlementSignal = options?.signal;
            return new Promise((_resolve, reject) => settlementSignal?.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), { once: true }));
        });
        vi.spyOn(apiSocket, 'request').mockImplementation(async (_path, init) => currentPendingEnqueueAck(init));
        const { sync } = await import('./sync');
        const submit = sync.enqueuePendingMessage(sessionId, 'queue', undefined, { happierStructuredInputV1: structuredInput }, { localId: 'settlement-local' });
        await vi.waitFor(() => expect(settlementIssued).toBe(true));
        const active = getActiveServerSnapshot();
        expect(await TokenStorage.setCredentialsForServerUrl(active.serverUrl, { serverId: active.serverId }, {
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'replacement-account' })).toString('base64url')}.signature`,
        })).toBe(true);
        expect(settlementSignal?.aborted).toBe(true);
        await expect(submit).resolves.toMatchObject({ accepted: true });
    });

    it.each([
        [true, null], [false, null], [true, 'prepare'], [true, 'enqueue'],
    ] as const)('prepares typed Queue attachments and fences settlement (reachable=%s, retiredAt=%s)', async (reachable, retiredAt) => {
        const sessionId = `s_typed_queue_${reachable}_${retiredAt}`;
        storage.getState().applySessions([{ ...createPlainSession({ sessionId }), active: true, pendingVersion: 2 }]);
        const attachment = {
            v: 1, instanceId: 'issue-42', attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42', value: { issueId: 42 }, presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        } as const;
        const preparedAttachment = { ...attachment, value: { issueId: 42, prepared: true } };
        const sessionMediaMetadata = {
            key: 'happier' as const,
            envelope: { kind: 'session_media.v1' as const, payload: { media: [{
                id: 'media-42', role: 'input' as const, category: 'attachment' as const,
                mediaKind: 'image' as const, mimeType: 'image/png' as const, name: 'issue.png',
                path: '.happier/uploads/issue.png', sizeBytes: 42, sha256: 'a'.repeat(64),
                origin: { source: 'user-upload' as const },
            }] } },
        };
        const stagedMediaHandle = {
            v: 1 as const, id: 'stage-42', executionTarget: { serverId: getActiveServerSnapshot().serverId, machineId: 'm1' },
            owner: attachment.attachment, mediaKind: 'image' as const, mimeType: 'image/png', name: 'issue.png',
            sizeBytes: 42, sha256: 'a'.repeat(64),
        };
        const cleanup = { workingDirectory: '/tmp/project', createdWorkspaceRelativePaths: ['.happier/uploads/issue.png'] };
        const retireOwner = () => storage.getState().activateProfileScope({
            serverId: getActiveServerSnapshot().serverId, accountId: 'replacement-account',
        });
        const events: string[] = [];
        let acceptedFact: unknown;
        vi.spyOn(apiSocket, 'sessionRPC').mockImplementation(async (_id, method) => {
            if (method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1) {
                events.push('prepare');
                if (!reachable) throw new Error('daemon unavailable');
                if (retiredAt === 'prepare') retireOwner();
                return { ok: true, text: 'prepared queue', structuredInput: { v: 1, composerAttachments: [preparedAttachment] },
                    stagedMediaHandles: [stagedMediaHandle], sessionMediaMetadata, sessionMediaCleanup: cleanup };
            }
            events.push(method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ABANDONED_V1 ? 'abandoned' : 'accepted');
            return { ok: true };
        });
        const rpc = vi.mocked(apiSocket.sessionRPC);
        const originalRequest = apiSocket.request.bind(apiSocket);
        vi.spyOn(apiSocket, 'request').mockImplementation(async (path, init) => {
            if (path !== `/v2/sessions/${sessionId}/pending` || init?.method !== 'POST') return originalRequest(path, init);
            events.push('enqueue');
            const body = JSON.parse(String(init?.body));
            expect(body.content.v.content.text).toBe('prepared queue');
            expect(body.content.v.meta.happierStructuredInputV1.composerAttachments).toEqual([preparedAttachment]);
            // Preserve the general envelope while placing admitted media in its reserved slot.
            expect(body.content.v.meta.happier).toEqual({ kind: 'context.v1', payload: {} });
            expect(body.content.v.meta.happierMedia).toEqual(sessionMediaMetadata.envelope);
            if (retiredAt === 'enqueue') retireOwner();
            return currentPendingEnqueueAck(init);
        });
        const { sync } = await import('./sync');
        const submit = sync.enqueuePendingMessage(sessionId, 'queue', undefined, {
            happierStructuredInputV1: { v: 1, composerAttachments: [attachment] },
            happier: { kind: 'context.v1', payload: {} },
        }, { localId: 'typed-local', requestedAction: { v: 1, kind: 'enqueue' } });
        if (!reachable) {
            await expect(submit).rejects.toThrow('daemon unavailable');
            expect(events).toEqual(['prepare']);
            expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toEqual([]);
            expect(await loadPendingOutboxForSession(sessionId, getActiveServerAccountScope()!)).toEqual([]);
            return;
        }
        if (retiredAt === 'prepare') {
            await expect(submit).rejects.toMatchObject({ code: 'session_account_scope_retired' });
            expect(events).toEqual(['prepare']);
            return;
        }
        await expect(submit).resolves.toMatchObject({ accepted: true, localId: 'typed-local' });
        acceptedFact = rpc.mock.calls.find((call) => call[1] === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1)?.[2];
        if (retiredAt === 'enqueue') {
            expect(events).toEqual(['prepare', 'enqueue']);
            expect(acceptedFact).toBeUndefined();
            return;
        }
        expect(events).toEqual(['prepare', 'enqueue', 'accepted']);
        expect(acceptedFact).toEqual({ sessionId, localId: 'typed-local', structuredInput: { v: 1, composerAttachments: [preparedAttachment] },
            stagedMediaHandles: [stagedMediaHandle], sessionMediaMetadata: { ...sessionMediaMetadata, key: 'happierMedia' } });
    });

    it('abandons prepared media when invalid caller metadata prevents pending custody', async () => {
        const sessionId = 's_typed_queue_invalid_meta';
        storage.getState().applySessions([{ ...createPlainSession({ sessionId }), active: true, pendingVersion: 2 }]);
        const attachment = {
            v: 1, instanceId: 'issue-42', attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42', value: {}, presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        } as const;
        const cleanup = { workingDirectory: '/tmp/project', createdWorkspaceRelativePaths: ['.happier/uploads/prepared.png'] };
        const rpc = vi.spyOn(apiSocket, 'sessionRPC').mockImplementation(async (_id, method) => (
            method === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1
                ? { ok: true, text: 'prepared', structuredInput: { v: 1, composerAttachments: [attachment] },
                    stagedMediaHandles: [], sessionMediaCleanup: cleanup }
                : { ok: true }
        ));
        const request = vi.spyOn(apiSocket, 'request');
        const { sync } = await import('./sync');
        await expect(sync.enqueuePendingMessage(sessionId, 'queue', undefined, {
            happierStructuredInputV1: { v: 1, composerAttachments: [attachment] }, displayText: 42,
        }, { localId: 'invalid-meta' })).rejects.toThrow('projection is invalid');
        // Sync startup can read other Account resources while the submission runs.
        expect(request.mock.calls.filter(([path]) => path.startsWith(`/v2/sessions/${sessionId}/`))).toEqual([]);
        expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toEqual([]);
        expect(rpc.mock.calls.find((call) => call[1] === SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ABANDONED_V1)?.[2]).toMatchObject({
            sessionId, localId: 'invalid-meta', sessionMediaCleanup: cleanup,
        });
    });


    describe('stopped registry Agent input', () => {
        const sessionId = 's_stopped_registry_agent';
        const localId = 'registry-input';
        const backendId = 'registry-f6f3c5c8f04a-goose';
        const text = 'continue this conversation';
        const rawRecord = { role: 'user', content: { type: 'text', text }, meta: {} } as const;

        beforeEach(() => {
            storage.getState().applyMachines([createMachine({ id: 'm1' })]);
            const session = createPlainSession({ sessionId });
            storage.getState().applySessions([{
                ...session,
                pendingVersion: 2,
                metadata: {
                    ...session.metadata!,
                    flavor: 'goose',
                    acpTransportV1: { v: 1, provider: 'goose' },
                    gooseSessionId: '20261229_7',
                },
            }]);
        });

        afterEach(resetAcpCatalogSnapshotsForTests);

        function publishCatalog(id: string, supportsLoadSession: boolean) {
            const scope = getActiveServerAccountScope();
            if (!scope) throw new Error('Missing test Home Account');
            applyAcknowledgedAcpCatalog(scope, AcpCatalogRecordV1Schema.parse({
                v: 1,
                definitions: [{
                    id, name: id, title: id, launch: { kind: 'command', command: id, args: [] },
                    env: {}, capabilities: { supportsLoadSession }, createdAt: 1, updatedAt: 1,
                }],
            }), 1, true);
        }

        function seedPending(source: 'server_pending' | 'local_outbound') {
            storage.getState().upsertPendingMessage(sessionId, {
                id: localId, localId, source, deliveryStatus: 'queued',
                createdAt: 1, updatedAt: 1, text, rawRecord,
            });
        }

        it.each([false, true])('direct send wakes the saved conversation (catalog loaded: %s)', async (catalogLoaded) => {
            if (catalogLoaded) publishCatalog(backendId, true);
            const { sync } = await import('./sync');
            sync.resetMessageTransport();
            vi.spyOn(apiSocket, 'sessionRPC').mockRejectedValue(createRpcMethodNotAvailableError());
            vi.spyOn(apiSocket, 'emitWithAck').mockResolvedValue({ ok: true, id: 'committed', seq: 1, localId, didWrite: true });
            await expect(sync.sendMessage(sessionId, text, undefined, undefined, { localId }))
                .resolves.toMatchObject({ localId, persistence: 'transcript_committed' });
            await vi.waitFor(() => expect(machineRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
                machineId: 'm1',
                payload: expect.objectContaining({ backendTarget: expect.objectContaining({ configuredBackendId: backendId }) }),
            })));
        });

        it('refuses Harbor when its Home catalog declares no load support', async () => {
            const session = createPlainSession({ sessionId });
            storage.getState().applySessions([{
                ...session,
                metadata: { ...session.metadata!, flavor: 'acp:harbor' },
            }]);
            publishCatalog('harbor', false);
            const { sync } = await import('./sync');
            sync.resetMessageTransport();
            const transport = vi.spyOn(apiSocket, 'emitWithAck');
            await expect(sync.sendMessage(sessionId, text, undefined, undefined, { localId }))
                .rejects.toMatchObject({ code: 'SESSION_NOT_RESUMABLE' });
            expect(transport).not.toHaveBeenCalled();
            expect(machineRpcSpy).not.toHaveBeenCalled();
        });

        it('wakes Send now with the persisted conversation while the ACP catalog is missing', async () => {
            const { sync } = await import('./sync');
            seedPending('server_pending');
            const request = apiSocket.request.bind(apiSocket);
            vi.spyOn(apiSocket, 'request').mockImplementation(async (path, init) => {
                if (path === `/v2/sessions/${sessionId}/pending/${localId}/action`) {
                    const { requestedAction } = JSON.parse(String(init?.body));
                    return Response.json({ didUpdate: true, requestedAction });
                }
                return request(path, init);
            });

            await expect(sync.sendPendingMessageNow(sessionId, { localId, createdAt: 1, rawRecord, text }))
                .resolves.toEqual({ type: 'retry_scheduled' });
            expect(machineRpcSpy).toHaveBeenCalledWith(expect.objectContaining({
                machineId: 'm1', payload: expect.objectContaining({ backendTarget: expect.objectContaining({ configuredBackendId: backendId }) }),
            }));
            expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
                expect.objectContaining({ localId, text }),
            ]);
        });

        it('keeps the original retry row when the ACP catalog and commit acknowledgement are missing', async () => {
            const { sync } = await import('./syncEngine');
            seedPending('local_outbound');
            vi.useFakeTimers();
            try {
                sync.resetMessageTransport();
                const emitWithAck = vi.spyOn(apiSocket, 'emitWithAck').mockResolvedValue(null);
                const retry = sync as unknown as {
                    schedulePendingMessageCommitRetry(input: { sessionId: string; localId: string }): void;
                };
                retry.schedulePendingMessageCommitRetry({ sessionId, localId });
                await vi.advanceTimersByTimeAsync(1_000);

                expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
                    expect.objectContaining({ localId, text }),
                ]);
                expect(emitWithAck).toHaveBeenCalledWith('message', expect.objectContaining({ localId }), expect.anything());
            } finally {
                vi.clearAllTimers();
                vi.useRealTimers();
            }
        });

        it('admits a normal composer submit at Home to wake its online Machine while the ACP catalog is missing', async () => {
            const { sync } = await import('./sync');
            const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
            const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
            const { serverId, serverUrl } = getActiveServerSnapshot();
            const scope = getActiveServerAccountScope()!;
            const serverIdentityId = 'srv_registry_send';
            await setServerProfileIdentityForUrl(serverUrl, serverIdentityId, serverId);
            const applied = getActiveServerSnapshot();
            Reflect.set(sync, 'appliedServerTarget', applied);
            publishAppliedActiveServerSnapshot(applied);
            const activeScope = { serverId: applied.serverId, accountId: scope.accountId };
            storage.getState().activateProfileScope(activeScope);
            await storage.getState().activateSettingsScope(activeScope);
            storage.getState().activateSessionLocalStateScope(activeScope);
            const features = createRootLayoutFeaturesResponse({
                capabilities: { session: {
                    ...DEFAULT_SESSION_CAPABILITIES,
                    pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 },
                } },
            });
            primeServerFeaturesSnapshot({ serverId: applied.serverId, snapshot: { status: 'ready', features } });
            const enqueue = vi.fn((init?: RequestInit) => {
                const body = JSON.parse(String(init?.body));
                expect(body).toMatchObject({
                    localId, resumeWhenAvailable: true,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
                });
                return currentPendingEnqueueAck(init);
            });
            const pendingPath = `/v2/sessions/${sessionId}/pending`;
            const request = apiSocket.request.bind(apiSocket);
            vi.spyOn(apiSocket, 'request').mockImplementation(async (path, init) => (
                path === pendingPath && init?.method === 'POST' ? enqueue(init) : request(path, init)
            ));
            const saved = storage.getState().sessions[sessionId]!;
            const { ownerMetadata: _ownerMetadata, ...legacyRow } = createPlainSessionByIdResponseFixture(createPlainSession({ sessionId })).session;
            const settings = settingsParse({
                ...storage.getState().settings,
                sessionMessageSendMode: 'server_pending',
                sessionInactiveResumePolicy: 'online_only',
            });
            setRuntimeFetch(createSessionReadBatchFetchBoundary(async (url, init) => {
                const parsed = new URL(String(url));
                if (parsed.pathname === `/v2/sessions/${sessionId}`) {
                    return Response.json({ session: {
                        ...legacyRow, metadataLayoutVersion: 0, metadata: JSON.stringify(saved.metadata),
                        pendingVersion: saved.pendingVersion,
                    } });
                }
                if (parsed.pathname === '/v2/account/settings') {
                    return Response.json({ content: { t: 'plain', v: settings }, version: 2 });
                }
                if (parsed.pathname === '/v1/features' || parsed.pathname === '/v1/features/authenticated') return Response.json(features);
                if (parsed.pathname === pendingPath && init?.method === 'POST') return enqueue(init);
                return homeFetch(url, init);
            }));
            storage.getState().applySettings(settings, 2);

            await expect(sync.submitMessage(sessionId, text, undefined, undefined, { localId }))
                .resolves.toMatchObject({ persistence: 'pending', localId });
            expect(enqueue).toHaveBeenCalledOnce();
        });
    });
});
