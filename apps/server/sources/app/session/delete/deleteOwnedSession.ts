import type { Prisma } from '@prisma/client';
import { afterTx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { inSessionWriteTx } from '@/app/session/inSessionWriteTx';

import { invalidateSessionRelayAuthorizationForSession } from '@/app/api/socket/sessionRelayAuthCache';

import { deleteSessionTree, SessionDeleteConditionLostError } from './deleteSessionTree';
import { emitSessionDeletedUpdate } from './emitSessionDeletedUpdate';
import { loadSessionDeleteRecipients } from './loadSessionDeleteRecipients';
import { tombstoneSessionDraftForLifecycleInTx } from '@/app/account/sessionDrafts/sessionDraftService';

export async function deleteOwnedSession(params: {
    sessionId: string;
    ownerAccountId?: string | null;
    reason: 'user_request' | 'retention_policy';
    sessionWhereGuard?: Prisma.SessionWhereInput;
}): Promise<boolean> {
    try {
        return await inSessionWriteTx(params.sessionId, async (tx) => {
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
                return false;
            }

            const recipientAccountIds = new Set<string>();
            recipientAccountIds.add(session.accountId);
            for (const share of session.shares) {
                recipientAccountIds.add(share.sharedWithUserId);
            }

            const recipientCursors: Array<{ accountId: string; cursor: number }> = [];
            for (const accountId of [...recipientAccountIds].sort()) {
                const cursor = await markAccountChanged(tx, {
                    accountId,
                    kind: 'session',
                    entityId: params.sessionId,
                });
                recipientCursors.push({ accountId, cursor });
                await tombstoneSessionDraftForLifecycleInTx(tx, {
                    accountId,
                    sessionId: params.sessionId,
                });
            }

            const sessionDeleteWhere = {
                ...(params.ownerAccountId ? { accountId: params.ownerAccountId } : null),
                ...(params.sessionWhereGuard ?? null),
            };
            const deleted = await deleteSessionTree(tx, {
                sessionId: params.sessionId,
                actorAccountId: session.accountId,
                reason: params.reason,
                sessionDeleteWhere: Object.keys(sessionDeleteWhere).length > 0 ? sessionDeleteWhere : undefined,
            });

            afterTx(tx, async () => {
                // The session and its access keys are gone: cached relay publish authorizations are stale.
                invalidateSessionRelayAuthorizationForSession(params.sessionId);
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
                await Promise.all(recipientCursors.map(async ({ accountId, cursor }) => {
                    await emitSessionDeletedUpdate({
                        sessionId: params.sessionId,
                        accountId,
                        cursor,
                    });
                }));
            });

            return true;
        }, { expectedOwnerAccountId: params.ownerAccountId || undefined });
    } catch (error) {
        if (error instanceof SessionDeleteConditionLostError) {
            return false;
        }
        throw error;
    }
}
