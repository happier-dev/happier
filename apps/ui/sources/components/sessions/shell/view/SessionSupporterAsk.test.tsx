import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getStorage } from '@/sync/domains/state/storageStore';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';
import { createConstantSessionSurfacePresenceSignal } from '../sessionSurfacePresence';
import { publishSessionSupporterAskSignal } from '@/sync/domains/session/realtime/sessionSupporterAskSignal';
import { SessionSupporterAsk } from './SessionSupporterAsk';

afterEach(async () => {
    vi.useRealTimers();
    await standardCleanup();
    resetRuntimeFetch();
    resetServerFeaturesClientForTests();
});

it('waits for a quiet window after a live completion on this Home and renders the due prompt', async () => {
    const scope = { serverId: 'ask-home', accountId: 'ask-account' };
    const binding = await activateStorageAccountScope(scope);
    getStorage().getState().applySessions([createSessionFixture({ id: 'ask-session', serverId: scope.serverId })]);
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: {
        status: 'ready', features: createRootLayoutFeaturesResponse({ features: { supporter: { enabled: true } } }),
    } });
    const askRequests: string[] = [];
    setRuntimeFetch(async (input) => {
        if (String(input).endsWith('/v1/account/asks')) askRequests.push(String(input));
        return Response.json({ due: 'supporter_prompt' });
    });
    const presence = createConstantSessionSurfacePresenceSignal({
        focused: true, visible: true, routeAnchor: true, paneUrlSyncRouteActive: true, presented: true,
    });
    try {
        const screen = await renderScreen(<SessionSupporterAsk sessionId="ask-session" serverId={scope.serverId} presence={presence} />);
        vi.useFakeTimers();
        await act(async () => {
            publishSessionSupporterAskSignal('other-home', 'ask-session', 'task_complete');
            await vi.advanceTimersByTimeAsync(30_000);
            publishSessionSupporterAskSignal(scope.serverId, 'ask-session', 'task_complete');
            await vi.advanceTimersByTimeAsync(29_999);
        });
        expect(askRequests).toHaveLength(0);
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(askRequests).toHaveLength(1);
        expect(screen.findAllByTestId('session-supporter-ask').length).toBeGreaterThan(0);
    } finally {
        await act(async () => { binding.dispose(); });
    }
});
