import * as React from 'react';
import { buildCrewRosterMarkV1, type CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { CrewMark } from '@/agents/presentation/CrewMark';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { crewMarkAgentIds, useCrewMarkIds } from '@/components/settings/crews/crewMarks';
import { projectCrewRows } from '@/components/settings/crews/crewRows';

/** The chosen Crew's mark on the composer's Start as chip: the one its row in the picker has. */
export function SelectedCrewMark({ crew, serverId, size }: Readonly<{ crew: CrewArtifactV1; serverId: string | null; size: number }>) {
    const markId = useCrewMarkIds(useRoleCatalog(serverId).entries);
    const marks = React.useMemo(() => projectCrewRows(crew).ordered.map(({ row }) => buildCrewRosterMarkV1(row)), [crew]);
    return <CrewMark icon={crew.icon} agentIds={crewMarkAgentIds({ marks, startable: true }, markId)} size={size} />;
}
