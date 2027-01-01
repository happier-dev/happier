import * as React from 'react';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { TeamSummaryV1 } from '@happier-dev/protocol/teams';

import { teamsDirectoryHomeReason } from '@/components/settings/teams/teamsDirectoryViewState';
import { readCompleteActiveMemberTeamsDirectory, useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

export type ArtifactTeamOwner = Extract<ArtifactOwnerV1, { kind: 'team' }>;

export function canCreateTeamOwnedArtifact(team: Pick<TeamSummaryV1, 'capabilities'>): boolean {
    return team.capabilities.manageSettings;
}

function personalChoice(): Readonly<{ id: string; title: string; logo?: TeamSummaryV1['logo'] }> {
    return { id: 'yours', title: t('projects.sources.groupYours') };
}

export function readSoleArtifactOwnerChoice(scope: ServerAccountScope) {
    const teams = readCompleteActiveMemberTeamsDirectory(scope);
    return teams && !teams.some(canCreateTeamOwnedArtifact) ? personalChoice() : null;
}

/** The Teams this person can create for, without asking the Home. `null`: the directory isn't fully known here. */
export function readArtifactTeamOwnerChoices(scope: ServerAccountScope) {
    return readCompleteActiveMemberTeamsDirectory(scope)?.filter(canCreateTeamOwnedArtifact)
        .map(team => ({ id: team.id, title: team.name, logo: team.logo })) ?? null;
}

export function useArtifactOwnerChoices(serverId: string | null, enabled: boolean) {
    const serverIds = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
    const directory = useTeamsDirectory({ serverIds, enabled: enabled && serverId !== null });
    const choices = React.useMemo(() => [
        personalChoice(),
        ...directory.rows.filter(({ team }) => canCreateTeamOwnedArtifact(team))
            .map(({ team }) => ({ id: team.id, title: team.name, logo: team.logo })),
    ], [directory.rows]);
    const unavailable = directory.unavailableHomes[0];
    return {
        choices,
        notice: unavailable ? teamsDirectoryHomeReason(unavailable) : null,
        more: directory.hasMore ? directory.loadMore : undefined,
        retry: unavailable?.retryable ? directory.refresh : undefined,
    };
}
