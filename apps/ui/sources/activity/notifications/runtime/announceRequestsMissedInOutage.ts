import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readPendingNavigationDetailsBySessionId } from '@/sync/ops/sessionPendingNavigationDetails';
import { notifyActivityAgentRequest } from './activityLocalNotificationBus';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';

type Row = Pick<SessionListRenderableSession, 'agentStateVersion' | 'hasPendingPermissionRequests' | 'hasPendingUserActionRequests'>;
type Rows = Readonly<Record<string, Row>>;

const waits = (row: Row | undefined) => row?.hasPendingPermissionRequests === true || row?.hasPendingUserActionRequests === true;

/**
 * A new request is announced by its live socket frame, and frames are not replayed. After an outage the
 * Session rows show which Sessions started to wait; their requests are read once and announced as the
 * frame would have done. Browsers and the desktop App have no push from the Home that could do it.
 */
export async function announceRequestsMissedInOutage(input: Readonly<{
    scope: ServerAccountScope;
    sinceMs: number;
    before: Rows;
    after: Rows;
}>): Promise<void> {
    const { scope, before, after } = input;
    const sessionIds = Object.keys(after).filter(id => after[id] !== before[id] && waits(after[id])
        && after[id]!.agentStateVersion !== before[id]?.agentStateVersion);
    if (sessionIds.length === 0) return;
    const details = await readPendingNavigationDetailsBySessionId(scope.serverId, sessionIds, scope);
    for (const [sessionId, result] of details) {
        if (result.kind !== 'available') continue;
        for (const request of result.requests) {
            // Where the row showed that nothing waits, all are new; otherwise only the time tells them from older ones.
            const row = before[sessionId];
            const nothingWaited = row?.hasPendingPermissionRequests === false && row.hasPendingUserActionRequests === false;
            if (!nothingWaited && (request.createdAt ?? 0) < input.sinceMs) continue;
            notifyActivityAgentRequest({
                address: { serverId: scope.serverId, sessionId }, requestId: request.id, requestKind: request.kind,
                toolName: request.tool, toolArgs: request.arguments,
                ...(request.turnId ? { turnId: request.turnId } : {}),
                ...pendingRequestOccurrenceFacts(request),
            });
        }
    }
}
