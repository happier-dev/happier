import { didSessionActivityBadgeSignalChange } from '@/app/activity/accountActivityBadge';
import type { SessionAccessOperationInput } from '@/app/session/access/sessionAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resolveSessionAccountChangePublications } from '@/app/session/changeTracking/markAccountChangesForSessionAccounts';
import { markSessionProjectionRecipientsChanged } from '@/app/session/changeTracking/markSessionProjectionRecipientsChanged';
import { SESSION_TRANSCRIPT_PUBLICATION_SELECT } from '@/app/session/sessionTranscriptPublicationPolicy';
import type { Tx } from '@/storage/inTx';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { log } from '@/utils/logging/log';

import { resolveSessionArchiveAccessRefusal } from './archiveAdmittedSession';
import { publishSessionArchiveTransition } from './publishSessionArchiveTransition';
import { transitionSessionArchiveStateInTx } from './transitionSessionArchiveStateInTx';

export async function unarchiveSessionInTx(tx: Tx, input: Readonly<{
    sessionId: string;
    owner?: Readonly<{
        accountId: string;
        authentication: SessionAccessAuthentication;
        apiTokenAction: SessionAccessOperationInput['apiTokenAction'];
    }>;
}>) {
    const { sessionId, owner } = input;
    const session = await tx.session.findUnique({
        where: { id: sessionId, ...(owner ? { accountId: owner.accountId } : {}) },
        select: withSessionContentSelect({
            id: true,
            ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
            pendingCount: true,
            pendingBlockedCount: true,
            pendingPermissionRequestCount: true,
            pendingUserActionRequestCount: true,
            active: true,
            archivedAt: true,
        }),
    }).then(decodeSessionStoredContent);
    if (!session) return { ok: false as const, error: 'session-not-found' as const };
    if (session.archivedAt === null) return { ok: true as const, didWrite: false as const };

    if (owner) {
        const refusal = await resolveSessionArchiveAccessRefusal({ ...owner, sessionId }, tx);
        if (refusal) return { ok: false as const, error: refusal };
    }
    await transitionSessionArchiveStateInTx({ tx, sessionId, wasArchived: true, archivedAt: null });
    const recipientCursors = await markSessionProjectionRecipientsChanged({ tx, sessionId, hint: { archivedAt: null } });
    return {
        ok: true as const,
        didWrite: true as const,
        recipientCursors,
        badgeAttentionChanged: didSessionActivityBadgeSignalChange(session, { ...session, archivedAt: null }),
    };
}

export async function publishCommittedUnarchive(sessionId: string, result: Awaited<ReturnType<typeof unarchiveSessionInTx>>): Promise<void> {
    if (!result.ok || !result.didWrite) return;
    log({ module: 'session-archive', sessionId, operation: 'unarchive', phase: 'committed' }, 'Session archive transition committed');
    log({ module: 'session-archive', sessionId, operation: 'unarchive', phase: 'publication_started' }, 'Publishing Session archive transition');
    await publishSessionArchiveTransition({
        sessionId,
        projection: { archivedAt: null },
        recipientCursors: resolveSessionAccountChangePublications(result.recipientCursors),
        badgeAttentionChanged: result.badgeAttentionChanged,
    }).then(() => {
        log({ module: 'session-archive', sessionId, operation: 'unarchive', phase: 'publication_completed' }, 'Published Session archive transition');
    }, () => {
        log({ module: 'session-archive', level: 'warn', sessionId, operation: 'unarchive', phase: 'publication_failed' }, 'Failed to publish committed Session unarchive transition');
    });
}
