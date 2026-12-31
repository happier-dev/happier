import { SessionStatusActionResultV1Schema, type SessionId } from '@happier-dev/plugin-sdk/sessions';

import type { TriageDataActionContext } from '../actions/dataContext.js';
import { isHostCancellation } from '../hostCancellation.js';

type SessionReadContext = Pick<TriageDataActionContext, 'signal'> & Readonly<{
    services: Pick<TriageDataActionContext['services'], 'actions'>;
}>;

/** Read the exact Session under the current invocation's requester. */
export async function readTriageOwnedArchivedSession(sessionId: SessionId, context: SessionReadContext) {
    try {
        const status = SessionStatusActionResultV1Schema.safeParse(await context.services.actions.execute(
            'session.status.get', { sessionId }, { signal: context.signal }));
        if (!status.success || !('session' in status.data)) return null;
        const { session } = status.data;
        return session.id === sessionId && typeof session.archivedAt === 'number' && session.effectiveAccess?.level === 'owner'
            ? session : null;
    } catch (error) {
        if (isHostCancellation(error, context.signal)) throw error;
        return null;
    }
}
