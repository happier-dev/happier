import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { TodoClaimAttemptBindingV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readBlockedSessionContentAvailability, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { storage } from '@/sync/domains/state/storage';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { sync } from '@/sync/sync';
import { HappyError } from '@/utils/errors/errors';

export const TASK_WORKER_RESPONSIBILITY_MISMATCH = 'task_worker_responsibility_mismatch';

export type VisibleTaskWorker =
    | { kind: 'none' }
    | { kind: 'open'; session: SessionAddress; responsibleAccountId: string }
    | { kind: 'locked'; session: SessionAddress; responsibleAccountId: string; reason: string }
    | { kind: 'unavailable'; responsibleAccountId: string; reason: string };

export async function readVisibleTaskWorker({
    scope,
    responsibleAccountId,
    claim,
    isCurrent,
    signal,
}: Readonly<{
    scope: ServerAccountScope;
    responsibleAccountId?: string;
    claim?: TodoClaimAttemptBindingV1;
    isCurrent?: () => boolean;
    signal?: AbortSignal;
}>): Promise<VisibleTaskWorker> {
    if (!claim || !responsibleAccountId) return { kind: 'none' };
    const unavailable = (reason: string): VisibleTaskWorker => ({ kind: 'unavailable', responsibleAccountId, reason });

    try {
        return await runWithServerAccountScopeRequestGuard({
            scope, isCurrent, signal,
            staleError: () => new HappyError('Task worker read superseded', false, { code: 'stale_response' }),
        }, async guard => {
            guard.check();
            return await runWithServerRequestAuthorityForServerAccountScope({
                scope, activeRequest: serverFetch, signal: guard.signal,
            }, async authority => {
                const sessionId = claim.sessionId;
                const route = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
                    serverId: scope.serverId,
                    authority,
                    scopeCurrentness: guard.isCurrent,
                    signal: guard.signal,
                    // Reopening a Task needs the viewer's current read admission.
                    fresh: true,
                    hydrateMessages: false,
                });
                guard.check();
                if (route.kind === 'awaiting_push') return unavailable(route.errorCode);
                if (route.kind !== 'available') return unavailable(route.errorCode ?? route.cause);

                const session = storage.getState().sessions[sessionId];
                if (!session?.ownerAccountId || !areServerProfileIdentifiersEquivalent(session.serverId, scope.serverId)) {
                    return unavailable('session_owner_unavailable');
                }
                if (session.ownerAccountId !== responsibleAccountId) return unavailable(TASK_WORKER_RESPONSIBILITY_MISMATCH);
                const blocked = readBlockedSessionContentAvailability(readSessionContentAvailability(session));
                const address = { serverId: scope.serverId, sessionId };
                if (blocked) return { kind: 'locked', session: address, responsibleAccountId, reason: blocked };
                return { kind: 'open', session: address, responsibleAccountId };
            });
        });
    } catch (error) {
        return unavailable(readActionErrorCodeV1(error) ?? 'action_failed');
    }
}
