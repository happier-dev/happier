import { afterEach, expect, it } from 'vitest';
import { renderHook } from '@/dev/testkit';
import { markSessionAttentionSettled, markSessionPendingAnswer, registerPendingNavigationRuntime, useNeedsYouPaneSession } from './pendingNavigationRuntime';
import { setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
let unregister: (() => void) | undefined;
afterEach(() => { unregister?.(); setFocusedSessionId(null); });
function recordNavigation(): unknown[] {
    const navigated: unknown[] = [];
    unregister = registerPendingNavigationRuntime(async options => {
        navigated.push(options.excluding);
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
it('moves Inbox → Needs you on to its next item after an answer there', async () => {
    const navigated = recordNavigation();
    const address = { serverId: 'home', sessionId: 'answered' };
    markSessionPendingAnswer(address, 'request', 'needs_you');
    await Promise.resolve();
    expect(navigated).toEqual([address]);
});
it('keeps the page where the open Session was settled', async () => {
    const navigated = recordNavigation();
    const address = { serverId: 'home', sessionId: 'settled' };
    setFocusedSessionId(address.sessionId, address.serverId);
    markSessionAttentionSettled(address);
    await Promise.resolve();
    expect(navigated).toEqual([]);
});
it('moves on after an answer or Settle in the Needs you detail pane, and only for its Session while it is open', async () => {
    const navigated = recordNavigation();
    const pane = { serverId: 'home', sessionId: 'in-pane' };
    const other = { serverId: 'home', sessionId: 'elsewhere' };
    const hook = await renderHook(() => useNeedsYouPaneSession(pane));
    markSessionPendingAnswer(pane, 'request');
    markSessionAttentionSettled(pane);
    markSessionAttentionSettled(other);
    await Promise.resolve();
    expect(navigated).toEqual([pane, pane]);
    await hook.unmount();
    markSessionAttentionSettled(pane);
    await Promise.resolve();
    expect(navigated).toEqual([pane, pane]);
});
