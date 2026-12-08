import { DISCUSSION_CHANGE_HINT_V1, DISCUSSION_READ_STATE_CHANGE_HINT_V1, DISCUSSION_SETTINGS_CHANGE_HINT_V1, type DiscussionChangeHintV1 } from '@happier-dev/protocol/discussions';
import { assertAccountChangePublicationAudienceInTx, beforeAccountChangePublication, markAccountsChanged, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import { scheduleAccountActivityBadgeRefresh } from '@/app/activity/refreshAccountActivityBadgePushes';
import { afterTx, getTransactionContext, type Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDiscussionAudienceInTx, resolveDiscussionAudiencesInTx } from './access';
import { notifyDiscussionHumanPresenceAccessChanged } from '@/app/session/humanPresence/sessionHumanPresenceService';

interface DiscussionChangePublicationTxState {
    resolvedAudiences: Map<string, readonly string[]>;
    pendingRecheckDiscussionIds: Set<string>;
    recheckRegistered: boolean;
    pendingPresenceAccessChangedIds: Set<string>;
    presenceNotifyRegistered: boolean;
}

const discussionChangePublicationSymbol = Symbol('discussion-change-publication');
type DiscussionPublicationTxContext = { [discussionChangePublicationSymbol]?: DiscussionChangePublicationTxState };

function readDiscussionChangeTxState(tx: Tx): DiscussionChangePublicationTxState | null {
    const context = getTransactionContext(tx, { optional: true }) as DiscussionPublicationTxContext | undefined;
    if (!context) return null;
    return context[discussionChangePublicationSymbol] ??= {
        resolvedAudiences: new Map(),
        pendingRecheckDiscussionIds: new Set(),
        recheckRegistered: false,
        pendingPresenceAccessChangedIds: new Set(),
        presenceNotifyRegistered: false,
    };
}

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
    const txState = readDiscussionChangeTxState(input.tx);
    if (input.accessChanged) {
        txState?.resolvedAudiences.delete(input.discussionId);
    }
    let audience = input.audienceAccountIds;
    if (audience === undefined) {
        const cached = !input.accessChanged ? txState?.resolvedAudiences.get(input.discussionId) : undefined;
        if (cached !== undefined) {
            audience = cached;
        } else {
            audience = await resolveDiscussionAudienceInTx(input.tx, input.discussionId);
            txState?.resolvedAudiences.set(input.discussionId, audience);
        }
    } else if (!input.accessChanged) {
        txState?.resolvedAudiences.set(input.discussionId, audience);
    }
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
    const txState = readDiscussionChangeTxState(tx);
    if (accessChanged && txState) {
        for (const discussionId of discussionIds) txState.resolvedAudiences.delete(discussionId);
    }
    // SQLite's BEGIN IMMEDIATE single writer prevents concurrent audience expansion during a TX.
    if (!options?.skipPublicationAudienceRecheck && getDbProviderFromEnv(process.env, 'postgres') !== 'sqlite') {
        if (txState) {
            for (const discussionId of discussionIds) txState.pendingRecheckDiscussionIds.add(discussionId);
            if (!txState.recheckRegistered) {
                txState.recheckRegistered = true;
                beforeAccountChangePublication(tx, [...audiences.values()].flat(), async publicationTx => {
                    const current = await resolveDiscussionAudiencesInTx(publicationTx, [...txState.pendingRecheckDiscussionIds]);
                    assertAccountChangePublicationAudienceInTx(publicationTx, [...current.values()].flat());
                });
            }
        } else {
            beforeAccountChangePublication(tx, [...audiences.values()].flat(), async publicationTx => {
                const current = await resolveDiscussionAudiencesInTx(publicationTx, discussionIds);
                assertAccountChangePublicationAudienceInTx(publicationTx, [...current.values()].flat());
            });
        }
    }
    const cursors: AccountChangePublication[] = [];
    for (const [discussionId, accountIds] of audiences) {
        for (const publication of await markAccountsChanged(tx, {
            accountIds, kind: 'discussion', entityId: discussionId, hint,
        })) cursors.push(publication);
        if (accessChanged) {
            if (txState) {
                txState.pendingPresenceAccessChangedIds.add(discussionId);
                if (!txState.presenceNotifyRegistered) {
                    txState.presenceNotifyRegistered = true;
                    afterTx(tx, () => {
                        for (const id of txState.pendingPresenceAccessChangedIds) {
                            notifyDiscussionHumanPresenceAccessChanged({ discussionId: id });
                        }
                    });
                }
            } else {
                afterTx(tx, () => { notifyDiscussionHumanPresenceAccessChanged({ discussionId }); });
            }
        }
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
