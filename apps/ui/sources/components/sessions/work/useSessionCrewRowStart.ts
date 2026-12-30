import type { SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { crewSetupProblemText } from '@/components/settings/crews/CrewRosterRow';
import { crewRoleProblem, crewRoleProblemText } from '@/components/settings/crews/crewRowPresentation';
import { useCrewRowEngines } from '@/components/settings/crews/useCrewRowEngines';
import type { CrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

/**
 * What a start of a row of a running Session's list would meet: why it can't start, by the same two checks its Crew
 * page makes, with what repairs it; and how many Automations it brings.
 */
export function useSessionCrewRowStart(
    row: SessionCrewRowV1,
    starters: readonly SessionCrewRowV1[],
    serverId: string,
    sessionAgentTargetKey: string | null,
    crewReferences: CrewReferences,
): Readonly<{ problem: Readonly<{ text: string; fix: string }> | null; automationCount: number }> {
    const roles = useRoleCatalog(serverId);
    const resolution = useServerCredentialAccountScopeResolution(serverId);
    const { setupProblemForRow, automationsForRow } = useCrewRowEngines({ scope: resolution.kind === 'bound' ? resolution.scope : null, roleEntries: roles.entries });
    const role = row.roleId ? roles.entries.find(entry => entry.roleId === row.roleId) : undefined;
    const roleProblem = crewRoleProblem(row, role, roles.status);
    const automationCount = row.as === 'session' ? automationsForRow(row)?.length ?? 0 : 0;
    if (roleProblem) return { automationCount, problem: { text: crewRoleProblemText(roleProblem, role, false), fix: t('crews.chooseRole') } };
    const setupProblem = setupProblemForRow(row, starters, sessionAgentTargetKey, crewReferences);
    return { automationCount, problem: setupProblem ? { text: crewSetupProblemText(setupProblem, row, false), fix: t('crews.chooseSetup') } : null };
}
