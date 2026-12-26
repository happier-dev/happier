import type { InboxItem, InboxItemView } from './inboxItems';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';

/** The reading order shared by the Inbox and every consumer of its Needs you queue. */
export const INBOX_NEEDS_YOU_GROUPS = ['approval', 'decision', 'blocked', 'alert'] as const;
export type InboxNeedsYouGroup = typeof INBOX_NEEDS_YOU_GROUPS[number];
const INBOX_ALERT_SOURCES: ReadonlySet<string> = new Set(['account_notice', 'managed_machine']);

export function inboxNeedsYouGroupOf(item: Pick<InboxItem, 'type' | 'source' | 'view'>): InboxNeedsYouGroup | null {
    if (item.type === 'approval' || item.type === 'decision') return item.type;
    if (item.type === 'update' && item.view === 'needs_you') return 'alert';
    if (item.type !== 'blocked') return null;
    return INBOX_ALERT_SOURCES.has(item.source.kind) ? 'alert' : 'blocked';
}

/** `excluding` is the Session on screen, `onScreenApprovalIds` the open approvals its composer shows. */
export function selectInboxItemsForView(items: readonly InboxItem[], view: InboxItemView, excluding?: SessionAddress | null,
    onScreenApprovalIds?: ReadonlySet<string>): readonly InboxItem[] {
    const selected = items.filter(item => item.view === view && !(item.focus.kind === 'session'
        && areSessionAddressesEqual({ serverId: item.focus.serverId, sessionId: item.focus.id }, excluding))
        && !(item.focus.kind === 'approval' && onScreenApprovalIds?.has(item.focus.id)));
    return view === 'needs_you'
        ? INBOX_NEEDS_YOU_GROUPS.flatMap(group => selected.filter(item => inboxNeedsYouGroupOf(item) === group))
        : selected.sort((left, right) => right.createdAt - left.createdAt);
}
