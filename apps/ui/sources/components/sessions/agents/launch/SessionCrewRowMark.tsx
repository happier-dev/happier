import { buildCrewRosterMarkV1 } from '@happier-dev/protocol/sessions';
import type { SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { AgentMarkGlyph, ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { useCrewMarkIds } from '@/components/settings/crews/crewMarks';

/** The Agent a crew row would start on, read only while its row is drawn: a row's icon, or a heading's `tile`. */
export function SessionCrewRowMark({ row, serverId, size, tile = false }: Readonly<{ row: SessionCrewRowV1; serverId: string | null; size: number; tile?: boolean }>) {
    const markId = useCrewMarkIds(useRoleCatalog(serverId).entries);
    const Mark = tile ? ExecutionRunAgentMark : AgentMarkGlyph;
    return <Mark agentId={markId(buildCrewRosterMarkV1(row))} size={size} />;
}
