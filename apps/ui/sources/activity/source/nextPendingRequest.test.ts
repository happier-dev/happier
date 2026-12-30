import { describe, expect, it } from 'vitest';
import type { InboxItem } from '@/components/inbox/inboxItems';
import type { ActivityAttentionSource } from './activityAttentionSourceTypes';
import { nextPendingRequest, selectNextPendingInboxItems } from './nextPendingRequest';
import type { InboxActionOperationEntry } from '@/sync/domains/actionOperations/actionOperationSelectors';

const source: ActivityAttentionSource = { isDataReady: true, activeServerId: 'home', sessionsById: {},
    sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {},
    sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {} };
function item(id: string, type: InboxItem['type'], focus: InboxItem['focus']): InboxItem {
    return { key: id, type, focus, view: 'needs_you', producer: 'live', title: id, context: null,
        createdAt: 1, read: false, source: { kind: focus.kind, serverId: focus.serverId, id: focus.id },
        pageRoute: `/inbox/${id}` };
}

function nextFromInbox(params: Parameters<typeof nextPendingRequest>[0] & Parameters<typeof selectNextPendingInboxItems>[1]) {
    const items = selectNextPendingInboxItems(params.inbox.items, params);
    return nextPendingRequest({ ...params, inbox: { ...params.inbox, items } });
}

describe('Next through the Inbox Needs you queue', () => {
    it('uses Inbox group order for non-request attention, excludes only the exact current Session, and omits Updates', async () => {
        const current = item('current', 'approval', { kind: 'session', serverId: 'home', id: 'same' });
        const otherHome = item('blocked', 'blocked', { kind: 'session', serverId: 'other', id: 'same' });
        const approval = item('approval', 'approval', { kind: 'approval', serverId: 'home', id: 'artifact' });
        const update = { ...item('update', 'update', { kind: 'notice', serverId: 'home', id: 'news' }), view: 'updates' as const };
        const inbox = { items: [current, approval, otherHome, update], actionOperationEntries: [] };
        expect(await nextFromInbox({ source, nowMs: 1, inbox, excluding: { serverId: 'home', sessionId: 'same' } }))
            .toMatchObject({ kind: 'item', item: approval });
        expect(await nextFromInbox({ source, nowMs: 1, inbox: { ...inbox, items: [current, otherHome, update] },
            excluding: { serverId: 'home', sessionId: 'same' } }))
            .toMatchObject({ kind: 'item', item: otherHome });
        expect(await nextFromInbox({ source, nowMs: 1, inbox: { ...inbox, items: [current, update] },
            excluding: { serverId: 'home', sessionId: 'same' } })).toEqual({ kind: 'none' });
    });

    it('skips the item just decided while its owner still reads it as waiting', async () => {
        const decided = item('decided', 'approval', { kind: 'approval', serverId: 'home', id: 'decided' });
        const next = item('next', 'approval', { kind: 'approval', serverId: 'home', id: 'next' });
        const inbox = { items: [decided, next], actionOperationEntries: [] };
        expect(await nextFromInbox({ source, nowMs: 1, inbox, excludingItem: decided.focus }))
            .toMatchObject({ kind: 'item', item: next });
        expect(await nextFromInbox({ source, nowMs: 1, inbox: { ...inbox, items: [decided] }, excludingItem: decided.focus }))
            .toEqual({ kind: 'none' });
    });

    it('reaches operation cards after the ordered Inbox rows and retains their source order', async () => {
        const entry: InboxActionOperationEntry = { reason: 'failed', operation: { serverId: 'home', observation: 'available',
            isUnavailableProjection: false, snapshot: { version: 1, operationId: 'first', revision: 1, actionId: 'session.spawn_new',
                state: 'failed', scope: { accountId: 'owner', machineId: 'machine' }, title: 'Create Session',
                createdAt: 100, cancellation: 'unsupported' } } };
        const later: InboxActionOperationEntry = { ...entry, operation: { ...entry.operation,
            snapshot: { ...entry.operation.snapshot, operationId: 'later', createdAt: 200 } } };
        const blocked = item('blocked', 'blocked', { kind: 'session', serverId: 'home', id: 'blocked' });
        const inbox = { items: [blocked], actionOperationEntries: [entry, later] };
        expect(await nextFromInbox({ source, nowMs: 1, inbox })).toMatchObject({ kind: 'item', item: blocked });
        expect(await nextFromInbox({ source, nowMs: 1, inbox, excluding: { serverId: 'home', sessionId: 'blocked' } }))
            .toMatchObject({ kind: 'operation', entry });
    });
});
