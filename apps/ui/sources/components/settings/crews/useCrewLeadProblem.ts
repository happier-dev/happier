import * as React from 'react';

import type { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import type { CrewSummary } from './crewEditorActions';
import { crewRoleProblem } from './CrewRosterRow';
import { findCrewRowPreset } from './crewRowPresentation';

/**
 * Why a listed Crew can't start, from its lead's mark: the same two checks its own page makes on the lead's row. Null
 * while the Roles or presets that decide it are still being read.
 */
export function useCrewLeadProblem(scope: ServerAccountScope | null, roles: Pick<ReturnType<typeof useRoleCatalog>, 'entries' | 'status'>) {
    const { profiles, hasCompleteData } = useHomeAiLaunchProfileCatalog(scope);
    return React.useCallback(({ startable, marks }: Pick<CrewSummary, 'startable' | 'marks'>): string | null => {
        const lead = startable ? marks[0] : undefined;
        if (!lead) return null;
        const role = lead.roleId ? roles.entries.find(entry => entry.roleId === lead.roleId) : undefined;
        const problem = crewRoleProblem(lead, role, roles.status);
        if (problem) return problem === 'off' && role ? t('crews.leadRoleOff', { name: roleDisplayName(role.role) }) : t('crews.leadRoleGone');
        return lead.setup?.kind === 'preset' && hasCompleteData && !findCrewRowPreset(lead, profiles) ? t('crews.leadPresetMissing') : null;
    }, [hasCompleteData, profiles, roles.entries, roles.status]);
}
