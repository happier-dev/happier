import { afterEach, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import * as workflowActions from '@/sync/domains/workflows/callWorkflowAction';
import * as executionRunActivity from '@/sync/runtime/executionRuns/executionRunActivityBus';
import * as homeAccountChanges from '@/sync/runtime/orchestration/homeAccountChange';
import { storage } from '@/sync/domains/state/storage';

import { useSessionSideQuestion } from './useSessionSideQuestion';

afterEach(() => vi.restoreAllMocks());

it('side-question.idle adds zero subscriptions, requests or timers on a settled Session', async () => {
    const session = createSessionFixture({ id: 'settled-session', thinking: false, active: false });
    const { sessions } = storage.getState();
    storage.setState({ sessions: { ...sessions, [session.id]: session } });
    const onRetire = vi.fn(() => ({ dispose() {} }));
    const accountLifetime: ServerAccountScopeLifetime = {
        scope: { serverId: 'idle-home', accountId: 'idle-account' },
        isCurrent: () => true,
        onRetire,
    };
    const activity = vi.spyOn(executionRunActivity, 'subscribeExecutionRunActivity');
    const changes = vi.spyOn(homeAccountChanges, 'subscribeHomeAccountChange');
    const storeReads = vi.spyOn(storageSubscriptions, 'subscribeStoragePaths');
    const read = vi.spyOn(workflowActions, 'callWorkflowAction');
    const fetch = vi.spyOn(globalThis, 'fetch');
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    const interval = vi.spyOn(globalThis, 'setInterval');
    const execute = vi.fn();

    const hook = await renderHook(() => useSessionSideQuestion({
        sessionId: session.id, accountLifetime, actionExecutor: { execute },
    }));
    try {
        expect(hook.getCurrent()).toBeNull();
        // The device presentation key remains observable for a future /btw. No live data is mounted.
        expect([activity, changes, storeReads, onRetire].map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0]);
        expect([read, fetch, execute].map(spy => spy.mock.calls.length)).toEqual([0, 0, 0]);
        expect([timeout, interval].map(spy => spy.mock.calls.length)).toEqual([0, 0]);
    } finally {
        await hook.unmount();
        storage.setState({ sessions });
    }
});
