import { deleteSessionSecretGrantsInTx } from '@/app/session/secretGrants/sessionSecretGrants';
import { applyManagedCreationScopeEndInTx } from '@/app/machines/managed/managedCreationBirth';
import { applySessionArchiveTransitionToFollowsInTx } from "@/app/session/follow/lifecycle";
import { applySessionArchiveTransitionToManagerInTx } from "@/app/session/follow/sessionManagerService";
import { endSessionUsageLimitWaitInTx } from '@/app/session/metadata/sessionUsageLimitWait';
import { retirePendingNativeAnswersForPublisherInTx } from '@/app/session/pending/retainedPendingNativeAnswer';
import { applySessionArchiveWaitingTurnsInTx } from '@/app/session/sessionWriteService';
import { afterTx, type Tx } from "@/storage/inTx";
import { eventRouter } from "@/app/events/eventRouter";
import { admitSessionLifecycleAutomationRunsTx, type SessionLifecyclePoolSelections } from "@/app/automations/automationSessionLifecycleAdmission";
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { publishSessionProviderBrokerConsumersChangedInTx } from '@/app/providers/brokerConsumerChanges';

const SESSION_ARCHIVE_TRANSITION_SELECT = {
    id: true,
    accountId: true,
    active: true,
    archivedAt: true,
    meaningfulActivityAt: true,
    updatedAt: true,
    managedCreationId: true,
    projectKey: true,
    runtimeMachineTarget: true,
    launchProfileDigest: true,
    latestTurnId: true,
    latestTurnStatus: true,
    latestTurnStatusObservedAt: true,
} as const;

/** The canonical transactional Session archive-state write and its Follow lifecycle. */
export async function transitionSessionArchiveStateInTx(params: Readonly<{
    tx: Tx;
    sessionId: string;
    /** Owner Account already read by the caller in this transaction, avoiding a repeat Session SELECT. */
    accountId?: string;
    wasArchived: boolean;
    archivedAt: Date | null;
    meaningfulActivityAt?: Date;
    /** The HTTP owner has already verified this exact Run's Machine publisher. */
    originRunId?: string;
    presetPoolSelections?: SessionLifecyclePoolSelections;
}>) {
    if (params.wasArchived === (params.archivedAt !== null) && params.meaningfulActivityAt === undefined) {
        return {
            session: await params.tx.session.findUniqueOrThrow({
                where: { id: params.sessionId },
                select: SESSION_ARCHIVE_TRANSITION_SELECT,
            }),
            didWrite: false as const,
        };
    }
    await acquireSessionAccountCursorLocksInTx(params.tx, [params.sessionId], [], {
        includeLifecyclePublications: !params.wasArchived && params.archivedAt !== null,
    });
    if (!params.wasArchived && params.archivedAt !== null) {
        // A held reply wait on an archived Session settles as `session_archived`.
        afterTx(params.tx, () => eventRouter.announceSessionInputReplyChange({ sessionId: params.sessionId }));
        const accountId = params.accountId ?? (await params.tx.session.findUniqueOrThrow({
            where: { id: params.sessionId }, select: { accountId: true },
        })).accountId;
        await applySessionArchiveWaitingTurnsInTx({
            tx: params.tx, sessionId: params.sessionId, ownerAccountId: accountId, archivedAt: params.archivedAt,
        });
    }
    const session = await params.tx.session.update({
        where: { id: params.sessionId },
        data: {
            archivedAt: params.archivedAt,
            ...(params.meaningfulActivityAt
                ? { meaningfulActivityAt: params.meaningfulActivityAt }
                : {}),
        },
        select: SESSION_ARCHIVE_TRANSITION_SELECT,
    });
    await applySessionArchiveTransitionToFollowsInTx({
        tx: params.tx,
        sessionId: params.sessionId,
        wasArchived: params.wasArchived,
        isArchived: params.archivedAt !== null,
    });
    await applySessionArchiveTransitionToManagerInTx(params.tx, {
        sessionId: params.sessionId, wasArchived: params.wasArchived, isArchived: params.archivedAt !== null,
    });
    if (params.wasArchived !== (params.archivedAt !== null)) {
        await applyManagedCreationScopeEndInTx(params.tx, { managedId: session.managedCreationId, accountId: session.accountId,
            source: { kind: 'session', sessionId: session.id }, endedAt: params.archivedAt?.getTime() ?? null });
    }
    if (!params.wasArchived && params.archivedAt !== null) {
        await endSessionUsageLimitWaitInTx(params.tx, session);
        await retirePendingNativeAnswersForPublisherInTx(params.tx, { sessionId: session.id, accountId: session.accountId });
        await deleteSessionSecretGrantsInTx(params.tx, params.sessionId);
        await publishSessionProviderBrokerConsumersChangedInTx(params.tx, params.sessionId);
        await admitSessionLifecycleAutomationRunsTx({
            tx: params.tx,
            accountId: session.accountId,
            sourceSession: session, recipientAccountIds: [session.accountId],
            presetPoolSelections: params.presetPoolSelections,
            occurrence: {
                v: 1, kind: "sessionLifecycle", event: "sessionArchived",
                sourceSessionId: session.id, occurredAt: params.archivedAt.getTime(),
                ...(params.originRunId !== undefined ? { originRunId: params.originRunId } : {}),
            },
        });
    }
    return { session, didWrite: true as const };
}
