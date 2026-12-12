import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { decrypt, encrypt } from '@/api/encryption';
import { createResourceDataKey, requireOwnAccountSealRecipient } from '@/api/encryption/resourceDataKey';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerSessionControlHandlers } from '@/rpc/handlers/sessionControls';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import type { StoredCredentials } from '@/persistence';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    nudgeAlreadyRunningExistingSessionPendingQueue,
    probeAlreadyRunningExistingSessionServiceability,
} from './pendingQueueNudge';

vi.mock('@/session/transport/rpc/sessionRpc', () => ({
    callSessionRpc: vi.fn(async () => ({ type: 'no_pending' })),
}));

vi.mock('@/session/transport/http/sessionsHttp', () => ({
    fetchSessionByIdCompat: vi.fn(async () => ({
        id: 'sess-live',
        encryptionMode: 'plain',
        metadata: '{}',
        metadataVersion: 1,
    })),
}));

const credentials: StoredCredentials = {
    token: 'token-daemon',
    encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
};
const tokenOnlyCredentials: StoredCredentials = {
    token: 'token-daemon',
    encryption: null,
};

function createRawSession(overrides: Partial<RawSessionRecord> = {}): RawSessionRecord {
    return {
        id: 'sess-live',
        active: true,
        path: '/repo',
        machineId: 'machine-local',
        metadata: '{}',
        metadataVersion: 1,
        encryptionMode: 'plain',
        ...overrides,
    } as RawSessionRecord;
}

describe('pendingQueueNudge', () => {
    beforeEach(() => {
        vi.mocked(fetchSessionByIdCompat).mockReset();
        vi.mocked(fetchSessionByIdCompat).mockImplementation(async () => createRawSession());
        vi.mocked(callSessionRpc).mockReset();
        // The socket adapter resolves deferred material only on its Home path.
        vi.mocked(callSessionRpc).mockImplementation(async (request) => {
            if (request.mode === 'deferred') await request.resolveEncryption();
            return { type: 'no_pending' };
        });
    });

    it.each([false, true])('delivers Pending over remote RPC using a shared owner-envelope opening (failed first opening: %s)', async (failFirst) => {
        const accountSecret = new Uint8Array(32).fill(7);
        const homeId = 'srv_pending_wake';
        const accountId = 'session-owner';
        const { signedXWingRecipient } = await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret });
        const recipient = await requireOwnAccountSealRecipient({ credentials, signedXWingRecipient, homeId, accountId });
        const key = await createResourceDataKey({ credentials, mode: 'e2ee', suite: 'legacy', purpose: 'session', accountRecipient: recipient });
        if (key.mode !== 'e2ee') throw new Error('Expected the sealed Session key');
        const raw = createRawSession({ encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey });
        const readSession = vi.mocked(fetchSessionByIdCompat).mockResolvedValue(raw);
        if (failFirst) {
            const corrupted = Buffer.from(key.dataEncryptionKey, 'base64');
            corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1;
            readSession.mockResolvedValueOnce({ ...raw, dataEncryptionKey: corrupted.toString('base64') });
        }

        const queue = new MessageQueue2<string>(() => 'pending');
        const runner = new RpcHandlerManager({ scopePrefix: 'sess-live', encryptionMode: 'plain' });
        registerSessionControlHandlers(runner, { sessionRuntimeControls: {
            wakePendingMaterialization: () => queue.pushImmediate('retained pending message', 'pending'),
        } });
        vi.mocked(callSessionRpc).mockImplementation(async (request) => {
            if (request.mode !== 'deferred') throw new Error('Expected encryption to be deferred to the remote transport');
            if (request.method.endsWith(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1)) {
                const first = request.resolveEncryption();
                expect(request.resolveEncryption()).toBe(first);
                if (failFirst) await expect(first).rejects.toThrow('encryption_material_unavailable');
            }
            const material = await request.resolveEncryption();
            if (material.mode !== 'e2ee') throw new Error('Expected encrypted remote RPC');
            const sealedRequest = encrypt(material.ctx.encryptionKey, material.ctx.encryptionVariant, request.request);
            const openedRequest = decrypt(key.dataKey, 'dataKey', sealedRequest);
            return runner.invokeLocal(request.method.slice('sess-live:'.length), openedRequest);
        });

        await expect(nudgeAlreadyRunningExistingSessionPendingQueue({ sessionId: 'sess-live', credentials }))
            .resolves.toEqual({ type: 'wake_published' });
        expect(queue.queue.map(item => item.message)).toEqual(['retained pending message']);
        expect(readSession).toHaveBeenCalledTimes(failFirst ? 2 : 1);
    });

    it('uses the local channel without reading Home for a token-only plain Session wake', async () => {
        vi.mocked(callSessionRpc)
            .mockResolvedValueOnce({ ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: 'session.pendingQueue.wake.v1' })
            .mockResolvedValueOnce({ ok: true, result: 'wake_published' });

        await expect(nudgeAlreadyRunningExistingSessionPendingQueue({
            sessionId: 'sess-live',
            credentials: tokenOnlyCredentials,
        })).resolves.toEqual({ type: 'wake_published' });

        expect(fetchSessionByIdCompat).not.toHaveBeenCalled();
        expect(callSessionRpc).toHaveBeenNthCalledWith(1, expect.objectContaining({
            token: 'token-daemon',
            sessionId: 'sess-live',
            mode: 'deferred',
            method: `sess-live:${SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1}`,
            request: {},
        }));
        expect(callSessionRpc).toHaveBeenNthCalledWith(2, expect.objectContaining({
            method: `sess-live:${SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1}`,
            request: { protocolVersion: 1 },
        }));
    });

    it('probes serviceability without publishing a wake', async () => {
        vi.mocked(callSessionRpc).mockResolvedValueOnce({
            ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: 'session.pendingQueue.wake.v1',
        });

        await expect(probeAlreadyRunningExistingSessionServiceability({
            sessionId: 'sess-live', credentials: tokenOnlyCredentials,
        })).resolves.toEqual({ state: 'servable' });
        expect(callSessionRpc).toHaveBeenCalledTimes(1);
        expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: `sess-live:${SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1}`,
        }));
    });

    it('returns typed unavailable for a retained E2EE Session when the credential has no material', async () => {
        vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(createRawSession({
            encryptionMode: 'e2ee',
            metadata: 'retained-ciphertext',
            dataEncryptionKey: 'retained-data-key-envelope',
        }));

        await expect(nudgeAlreadyRunningExistingSessionPendingQueue({
            sessionId: 'sess-live',
            credentials: tokenOnlyCredentials,
        })).resolves.toEqual({
            type: 'unavailable',
            reason: 'encryption_material_unavailable',
        });
        expect(callSessionRpc).toHaveBeenCalledTimes(1);
    });

    it('fails old runners closed without invoking the legacy materializer', async () => {
        vi.mocked(callSessionRpc).mockRejectedValueOnce({
            rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE',
            message: 'RPC method not available: sess-live:session.pendingQueue.wake.capability.get.v1',
        });

        await expect(nudgeAlreadyRunningExistingSessionPendingQueue({
            sessionId: 'sess-live',
            credentials,
        })).resolves.toEqual({
            type: 'unavailable',
            reason: 'rpc_method_unavailable',
            error: expect.objectContaining({
                rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE',
            }),
        });
        expect(callSessionRpc).toHaveBeenCalledTimes(1);
        expect(callSessionRpc).not.toHaveBeenCalledWith(expect.objectContaining({ method: expect.stringContaining('materializeNext') }));
    });
});
