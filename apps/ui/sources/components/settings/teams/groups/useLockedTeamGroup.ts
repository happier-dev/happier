import * as React from 'react';
import type { TeamGroupV1 } from '@happier-dev/protocol/teams';

import type { LockedArtifactPresentation } from '@/components/artifacts/presentLockedArtifact';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { useLockedTeamLabel } from '../useLockedTeamLabel';

function groupNameLabel({ name }: Pick<TeamGroupV1, 'name'>) {
    return name.kind === 'available' ? name.label : null;
}

/** Why this person can't read a Group's name; see {@link useLockedTeamLabel}. */
export function useLockedTeamGroup(
    scope: ServerAccountScope | null,
    groups: readonly Pick<TeamGroupV1, 'name'>[],
): (group: Pick<TeamGroupV1, 'name'>) => LockedArtifactPresentation | null {
    const lockedLabel = useLockedTeamLabel(scope, groups.map(groupNameLabel));
    return React.useCallback((group) => lockedLabel(groupNameLabel(group)), [lockedLabel]);
}
