import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveSessionActionDefaultBackendTitle } from '@/sync/domains/session/resolveSessionActionDefaultBackendTitle';
import { useSessionSelector } from '@/sync/store/hooks';

/** Who leads this Session's Work, by the name a person writes to. */
export function useLeadAgent(sessionId: string, serverId: string | null) {
    const agentId = useSessionSelector(sessionId, serverId, session => resolveAgentIdFromSessionMetadata(session?.metadata ?? null));
    const name = useSessionSelector(sessionId, serverId, session => resolveSessionActionDefaultBackendTitle({ session, fallbackTitle: resolveAgentCatalogTitle(agentId ?? '') }));
    return { agentId, name };
}
