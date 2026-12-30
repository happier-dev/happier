import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { rememberSupporterAskCloseOnDevice } from '@/sync/domains/state/planOfferDismissalUiState';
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
    actionOperationStore.reset();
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
        return Response.json(String(input) === 'https://stats.happier.dev/finances.json'
            ? { schemaVersion: 1, months: [{ month: '2026-10' }], goals: [{ id: 'everything', coveredPercent: 8 }] }
            : { due: 'supporter_prompt' });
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
        expect(screen.getTextContent()).toContain('October: 8% of costs covered');
        // A question to this person has its buttons where the card floats: the card makes room until it is answered.
        const now = Date.now();
        const publish = (revision: number, open: boolean) => actionOperationStore.mergeSnapshots({ serverId: scope.serverId, snapshots: [{ version: 1 as const,
            operationId: 'run', actionId: 'execution.run.start', state: 'running' as const, title: 'Start run', createdAt: now, startedAt: now,
            scope: { accountId: scope.accountId, machineId: 'machine', sessionId: 'ask-session' }, cancellation: 'supported' as const, revision,
            ...(open ? { setupReview: { kind: 'pendingApproval' as const, code: 'project_setup_consent_required' as const,
                reviewedEffectDigest: 'reviewed', reviewedEffect: {} } } : {}) }] });
        await act(async () => { publish(1, true); });
        expect(screen.findAllByTestId('session-supporter-ask')).toHaveLength(0);
        await act(async () => { publish(2, false); });
        expect(screen.findAllByTestId('session-supporter-ask').length).toBeGreaterThan(0);
    } finally {
        await act(async () => { binding.dispose(); });
    }
});

it('asks after each quiet turn while the star card may still come, and once after the person closed it', async () => {
    const scope = { serverId: 'quiet-home', accountId: 'quiet-account' };
    const binding = await activateStorageAccountScope(scope);
    getStorage().getState().applySessions([createSessionFixture({ id: 'quiet-session', serverId: scope.serverId })]);
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: {
        status: 'ready', features: createRootLayoutFeaturesResponse({ features: { supporter: { enabled: true } } }),
    } });
    let requests = 0;
    setRuntimeFetch(async (input) => {
        if (String(input).endsWith('/v1/account/asks')) requests += 1;
        return Response.json({ due: null });
    });
    const presence = createConstantSessionSurfacePresenceSignal({
        focused: true, visible: true, routeAnchor: true, paneUrlSyncRouteActive: true, presented: true,
    });
    const fiveQuietTurns = async () => {
        requests = 0;
        for (let turn = 0; turn < 5; turn += 1) await act(async () => {
            publishSessionSupporterAskSignal(scope.serverId, 'quiet-session', 'task_complete');
            await vi.advanceTimersByTimeAsync(30_000);
        });
        return requests;
    };
    try {
        await renderScreen(<SessionSupporterAsk sessionId="quiet-session" serverId={scope.serverId} presence={presence} />);
        vi.useFakeTimers();
        expect(await fiveQuietTurns()).toBe(5);
        rememberSupporterAskCloseOnDevice('star');
        expect(await fiveQuietTurns()).toBe(1);
        expect(await fiveQuietTurns()).toBe(0);
    } finally {
        await act(async () => { binding.dispose(); });
    }
});

it('stops reading a star closed on another device and still shows a second Account its star after five turns', async () => {
    const serverId = 'star-home';
    const sessionId = 'star-session';
    primeServerFeaturesSnapshot({ serverId, snapshot: {
        status: 'ready', features: createRootLayoutFeaturesResponse({ features: { supporter: { enabled: true } } }),
    } });
    const presence = createConstantSessionSurfacePresenceSignal({
        focused: true, visible: true, routeAnchor: true, paneUrlSyncRouteActive: true, presented: true,
    });
    const renderAs = async (accountId: string) => {
        const binding = await activateStorageAccountScope({ serverId, accountId });
        getStorage().getState().applySessions([createSessionFixture({
            id: sessionId, serverId, metadata: { path: '/Users/tester/project', host: 'tester.local' },
        })]);
        const screen = await renderScreen(<SessionSupporterAsk sessionId={sessionId} serverId={serverId} presence={presence} />);
        return { screen, dispose: async () => {
            await screen.unmount();
            await act(async () => { binding.dispose(); });
        } };
    };
    const quietTurn = () => act(async () => {
        publishSessionSupporterAskSignal(serverId, sessionId, 'task_complete');
        await vi.advanceTimersByTimeAsync(30_000);
    });

    let reads = 0;
    setRuntimeFetch(async () => {
        reads += 1;
        return Response.json({ due: null, starClosed: true });
    });
    const closed = await renderAs('star-closed-account');
    try {
        vi.useFakeTimers();
        for (let turn = 0; turn < 5; turn += 1) await quietTurn();
        expect(reads).toBe(1);
        expect(closed.screen.findAllByTestId('session-supporter-ask')).toHaveLength(0);
    } finally {
        vi.useRealTimers();
        await closed.dispose();
    }

    reads = 0;
    setRuntimeFetch(async () => Response.json({ due: ++reads === 5 ? 'star' : null }));
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === 'https://stats.happier.dev/github.json'
            ? Promise.resolve(Response.json({ stars: 2304 }))
            : fetch(input, init));
    const eligible = await renderAs('star-new-account');
    try {
        vi.useFakeTimers();
        for (let turn = 0; turn < 4; turn += 1) await quietTurn();
        expect(eligible.screen.findAllByTestId('session-supporter-ask')).toHaveLength(0);
        await quietTurn();
        expect(reads).toBe(5);
        expect(eligible.screen.findAllByTestId('session-supporter-ask').length).toBeGreaterThan(0);
    } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        await eligible.dispose();
    }
});
