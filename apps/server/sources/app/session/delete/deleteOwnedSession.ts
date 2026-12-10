import { afterTx, inTx, type Tx } from '@/storage/inTx';
import type { Prisma } from '@prisma/client';
import { log } from '@/utils/logging/log';
import { acquireAccountChangePublicationLocksInTx, markAccountsChanged, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import { readDraftBoundSessionIdsInTx, tombstoneSessionDraftsForLifecycleInTx } from '@/app/account/sessionDrafts/sessionDraftService';
import { SessionDeletedChangeHintV1Schema } from '@happier-dev/protocol/changes';

const SESSION_DELETED_CHANGE_HINT = SessionDeletedChangeHintV1Schema.parse({
    v: 1,
    lifecycle: 'deleted',
});
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx, resolveSessionGrantedAccountIdsInTx } from '@/app/session/access/sessionRecipients';
import { deleteAutomationTx } from '@/app/automations/automationCrudService';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { hasSessionFollowSessionSource } from '@/app/session/follow/sessionFollowSourceIdentity';
import { publishSessionProviderBrokerConsumersChangedInTx } from '@/app/providers/brokerConsumerChanges';
import { readNativeCredentialPolicyPublicationAccountIdsInTx } from '@/app/teams/credentials/nativePolicyChanges';
import { publishSessionAfterCommit } from '@/app/session/publishSessionAfterCommit';

import { deleteRetiredAccountSessionTreesInTx, deleteSessionTree, SessionDeleteConditionLostError } from './deleteSessionTree';
import { applyManagedCreationScopeEndInTx } from '@/app/machines/managed/managedCreationBirth';
import { emitSessionDeletedUpdate } from './emitSessionDeletedUpdate';
import { loadSessionDeleteRecipients } from './loadSessionDeleteRecipients';
import { readStoredCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';
import { readMachineOnlineAvailabilityDiagnostic } from '@/app/machines/machineStateGuards';

/**
 * Deletion outcomes are kept apart because callers act on them differently.
 *
 * - `not-found`: the session is absent, or not owned by / not reachable for the
 *   caller under the supplied guard. The row this caller could delete does not
 *   exist, so a client may safely retire its own copy of it.
 * - `conflict`: the session WAS found, but the guarded delete lost its condition
 *   between the read and the write (a concurrent metadata write, or a retention
 *   guard that stopped matching). Nothing was deleted and the row still exists,
 *   so this is retryable and must never be read as "already gone".
 * - `active`: a caller initiated deletion of a running Session whose committed
 *   Machine is online or cannot be established. Stop it before deletion.
 */
export type DeleteOwnedSessionResult =
    | Readonly<{ ok: true }>
    | Readonly<{
        ok: false;
        error: 'not-found' | 'conflict' | 'active';
    }>;

type DeleteOwnedSessionCommonParams = Readonly<{
    sessionId: string;
    sessionWhereGuard?: Prisma.SessionWhereInput;
}>;

export type DeleteOwnedSessionParams =
    | (DeleteOwnedSessionCommonParams & Readonly<{
        reason: 'user_request';
        ownerAccountId: string;
    }>)
    | (DeleteOwnedSessionCommonParams & Readonly<{
        reason: 'retention_policy';
        ownerAccountId?: string | null;
    }>);

type DeleteSessionWithRecipientsParams = DeleteOwnedSessionParams
    | (DeleteOwnedSessionCommonParams & Readonly<{
        reason: 'account_erasure';
        ownerAccountId: string;
    }>);

export async function deleteOwnedSession(
    params: DeleteOwnedSessionParams,
): Promise<DeleteOwnedSessionResult> {
    try {
        return await inTx(async (tx) => {
            await acquireSessionAccountCursorLocksInTx(
                tx,
                [params.sessionId],
                params.ownerAccountId ? [params.ownerAccountId] : [],
                { includeLifecyclePublications: true },
            );
            return await deleteSessionWithRecipientsInTx(tx, params, { outerCursorLocksAcquired: true });
        }, {
            isolationLevel: 'ReadCommitted',
            transactionClass: 'session-delete',
        });
    } catch (error) {
        if (error instanceof SessionDeleteConditionLostError) {
            return { ok: false, error: 'conflict' };
        }
        throw error;
    }
}

/** An admitted Account purge can delete independent trees together. Only
 * Sessions with retained lifecycle relationships need per-Session effects. */
export async function deleteRetiredAccountSessionsInTx(
    tx: Tx,
    params: Readonly<{ accountId: string; sessionIds: readonly string[]; scopedLifecycleSessionIds: readonly string[] }>,
): Promise<void> {
    if (params.sessionIds.length === 0) return;
    const [relatedSessions, consentBindings, draftBoundSessionIds] = await Promise.all([
        tx.session.findMany({
            where: { accountId: params.accountId, OR: [
                { grants: { some: {} } },
                { managedCreationId: { not: null } },
                { followSourceEdges: { some: {} } },
                { followDestinationEdges: { some: {} } },
                { teamCredentialBindings: { some: {} } },
                { usageEvents: { some: { teamCredentialResourceId: { not: null } } } },
            ] },
            select: { id: true },
        }),
        tx.artifact.findMany({
            where: { accountId: params.accountId, approvalSessionId: { not: null } },
            select: { approvalSessionId: true },
        }),
        readDraftBoundSessionIdsInTx(tx, params.accountId),
    ]);
    const lifecycleSessionIds = new Set([
        ...params.scopedLifecycleSessionIds,
        ...relatedSessions.map(session => session.id),
        ...consentBindings.map(artifact => artifact.approvalSessionId),
        ...draftBoundSessionIds,
    ]);
    const independentSessionIds: string[] = [];
    for (const sessionId of params.sessionIds) {
        if (!lifecycleSessionIds.has(sessionId)) {
            independentSessionIds.push(sessionId);
            continue;
        }
        const deleted = await deleteSessionWithRecipientsInTx(tx, {
            sessionId, ownerAccountId: params.accountId, reason: 'account_erasure',
        });
        if (!deleted.ok) throw new SessionDeleteConditionLostError();
    }
    await deleteRetiredAccountSessionTreesInTx(tx, params.accountId, independentSessionIds);
}

/**
 * The guarded Session-deletion lifecycle for an existing transaction. Account
 * erasure composes it before deleting the Account, so recipient capture, drafts,
 * durable changes, and after-commit events have the same owner as ordinary delete.
 * Erasure of an already-retired Account uses ownership as its target guard,
 * independent of Session liveness and placement.
 * A lost write condition must escape and roll back the caller's transaction.
 */
export async function deleteSessionWithRecipientsInTx(
    tx: Tx,
    params: DeleteSessionWithRecipientsParams,
    options?: Readonly<{ outerCursorLocksAcquired?: boolean }>,
): Promise<DeleteOwnedSessionResult> {
    const session = await loadSessionDeleteRecipients(tx, {
        sessionId: params.sessionId,
        ownerAccountId: params.ownerAccountId ?? null,
        sessionWhereGuard: params.sessionWhereGuard,
    });

    if (!session) {
        log(
            { module: 'session-delete', userId: params.ownerAccountId ?? null, sessionId: params.sessionId, reason: params.reason },
            'Session not found or not owned by user',
        );
        return { ok: false, error: 'not-found' } as const;
    }

    const isIndividualDelete = params.reason === 'user_request';
    if (isIndividualDelete && session.active) {
        // A stopped daemon cannot perform native cleanup. The Session's runner
        // may still publish as active; explicit owner deletion may retire that
        // history while its managed folder stays on the offline Machine.
        const target = readStoredCommittedSessionInputMachineTarget(session);
        const machine = target ? await tx.machine.findUnique({ where: { id: target.machineId },
            select: { active: true } }) : null;
        if (!machine || !readMachineOnlineAvailabilityDiagnostic(machine, true)) {
            return { ok: false, error: 'active' } as const;
        }
    }

    // Resolve recipients before the row disappears, and resolve them through
    // the canonical access owner so a Team- or Group-granted collaborator
    // receives the same draft tombstone and deletion projection a direct
    // recipient does. Transcript publication does not narrow this set: a
    // collaborator who cannot receive content still has a local Session row
    // that must be retired.
    const grantedAccountIds = await resolveSessionGrantedAccountIdsInTx(tx, { sessionId: params.sessionId });
    const recipientAccountIds = new Set<string>(grantedAccountIds);
    recipientAccountIds.add(session.accountId);

    const [allEdges, runnerActivation] = await Promise.all([
        tx.sessionFollowEdge.findMany({
            where: { OR: [{ sourceSessionId: params.sessionId }, { destinationSessionId: params.sessionId }] },
            select: { relation: true, sourceSessionId: true, destinationSessionId: true, sourceWorkflowRunId: true },
        }),
        tx.ephemeralRunnerActivation.findFirst({
            where: { sessionId: params.sessionId, state: 'materialized' },
            select: { id: true, creatorAccountId: true, machineId: true },
        }),
    ]);
    const followEdges = allEdges.filter((edge) => edge.sourceSessionId === params.sessionId);
    const managerEdges = allEdges.filter((edge) => edge.relation === 'manager');
    const hasWorkflowFollowEdge = allEdges.some((edge) =>
        edge.destinationSessionId === params.sessionId
        && edge.relation === 'follower'
        && edge.sourceWorkflowRunId !== null);
    const relationSessionIds = [
        ...followEdges.map((edge) => edge.destinationSessionId),
        ...managerEdges.filter(hasSessionFollowSessionSource).flatMap((edge) => [edge.sourceSessionId, edge.destinationSessionId]),
    ];
    const relationRecipients = relationSessionIds.length > 0
        ? await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: relationSessionIds })
        : new Map<string, readonly string[]>();
    await acquireAccountChangePublicationLocksInTx(tx, [...recipientAccountIds, ...[...relationRecipients.values()].flat(),
        ...await readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { sessionIds: [params.sessionId] }),
        ...(runnerActivation ? [runnerActivation.creatorAccountId] : [])]);

    const sessionDeleteWhere = {
        ...(params.sessionWhereGuard ?? {}),
        ...(params.ownerAccountId ? { accountId: params.ownerAccountId } : {}),
        ...(isIndividualDelete
            ? {
                active: session.active,
                metadataLayoutVersion:
                    session.metadataLayoutVersion,
            }
            : null),
    };
    const recipientCursors: AccountChangePublication[] = [];
    await tombstoneSessionDraftsForLifecycleInTx(tx, {
        accountIds: [...recipientAccountIds],
        sessionId: params.sessionId,
    });
    const scopedAutomations = await tx.automation.findMany({
        where: { accountId: session.accountId, scopeSessionId: params.sessionId, deletedAt: null },
        select: { id: true }, orderBy: { id: 'asc' },
    });
    for (const automation of scopedAutomations) {
        if (!await deleteAutomationTx(tx, { accountId: session.accountId, automationId: automation.id })) {
            throw new Error('Scoped Automation could not be retired during Session deletion');
        }
    }
    const deleted = await deleteSessionTree(tx, {
        sessionId: params.sessionId,
        sessionUpdatedAt: session.updatedAt,
        actorAccountId: session.accountId,
        reason: params.reason,
        sessionDeleteWhere: Object.keys(sessionDeleteWhere).length > 0 ? sessionDeleteWhere : undefined,
        preloaded: {
            grantedAccountIds,
            followEdges,
            managerEdges,
            hasWorkflowFollowEdge,
            runnerActivation,
            cursorLocksAcquired: options?.outerCursorLocksAcquired === true && relationSessionIds.length === 0,
        },
        afterSessionWriteBoundary: async () => {
            if (session.archivedAt === null && session.managedCreationId) {
                await applyManagedCreationScopeEndInTx(tx, { managedId: session.managedCreationId, accountId: session.accountId,
                    source: { kind: 'session', sessionId: session.id }, endedAt: Date.now(), sessionDeleted: true });
            }
            await publishSessionProviderBrokerConsumersChangedInTx(tx, params.sessionId);
            recipientCursors.push(...await markAccountsChanged(tx, { accountIds: [...recipientAccountIds],
                kind: 'session', entityId: params.sessionId, hint: SESSION_DELETED_CHANGE_HINT }));
        },
    });

    afterTx(tx, () => {
        log(
            {
                module: 'session-delete',
                userId: session.accountId,
                sessionId: params.sessionId,
                reason: params.reason,
                deletedMessages: deleted.deletedMessages,
                deletedReports: deleted.deletedReports,
                deletedAccessKeys: deleted.deletedAccessKeys,
            },
            'Session deleted successfully',
        );
        // The delete update joins the Session's fan-out queue, after every push committed
        // before it (a queued turn push must not land after the delete and restore the row).
        void publishSessionAfterCommit(params.sessionId, 'Session delete', async () => {
            await Promise.all(recipientCursors.map(publication =>
                emitSessionDeletedUpdate({
                    sessionId: params.sessionId,
                    accountId: publication.accountId,
                    cursor: publication.resolveCursor(),
                }),
            ));
        });
    });

    return { ok: true } as const;
}
