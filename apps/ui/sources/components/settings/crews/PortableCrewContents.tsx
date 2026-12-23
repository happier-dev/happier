import * as React from 'react';
import type { PortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { buildCrewRosterMarkV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';

import { CrewMark } from '@/agents/presentation/CrewMark';
import { STORE_KIND_GLYPHS } from '@/components/store/catalog/StoreItemMark';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { buildRoleCatalog, roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { crewRosterNames, crewRowTitle } from './crewRowPresentation';
import { CrewRosterList } from './CrewRosterList';
import { CrewSetupNeeds } from './CrewSetupNeeds';
import { useCrewMarkIds } from './crewMarks';
import { projectCrewRows, crewRowStarters } from './crewRows';

const readCrewCopyRoles = (copy: PortableCrewV1) => buildRoleCatalog({ overrides: {}, items: copy.roles.map((role, index) => ({
    roleId: `role-${index + 1}`, role, shared: false, viewOnly: false, migratedFromV0_2: false })) });

/** Who is in a copy, in the words a saved Crew's card uses. */
export function crewCopyRosterNames(copy: PortableCrewV1): string {
    const roles = new Map(readCrewCopyRoles(copy).map(entry => [entry.roleId, entry]));
    const { lead, members } = copy.crew;
    return crewRosterNames([...(lead ? [lead] : []), ...members]
        .map(row => crewRowTitle(row, row.roleId ? roles.get(row.roleId) : undefined)), lead !== undefined);
}

/** A copy carries its own Roles and presets, named by their place in it. Its rows read those, never the Account's. */
function useCrewCopyRoster(copy: PortableCrewV1) {
    const roles = React.useMemo(() => readCrewCopyRoles(copy), [copy]);
    const presetTargets = React.useMemo(() => new Map(copy.presets.flatMap(preset =>
        preset.preferredAgentTargetKey ? [[preset.id, preset.preferredAgentTargetKey] as const] : [])), [copy]);
    const rows = React.useMemo(() => projectCrewRows(copy.crew), [copy]);
    const markId = useCrewMarkIds(roles, presetTargets);
    return { roles, rows, agentIdForRow: (row: CrewRowV1, starters: readonly CrewRowV1[]) =>
        markId(buildCrewRosterMarkV1(row), starters.map(buildCrewRosterMarkV1), copy.crew.lead === undefined) };
}

/** Fits any leading slot; a card, with room beside its title, asks for the full stack. */
export function CrewCopyMark({ copy, size, presentation }: Readonly<{
    copy: PortableCrewV1; size: number; presentation?: 'slot' | 'stack';
}>) {
    const { rows, agentIdForRow } = useCrewCopyRoster(copy);
    return <CrewMark icon={copy.crew.icon} size={size} presentation={presentation}
        agentIds={rows.ordered.map(({ row }) => agentIdForRow(row, crewRowStarters(rows, row)))} />;
}

/** How many Sessions and Subagents a copy has, in the words a saved Crew uses. */
export function crewCopyCounts({ crew }: PortableCrewV1): string[] {
    const subagents = crew.members.filter(row => row.as === 'subagent').length;
    return [t('crews.sessionCount', { count: crew.members.length - subagents + (crew.lead ? 1 : 0) }),
        t('crews.subagentCount', { count: subagents })];
}

/**
 * What a Crew copy holds before it is anyone's: who is in it, what it works best with, and what is copied along.
 * Browse, the Store listing and the publish sheet all show this one reading of the same portable copy.
 */
export function PortableCrewContents({ copy, scope, hints = true, testID }: Readonly<{
    copy: PortableCrewV1;
    /** The reader's Account, to say which accounts the Crew works best with are already connected. */
    scope: ServerAccountScope | null;
    /** What happens when the reader saves their own. Off for the author, whose copy is leaving. */
    hints?: boolean;
    testID: string;
}>) {
    const { roles, agentIdForRow } = useCrewCopyRoster(copy);
    const { needs } = copy.crew;
    return <>
        <ItemGroup title={t('crews.whoIsIn')}>
            <CrewRosterList crew={copy.crew} testID={testID} agentIdForRow={agentIdForRow}
                titleOf={row => crewRowTitle(row, roles.find(entry => entry.roleId === row.roleId))} />
        </ItemGroup>
        {needs ? <CrewSetupNeeds needs={needs} scope={scope} testID={`${testID}.needs`}
            title={t('crews.worksBestWith')} description={hints ? t('crews.worksBestHint') : undefined} /> : null}
        {roles.length + copy.presets.length > 0 ? <ItemGroup title={t('crews.copiedWith')} description={hints ? t('crews.copiedWithHint') : undefined}>
            {roles.length > 0 ? <Item testID={`${testID}.roles`} mode="info" showChevron={false} titleLines={0}
                icon={<Icon name={STORE_KIND_GLYPHS.role} />} title={joinList(roles.map(entry => roleDisplayName(entry.role)))}
                subtitle={t('crews.roles')} /> : null}
            {copy.presets.length > 0 ? <Item testID={`${testID}.presets`} mode="info" showChevron={false} titleLines={0}
                icon={<Icon name={STORE_KIND_GLYPHS.launchProfile} />} title={joinList(copy.presets.map(preset => preset.name))}
                subtitle={t('crews.sessionPresets')} /> : null}
        </ItemGroup> : null}
    </>;
}
