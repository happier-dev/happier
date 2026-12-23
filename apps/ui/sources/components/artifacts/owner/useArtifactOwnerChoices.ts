import * as React from 'react';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { TeamSummaryV1 } from '@happier-dev/protocol/teams';

import { teamsDirectoryHomeReason } from '@/components/settings/teams/teamsDirectoryViewState';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { t } from '@/text';

export type ArtifactTeamOwner = Extract<ArtifactOwnerV1, { kind: 'team' }>;

export function canCreateTeamOwnedArtifact(team: Pick<TeamSummaryV1, 'capabilities'>): boolean {
    return team.capabilities.manageSettings;
}

export function useArtifactOwnerChoices(serverId: string | null, enabled: boolean) {
    const serverIds = React.useMemo(() => serverId ? [serverId] : [], [serverId]);
    const directory = useTeamsDirectory({ serverIds, enabled: enabled && serverId !== null });
    const choices = React.useMemo(() => [
        { id: 'yours', title: t('projects.sources.groupYours') },
        ...directory.rows.filter(({ team }) => canCreateTeamOwnedArtifact(team))
            .map(({ team }) => ({ id: team.id, title: team.name })),
    ], [directory.rows]);
    const unavailable = directory.unavailableHomes[0];
    return {
        choices,
        notice: unavailable ? teamsDirectoryHomeReason(unavailable) : null,
        more: directory.hasMore ? directory.loadMore : undefined,
        retry: unavailable?.retryable ? directory.refresh : undefined,
    };
}
