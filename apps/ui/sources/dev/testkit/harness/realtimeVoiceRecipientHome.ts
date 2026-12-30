import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { expect, vi } from 'vitest';

import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';
import { loadEffectiveHomeViewState, updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } from '@/sync/runtime/orchestration/concurrentSessionCache';
import { isSessionListQueryHomeOnline } from '@/sync/domains/session/listing/sessionListQueryRuntime';

import { createExternalActionAccountHttpBoundary } from './externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness } from './homeGovernanceHarness';

/** Adds a second signed-in Home. Only HTTP and daemon I/O terminate at the test boundary. */
export async function connectRealtimeVoiceRecipientHome(params: {
    callingServerId: string;
    sessionId: string;
    title: string;
    execute: (input: unknown) => unknown;
}) {
    const home = createHomeGovernanceHarness();
    const serverUrl = 'https://voice-recipient-backend.example.test';
    const serverIdentityId = 'srv_realtime_voice_backend';
    const accountId = 'voice-backend-account';
    const machineId = 'voice-backend-machine';
    const serverId = await home.addHome({ name: 'Backend', serverUrl, serverIdentityId, accountId, currentAccount: true, active: false });
    const effects = await createExternalActionAccountHttpBoundary({
        serverUrl, serverIdentityId, accountId, machineId, tokenEpoch: 0,
        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, execute: params.execute,
    });
    const session = createPlainSessionCurrentProjectionRecordFixture({
        id: params.sessionId, active: true,
        metadata: { path: '/work/backend', host: 'backend', machineId, summary: { text: params.title, updatedAt: 1 } },
    });
    home.answer(serverId, '/v2/sessions', { body: createSessionListSourceFixture({ sessions: [session], hasNext: false }) });
    home.answer(serverId, `/v2/sessions/${session.id}`, { body: { session } });
    home.answer(serverId, `/v2/sessions/${session.id}?accessProjectionVersion=1`, { body: { session } });
    const restoreFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin !== serverUrl) return next(input, init);
        if (url.pathname === '/v1/machines') return Response.json([effects.machine]);
        if (url.pathname === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(
            init?.body, id => id === machineId ? effects.projectMachineRow(init) : null,
        );
        if (url.pathname === `/v1/machines/${machineId}`) return Response.json({ machine: effects.machine });
        return await effects.handle(url, init) ?? await home.request(input, init);
    });
    const previousSelection = loadEffectiveHomeViewState() ?? {
        version: 1 as const, groups: [], activeTargetKind: null, activeTargetId: null,
    };
    const previousConcurrentFlag = process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
    process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = '1';
    startConcurrentSessionCacheSync();
    let connected = false;
    const dispose = async () => {
        stopConcurrentSessionCacheSync();
        if (previousConcurrentFlag === undefined) delete process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
        else process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = previousConcurrentFlag;
        await updateEffectiveHomeViewState(() => previousSelection, { scope: 'device' });
        restoreFetch();
        await home.reset();
    };
    try {
        await home.selectHomes([params.callingServerId, serverId]);
        await vi.waitFor(() => expect(isSessionListQueryHomeOnline(serverId)).toBe(true));
        connected = true;
        return { serverId: serverIdentityId, dispose };
    } finally {
        if (!connected) await dispose();
    }
}
