import { DISCUSSION_CHANGE_HINT_V1, DISCUSSION_READ_STATE_CHANGE_HINT_V1, DISCUSSION_SETTINGS_CHANGE_HINT_V1, type DiscussionChangeHintV1 } from '@happier-dev/protocol/discussions';
import { assertAccountChangePublicationAudienceInTx, beforeAccountChangePublication, markAccountsChanged, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import { scheduleAccountActivityBadgeRefresh } from '@/app/activity/refreshAccountActivityBadgePushes';
import { afterTx, type Tx } from '@/storage/inTx';
import { resolveDiscussionAudienceInTx, resolveDiscussionAudiencesInTx } from './access';
import { notifyDiscussionHumanPresenceAccessChanged } from '@/app/session/humanPresence/sessionHumanPresenceService';

type DiscussionReaderPublicationInput = Readonly<{
    tx: Tx; discussionId: string; additionalAccountIds?: readonly string[]; accessChanged?: boolean; messageSeq?: number; settingsChanged?: true;
    appendedMessageSeq?: number;
    audienceAccountIds?: readonly string[];
    skipPublicationAudienceRecheck?: boolean;
}>;

/** First-class invalidation reaches the current resource audience after commit. */
export async function markDiscussionReadersChangedInTx(input: DiscussionReaderPublicationInput): Promise<AccountChangePublication[]> {
    return (await captureDiscussionReaderPublicationInTx(input)).cursors;
}

/** Capture access evidence separately from recipients of the change notification. */
export async function captureDiscussionReaderPublicationInTx(input: DiscussionReaderPublicationInput): Promise<Readonly<{
    audienceAccountIds: readonly string[];
    cursors: AccountChangePublication[];
}>> {
    const audience = input.audienceAccountIds ?? await resolveDiscussionAudienceInTx(input.tx, input.discussionId);
    const base = input.settingsChanged ? DISCUSSION_SETTINGS_CHANGE_HINT_V1 : DISCUSSION_CHANGE_HINT_V1;
    const messageSeq = input.appendedMessageSeq ?? input.messageSeq;
    const hint: DiscussionChangeHintV1 = messageSeq === undefined ? base : {
        ...base,
        messageChanges: { latestSeq: messageSeq, ...(input.appendedMessageSeq === undefined ? {} : { append: true }), previousResourceCursor: 0, previous: [] },
    };
    const cursors = await markDiscussionAudiencesChangedInTx(input.tx,
        new Map([[input.discussionId, [...audience, ...input.additionalAccountIds ?? []]]]), input.accessChanged, hint,
        input.skipPublicationAudienceRecheck ? { skipPublicationAudienceRecheck: true } : undefined);
    return { audienceAccountIds: audience, cursors };
}

/** Revalidate the current audiences together at the terminal Account publication boundary. */
export async function markDiscussionAudiencesChangedInTx(
    tx: Tx, audiences: ReadonlyMap<string, readonly string[]>, accessChanged?: boolean,
    hint: DiscussionChangeHintV1 = DISCUSSION_CHANGE_HINT_V1,
    options?: Readonly<{ skipPublicationAudienceRecheck?: boolean }>,
): Promise<AccountChangePublication[]> {
    if (audiences.size === 0) return [];
    const discussionIds = [...audiences.keys()];
    if (!options?.skipPublicationAudienceRecheck) {
        beforeAccountChangePublication(tx, [...audiences.values()].flat(), async publicationTx => {
            const current = await resolveDiscussionAudiencesInTx(publicationTx, discussionIds);
            assertAccountChangePublicationAudienceInTx(publicationTx, [...current.values()].flat());
        });
    }
    const cursors: AccountChangePublication[] = [];
    for (const [discussionId, accountIds] of audiences) {
        for (const publication of await markAccountsChanged(tx, {
            accountIds, kind: 'discussion', entityId: discussionId, hint,
        })) cursors.push(publication);
        if (accessChanged) afterTx(tx, () => { notifyDiscussionHumanPresenceAccessChanged({ discussionId }); });
    }
    return cursors;
}

/** A private cursor update never reveals another person's progress. */
export async function markDiscussionPrivateReaderChangedInTx(input: Readonly<{
    tx: Tx; discussionId: string; accountId: string;
}>): Promise<void> {
    await markAccountsChanged(input.tx, { accountIds: [input.accountId], kind: 'discussion', entityId: input.discussionId, hint: DISCUSSION_READ_STATE_CHANGE_HINT_V1 });
}

/** Badge policy remains at the Account activity owner; Discussion adds no notifier. */
export function scheduleDiscussionBadgeRefreshInTx(input: Readonly<{
    tx: Tx; accountIds: readonly string[];
}>): void {
    afterTx(input.tx, () => { scheduleAccountActivityBadgeRefresh({ badgeAttentionChanged: true, accountIds: [...input.accountIds] }); });
}

export function scheduleDiscussionReaderBadgeRefreshInTx(input: Readonly<{ tx: Tx; accountId: string }>): void {
    scheduleDiscussionBadgeRefreshInTx({ tx: input.tx, accountIds: [input.accountId] });
}
