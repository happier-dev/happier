import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';

const apiMocks = vi.hoisted(() => ({
    fetchAccountEncryptionMode: vi.fn(),
    // One Session's server answer inside the batch: its acknowledged result, or a refusal entry.
    pinResult: vi.fn(),
    applySessionOrganizationBatch: vi.fn(),
}));

vi.mock('@/sync/api/account/apiAccountEncryptionMode', async (importOriginal) => {
    const { createAccountEncryptionModeModuleMock } = await import('@/dev/testkit/mocks/accountEncryptionMode');
    return await createAccountEncryptionModeModuleMock({
        importOriginal,
        overrides: { fetchAccountEncryptionMode: apiMocks.fetchAccountEncryptionMode },
    });
});

vi.mock('@/sync/api/session/sessionOrganizationApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/api/session/sessionOrganizationApi')>();
    return {
        ...actual,
        applySessionOrganizationBatch: apiMocks.applySessionOrganizationBatch,
    };
});

describe('setSessionPins op', () => {
    afterEach(async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const state = getStorage().getState();
        for (const record of Object.values(state.sessionOrganizationOptimisticRecords)) {
            if (record.serverId === 'server-a') state.commitSessionOrganizationOptimistic(record.id);
        }
        state.clearSessionOrganizationForServer('server-a');
    });
    beforeEach(async () => {
        apiMocks.fetchAccountEncryptionMode.mockReset();
        apiMocks.fetchAccountEncryptionMode.mockResolvedValue({ mode: 'plain', updatedAt: 0 });
        apiMocks.pinResult.mockReset();
        apiMocks.applySessionOrganizationBatch.mockReset();
        apiMocks.applySessionOrganizationBatch.mockImplementation(async ({ request }) => ({
            results: await Promise.all(request.sessionIds.map(async (sessionId: string) => {
                const answer = await apiMocks.pinResult({ sessionId, request: request.op.request });
                return answer && 'error' in answer ? { sessionId, ok: false, ...answer } : { sessionId, ok: true, result: answer };
            })),
        }));
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        getStorage().getState().clearSessionOrganizationForServer('server-a');
    });

    it('changes only the requested membership and keeps the existing personal position', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { setSessionPins } = await import('./setSessionPin');
        const key = buildSessionOrganizationSessionKey('server-a', 's1001');
        const initial = { sessionId: 's1001', sortKey: 'a', pinnedAt: 1, listPinned: true, railPinned: true };
        getStorage().getState().commitSessionOrganizationOptimistic(
            getStorage().getState().setSessionPinOptimistic('server-a', 's1001', initial),
        );
        let settle!: (value: { pin: typeof initial }) => void;
        apiMocks.pinResult.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
        const operation = setSessionPins({ credentials: { token: 'token-a', secret: 'secret-a' },
            serverId: 'server-a', sessionIds: ['s1001'], surface: 'rail', pinned: false });
        expect(getStorage().getState().sessionOrganizationPinsBySessionKey[key]).toEqual({ ...initial, railPinned: false });
        expect(apiMocks.pinResult).toHaveBeenCalledWith(expect.objectContaining({
            request: expect.objectContaining({ surface: 'rail', pinned: false }),
        }));
        settle({ pin: { ...initial, railPinned: false } });
        await operation;
        expect(getStorage().getState().sessionOrganizationPinsBySessionKey[key]).toEqual({ ...initial, railPinned: false });
    });

    it('does not roll a failed older rail write over a newer list write', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { setSessionPins } = await import('./setSessionPin');
        const key = buildSessionOrganizationSessionKey('server-a', 's1001');
        const initial = { sessionId: 's1001', sortKey: 'a', pinnedAt: 1, listPinned: true, railPinned: false };
        getStorage().getState().commitSessionOrganizationOptimistic(
            getStorage().getState().setSessionPinOptimistic('server-a', 's1001', initial),
        );
        let reject!: (error: Error) => void;
        apiMocks.pinResult.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
        const older = setSessionPins({ credentials: { token: 'token-a', secret: 'secret-a' },
            serverId: 'server-a', sessionIds: ['s1001'], surface: 'rail', pinned: true });
        apiMocks.pinResult.mockResolvedValueOnce({ pin: { ...initial, listPinned: false, railPinned: true } });
        await setSessionPins({ credentials: { token: 'token-a', secret: 'secret-a' },
            serverId: 'server-a', sessionIds: ['s1001'], surface: 'list', pinned: false });
        reject(new Error('offline'));
        await expect(older).rejects.toThrow('offline');
        expect(getStorage().getState().sessionOrganizationPinsBySessionKey[key]).toEqual({ ...initial, listPinned: false, railPinned: true });
    });

    it('does not restore older list membership when a rail confirmation arrives after the newer list confirmation', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { setSessionPins } = await import('./setSessionPin');
        const key = buildSessionOrganizationSessionKey('server-a', 's1001');
        const initial = { sessionId: 's1001', sortKey: 'a', pinnedAt: 1, listPinned: true, railPinned: false };
        getStorage().getState().commitSessionOrganizationOptimistic(
            getStorage().getState().setSessionPinOptimistic('server-a', 's1001', initial),
        );
        let settle!: (value: { pin: typeof initial }) => void;
        apiMocks.pinResult.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
        const older = setSessionPins({ credentials: { token: 'token-a', secret: 'secret-a' },
            serverId: 'server-a', sessionIds: ['s1001'], surface: 'rail', pinned: true });
        const current = { ...initial, listPinned: false, railPinned: true };
        apiMocks.pinResult.mockResolvedValueOnce({ pin: current });
        await setSessionPins({ credentials: { token: 'token-a', secret: 'secret-a' },
            serverId: 'server-a', sessionIds: ['s1001'], surface: 'list', pinned: false });
        settle({ pin: { ...initial, railPinned: true } });
        await older;
        expect(getStorage().getState().sessionOrganizationPinsBySessionKey[key]).toEqual(current);
    });

    it('creates rail-only membership and removes the shared row when its last membership is cleared', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { setSessionPins } = await import('./setSessionPin');
        const key = buildSessionOrganizationSessionKey('server-a', 's1001');
        const pin = { sessionId: 's1001', sortKey: null, pinnedAt: 1, listPinned: false, railPinned: true };
        apiMocks.pinResult.mockResolvedValueOnce({ pin });
        const add = setSessionPins({ credentials: { token: 'token-a', secret: 'secret-a' },
            serverId: 'server-a', sessionIds: ['s1001'], surface: 'rail', pinned: true });
        expect(getStorage().getState().sessionOrganizationPinsBySessionKey[key]).toMatchObject({ listPinned: false, railPinned: true });
        await add;
        let settle!: (value: { pin: null }) => void;
        apiMocks.pinResult.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
        const clear = setSessionPins({ credentials: { token: 'token-a', secret: 'secret-a' },
            serverId: 'server-a', sessionIds: ['s1001'], surface: 'rail', pinned: false });
        expect(getStorage().getState().sessionOrganizationPinsBySessionKey[key]).toBeUndefined();
        settle({ pin: null });
        await clear;
        expect(getStorage().getState().sessionOrganizationPinsBySessionKey[key]).toBeUndefined();
    });

    it('rolls back only the refused Session and presents the server limit as recovery guidance', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { setSessionPins } = await import('./setSessionPin');
        const { requireSingleSessionOrganizationResult } = await import('./sessionOrganizationBatch');
        const accepted = { sessionId: 's1002', sortKey: null, pinnedAt: 1, listPinned: true, railPinned: false };
        apiMocks.pinResult.mockImplementation(async ({ sessionId }: { sessionId: string }) => sessionId === 's1001'
            ? { error: 'session-pin-limit-exceeded', limit: 1000 } : { pin: accepted });

        const response = await setSessionPins({
            credentials: { token: 'token-a', secret: 'secret-a' },
            serverId: 'server-a',
            sessionIds: ['s1001', 's1002'],
            pinned: true,
        });
        expect(() => requireSingleSessionOrganizationResult({ results: [response.results[0]!] }))
            .toThrow('You can pin up to 1,000 sessions. Unpin another session and try again.');

        const state = getStorage().getState();
        expect(state.sessionOrganizationPinsBySessionKey[buildSessionOrganizationSessionKey('server-a', 's1001')]).toBeUndefined();
        expect(state.sessionOrganizationPinsBySessionKey[buildSessionOrganizationSessionKey('server-a', 's1002')]).toEqual(accepted);
        expect(apiMocks.applySessionOrganizationBatch).toHaveBeenCalledTimes(1);
    });
});
