import { afterEach, describe, expect, it, vi } from 'vitest';

import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'android' } });
});

// Install the actual HTTP/Socket SDK ports before loading the real app runtime.
const initialNetwork = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
await initialNetwork.dispose();

const { storage } = await import('@/sync/domains/state/storage');
const initialStorageState = storage.getState();
let network: Awaited<ReturnType<typeof installSessionOpsNetworkBoundary>> | null = null;

async function focusPlainHome() {
    network = await installSessionOpsNetworkBoundary();
    const focused = await network.addHome('https://background-focused.example.test', 'focused-account');
    const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    await setActiveServerId(focused.id);
    const connection = await import('@/sync/runtime/orchestration/connectionManager');
    await connection.restoreConnectionToActiveServer({ token: focused.token });
    const foregroundSocket = network.socketBoundaries.find(boundary =>
        boundary.serverUrl === focused.serverUrl && boundary.options.auth?.clientPurpose === 'sync')?.socket;
    network.resetRequests();
    return { ...focused, foregroundSocket };
}

afterEach(async () => {
    vi.useRealTimers();
    const { setServerReachabilityNetworkAllowed } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    setServerReachabilityNetworkAllowed(true);
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
    await network?.dispose();
    network = null;
    storage.setState(initialStorageState, true);
    vi.restoreAllMocks();
});

it('reuses the connected Home for the exact Account and resolves Session detail only on the other Home', async () => {
    const active = await focusPlainHome();
    const other = await network!.addHome('https://foreground-other.example.test', 'other-account');
    const sessionId = 'same-id-on-both-homes';
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createSessionSystemRecordHttpFixture } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { sessionRpcWithServerAccountScope } = await import('./serverScopedSessionRpc');
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: active.id, encryptionMode: 'plain' })]);
    expect(active.foregroundSocket?.connected).toBe(true);
    const exactSessionPath = `/v2/sessions/${sessionId}`;
    const detail = createSessionSystemRecordHttpFixture({ sessionId, records: [], encryptionMode: 'plain' });
    const detailReads: Array<[string, string | null]> = [];
    network!.setHttpResponder(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname !== exactSessionPath) return null;
        detailReads.push([url.origin, new Headers(init?.headers).get('authorization')]);
        return await detail.request(input, init);
    });
    network!.setRpcResponder(async ({ serverUrl }) => ({ home: serverUrl }));

    const call = (serverId: string, accountId: string) => sessionRpcWithServerAccountScope({
        sessionId, scope: { serverId, accountId }, method: 'method-test', payload: {},
    });
    await expect(call(active.id, active.accountId)).resolves.toEqual({ home: active.serverUrl });
    await expect(call(other.id, other.accountId)).resolves.toEqual({ home: other.serverUrl });
    await expect(call(active.id, other.accountId)).rejects.toThrow();
    expect(network!.requests.map(({ serverUrl, token }) => [serverUrl, token])).toEqual([
        [active.serverUrl, active.token], [other.serverUrl, other.token],
    ]);
    expect(detailReads).toEqual([
        [other.serverUrl, `Bearer ${other.token}`],
    ]);
    expect(network!.socketBoundaries.map(({ serverUrl }) => serverUrl)).toEqual([other.serverUrl]);
});

it('stops a scoped Session call when the stored Session mode differs from the Home report', async () => {
    network = await installSessionOpsNetworkBoundary();
    const { AccountModeDowngradeUnverifiedError, readRpcRequestDisposition } = await import('@happier-dev/sync-client');
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createSessionSystemRecordHttpFixture } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { sessionRpcWithServerAccountScope } = await import('./serverScopedSessionRpc');
    const accountId = 'scoped-encrypted-account';
    const credentials = { token: createAccountTokenForTests(accountId), secret: Buffer.alloc(32, 29).toString('base64url') };
    const home = await network.addHome('https://scoped-encrypted.example.test', accountId, {
        encryptionMode: 'e2ee', credentials,
    });
    const sessionId = 'scoped-encrypted-session';
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: home.id, encryptionMode: 'e2ee' })]);
    const detail = createSessionSystemRecordHttpFixture({ sessionId, records: [], encryptionMode: 'plain' });
    network.setHttpResponder(async (input, init) => new URL(String(input)).pathname === `/v2/sessions/${sessionId}`
        ? await detail.request(input, init) : null);
    network.setRpcResponder(async () => ({ accepted: true }));

    const call = sessionRpcWithServerAccountScope({
        sessionId, scope: { serverId: home.id, accountId }, method: 'method-test', payload: {},
    });
    await expect(call).rejects.toBeInstanceOf(AccountModeDowngradeUnverifiedError);
    expect(readRpcRequestDisposition(await call.catch(error => error))).toBe('notSent');
    expect(network.requests).toEqual([]);
});

it.each([
    [403, { error: 'team_authentication_required', signInTeamId: 'session-team' }, 'team_authentication_required'],
    [503, { error: 'team_authentication_unavailable', signInTeamId: 'session-team' }, 'team_authentication_unavailable'],
    [401, { error: 'unauthorized' }, 'not_authenticated'],
    [404, { error: 'session_not_found' }, 'session_not_found'],
] as const)('preserves the scoped Compact refusal for HTTP %s', async (status, body, code) => {
    network = await installSessionOpsNetworkBoundary();
    const { SESSION_RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { normalizeActionExecutorThrownError } = await import('@happier-dev/protocol/actions/executor/normalizeActionExecutorThrownError');
    const { readRpcRequestDisposition } = await import('@happier-dev/sync-client');
    const { SessionSnapshotReadError } = await import('./readSessionSnapshotForAuthority');
    const { sessionRpcWithServerAccountScope } = await import('./serverScopedSessionRpc');
    const home = await network.addHome('https://compact-team.example.test', 'compact-account');
    const sessionId = 'compact-session';
    network.setHttpResponder(async input => new URL(String(input)).pathname === `/v2/sessions/${sessionId}`
        ? Response.json(body, { status }) : null);

    const error = await sessionRpcWithServerAccountScope({
        sessionId, scope: { serverId: home.id, accountId: home.accountId },
        method: SESSION_RPC_METHODS.SESSION_COMPACT, payload: {},
    }).catch((failure: unknown) => failure);

    if ('signInTeamId' in body) {
        expect(error).toBeInstanceOf(SessionSnapshotReadError);
        expect(error).toMatchObject({ httpStatus: status });
        expect(normalizeActionExecutorThrownError(error)).toMatchObject({
            errorCode: code, details: { signInTeamId: body.signInTeamId },
        });
    } else {
        expect(error).toMatchObject(status === 401 ? { code, kind: 'auth' } : { rpcErrorCode: code });
    }
    expect(readRpcRequestDisposition(error)).toBe('notSent');
    expect(network.requests).toEqual([]);
});

it('falls back to the scoped carrier when the focused credential retires before borrowing', async () => {
    const active = await focusPlainHome();
    const sessionId = 'retired-credential-session';
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createSessionSystemRecordHttpFixture } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { sessionRpcWithServerAccountScope } = await import('./serverScopedSessionRpc');
    const { retireAppliedActiveServerCredentialAuthorityIfChanged } = await import('@/sync/runtime/orchestration/connectionManager');
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: active.id, encryptionMode: 'plain' })]);
    const detail = createSessionSystemRecordHttpFixture({ sessionId, records: [], encryptionMode: 'plain' });
    network!.setHttpResponder(async (input, init) => new URL(String(input)).pathname === `/v2/sessions/${sessionId}`
        ? await detail.request(input, init) : null);
    network!.setRpcResponder(async () => ({ accepted: true }));

    const result = sessionRpcWithServerAccountScope({
        sessionId, scope: { serverId: active.id, accountId: active.accountId }, method: 'method-test',
        payload: {}, networkMode: 'background-task',
    });
    expect(retireAppliedActiveServerCredentialAuthorityIfChanged({
        kind: 'credentials_removed', serverId: active.id, serverUrl: active.serverUrl,
    })).toBe(true);
    expect(active.foregroundSocket?.connected).toBe(true);
    await expect(result).resolves.toEqual({ accepted: true });
    expect(network!.socketBoundaries.map(({ serverUrl, token }) => [serverUrl, token])).toEqual([[active.serverUrl, active.token]]);
    expect(network!.requests.map(({ targetId, token }) => [targetId, token])).toEqual([[sessionId, active.token]]);
});

it('protects attachment chunks with the encrypted Session RPC on a plaintext Machine', async () => {
    network = await installSessionOpsNetworkBoundary();
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { socketRpcCodec } = await import('@happier-dev/sync-client');
    const sessionId = 'warm-encrypted-session';
    const machineId = 'machine-1';
    const secret = new Uint8Array(32).fill(27);
    const dataKey = new Uint8Array(32).fill(17);
    const account = await Encryption.create(secret);
    const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session', suite: 'self', dataKey, contentRoot: deriveAccountContentRootV2(secret),
        randomBytes: length => new Uint8Array(length).fill(3),
    }), 'base64');
    await account.initializeSessions(new Map([[sessionId, dataKey]]));
    const daemon = account.getSessionEncryption(sessionId);
    if (!daemon) throw new Error('Real daemon Session cipher is unavailable');
    const credentials = { token: createAccountTokenForTests('warm-encrypted-account'), secret: Buffer.from(secret).toString('base64url') };
    const active = await network.addHome('https://warm-encrypted.example.test', 'warm-encrypted-account', {
        encryptionMode: 'e2ee', credentials,
    });
    const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await setActiveServerId(active.id);
    await restoreConnectionToActiveServer(credentials);
    const foregroundSocket = await vi.waitFor(() => {
        const socket = network!.socketBoundaries.find(boundary =>
            boundary.serverUrl === active.serverUrl && boundary.options.auth?.clientPurpose === 'sync')?.socket;
        if (!socket?.connected) throw new Error('Expected the focused Home socket to connect');
        return socket;
    });
    const path = `/v2/sessions/${sessionId}`;
    const metadata = await daemon.encryptRaw({ path: '/repo', host: 'test', machineId });
    const session = { id: sessionId, createdAt: 1, updatedAt: 2, seq: 0, active: true, activeAt: 2,
        encryptionMode: 'e2ee', dataEncryptionKey: envelope, metadataVersion: 1, metadata, agentStateVersion: 0,
        agentState: null, share: null };
    const respondToSession = async (input: unknown) => new URL(String(input)).pathname === path ? Response.json({ session }) : null;
    network.setHttpResponder(respondToSession);
    const { sync } = await import('@/sync/sync');
    await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId: active.id, hydrateMessages: false });
    expect(storage.getState().sessions[sessionId]?.metadata).toMatchObject({ path: '/repo', machineId });
    storage.getState().applyMachines([
        createHydratedPlainMachineFixture({ id: machineId, accountId: active.accountId }),
    ], false, { sourceServerId: active.id });
    expect(storage.getState().machines[machineId]?.storageMode).toBe('plain');

    const uploadMethod = RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK;
    const previewMethod = RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK;
    const fileText = 'private attachment bytes for the Session transport';
    const contentBase64 = Buffer.from(fileText).toString('base64');
    const uploadChunk = { uploadId: 'upload-1', index: 0, contentBase64 };
    const previewRequest = { downloadId: 'preview-1', index: 0 };
    const previewChunk = { success: true, contentBase64, isLast: true };
    const upload = sync.getSessionAttachmentTransferContext(sessionId, {
        purpose: 'attachmentUpload', target: { serverId: active.id, accountId: active.accountId, sessionId },
    });
    const preview = sync.getSessionAttachmentTransferContext(sessionId, { purpose: 'attachmentPreview' });
    if (!upload || !preview) throw new Error('Expected Session attachment upload and preview carriers');

    const content = { mode: 'e2ee' as const, cipher: daemon };
    network.resetRequests();
    network.setHttpResponder(respondToSession);
    network.setRpcAckResponder(async request => {
        expect(request.token).toBe(credentials.token);
        expect(request.targetId).toBe(sessionId);
        const decoded = await socketRpcCodec.decodeRequestParams(content, request.payload, `${sessionId}:${request.method}`);
        if (request.method === uploadMethod) {
            expect(decoded.params).toEqual(uploadChunk);
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, { success: true }, decoded.callId) };
        }
        expect(request.method).toBe(previewMethod);
        expect(decoded.params).toEqual(previewRequest);
        const result = await socketRpcCodec.encodeResponse(content, previewChunk, decoded.callId);
        expect(typeof result).toBe('string');
        expect(result).not.toContain(fileText);
        expect(result).not.toContain(contentBase64);
        return { ok: true, result };
    });

    await expect(upload.call(uploadMethod, uploadChunk)).resolves.toEqual({ success: true });
    await expect(preview.call(previewMethod, previewRequest)).resolves.toEqual(previewChunk);
    const wireCalls = foregroundSocket.emitWithAck.mock.calls.filter(([event]) => event === SOCKET_RPC_EVENTS.CALL);
    expect(wireCalls).toEqual([
        [SOCKET_RPC_EVENTS.CALL, expect.objectContaining({
            method: `${sessionId}:${uploadMethod}`, params: expect.any(String),
            transferRouting: { t: 'session_attachment_upload_v1', sessionId, method: uploadMethod },
        })],
        [SOCKET_RPC_EVENTS.CALL, expect.objectContaining({
            method: `${sessionId}:${previewMethod}`, params: expect.any(String),
            transferRouting: { t: 'session_attachment_download_v1', sessionId, method: previewMethod },
        })],
    ]);
    const uploadWire = JSON.stringify(wireCalls[0]?.[1]);
    expect(uploadWire).not.toContain(fileText);
    expect(uploadWire).not.toContain(contentBase64);
    expect(network.httpRequests.filter(({ method, url }) => method === 'GET' && new URL(url).pathname === path)).toEqual([]);
    expect(network.socketBoundaries).toEqual([]);
});

describe('background Session RPC through real Home and Account owners', () => {
    it('uses the scoped Account crypto and one-shot socket while foreground networking is paused', async () => {
        const focused = await focusPlainHome();
        const { socketRpcCodec } = await import('@happier-dev/sync-client');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { sealEncryptedDataKeyEnvelopeV1} = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { createSessionSystemRecordHttpFixture } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const secret = new Uint8Array(32).fill(21);
        const sessionDataKey = new Uint8Array(32).fill(9);
        const account = await Encryption.create(secret);
        const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionDataKey,
            recipientPublicKey: account.contentDataKey, randomBytes: length => new Uint8Array(length).fill(3) }), 'base64');
        await account.initializeSessions(new Map([['session-1', sessionDataKey]]));
        const daemon = account.getSessionEncryption('session-1');
        if (!daemon) throw new Error('Real daemon Session cipher is unavailable');
        const encrypted = await network!.addHome('https://background-encrypted.example.test', 'encrypted-account', {
            encryptionMode: 'e2ee', credentials: { token: createAccountTokenForTests('encrypted-account'),
                secret: Buffer.from(secret).toString('base64url') },
        });
        const plainHttp = createSessionSystemRecordHttpFixture({ sessionId: 'session-1', records: [], encryptionMode: 'plain' });
        const encryptedHttp = createSessionSystemRecordHttpFixture({ sessionId: 'session-1', records: [],
            encryptionMode: 'e2ee', dataEncryptionKey: envelope });
        network!.setHttpResponder(async input => {
            const url = new URL(String(input));
            if (url.pathname !== '/v2/sessions/session-1') return null;
            return await (url.origin === encrypted.serverUrl ? encryptedHttp : plainHttp).request(input);
        });
        const { userRequestLeaseOwner } = await import('@/sync/runtime/connectivity/userRequestLease');
        const daemonSaw: unknown[] = [];
        network!.setRpcAckResponder(async request => {
            expect(userRequestLeaseOwner.hasActiveLease()).toBe(false);
            if (request.serverUrl === focused.serverUrl) return { ok: true, result: { accepted: true } };
            if (typeof request.payload !== 'string') throw new Error('Expected an encrypted Session request');
            const content = { mode: 'e2ee' as const, cipher: daemon };
            const decoded = await socketRpcCodec.decodeRequestParams(content, request.payload, `${request.targetId}:${request.method}`);
            daemonSaw.push(decoded.params);
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, { accepted: true }, decoded.callId) };
        });
        const { setServerReachabilityNetworkAllowed, isServerReachabilityNetworkAllowed } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const { sessionRpcWithServerAccountScope } = await import('./serverScopedSessionRpc');
        const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const { getAppliedActiveServerId } = await import('@/sync/runtime/orchestration/connectionManager');
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        setServerReachabilityNetworkAllowed(false);
        apiSocket.disconnect({ visibilityPause: true });
        storage.setState({ endpointStatus: 'offline' });
        for (const target of [focused, encrypted]) {
            await expect(sessionRpcWithServerAccountScope({ sessionId: 'session-1',
                scope: { serverId: target.id, accountId: target.accountId }, method: 'method-test', payload: { approved: true },
                networkMode: 'background-task',
            })).resolves.toEqual({ accepted: true });
        }
        expect(daemonSaw).toEqual([{ approved: true }]);
        expect(network!.requests.map(({ serverUrl, token }) => [serverUrl, token])).toEqual([
            [focused.serverUrl, focused.token], [encrypted.serverUrl, encrypted.token],
        ]);
        expect(network!.socketBoundaries).toHaveLength(2);
        expect(network!.socketBoundaries.every(({ socket }) => !socket.active)).toBe(true);
        expect(isServerReachabilityNetworkAllowed()).toBe(false);
        expect(getActiveServerId()).toBe(focused.id);
        expect(getAppliedActiveServerId()).toBe(focused.id);
    });

    it('cancels exact scoped credential setup before a late context can issue an RPC', async () => {
        await focusPlainHome();
        const secureStore = await import('expo-secure-store');
        const writes = vi.spyOn(secureStore, 'setItemAsync');
        const target = await network!.addHome('https://background-cold-credential.example.test', 'cold-account');
        // Reuse the exact key/bytes produced by the credential owner. This is a
        // cold OS-store observation, rather than a replacement of credential admission.
        const persisted = writes.mock.calls.find(([, value]) => {
            if (!value.includes(target.token)) return false;
            const parsed: unknown = JSON.parse(value);
            return parsed !== null && typeof parsed === 'object' && 'token' in parsed && parsed.token === target.token;
        });
        writes.mockRestore();
        if (!persisted) throw new Error('Canonical credential write did not reach native secure storage');
        const [credentialKey, credentialBytes] = persisted;
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        expect(await TokenStorage.removeCredentialsForServerUrl(target.serverUrl, { serverId: target.id })).toBe(true);
        await secureStore.setItemAsync(credentialKey, credentialBytes);
        const entered = createDeferred<void>();
        const releaseRead = createDeferred<void>();
        const physicalRead = secureStore.getItemAsync.bind(secureStore);
        const read = vi.spyOn(secureStore, 'getItemAsync').mockImplementation(async (...args) => {
            if (args[0] === credentialKey) { entered.resolve(); await releaseRead.promise; }
            return await physicalRead(...args);
        });
        const controller = new AbortController();
        const { sessionRpcWithServerAccountScope } = await import('./serverScopedSessionRpc');
        vi.useFakeTimers();
        let observed: unknown = 'still-pending';
        const outcome = sessionRpcWithServerAccountScope({ sessionId: 'session-1',
            scope: { serverId: target.id, accountId: target.accountId }, method: 'method-test', payload: {},
            networkMode: 'background-task', signal: controller.signal,
        }).catch(error => { observed = error; return error; });
        try {
            await entered.promise;
            controller.abort();
            await vi.advanceTimersByTimeAsync(0);
            const cancelled = observed;
            releaseRead.resolve();
            await outcome;
            await vi.advanceTimersByTimeAsync(0);
            expect(cancelled).toMatchObject({ name: 'AbortError' });
            expect(network!.requests).toEqual([]);
            expect(network!.socketBoundaries).toEqual([]);
        } finally {
            releaseRead.resolve();
            await outcome;
            read.mockRestore();
        }
    });
});
