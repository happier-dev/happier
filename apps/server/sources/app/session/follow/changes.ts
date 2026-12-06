import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID, buildSessionFollowChangeHintV1, buildSessionFollowReceiverChangeEntityIdV1 } from '@happier-dev/protocol/sessions/follow/changes';
import { ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID } from '@happier-dev/protocol/sessions/follow/accountActivityDeliveryPresenceV1';
import { markAccountChanged, markAccountProjectionChanges, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import { scheduleAccountActivityBadgeRefresh } from "@/app/activity/refreshAccountActivityBadgePushes";
import { afterTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

export type WorkflowRunFollowAudience = Readonly<{
    accountFollowAccountIds: readonly string[];
    sessionFollowReceiverAccountIds: readonly string[];
}>;

/** Capture Follow audiences for Workflow Runs before deletion cascades their rows. */
export async function readWorkflowRunsFollowAudienceInTx(
    tx: Tx,
    runIds: readonly string[],
): Promise<WorkflowRunFollowAudience> {
    const uniqueRunIds = [...new Set(runIds)];
    if (uniqueRunIds.length === 0) return { accountFollowAccountIds: [], sessionFollowReceiverAccountIds: [] };
    const accountFollowAccountIds = new Set<string>();
    const sessionFollowReceiverAccountIds = new Set<string>();
    for (const ids of portableQueryChunks({ values: uniqueRunIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const accountFollows = await tx.accountSessionFollow.findMany({
            where: { sourceWorkflowRunId: { in: [...ids] } },
            select: { accountId: true },
        });
        for (const follow of accountFollows) accountFollowAccountIds.add(follow.accountId);
        const sessionFollowEdges = await tx.sessionFollowEdge.findMany({
            where: { sourceWorkflowRunId: { in: [...ids] }, relation: 'follower' },
            select: { destinationSession: { select: { accountId: true } } },
        });
        for (const edge of sessionFollowEdges) sessionFollowReceiverAccountIds.add(edge.destinationSession.accountId);
    }
    return {
        accountFollowAccountIds: [...accountFollowAccountIds].sort(),
        sessionFollowReceiverAccountIds: [...sessionFollowReceiverAccountIds].sort(),
    };
}

/** Publish canonical Follow invalidations after Workflow Run deletion. */
export async function publishDeletedWorkflowRunsFollowWakesInTx(
    tx: Tx,
    audience: WorkflowRunFollowAudience,
): Promise<void> {
    await markSessionFollowsChangedForAccountsInTx(tx, audience.accountFollowAccountIds);
    await markWorkflowFollowReceiversChangedInTx(tx, audience.sessionFollowReceiverAccountIds);
}

export async function markWorkflowFollowReceiversChangedInTx(tx: Tx, accountIds: readonly string[]): Promise<void> {
    const unique = [...new Set(accountIds)];
    if (unique.length === 0) return;
    if (unique.length === 1) {
        await markAccountChanged(tx, { accountId: unique[0], kind: 'account', entityId: ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID });
        return;
    }
    await markAccountProjectionChanges(tx, 'account', new Map([[ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID, unique]]));
}

/** Exact Follow demand has its own cursor-relative key, using the existing feed. */
export async function markSessionFollowReceiversChangedInTx(tx: Tx,
    recipientsBySession: ReadonlyMap<string, readonly string[]>): Promise<AccountChangePublication[]> {
    return markAccountProjectionChanges(tx, 'account', new Map([...recipientsBySession].map(([sessionId, recipients]) =>
        [buildSessionFollowReceiverChangeEntityIdV1(sessionId), recipients])));
}

/**
 * Set-form Follow invalidation for the exact affected Account set.
 *
 * Reuses the existing set-oriented AccountChange owner for cursors/wakes
 * (fixed statements regardless of set size), carrying the canonical Follow
 * hint in that same write. One badge schedule for the
 * whole set coalesces with per-Account schedules through the existing
 * coalescing owner, so closed devices converge without per-Account fanout.
 * The current consumer reloads the complete exact-Home Follow snapshot, so the
 * hint deliberately carries no per-Session or preference targeting vocabulary.
 */
export async function markSessionFollowsChangedForAccountsInTx(tx: Tx, accountIds: readonly string[]): Promise<AccountChangePublication[]> {
    const unique = [...new Set(accountIds)].filter(accountId => typeof accountId === 'string' && accountId.length > 0);
    if (unique.length === 0) return [];
    // The point writer publishes the singleton hint atomically and can run
    // inside an already-declared Account operation (for example a mute merge).
    // Multi-Account fanout retains the fixed-statement set publication path.
    const publications = unique.length === 1 ? [await markAccountChanged(tx, {
        accountId: unique[0],
        entityId: ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID,
        kind: 'account',
        hint: buildSessionFollowChangeHintV1(),
    })] : await markAccountProjectionChanges(tx, 'account',
        new Map([[ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID, unique]]), buildSessionFollowChangeHintV1());
    // Connected clients reread the snapshot above. Closed devices consume the
    // existing badge transport, after the relation/read-baseline commit.
    afterTx(tx, () => scheduleAccountActivityBadgeRefresh({ badgeAttentionChanged: true, accountIds: unique }));
    return publications;
}

/**
 * Coalesced private invalidation for the authenticated Account's own Follow
 * configuration.
 *
 * Delegates to the set form so there is one decision/implementation; the
 * current consumer reloads the complete exact-Home Follow snapshot, so the
 * hint deliberately carries no per-Session or preference targeting vocabulary.
 */
export async function markSessionFollowsChangedInTx(tx: Tx, input: Readonly<{
    accountId: string;
}>): Promise<AccountChangePublication> {
    const [publication] = await markSessionFollowsChangedForAccountsInTx(tx, [input.accountId]);
    if (!publication) throw new Error('Follow publication requires its Account recipient');
    return publication;
}
