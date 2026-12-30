import { comparePendingOccurrences, type PendingOccurrenceOrder, type PendingOccurrenceRank } from '@/activity/presentation/rankPendingOccurrences';
import type { InboxItem, InboxItemView } from './inboxItems';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';

/** The reading order shared by the Inbox and every consumer of its Needs you queue. */
export const INBOX_NEEDS_YOU_GROUPS = ['approval', 'decision', 'blocked', 'alert'] as const;
export type InboxNeedsYouGroup = typeof INBOX_NEEDS_YOU_GROUPS[number];
const INBOX_ALERT_SOURCES: ReadonlySet<string> = new Set(['account_notice', 'managed_machine']);

export function inboxNeedsYouGroupOf(item: Pick<InboxItem, 'type' | 'view'> & Readonly<{ source: Pick<InboxItem['source'], 'kind'> }>): InboxNeedsYouGroup | null {
    if (item.type === 'approval' || item.type === 'decision') return item.type;
    if (item.type === 'update' && item.view === 'needs_you') return 'alert';
    if (item.type !== 'blocked') return null;
    return INBOX_ALERT_SOURCES.has(item.source.kind) ? 'alert' : 'blocked';
}

type NeedsYouSectionKey = InboxNeedsYouGroup | 'oldest';

export function inboxNeedsYouSections(items: readonly InboxItem[], order?: PendingOccurrenceOrder):
    readonly Readonly<{ key: NeedsYouSectionKey; items: readonly InboxItem[] }>[] {
    const keys = order === 'oldest' ? ['approval', 'oldest'] as const : INBOX_NEEDS_YOU_GROUPS;
    return keys.map(key => ({ key, items: items.filter(item => {
        if (item.view !== 'needs_you') return false;
        const group = inboxNeedsYouGroupOf(item);
        return group !== null && (key === 'oldest' ? group !== 'approval' : group === key);
    }) })).filter(section => section.items.length > 0);
}

type NeedsYouRank = Readonly<{
    group: InboxNeedsYouGroup | null;
    serverId: string;
    sessionId: string;
}> & PendingOccurrenceRank;

export function compareInboxNeedsYouRanks(left: NeedsYouRank, right: NeedsYouRank, order?: PendingOccurrenceOrder): number {
    if (order !== 'oldest' && left.group !== right.group) {
        const sectionIndex = (group: InboxNeedsYouGroup | null) => group === null
            ? INBOX_NEEDS_YOU_GROUPS.length : INBOX_NEEDS_YOU_GROUPS.indexOf(group);
        return sectionIndex(left.group) - sectionIndex(right.group);
    }
    return comparePendingOccurrences(left, right, order);
}

export function inboxNeedsYouRank(item: InboxItem): NeedsYouRank {
    const group = inboxNeedsYouGroupOf(item);
    const rank = item.pending ?? { kind: group === 'approval' ? 'approval' : 'other',
        createdAt: item.focus.kind === 'session' || item.createdAt === 0 ? null : item.createdAt, requestId: item.source.id };
    return { ...rank, group, serverId: item.source.serverId, sessionId: item.focus.kind === 'session' ? item.focus.id : item.source.session?.sessionId ?? '' };
}

/** `excluding` is the Session on screen, `onScreenApprovalIds` the open approvals its composer shows. */
export function selectInboxItemsForView(items: readonly InboxItem[], view: InboxItemView, excluding?: SessionAddress | null,
    onScreenApprovalIds?: ReadonlySet<string>): readonly InboxItem[] {
    return items.filter(item => item.view === view && !(item.focus.kind === 'session'
        && areSessionAddressesEqual({ serverId: item.focus.serverId, sessionId: item.focus.id }, excluding))
        && !(item.focus.kind === 'approval' && onScreenApprovalIds?.has(item.focus.id)));
}
