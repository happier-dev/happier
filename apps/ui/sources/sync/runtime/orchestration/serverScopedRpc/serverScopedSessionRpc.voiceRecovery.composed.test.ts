import { afterEach, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readRpcRequestDisposition } from '@happier-dev/sync-client';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionSystemRecordHttpFixture } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { VoiceAgentHandle } from '@/voice/agent/types';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'android' } });
});

const initialBoundary = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
await initialBoundary.dispose();

const { storage } = await import('@/sync/domains/state/storage');
const initialStorageState = storage.getState();
let network: Awaited<ReturnType<typeof installSessionOpsNetworkBoundary>> | undefined;

afterEach(async () => {
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
    await network?.dispose();
    network = undefined;
    storage.setState(initialStorageState, true);
});

it.each(['home-switch', 'account-replacement'] as const)(
    'keeps delayed Voice cleanup bound to its admitting Account (%s)',
    async (transition) => {
        network = await installSessionOpsNetworkBoundary();
        const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { DaemonVoiceAgentClient } = await import('@/voice/agent/daemonVoiceAgentClient');
        const { createVoiceRunRecovery } = await import('@/voice/runtime/execution/voiceRunRecovery');
        const admitted = await network.addHome('https://voice-admitting.example.test', 'voice-admitting-person');
        const sessionId = 'same-session-id';
        await setActiveServer({ serverId: admitted.id });
        await restoreConnectionToActiveServer({ token: admitted.token });

        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the restored admitting Account');
        const client = new DaemonVoiceAgentClient(accountLifetime.scope);
        const handle: VoiceAgentHandle = {
            client, accountLifetime, metadataSessionId: sessionId, backend: 'daemon', voiceAgentId: 'old-run',
            rpcSessionId: sessionId, agentBackendId: 'claude', transcriptEpoch: 0,
        };
        const handles = new Map([[sessionId, handle]]);
        const recovery = createVoiceRunRecovery({
            createHandle: async () => handle,
            voiceAgentBySessionId: handles,
            voiceAgentInitBySessionId: new Map(),
            voiceAttemptExplicitContextBySessionId: new Map(),
            deferredTargetSessionContextBySessionId: new Map(),
            latestAutomaticUiContextBySessionId: new Map(),
        });
        const capture = createDeferred<void>();
        const pending = capture.promise.then(async () => {
            await client.cancelTurnStream({ sessionId, voiceAgentId: 'old-run', streamId: 'old-stream' });
            await client.stop({ sessionId, voiceAgentId: 'old-run' });
        });
        // The interactive stop supplies the caller signal so it receives typed failures.
        const stopped = recovery.prepareStop(sessionId, () => capture.promise).run(new AbortController().signal);

        if (transition === 'home-switch') {
            const next = await network.addHome('https://voice-next.example.test', 'voice-next-person');
            await setActiveServer({ serverId: next.id });
            await switchConnectionToActiveServer();
        } else {
            await network.setAccount(admitted.serverUrl, 'voice-next-person');
        }
        const nextLifetime = captureActiveServerAccountScopeLifetime();
        if (!nextLifetime) throw new Error('Expected the restored replacement Account');
        expect(nextLifetime.scope.accountId).toBe('voice-next-person');
        const nextMetadata = { path: '/next', host: 'next', voiceAgentRunV1: { runId: 'new-run' } };
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: nextLifetime.scope.serverId, encryptionMode: 'plain', metadata: nextMetadata,
        })]);
        const nextHandle = { ...handle, client: new DaemonVoiceAgentClient(nextLifetime.scope),
            accountLifetime: nextLifetime, voiceAgentId: 'new-run' };
        handles.set(sessionId, nextHandle);

        network.resetRequests();
        const detail = createSessionSystemRecordHttpFixture({ sessionId, encryptionMode: 'plain', records: [] });
        network.setHttpResponder(async (url, init) => new URL(String(url)).pathname === `/v2/sessions/${sessionId}`
            ? await detail.request(url, init) : null);
        network.respond(SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL, { ok: true });
        network.respond(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { ok: true });
        network.respond(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, { runs: [{
            runId: 'old-run-duplicate', callId: 'call', sidechainId: 'sidechain', intent: 'voice_agent',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
        }] });

        capture.resolve();
        const [direct, recovered] = await Promise.allSettled([pending, stopped]);
        if (transition === 'account-replacement') {
            for (const result of [direct, recovered]) {
                expect(result.status).toBe('rejected');
                if (result.status === 'rejected') expect(readRpcRequestDisposition(result.reason)).toBe('notSent');
            }
            expect(recovered).toMatchObject({
                status: 'rejected',
                reason: { message: expect.stringContaining('account does not match persisted scope') },
            });
            expect(network.requests).toEqual([]);
        } else {
            expect(direct).toMatchObject({ status: 'fulfilled' });
            expect(recovered).toMatchObject({ status: 'fulfilled' });
            expect(network.requests).toEqual(expect.arrayContaining([
                expect.objectContaining({ method: SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL,
                    timeoutMs: null, payload: { runId: 'old-run', streamId: 'old-stream' } }),
                expect.objectContaining({ method: SESSION_RPC_METHODS.EXECUTION_RUN_LIST }),
                expect.objectContaining({ method: SESSION_RPC_METHODS.EXECUTION_RUN_STOP, payload: { runId: 'old-run-duplicate' } }),
            ]));
            expect(network.requests.every(({ serverUrl, token }) =>
                serverUrl === admitted.serverUrl && token === admitted.token)).toBe(true);
        }
        expect(storage.getState().sessions[sessionId]?.metadata).toEqual(nextMetadata);
        expect(handles.get(sessionId)).toBe(nextHandle);
    },
);
