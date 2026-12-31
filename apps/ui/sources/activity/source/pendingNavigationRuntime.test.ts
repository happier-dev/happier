import { afterEach, expect, it } from 'vitest';
import { renderHook } from '@/dev/testkit';
import { markSessionAttentionSettled, markSessionPendingAnswer, registerPendingNavigationRuntime, useNeedsYouPane, type PendingNavigationInvocation } from './pendingNavigationRuntime';
import { setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
let unregister: (() => void) | undefined;
afterEach(() => { unregister?.(); setFocusedSessionId(null); });
function recordNavigation(): PendingNavigationInvocation[] {
    const navigated: PendingNavigationInvocation[] = [];
    unregister = registerPendingNavigationRuntime(async options => {
        navigated.push(options);
        return { status: 'opened' };
    });
    return navigated;
}
it('keeps the page where a prompt was answered in a Session, focused or not', async () => {
    const navigated = recordNavigation();
    const address = { serverId: 'home', sessionId: 'answered' };
    setFocusedSessionId(address.sessionId, address.serverId);
    markSessionPendingAnswer(address, 'request');
    setFocusedSessionId(null);
    markSessionPendingAnswer(address, 'request-2');
    await Promise.resolve();
    expect(navigated).toEqual([]);
});
it('keeps the page where the open Session was settled', async () => {
    const navigated = recordNavigation();
    const address = { serverId: 'home', sessionId: 'settled' };
    setFocusedSessionId(address.sessionId, address.serverId);
    markSessionAttentionSettled(address);
    await Promise.resolve();
    expect(navigated).toEqual([]);
});
it('stays on an item answered in the Needs you detail pane, and moves on after its Settle while it is open', async () => {
    const navigated = recordNavigation();
    const pane = { serverId: 'home', sessionId: 'in-pane' };
    const opened: unknown[] = [];
    const hook = await renderHook(() => useNeedsYouPane({ kind: 'session', serverId: pane.serverId, id: pane.sessionId }, focus => { opened.push(focus); }));
    markSessionPendingAnswer(pane, 'request');
    await Promise.resolve();
    expect(navigated).toEqual([]);
    markSessionAttentionSettled({ serverId: 'home', sessionId: 'elsewhere' });
    markSessionAttentionSettled(pane);
    await Promise.resolve();
    expect(navigated).toEqual([{ excluding: pane, afterSettle: true, openItem: expect.any(Function) }]);
    const next = { kind: 'session', serverId: 'home', id: 'next' } as const;
    navigated[0]!.openItem!(next);
    expect(opened).toEqual([next]);
    await hook.unmount();
    markSessionAttentionSettled(pane);
    await Promise.resolve();
    expect(navigated).toHaveLength(1);
});
