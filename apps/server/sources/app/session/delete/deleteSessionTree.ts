import { refreshTeamCredentialUsageCountersInTx } from '@/app/teams/credentials/teamCredentialUsageCounters';
import { afterTx, type Tx } from '@/storage/inTx';
import { eventRouter } from '@/app/events/eventRouter';
import type { Prisma } from '@prisma/client';
import { notifySessionHumanPresenceAccessChanged } from '../humanPresence/sessionHumanPresenceService';
import { notifySessionTranscriptMutationAfterCommit } from '../sessionTranscriptMutationObserver';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { invalidateSessionFollowDestinationsForSessionDeleteInTx } from '@/app/session/follow/sessionFollowEdgeService';
import { markWorkflowFollowReceiversChangedInTx } from '@/app/session/follow/changes';
import { invalidateSessionManagerForSessionDeleteInTx } from '@/app/session/follow/sessionManagerService';
import { hasSessionFollowSessionSource } from '@/app/session/follow/sessionFollowSourceIdentity';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { resolveSessionGrantedAccountIdsInTx } from '@/app/session/access/sessionRecipients';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { deleteSessionMessageReactionsInTx } from '@/app/expressions/deleteMessageReactions';
import { publishNativeCredentialPolicyChangesInTx } from '@/app/teams/credentials/nativePolicyChanges';
import { deleteSessionApprovalConsentsInTx } from '@/app/artifacts/sessionApprovalConsentWriteAdmission';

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
    const [grantedAccountIds, followEdges, managerEdges] = params.preloaded
        ? [params.preloaded.grantedAccountIds, params.preloaded.followEdges, params.preloaded.managerEdges]
        : await Promise.all([
            resolveSessionGrantedAccountIdsInTx(tx, { sessionId: params.sessionId }),
            tx.sessionFollowEdge.findMany({
                where: { sourceSessionId: params.sessionId },
                select: { destinationSessionId: true },
            }),
            tx.sessionFollowEdge.findMany({
                where: { relation: 'manager', OR: [{ sourceSessionId: params.sessionId }, { destinationSessionId: params.sessionId }] },
                select: { sourceSessionId: true, destinationSessionId: true },
            }),
        ]);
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

    const usageResources = await tx.usageEvent.groupBy({
        by: ['teamCredentialResourceId'], _min: { observedAt: true }, _max: { observedAt: true },
        where: { sessionId: params.sessionId, teamCredentialResourceId: { not: null } },
    });
    const hasWorkflowFollowEdge = params.preloaded !== undefined
        ? params.preloaded.hasWorkflowFollowEdge
        : (await tx.sessionFollowEdge.findMany({
            where: { destinationSessionId: params.sessionId, relation: 'follower', sourceWorkflowRunId: { not: null } },
            select: { destinationSessionId: true },
            take: 1,
        })).length > 0;
    const deletedSession = await tx.session.deleteMany({
        where: sessionWhere,
    });
    if (deletedSession.count !== 1) {
        throw new SessionDeleteConditionLostError();
    }
    if (hasWorkflowFollowEdge) await markWorkflowFollowReceiversChangedInTx(tx, [params.actorAccountId]);

    await refreshTeamCredentialUsageCountersInTx(tx, {
        resourceIds: usageResources.flatMap(row => row.teamCredentialResourceId ? [row.teamCredentialResourceId] : []),
        changedObservedAts: usageResources.flatMap(row => [
            ...(row._min.observedAt ? [row._min.observedAt] : []),
            ...(row._max.observedAt ? [row._max.observedAt] : []),
        ]),
    });
    notifySessionTranscriptMutationAfterCommit(tx, {
        kind: 'remove-session',
        sessionId: params.sessionId,
    });
    afterTx(tx, () => notifySessionHumanPresenceAccessChanged({ sessionId: params.sessionId }));

    return counts;
}

/** Remove persisted transcripts and the exact Machine sockets that could publish their content. */
export async function deleteSessionTranscriptChildren(
    tx: Tx,
    sessionId: string,
    preloaded?: Readonly<{ runnerActivation: Readonly<{ id: string; creatorAccountId: string; machineId: string }> | null }>,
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

    await deleteSessionMessageReactionsInTx(tx, sessionId);
    const deletedMessages = await tx.sessionMessage.deleteMany({
        where: { sessionId: sessionId },
    });

    const deletedReports = await tx.usageReport.deleteMany({
        where: { sessionId: sessionId },
    });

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

    // Session-scoped sockets hold their connect-time Machine access; the deleted Session's bound
    // sockets are evicted after commit instead of being refused per RPC.
    const boundAccessKeys = await tx.accessKey.findMany({
        where: { sessionId: sessionId },
        select: { accountId: true, machineId: true },
    });
    const deletedAccessKeys = await tx.accessKey.deleteMany({
        where: { sessionId: sessionId },
    });
    if (boundAccessKeys.length > 0) {
        afterTx(tx, () => eventRouter.disconnectSessionBoundSockets(boundAccessKeys.map(key => ({
            accountId: key.accountId, machineId: key.machineId, sessionId: sessionId,
        }))));
    }

    return {
        deletedMessages: deletedMessages.count,
        deletedReports: deletedReports.count,
        // Runner Machine revocation deliberately removes its tuple before the
        // generic sweep so established exact sockets can be found and evicted.
        // Report the complete Session deletion outcome rather than only the
        // rows left for the final sweep.
        deletedAccessKeys: revokedRunnerAccessKeys + deletedAccessKeys.count,
    };
}
