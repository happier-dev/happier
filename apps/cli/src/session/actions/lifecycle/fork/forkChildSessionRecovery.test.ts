import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    openSessionSocket: vi.fn(),
    callMachineRpc: vi.fn(),
}));

vi.mock('@/api/session/sockets', () => ({
    createSessionScopedSocketConnection: mocks.openSessionSocket,
}));
vi.mock('@/session/transport/rpc/machineRpc', () => ({
    callMachineRpc: (...args: unknown[]) => mocks.callMachineRpc(...args),
}));

import {
    archiveSessionBestEffort,
    cleanupForkChildBestEffort,
} from './forkChildSessionRecovery';
import { recoverFailedNativeForkChild, spawnForkResultChild } from './finalizeNativeForkChild';
import { resolveSessionForkBackendTarget } from '@/session/fork/backendTarget';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

describe('fork child failure recovery', () => {
    const sessionId = `c${'a'.repeat(24)}`;
    const credentials = { token: 'token', encryption: null };

    beforeEach(() => {
        vi.resetAllMocks();
        vi.spyOn(axios, 'get').mockResolvedValue({
            status: 200,
            data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}',
                active: true, machineId: 'machine-child' }) },
        });
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true, archivedAt: 123 } });
        mocks.openSessionSocket.mockImplementation(() => { throw new Error('socket unavailable'); });
        mocks.callMachineRpc.mockResolvedValue({ status: 'stopped' });
    });

    afterEach(() => vi.restoreAllMocks());

    it('routes failed-child stop through the server-owned explicit stop lifecycle before archiving', async () => {
        const order: string[] = [];
        const stopSession = vi.fn(async () => {
            order.push('local-stop');
            return { status: 'stopped' as const };
        });
        mocks.callMachineRpc.mockImplementation(async () => {
            order.push('server-stop');
            return { status: 'stopped' as const };
        });
        vi.mocked(axios.post).mockImplementation(async () => {
            order.push('archive');
            return { status: 200, data: { success: true, archivedAt: 123 } };
        });

        await recoverFailedNativeForkChild({
            credentials, fallbackStopSession: stopSession, sessionId, error: new Error('fork failed'),
        });

        expect(order).toEqual(['server-stop', 'archive']);
        expect(mocks.callMachineRpc).toHaveBeenCalledWith({
            credentials,
            machineId: 'machine-child',
            method: 'stop-session',
            timeoutMs: null,
            request: { sessionId },
            authorization: {
                kind: 'session.write',
                sessionId,
            },
        });
        expect(stopSession).not.toHaveBeenCalled();
        expect(axios.post).toHaveBeenCalledOnce();
    });

    it('does not swallow a terminal archive failure', async () => {
        vi.mocked(axios.post).mockResolvedValue({ status: 409, data: { error: 'session_active' } });
        await expect(archiveSessionBestEffort('token', sessionId)).rejects.toMatchObject({
            code: 'action_failed',
            retryable: false,
        });
    });

    it('finishes recovery when both stops leave the failed child active', async () => {
        const refusedStop = { status: 'incomplete', reason: 'runner_signal_incomplete' } as const;
        mocks.callMachineRpc.mockResolvedValue(refusedStop);
        vi.mocked(axios.post).mockResolvedValue({ status: 409, data: { error: 'session_active' } });

        await expect(recoverFailedNativeForkChild({
            credentials, fallbackStopSession: async () => refusedStop, sessionId, error: new Error('fork failed'),
        })).resolves.toBeUndefined();

        expect(mocks.openSessionSocket).not.toHaveBeenCalled();
    });

    it('archives an exited child and returns the original fork failure', async () => {
        const parentMetadata = { flavor: 'grok' };
        const forkBackendResolution = await resolveSessionForkBackendTarget({ credentials, parentMetadata });
        if (!forkBackendResolution.ok) throw new Error(forkBackendResolution.errorMessage);

        const get = vi.mocked(axios.get);
        const readSession = get.getMockImplementation()!;
        get.mockImplementation(async (url, config) => {
            if (String(url).endsWith('/v1/account/encryption/currentness')) {
                return { status: 503, data: {} };
            }
            return readSession(url, config);
        });

        const order: string[] = [];
        mocks.callMachineRpc.mockImplementation(async () => {
            order.push('home-stop');
            return { status: 'not_found' };
        });
        const stopSession = vi.fn(async () => {
            order.push('local-stop');
            return { status: 'not_found' as const };
        });
        vi.mocked(axios.post).mockImplementation(async (url) => {
            if (!String(url).endsWith(`/v2/sessions/${sessionId}/archive`)) {
                throw new Error(`Unexpected HTTP write: ${url}`);
            }
            order.push('archive');
            return { status: 200, data: { success: true, archivedAt: 123 } };
        });

        await expect(spawnForkResultChild({
            credentials,
            forked: { providerSessionId: 'native-child', launch: {} },
            strategy: 'provider_native',
            parentSessionId: `c${'b'.repeat(24)}`,
            parentMetadata,
            directory: '/repo',
            effectiveCutoffSeqInclusive: 1,
            spawnNonce: 'fork:exited-child',
            forkBackendResolution,
            inheritedForkOverrides: { spawn: {}, metadata: {} },
            spawnSession: async () => ({ type: 'success', sessionId }),
            stopSession,
        })).resolves.toMatchObject({
            ok: false,
            errorMessage: 'Account encryption currentness is unavailable (503)',
        });

        expect(order).toEqual(['home-stop', 'local-stop', 'archive']);
    });

    it('still retires the local runner when the server-owned stop is unavailable', async () => {
        mocks.callMachineRpc.mockRejectedValue(new Error('server unavailable'));
        const fallbackStopSession = vi.fn(async () => ({ status: 'stopped' as const }));

        await cleanupForkChildBestEffort({
            credentials,
            fallbackStopSession,
            sessionId,
        });

        expect(fallbackStopSession).toHaveBeenCalledWith(sessionId);
        expect(fallbackStopSession).toHaveBeenCalledOnce();
    });
});
