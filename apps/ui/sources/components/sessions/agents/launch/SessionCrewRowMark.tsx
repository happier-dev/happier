import type { SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { AgentMarkGlyph, ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { useCrewRowEngines } from '@/components/settings/crews/useCrewRowEngines';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';

const NO_STARTERS: readonly SessionCrewRowV1[] = [];

/** The Agent a crew row would start on, read only while its row is drawn: a row's icon, or a heading's `tile`. */
export function SessionCrewRowMark({ row, serverId, size, tile = false, starters = NO_STARTERS, sessionAgentId }: Readonly<{
    row: SessionCrewRowV1; serverId: string | null; size: number; tile?: boolean;
    /** The rows it hangs from that have not started either, nearest first. */
    starters?: readonly SessionCrewRowV1[];
    /** The Agent of the Session that starts it, for a row that names none. */
    sessionAgentId: string | null;
}>) {
    const resolution = useServerCredentialAccountScopeResolution(serverId);
    const engines = useCrewRowEngines({ scope: resolution.kind === 'bound' ? resolution.scope : null, roleEntries: useRoleCatalog(serverId).entries });
    const Mark = tile ? ExecutionRunAgentMark : AgentMarkGlyph;
    return <Mark size={size} agentId={engines.agentIdForRow(row, starters, true)
        ?? (engines.startEngineForRow(row, starters) === undefined ? sessionAgentId : null)} />;
}
