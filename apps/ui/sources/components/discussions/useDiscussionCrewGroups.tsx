import * as React from 'react';
import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';

import { CrewMark } from '@/agents/presentation/CrewMark';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { crewMarkAgentIds, useCrewMarkIds } from '@/components/settings/crews/crewMarks';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';

import { useDiscussionCrewPicker } from './useDiscussionCrewPicker';
import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';

const NO_SCOPE: ServerAccountScope = Object.freeze({ serverId: '', accountId: '' });

/**
 * The Crews a Discussion's agents were invited from, by id: name and mark for their heading in the participants list and
 * the thread's line about the invitation.
 * Read only when this person invited one; a Crew that is gone has no heading, and its agents stand with the others.
 */
export function useDiscussionCrewGroups(roster: DiscussionParticipantRoster | null, scope: ServerAccountScope | undefined) {
    const open = scope !== undefined && roster !== null && roster.participants.some(participant =>
        'launch' in participant && isDiscussionCrewParticipantLaunch(participant.launch));
    const { crews } = useDiscussionCrewPicker({ scope: scope ?? NO_SCOPE, open, crewId: null });
    const roles = useRoleCatalog(scope?.serverId ?? null, undefined, open);
    const presets = useHomeAiLaunchProfileCatalog(open ? scope : null);
    const markId = useCrewMarkIds(roles.entries, presets.profiles);
    return React.useMemo(() => new Map(open ? crews.map(crew => [crew.crewId, { name: crew.name,
        mark: () => <CrewMark icon={crew.icon} agentIds={crewMarkAgentIds(crew, markId)} size={ICON_SIZE.sm} /> }] as const) : []), [crews, markId, open]);
}
