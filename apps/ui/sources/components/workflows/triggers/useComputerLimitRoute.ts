import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { computeLimitRoute } from '@/components/settings/compute/computeLimitRoute';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { managesTeamCompute } from '@/components/settings/teams/teamOverviewDestinations';
import { useHomeGovernanceViewerAccess } from '@/hooks/home/useHomeGovernanceSnapshot';
import { useTeamsDirectoryRow } from '@/hooks/teams/useTeamsDirectoryRow';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

/**
 * The page with the spending limit of the computer rented for each Run here: the Home's or the Team's, whoever pays.
 * Null for a computer nobody rents through the Home, and for a person that page turns away.
 */
export function useComputerLimitRoute(placement: WorkflowRunsOnTargetV1['sessionPlacement']): string | null {
    const preset = placement?.kind === 'preset' ? placement : null;
    const serverId = preset ? resolveServerProfileScopeIdForIdentifier(preset.homeId) : '';
    const { state } = useMachinePreset(serverId, preset?.presetId ?? '');
    const scope = useServerCredentialAccountScopeBinding(serverId).binding?.scope ?? null;
    const funding = state.value?.funding?.kind === 'home' ? state.value.funding : null;
    const team = useTeamsDirectoryRow(scope, funding?.teamId ?? '');
    const viewer = useHomeGovernanceViewerAccess(scope);
    if (!funding) return null;
    const opens = funding.teamId ? team !== null && managesTeamCompute(team.capabilities) : viewer?.access.capabilities.manageHomeSettings === true;
    return opens ? computeLimitRoute({ serverId, ...(funding.teamId ? { teamId: funding.teamId } : {}) }) : null;
}
