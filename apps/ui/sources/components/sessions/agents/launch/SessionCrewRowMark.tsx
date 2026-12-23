import { buildCrewRosterMarkV1 } from '@happier-dev/protocol/sessions';
import type { SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { useCrewMarkIds } from '@/components/settings/crews/crewMarks';

/** The Agent a crew row would start on, read only while its row is drawn. */
export function SessionCrewRowMark({ row, serverId, size }: Readonly<{ row: SessionCrewRowV1; serverId: string | null; size: number }>) {
    const markId = useCrewMarkIds(useRoleCatalog(serverId).entries);
    return <ExecutionRunAgentMark agentId={markId(buildCrewRosterMarkV1(row))} size={size} />;
}
