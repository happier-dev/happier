import * as React from 'react';
import { useProjectSources } from '@/components/projects/sources/useProjectSources';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useMachinePreset, useMachinePresets } from '@/components/settings/machines/managed/useMachinePresets';
import type { TeamSectionContext } from '@/components/settings/teams/teamSectionContext';
import { useOpenedTeamCredentialDisplayNames } from '@/components/settings/teams/credentials/teamCredentialPrivateLabels';
import { useLockedTeamLabel } from '@/components/settings/teams/useLockedTeamLabel';
import { useTeamCredentialResourceCatalog } from '@/hooks/teams/useTeamCredentialResources';
import { useTeamSharedResourcesSummary } from '@/hooks/teams/useTeamSharedResourcesSummary';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildManagedSessionDefaultsContext } from '@happier-dev/protocol/teams';
import { readManagedSessionDefaults } from '@/sync/ops/teams/managedSessionDefaults';

export type TeamSetupResourceContext = Readonly<Pick<TeamSectionContext, 'scope' | 'address' | 'team'> & {
    lifetime: ServerAccountScopeLifetime;
    preview?: boolean;
}>;

/**
 * Whether a Team shares anything a member can set up: a Machine setup, a Project Source or a key.
 * `null` while a read that could still change the answer is out. A read that failed or is incomplete
 * counts as something, because the setup page is where that is said.
 */
export function readTeamSetupOffer(input: Readonly<{
    hasPreset: boolean;
    sources: ReturnType<typeof useProjectSources>['state'];
    /** How many keys the Team shares; `null` until its owner answers. */
    keys: number | 'unreadable' | null;
}>): boolean | null {
    const { sources, keys } = input;
    if (input.hasPreset || sources.rows.length > 0 || keys === 'unreadable' || (keys !== null && keys > 0)) return true;
    if (sources.status === 'initial' || sources.status === 'loading' || keys === null) return null;
    return sources.status !== 'ready' || !sources.coverage.complete;
}

/** Preset and Source detail shared by Joined and Setup. */
function useTeamSetupResourceDetails(context: TeamSetupResourceContext) {
    const defaults = context.team.policy.managedDefaults;
    const managedDefaults = context.preview ? null : readManagedSessionDefaults({
        serverId: context.scope.serverId, teamId: context.address.teamId,
        memberAccountId: context.scope.accountId, agentTargetKey: '',
        context: buildManagedSessionDefaultsContext({ team: context.team, primaryTeamId: context.address.teamId }),
    });
    const placement = managedDefaults?.status === 'ready' ? managedDefaults.defaults.placement.value : undefined;
    const preset = useMachinePreset(context.scope.serverId, placement?.kind === 'preset' ? placement.presetId : '');
    const teamPlacement = context.preview && defaults?.team.placement?.kind === 'preset' ? defaults.team.placement : null;
    const { serverId } = context.scope;
    const previewHome = teamPlacement && getServerProfileById(serverId)?.serverIdentityId === teamPlacement.homeId;
    const teamPresets = useMachinePresets(previewHome ? [serverId] : [], undefined, {
        sharedWithTeamId: context.address.teamId,
    });
    const previewPreset = teamPlacement ? {
        row: teamPresets.presetsByServerId[serverId]?.find(row => row.id === teamPlacement.presetId && row.sharedWithTeamScope === 'team'),
        loading: teamPresets.statesByServerId[serverId]?.loading === true,
    } : null;
    const sources = useProjectSources(context.scope, {
        lifetime: context.lifetime,
        sharedWithTeamId: context.address.teamId,
        repositoryFacts: false,
    });
    return {
        defaults,
        managedDefaultsStatus: context.team.policy.managedDefaultsStatus,
        preset: placement?.kind === 'preset' ? preset : null,
        previewPreset,
        sources,
    };
}

/** Joined includes the Home summary alongside the admitted preset and Sources. */
export function useTeamSetupResourceSummary(context: TeamSetupResourceContext) {
    const sharedResources = useTeamSharedResourcesSummary({
        scope: context.scope, address: context.address, enabled: !context.preview,
    });
    return { ...useTeamSetupResourceDetails(context), sharedResources };
}

/** Setup also needs the credential choices for binding keys. */
export function useTeamSetupResources(context: TeamSetupResourceContext) {
    const summary = useTeamSetupResourceDetails(context);
    const rows = summary.sources.state.rows;
    // Repository-free Sources still carry shared setup/defaults. Keep them visible;
    // only repository selectors can enter the native clone plan.
    const sourceKinds = React.useMemo(() => {
        // The scoped Source catalog distinguishes whole-Team access from the viewer's Group grants.
        const visible = context.preview ? rows.filter(source =>
            source.sharedWithTeamScope === 'team' || source.sharedWithTeamScope === 'team_and_group') : rows;
        return {
            repositorySources: visible.filter(source => source.repository !== undefined),
            repositoryFreeSources: visible.filter(source => source.repository === undefined),
        };
    }, [context.preview, rows]);
    const credentialFeatureEnabled = useFeatureEnabled('teams.credentialResources', {
        scopeKind: 'spawn', serverId: context.scope.serverId,
    });
    const credentialsEnabled = !context.preview && credentialFeatureEnabled;
    const credentials = useTeamCredentialResourceCatalog({
        scope: context.scope, address: context.address, enabled: credentialsEnabled,
    });
    const credentialDisplayNames = useOpenedTeamCredentialDisplayNames({
        scope: context.scope, resources: credentials.resources, enabled: credentialsEnabled,
    });
    const lockedCredentialLabel = useLockedTeamLabel(context.scope, credentials.resources.map(resource => resource.displayName));
    return {
        ...summary,
        ...sourceKinds,
        credentials,
        credentialsEnabled,
        credentialDisplayNames,
        lockedCredentialLabel,
    };
}

export type TeamSetupResources = ReturnType<typeof useTeamSetupResources>;
