import type { DiscussionRepositoryAttentionEntry } from '@/sync/ops/discussions/discussionRepository';
import { readGiverAnswer, readOpenedAskedRequest } from '@/sync/domains/discussions/discussionAskedRequests';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { inboxItemViewV1, type InboxItemTypeV1, type InboxItemViewV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { PluginSessionInboxRowV1 } from '@happier-dev/protocol/plugins/contributions/ui/sessionInbox';
import type { PluginContextualResourceBinding } from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import type { PluginDeclarativeButtonV1 } from '@happier-dev/protocol/plugins/contributions/declarativeButtonsV1';
import type { PluginDeclarativeProjectedActionBindingV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeProjectedModelV1';

/** Host presentation over row intent and the current target Action catalog. */
export type InboxPluginSessionControl = Readonly<{
    id: string;
    label: string;
    effect: PluginDeclarativeButtonV1['effect'];
    action?: PluginDeclarativeProjectedActionBindingV1;
}>;

export type InboxPluginSessionRow = Readonly<{
    key: string;
    pluginId: string;
    indexResourceId: string;
    row: PluginSessionInboxRowV1;
    controls?: readonly InboxPluginSessionControl[];
    /** Supplied only by the admitted Resource owner, never serialized from a plugin row. */
    detailBinding?: PluginContextualResourceBinding;
}>;

export type InboxDiscussionSource = Readonly<{
    scope: ServerAccountScope;
    entries: readonly DiscussionRepositoryAttentionEntry[];
    /** Exact-Home names from the existing batched Session title projection. */
    sessionDisplayNames?: ReadonlyMap<string, string | null>;
    /** Names from the scoped canonical Artifact header projection. */
    docDisplayNames?: ReadonlyMap<string, string | null>;
    /** The Task's own name for a Discussion that is its comments, by Discussion id. */
    taskDisplayNames?: ReadonlyMap<string, string | null>;
}>;

export type InboxItemView = InboxItemViewV1;
export type InboxItemType = InboxItemTypeV1;

export const inboxItemView = inboxItemViewV1;

/**
 * Shared source admission; the badge needs neither thread reads nor row display joins. A Discussion's plain
 * updates are one entry, its newest message: the read cursor is per Discussion, so reading that one reads the
 * older ones too. Mentions and decisions each keep their own.
 */
export function* admittedInboxDiscussionOccurrences(source: InboxDiscussionSource) {
    for (const { discussion, occurrences, answeredAskedRequestIds } of source.entries) {
        if (discussion.archivedAt !== null || !discussion.keyReadiness) continue;
        let newest: (typeof occurrences)[number] | undefined;
        let newMessageCount = 0;
        const answeredIds = answeredAskedRequestIds ? new Set(answeredAskedRequestIds) : null;
        let askedMessageIds: Set<string> | undefined;
        for (const occurrence of occurrences) {
            const { message } = occurrence;
            if (message.content === null || message.discussionId !== discussion.id
                || message.messageRef.discussion.serverId !== source.scope.serverId
                || message.messageRef.discussion.discussionId !== discussion.id) continue;
            const askedRequest = readOpenedAskedRequest(message, source.scope.accountId);
            if (askedRequest) {
                if (askedMessageIds?.has(message.id) || message.seq <= (discussion.lastReadSeq ?? 0)
                    || answeredIds?.has(message.id)) continue;
                (askedMessageIds ??= new Set()).add(message.id);
                yield { discussion, message, type: 'decision' as const, newMessageCount: 1, askedRequest };
                continue;
            }
            if (occurrence.type !== 'update') {
                yield { discussion, ...occurrence, newMessageCount: 1, askedRequest: null };
                continue;
            }
            // The question itself already says that it was answered, and by whom.
            if (readGiverAnswer(message) !== null) continue;
            if (discussion.lastReadSeq === null || message.seq > discussion.lastReadSeq) newMessageCount += 1;
            if (!newest || message.seq > newest.message.seq) newest = occurrence;
        }
        if (newest) yield { discussion, ...newest, newMessageCount, askedRequest: null };
    }
}
