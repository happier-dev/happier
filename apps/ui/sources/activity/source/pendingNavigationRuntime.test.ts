import { afterEach, expect, it } from 'vitest';
import { renderHook } from '@/dev/testkit';
import { markInboxItemDecided, markSessionAttentionSettled, markSessionPendingAnswer, registerPendingNavigationRuntime, useNeedsYouPane, type PendingNavigationInvocation } from './pendingNavigationRuntime';
import { setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
let unregister: (() => void) | undefined;
afterEach(() => { unregister?.(); setFocusedSessionId(null); });
function recordNavigation(): unknown[] {
    const navigated: unknown[] = [];
    unregister = registerPendingNavigationRuntime(async options => {
        navigated.push(options.excludingAnsweredRequests ?? options.excluding);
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
    expect(navigated).toEqual([{ address, occurrences: [{ ...address, requestId: 'request' }] }]);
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
    const hook = await renderHook(() => useNeedsYouPane({ kind: 'session', serverId: pane.serverId, id: pane.sessionId }, () => {}));
    markSessionPendingAnswer(pane, 'request');
    markSessionAttentionSettled(pane);
    markSessionAttentionSettled(other);
    await Promise.resolve();
    expect(navigated).toEqual([{ address: pane, occurrences: [{ ...pane, requestId: 'request' }] }, pane]);
    await hook.unmount();
    markSessionAttentionSettled(pane);
    await Promise.resolve();
    expect(navigated).toEqual([{ address: pane, occurrences: [{ ...pane, requestId: 'request' }] }, pane]);
});

it('opens the next row in the Needs you pane itself, by the same rule for a Session answer and an action approval', async () => {
    const invocations: PendingNavigationInvocation[] = [];
    unregister = registerPendingNavigationRuntime(async options => { invocations.push(options); return { status: 'opened' }; });
    const opened: unknown[] = [];
    const approval = { kind: 'approval', serverId: 'home', id: 'artifact' } as const;
    const next = { kind: 'session', serverId: 'home', id: 'next' } as const;
    const hook = await renderHook(() => useNeedsYouPane(approval, focus => { opened.push(focus); }));
    markInboxItemDecided({ kind: 'approval', serverId: 'home', id: 'other-artifact' });
    markInboxItemDecided(approval);
    await Promise.resolve();
    expect(invocations).toEqual([{ excluding: null, excludingItem: approval, afterAnswer: true, openItem: expect.any(Function) }]);
    invocations[0]!.openItem!(next);
    expect(opened).toEqual([next]);
    await hook.unmount();
    // A list answer still leaves for the next item's page; only the pane opens rows in place.
    markSessionPendingAnswer({ serverId: 'home', sessionId: 'listed' }, 'request', 'needs_you');
    markInboxItemDecided(approval);
    await Promise.resolve();
    expect(invocations.slice(1)).toEqual([{ excluding: null, excludingAnsweredRequests: {
        address: { serverId: 'home', sessionId: 'listed' }, occurrences: [{ serverId: 'home', sessionId: 'listed', requestId: 'request' }],
    }, afterAnswer: true }]);
});
