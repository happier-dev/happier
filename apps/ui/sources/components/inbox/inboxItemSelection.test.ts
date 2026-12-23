import { describe, expect, it } from 'vitest';
import type { InboxItem } from './inboxItems';
import { selectInboxItemsForView } from './inboxItemSelection';

function item(key: string, type: InboxItem['type'], focus: InboxItem['focus']): InboxItem {
    return { key, type, focus, view: 'needs_you', producer: 'live', title: key, context: null,
        createdAt: 1, read: false, source: { kind: focus.kind, serverId: focus.serverId, id: focus.id }, pageRoute: '/inbox' };
}

describe('Inbox view queue', () => {
    it('keeps the Inbox reading order while excluding only the exact current Session', () => {
        const current = item('current', 'approval', { kind: 'session', serverId: 'home', id: 'same' });
        const other = item('other', 'blocked', { kind: 'session', serverId: 'other', id: 'same' });
        const approval = item('approval', 'approval', { kind: 'approval', serverId: 'home', id: 'artifact' });
        const update = { ...item('update', 'update', { kind: 'notice', serverId: 'home', id: 'news' }), view: 'updates' as const };
        expect(selectInboxItemsForView([other, current, update, approval], 'needs_you', { serverId: 'home', sessionId: 'same' }))
            .toEqual([approval, other]);
    });

    it('leaves out the approvals the Session on screen already shows, by their id', () => {
        const shown = item('Delete session', 'approval', { kind: 'approval', serverId: 'home', id: 'shown' });
        const elsewhere = item('Delete session', 'approval', { kind: 'approval', serverId: 'home', id: 'elsewhere' });
        expect(selectInboxItemsForView([shown, elsewhere], 'needs_you', { serverId: 'home', sessionId: 'same' }, new Set(['shown'])))
            .toEqual([elsewhere]);
    });
});
