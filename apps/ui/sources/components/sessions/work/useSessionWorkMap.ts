import * as React from 'react';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { SessionAgentActivityState } from '@/hooks/session/useSessionAgentActivity';
import { sessionNameInCrew } from '@/utils/sessions/sessionCrewNames';

import { useSessionWorkOpeners } from './useSessionWorkOpeners';
import { projectSessionWorkMap } from './workMapProducer';
import type { WorkProjection } from './workProjection';

/** The map and its openers consume the same Work facts as the containing list or open pane. */
export function useSessionWorkMap(params: Readonly<{
    sessionId: string;
    serverId: string | null;
    scopeId: string;
    session: Session | null | undefined;
    projection: WorkProjection | null;
    subagents: readonly SessionSubagent[];
    agentActivity?: SessionAgentActivityState | null;
    /** A list-only Work tab keeps its openers without building unseen map nodes. */
    active?: boolean;
}>) {
    const metadata = params.session ? readSessionOwnerMetadataView(params.session) : null;
    const roles = React.useMemo(() => readSessionRolesV1(metadata), [metadata]);
    const leadTitle = params.session ? sessionNameInCrew(params.session, roles, params.serverId) : '';
    const leadAgentId = params.session ? readSessionPresentationAgentId(params.session) : null;
    const { sessionId, projection, active = true } = params;
    const openers = useSessionWorkOpeners(params);
    const map = React.useMemo(() => active && projection
        ? projectSessionWorkMap({ managerSessionId: sessionId, leadTitle, leadAgentId, projection })
        : null, [active, leadAgentId, leadTitle, projection, sessionId]);
    return { map, leadTitle, leadAgentId, ...openers };
}
