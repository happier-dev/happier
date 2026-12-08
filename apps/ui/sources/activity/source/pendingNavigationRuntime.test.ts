import { afterEach, expect, it } from 'vitest';
import { markSessionAttentionSettled, markSessionPendingAnswer, registerPendingNavigationRuntime } from './pendingNavigationRuntime';
import { setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
let unregister: (() => void) | undefined;
afterEach(() => { unregister?.(); setFocusedSessionId(null); });
it('advances the Inbox queue after a successful prompt answer even outside a Session page', async () => {
    const navigated: unknown[] = [];
    unregister = registerPendingNavigationRuntime(async options => {
        navigated.push(options.excluding);
        return { status: 'opened' };
    });
    const address = { serverId: 'home', sessionId: 'answered' };
    markSessionPendingAnswer(address, 'request');
    await Promise.resolve();
    expect(navigated).toEqual([address]);
});
it('hands successful Settle to the same Next owner excluding the settled Session', async () => {
    const navigated: unknown[] = [];
    unregister = registerPendingNavigationRuntime(async options => {
        navigated.push(options.excluding);
        return { status: 'opened' };
    });
    const address = { serverId: 'home', sessionId: 'settled' };
    setFocusedSessionId(address.sessionId, address.serverId);
    markSessionAttentionSettled({ ...address, sessionId: 'another-session' });
    expect(navigated).toEqual([]);
    markSessionAttentionSettled(address);
    await Promise.resolve();
    expect(navigated).toEqual([address]);
});
