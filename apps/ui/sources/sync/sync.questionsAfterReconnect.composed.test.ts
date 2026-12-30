// Load the Account fixture before modules that depend on its platform boundaries.
import { type SyncAccountChangeWakeSchedulingHarness, account, changesResponse, jsonResponse, restoreTestAccount, sockets, syncRuntime } from './accountChangeCatchUpTestFixture';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

const ID = 'asking-session';
const TURNS = `/v1/sessions/${ID}/turns`;
const noTurns = () => Response.json({ error: 'not_found' }, { status: 404 });
const question = (createdAt: number) => ({
    tool: 'AskUserQuestion', kind: 'user_action', turnId: `turn-${createdAt}`, createdAt,
    arguments: { questions: [{ question: 'When should it go out?', header: 'Time', options: [{ label: 'Today' }, { label: 'Tomorrow' }] }] },
});

/** The Session as the Home holds it while these questions wait. */
function asking(version: number, requests: Readonly<Record<string, ReturnType<typeof question>>>) {
    return SessionCurrentProjectionRecordV1Schema.parse({
        ...createPlainSessionCurrentProjectionRecordFixture({ id: ID, active: true, activeAt: Date.now(), agentStateVersion: version }),
        viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] } }),
        agentState: JSON.stringify({ controlledByUser: false, requests, completedRequests: {} }),
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: Object.keys(requests).length,
        pendingRequestObservedAt: version,
    });
}

const socket = () => {
    const current = sockets.findLast(candidate => candidate.listeners('connect').length > 0);
    if (!current) throw new Error('Expected Account socket');
    return current;
};
async function connect() {
    socket().connect();
    await vi.waitFor(() => expect(sockets.at(-1)?.connected).toBe(true));
    await (syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness).resumeInFlight;
}
function disconnect() {
    socket().connected = false;
    for (const listener of socket().listeners('disconnect')) listener('transport close');
}

let release: (() => void | Promise<void>) | undefined;
afterEach(async () => { await release?.(); release = undefined; });

it('reads a row\'s questions again once the Home is back, when the first read failed while it was away', async () => {
    let away = false;
    let reads = 0;
    const session = asking(2, { ask_1: question(1_000) });
    await restoreTestAccount({ connectedSocket: true, runtimeRequest: path => {
        if (path === TURNS) return noTurns();
        if (path !== `/v2/sessions/${ID}`) return undefined;
        reads += 1;
        return away ? Response.json({ error: 'unavailable' }, { status: 503 }) : jsonResponse({ session });
    } });
    await connect();
    const serverId = account!.serverId;
    const { usePendingRequestDetails } = await import('@/hooks/inbox/usePendingRequestDetails');
    away = true;
    const key = JSON.stringify([[serverId, ID, 'revision-1']]);
    const hook = await renderHook(() => usePendingRequestDetails(key));
    release = () => hook.unmount();
    const result = () => [...hook.getCurrent().values()][0]?.result;
    await vi.waitFor(() => expect(result()?.kind).toBe('unavailable'));

    await act(async () => { disconnect(); away = false; await connect(); });
    await vi.waitFor(() => expect(result()).toMatchObject({ kind: 'available', requests: [{ id: 'ask_1' }] }));

    // Questions that are already there come with the changes catch-up, not with a second read.
    const held = reads;
    const shown = result();
    await act(async () => { disconnect(); await connect(); });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(result()).toBe(shown);
    expect(reads).toBe(held);
});

it('announces the questions asked while the App was disconnected, once', async () => {
    let session = asking(2, { waiting: question(1_000) });
    let cursor = 1;
    await restoreTestAccount({ connectedSocket: true, runtimeRequest: path => path === TURNS ? noTurns()
        : path === `/v2/sessions/${ID}` ? jsonResponse({ session, observationCursor: cursor }) : undefined });
    changesResponse.mockImplementation(async ({ url }: { url: string }) => {
        const after = Number(new URL(url).searchParams.get('after'));
        return { nextCursor: Math.max(after, cursor), changes: after < cursor
            ? [{ cursor, changedAt: cursor, kind: 'session', entityId: ID, hint: { agentStateVersion: session.agentStateVersion } }] : [] };
    });
    await connect();
    const serverId = account!.serverId;
    await (syncRuntime as unknown as { refreshListedSessionRows(home: string, ids: readonly string[]): Promise<void> })
        .refreshListedSessionRows(serverId, [ID]);
    const { subscribeActivityLocalNotifications } = await import('@/activity/notifications/runtime/activityLocalNotificationBus');
    const heard: unknown[] = [];
    release = subscribeActivityLocalNotifications(event => {
        if (event.kind === 'agent-request') heard.push([event.address.sessionId, event.requestId, event.event]);
    });

    // A gap in which nothing is asked says nothing about the question that already waited.
    disconnect();
    await connect();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(heard).toEqual([]);

    disconnect();
    session = asking(3, { waiting: question(1_000), missed: question(Date.now() + 1) });
    cursor = 2;
    await connect();
    await vi.waitFor(() => expect(heard).toEqual([[ID, 'missed', 'user_action_required']]));

    disconnect();
    await connect();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(heard).toHaveLength(1);
});
