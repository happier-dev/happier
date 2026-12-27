import type { SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { crewRoleProblem, crewRoleProblemText, crewSetupProblemText } from '@/components/settings/crews/CrewRosterRow';
import { useCrewRowEngines } from '@/components/settings/crews/useCrewRowEngines';
import type { CrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

/** Why a row of a running Session's list can't start, by the same two checks its Crew page makes, and what repairs it. */
export function useSessionCrewRowProblem(
    row: SessionCrewRowV1,
    starters: readonly SessionCrewRowV1[],
    serverId: string,
    crewReferences: CrewReferences,
): Readonly<{ text: string; fix: string }> | null {
    const roles = useRoleCatalog(serverId);
    const resolution = useServerCredentialAccountScopeResolution(serverId);
    const { setupProblemForRow } = useCrewRowEngines({ scope: resolution.kind === 'bound' ? resolution.scope : null, roleEntries: roles.entries });
    const role = row.roleId ? roles.entries.find(entry => entry.roleId === row.roleId) : undefined;
    const roleProblem = crewRoleProblem(row, role, roles.status);
    if (roleProblem) return { text: crewRoleProblemText(roleProblem, role, false), fix: t('crews.chooseRole') };
    const setupProblem = setupProblemForRow(row, starters, false, crewReferences);
    return setupProblem ? { text: crewSetupProblemText(setupProblem, row, false), fix: t('crews.chooseSetup') } : null;
}
