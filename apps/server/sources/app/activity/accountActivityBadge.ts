import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import {
    resolveEffectiveSessionAccessWhere,
    resolveSessionCollectiveAccessSnapshotsInTx,
} from "@/app/session/access/sessionAccessWhere";
import {
    countAccountPersonalAttentionRowsForAccountsInTx,
    type SessionPersonalAttentionAccountAdmission,
} from "@/app/session/personal/queries";
import { teamReachAuthentication, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";

/**
 * Count viewer-private Session and first-class Discussion attention for
 * an alert on a background device, deduplicating counted Session anchors.
 *
 * The number says only that something waits, so a Team counts for its active
 * members whatever sign-in it accepts.
 */
export async function computeAccountActivityBadgeCounts(
    accountIds: ReadonlyArray<string>,
): Promise<Map<string, number>> {
    return await computeAccountActivityBadgeCountsForAuthentication(
        accountIds,
        teamReachAuthentication(),
    );
}

/** Request-bound badge snapshot using that request's exact verified credential evidence. */
export async function computeAuthenticatedAccountActivityBadgeCount(
    accountId: string,
    authentication: SessionAccessAuthentication,
): Promise<number> {
    return (await computeAccountActivityBadgeCountsForAuthentication(
        [accountId],
        authentication,
    )).get(accountId) ?? 0;
}

async function computeAccountActivityBadgeCountsForAuthentication(
    accountIds: ReadonlyArray<string>,
    authentication: SessionAccessAuthentication,
): Promise<Map<string, number>> {
    return await inReadSnapshot(async (tx) => await computeAccountActivityBadgeCountsInTx(tx, accountIds, authentication));
}

/**
 * The counting owner itself, for a caller that already holds the transaction the
 * count must be consistent with.
 */
export async function computeAccountActivityBadgeCountsInTx(
    tx: Tx,
    accountIds: ReadonlyArray<string>,
    authentication: SessionAccessAuthentication,
): Promise<Map<string, number>> {
    const ids = [...new Set(accountIds.filter(id => id.trim().length > 0))];
    const counts = new Map(ids.map((accountId) => [accountId, 0]));
    if (ids.length === 0) return counts;

    const activeAccountIds: string[] = [];
    for (const idChunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 3 })) {
        const activeAccounts = await tx.account.findMany({
            where: { id: { in: [...idChunk] }, status: "active" },
            select: { id: true },
        });
        for (const account of activeAccounts) activeAccountIds.push(account.id);
    }
    if (activeAccountIds.length === 0) return counts;

    // One batch is one credential context, so its memberships and Team
    // qualification are read once per portable chunk instead of once per Account below.
    const collectiveAccessSnapshots = new Map<
        string,
        Awaited<ReturnType<typeof resolveSessionCollectiveAccessSnapshotsInTx>> extends ReadonlyMap<string, infer T> ? T : never
    >();
    for (const activeIdChunk of portableQueryChunks({ values: activeAccountIds, bindingsPerValue: 1, fixedBindings: 5 })) {
        const chunkSnapshots = await resolveSessionCollectiveAccessSnapshotsInTx(tx, {
            accountIds: activeIdChunk,
            authentication,
        });
        for (const [accountId, snapshot] of chunkSnapshots) {
            collectiveAccessSnapshots.set(accountId, snapshot);
        }
    }
    const admissions: SessionPersonalAttentionAccountAdmission[] = [];
    for (const accountId of activeAccountIds) {
        const collectiveAccessSnapshot = collectiveAccessSnapshots.get(accountId);
        const access = await resolveEffectiveSessionAccessWhere({
            tx,
            accountId,
            capability: "readTranscript",
            mode: "effective_access_v1",
            authentication,
            collectiveAccessSnapshot: collectiveAccessSnapshot
                ? { ...collectiveAccessSnapshot, accountActive: true }
                : { accountId, accountActive: true, memberships: [], qualifiedTeamIds: new Set() },
        });
        admissions.push({
            accountId,
            accessWhere: access.where,
            qualifiedTeamIds: access.qualifiedTeamIds,
        });
    }

    const grouped = await countAccountPersonalAttentionRowsForAccountsInTx(tx, {
        admissions,
        authentication,
    });
    for (const accountId of activeAccountIds) {
        counts.set(accountId, grouped.get(accountId) ?? 0);
    }
    return counts;
}
