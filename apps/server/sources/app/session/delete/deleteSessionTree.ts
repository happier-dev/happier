import { restoreWorkflowResultsForDeletedSessionInTx } from "@/app/workflows/workflowRunService";
import { refreshTeamCredentialUsageCountersInTx } from '@/app/teams/credentials/teamCredentialUsageCounters';
import { afterTx, type Tx } from '@/storage/inTx';
import { eventRouter } from '@/app/events/eventRouter';
import { noteUsageWritten } from '@/app/usage/counted/noteUsageWritten';
import { usageCountEventIdentitySelect } from '@/app/usage/counted/usageCountedSubject';
import type { Prisma } from '@prisma/client';
import { tombstoneFollowRulesForDeletedSessionsInTx } from '@/app/session/follow/accountFollowRuleService';
import { notifySessionHumanPresenceAccessChanged } from '../humanPresence/sessionHumanPresenceService';
import { notifySessionTranscriptMutationAfterCommit } from '../sessionTranscriptMutationObserver';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { invalidateSessionFollowDestinationsForSessionDeleteInTx } from '@/app/session/follow/sessionFollowEdgeService';
import { markWorkflowFollowReceiversChangedInTx } from '@/app/session/follow/changes';
import { invalidateSessionManagerForSessionDeleteInTx } from '@/app/session/follow/sessionManagerService';
import { hasSessionFollowSessionSource, sessionFollowSourceParentFilters } from '@/app/session/follow/sessionFollowSourceIdentity';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { resolveSessionGrantedAccountIdsInTx } from '@/app/session/access/sessionRecipients';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { deleteSessionMessageReactionsForSessionsInTx } from '@/app/expressions/deleteMessageReactions';
import { publishNativeCredentialPolicyChangesInTx } from '@/app/teams/credentials/nativePolicyChanges';
import { deleteSessionApprovalConsentsInTx } from '@/app/artifacts/sessionApprovalConsentWriteAdmission';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { removeHomeSessionInputPictureCustodyInTx } from '@/app/session/inputPictures/homeSessionInputPictures';
import { readRetainedCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';

export class SessionDeleteConditionLostError extends Error {
    constructor() {
        super('Session no longer matches delete conditions');
        this.name = 'SessionDeleteConditionLostError';
    }
}

export type PreloadedSessionDeleteFacts = Readonly<{
    grantedAccountIds: readonly string[];
    followEdges: readonly Readonly<{ destinationSessionId: string }>[];
    managerEdges: readonly Readonly<{ sourceSessionId: string | null; destinationSessionId: string }>[];
    hasWorkflowFollowEdge: boolean;
    runnerActivation: Readonly<{ id: string; creatorAccountId: string; machineId: string }> | null;
    cursorLocksAcquired: boolean;
}>;

export async function readSessionDeleteFollowEdgesInTx(
    tx: Tx,
    sessionId: string,
): Promise<Pick<PreloadedSessionDeleteFacts, 'followEdges' | 'managerEdges' | 'hasWorkflowFollowEdge'>> {
    const allEdges = await tx.sessionFollowEdge.findMany({
        where: { OR: [...sessionFollowSourceParentFilters(sessionId), { destinationSessionId: sessionId }] },
        select: { relation: true, sourceSessionId: true, destinationSessionId: true,
            sourceExecutionRunSessionId: true, sourceWorkflowRunId: true },
    });
    return {
        followEdges: allEdges.filter((edge) => edge.sourceSessionId === sessionId || edge.sourceExecutionRunSessionId === sessionId),
        managerEdges: allEdges.filter((edge) => edge.relation === 'manager'),
        hasWorkflowFollowEdge: allEdges.some((edge) =>
            edge.destinationSessionId === sessionId
            && edge.relation === 'follower'
            && edge.sourceWorkflowRunId !== null),
    };
}

export async function deleteSessionTree(
    tx: Tx,
    params: {
        sessionId: string;
        sessionUpdatedAt: Date;
        actorAccountId: string;
        reason: 'user_request' | 'retention_policy' | 'account_erasure';
        sessionDeleteWhere?: Prisma.SessionWhereInput;
        afterSessionWriteBoundary?: () => Promise<void>;
        preloaded?: PreloadedSessionDeleteFacts;
    },
): Promise<{
    deletedMessages: number;
    deletedReports: number;
    deletedAccessKeys: number;
}> {
    const grantedAccountIds = params.preloaded
        ? params.preloaded.grantedAccountIds
        : await resolveSessionGrantedAccountIdsInTx(tx, { sessionId: params.sessionId });
    const { followEdges, managerEdges, hasWorkflowFollowEdge } = params.preloaded
        ?? await readSessionDeleteFollowEdgesInTx(tx, params.sessionId);
    if (!params.preloaded?.cursorLocksAcquired) {
        await acquireSessionAccountCursorLocksInTx(tx, [
            params.sessionId,
            ...followEdges.map(edge => edge.destinationSessionId),
            ...managerEdges.filter(hasSessionFollowSessionSource).flatMap(edge => [edge.sourceSessionId, edge.destinationSessionId]),
        ], grantedAccountIds, { includeLifecyclePublications: true });
    }
    // PostgreSQL's ordinary Session lock is NO KEY UPDATE, compatible with a
    // new binding's FK KEY SHARE. Upgrade this exact parent before the native
    // policy publication so an already-accepted row cannot hide until cascade.
    // MySQL admission already holds FOR UPDATE; SQLite serializes writers.
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres') {
        await tx.$queryRawUnsafe('SELECT "id" FROM "Session" WHERE "id" = $1 FOR UPDATE', params.sessionId);
    }
    await publishNativeCredentialPolicyChangesInTx(tx, { sessionIds: [params.sessionId] });
    const sessionWhere: Prisma.SessionWhereInput = params.sessionDeleteWhere
        ? { AND: [{ id: params.sessionId }, params.sessionDeleteWhere] }
        : { id: params.sessionId };

    // Transcript writers allocate Session.seq before inserting their child row. Crossing the same
    // row-write boundary first lets earlier writers commit before the child sweep and makes later
    // writers wait until the parent has been deleted. The increment is not externally observable:
    // this row is deleted in the same transaction, or the transaction rolls it back.
    const claimedSession = await tx.session.updateMany({
        where: sessionWhere,
        data: {
            seq: { increment: 1 },
            updatedAt: params.sessionUpdatedAt,
        },
    });
    if (claimedSession.count !== 1) {
        throw new SessionDeleteConditionLostError();
    }
    await params.afterSessionWriteBoundary?.();

    const counts = await deleteSessionTranscriptChildren(
        tx,
        params.sessionId,
        params.preloaded ? { runnerActivation: params.preloaded.runnerActivation } : undefined,
    );

    if (followEdges.length > 0) {
        await invalidateSessionFollowDestinationsForSessionDeleteInTx(tx, {
            sessionId: params.sessionId,
        });
    }
    if (managerEdges.length > 0) {
        await invalidateSessionManagerForSessionDeleteInTx(tx, {
            sessionId: params.sessionId,
            prefetchedEdges: managerEdges,
        });
    }
    // "Allow for this Session" ends with its Session.
    await deleteSessionApprovalConsentsInTx(tx, { sessionId: params.sessionId });
    // Live Activity targets belong to the Session's owner; remove them so deleted Sessions leave no orphan tokens.
    await tx.accountLiveActivityTarget.deleteMany({
        where: { accountId: params.actorAccountId, sessionId: params.sessionId },
    });

    const usageResources = await tx.usageEvent.groupBy({
        by: ['teamCredentialResourceId'], _min: { observedAt: true }, _max: { observedAt: true },
        where: { sessionId: params.sessionId, teamCredentialResourceId: { not: null } },
    });
    // Account erasure retires receivers for the entire batch under its Account fence.
    if (params.reason !== 'account_erasure') {
        await tombstoneFollowRulesForDeletedSessionsInTx(tx, params.actorAccountId, [params.sessionId]);
    }
    const deletedSession = await tx.session.deleteMany({
        where: sessionWhere,
    });
    if (deletedSession.count !== 1) {
        throw new SessionDeleteConditionLostError();
    }
    if (params.reason !== 'account_erasure') {
        await restoreWorkflowResultsForDeletedSessionInTx(tx, params.actorAccountId, params.sessionId);
    }
    if (hasWorkflowFollowEdge) await markWorkflowFollowReceiversChangedInTx(tx, [params.actorAccountId]);

    await refreshTeamCredentialUsageCountersInTx(tx, {
        resourceIds: usageResources.flatMap(row => row.teamCredentialResourceId ? [row.teamCredentialResourceId] : []),
        changedObservedAts: usageResources.flatMap(row => [
            ...(row._min.observedAt ? [row._min.observedAt] : []),
            ...(row._max.observedAt ? [row._max.observedAt] : []),
        ]),
    });
    publishSessionTreeRemovalAfterCommit(tx, params.sessionId);

    return counts;
}

function publishSessionTreeRemovalAfterCommit(tx: Tx, sessionId: string): void {
    notifySessionTranscriptMutationAfterCommit(tx, { kind: 'remove-session', sessionId });
    afterTx(tx, () => notifySessionHumanPresenceAccessChanged({ sessionId }));
}

async function deleteSessionTranscriptRowsInTx(tx: Tx, sessionIds: string[], detachUsage: boolean) {
    await deleteSessionMessageReactionsForSessionsInTx(tx, sessionIds);
    const where = { sessionId: { in: sessionIds } };
    const reports = await tx.usageReport.findMany({ where, select: { accountId: true, sessionId: true, key: true } });
    const events = detachUsage ? await tx.usageEvent.findMany({
        where, select: { ...usageCountEventIdentitySelect, accountId: true },
    }) : [];
    const accounts = new Map<string, { rows: typeof events; reports: typeof reports }>();
    const forAccount = (accountId: string) => {
        let changes = accounts.get(accountId);
        if (!changes) accounts.set(accountId, changes = { rows: [], reports: [] });
        return changes;
    };
    for (const row of events) forAccount(row.accountId).rows.push(row, { ...row, sessionId: null });
    for (const report of reports) forAccount(report.accountId).reports.push(report);
    for (const [accountId, changes] of accounts) await noteUsageWritten(tx, accountId, changes.rows, changes.reports);
    const deletedMessages = await tx.sessionMessage.deleteMany({ where });
    const deletedReports = await tx.usageReport.deleteMany({ where });
    return { deletedMessages: deletedMessages.count, deletedReports: deletedReports.count };
}

async function deleteSessionTreeAccessKeysInTx(tx: Tx, sessionIds: string[], keptAccountId?: string): Promise<number> {
    const where = { sessionId: { in: sessionIds }, ...(keptAccountId === undefined ? {} : { accountId: { not: keptAccountId } }) };
    const bindings = await tx.accessKey.findMany({ where, select: { accountId: true, machineId: true, sessionId: true } });
    const deleted = await tx.accessKey.deleteMany({ where });
    // Sockets hold connect-time authority and must close when their exact tuple disappears.
    if (bindings.length > 0) afterTx(tx, () => eventRouter.disconnectSessionBoundSockets(bindings));
    return deleted.count;
}

/**
 * Purge Sessions whose deletion needs only persisted-tree cleanup. The caller
 * holds erasure's exclusive parent fences and has handled the Session effects
 * for real relationships through the recipients-aware lifecycle.
 */
export async function deleteRetiredAccountSessionTreesInTx(
    tx: Tx,
    accountId: string,
    sessionIds: readonly string[],
): Promise<void> {
    for (const chunk of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const ids = [...chunk];
        const placements = await tx.session.findMany({
            where: { accountId, id: { in: ids } }, select: { id: true, accountId: true, runtimeMachineTarget: true },
        });
        const homeIds = placements.flatMap(session => {
            const placement = readRetainedCommittedSessionInputMachineTarget(session);
            return placement && 'kind' in placement ? [session.id] : [];
        });
        await deleteSessionTranscriptRowsInTx(tx, ids, true);
        await deleteSessionTreeAccessKeysInTx(tx, ids);
        await tx.accountLiveActivityTarget.deleteMany({ where: { accountId, sessionId: { in: ids } } });
        const result = await tx.session.deleteMany({ where: { accountId, id: { in: ids } } });
        if (result.count !== ids.length) throw new SessionDeleteConditionLostError();
        if (homeIds.length > 0) await removeHomeSessionInputPictureCustodyInTx(tx, homeIds);
        for (const sessionId of ids) publishSessionTreeRemovalAfterCommit(tx, sessionId);
    }
}

/**
 * Remove persisted transcripts and the exact Machine sockets that could publish their content.
 * `keptAccountId`: only the Home's copy goes; that Account's computers go on with the Session.
 */
export async function deleteSessionTranscriptChildren(
    tx: Tx,
    sessionId: string,
    preloaded?: Readonly<{ runnerActivation: Readonly<{ id: string; creatorAccountId: string; machineId: string }> | null }>,
    keptAccountId?: string,
): Promise<{
    deletedMessages: number;
    deletedReports: number;
    deletedAccessKeys: number;
}> {
    const runnerActivation = preloaded !== undefined
        ? preloaded.runnerActivation
        : await tx.ephemeralRunnerActivation.findFirst({
            where: { sessionId: sessionId, state: 'materialized' },
            select: { id: true, creatorAccountId: true, machineId: true },
        });

    const counts = await deleteSessionTranscriptRowsInTx(tx, [sessionId], keptAccountId === undefined);

    let revokedRunnerAccessKeys = 0;
    if (runnerActivation) {
        // Revoke while the AccessKey tuple still exists so the canonical
        // Machine mutation can identify and disconnect both exact restricted
        // socket profiles after commit. The following generic Session sweep is
        // retained for ordinary Machine tuples.
        const revokedRunner = await revokeMachineInTx(tx, {
            accountId: runnerActivation.creatorAccountId,
            machineId: runnerActivation.machineId,
        });
        if (!revokedRunner.ok) {
            throw new Error('Materialized ephemeral Runner Machine disappeared during Session deletion');
        }
        revokedRunnerAccessKeys = revokedRunner.deletedAccessKeys;
        await tx.ephemeralRunnerActivation.delete({ where: { id: runnerActivation.id }, select: { id: true } });
        await tx.machine.deleteMany({ where: {
            id: runnerActivation.machineId,
            accountId: runnerActivation.creatorAccountId,
            kind: 'ephemeral_session_runner',
        } });
    }

    return {
        ...counts,
        // Runner Machine revocation deliberately removes its tuple before the
        // generic sweep so established exact sockets can be found and evicted.
        // Report the complete Session deletion outcome rather than only the
        // rows left for the final sweep.
        deletedAccessKeys: revokedRunnerAccessKeys + await deleteSessionTreeAccessKeysInTx(tx, [sessionId], keptAccountId),
    };
}
