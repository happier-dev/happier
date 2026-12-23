import * as React from 'react';
import type { PortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { buildCrewRosterMarkV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';
import { resolveHappierCollectionTreeChildIndentPx } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';

import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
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
import { CrewSetupNeeds } from './CrewSetupNeeds';
import { useCrewMarkIds } from './crewMarks';
import { projectCrewRows } from './crewRows';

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
    return { roles, rows, agentIdForRow: (row: CrewRowV1) => markId(buildCrewRosterMarkV1(row)) };
}

export function CrewCopyMark({ copy, size }: Readonly<{ copy: PortableCrewV1; size: number }>) {
    const { rows, agentIdForRow } = useCrewCopyRoster(copy);
    return <CrewMark icon={copy.crew.icon} size={size} presentation="stack"
        agentIds={rows.ordered.map(({ row }) => agentIdForRow(row))} />;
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
    const { theme } = useUnistyles();
    const { roles, rows, agentIdForRow } = useCrewCopyRoster(copy);
    const { lead, needs } = copy.crew;
    // `continues` carries, per ancestor level, whether that level's connector runs on past this branch.
    const renderRows = (entries: readonly CrewRowV1[], continues: readonly boolean[] = []): React.ReactNode => entries.map((row, index) => {
        const depth = rows.byId.get(row.rowId)!.depth;
        const last = index === entries.length - 1;
        const agentId = agentIdForRow(row);
        return <React.Fragment key={row.rowId}>
            <Item testID={`${testID}.row.${row.rowId}`} mode="info" showChevron={false}
                title={crewRowTitle(row, roles.find(entry => entry.roleId === row.roleId))}
                titleQualifier={depth === 0 ? t('crews.lead') : row.as === 'subagent' ? t('crews.subagent') : undefined}
                subtitle={row.job || undefined} subtitleLines={0}
                treeIndentPx={depth * resolveHappierCollectionTreeChildIndentPx()}
                treeGuide={depth > 0 ? { continues, last } : undefined}
                icon={agentId ? <AgentGlyphSlotMark agentId={agentId} slotPx={20} />
                    : <Icon name="users" size={20} color={theme.colors.text.tertiary} />} />
            {renderRows(rows.children.get(row.rowId) ?? [], depth > 0 ? [...continues, !last] : [])}
        </React.Fragment>;
    });
    const members = rows.children.get(undefined) ?? [];
    return <>
        <ItemGroup title={t('crews.whoIsIn')}>
            {lead ? renderRows([lead]) : null}
            {renderRows([...members.filter(row => row.as === 'session'), ...members.filter(row => row.as === 'subagent')])}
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
