import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { CrewArtifactV1, CrewRowV1 } from '@happier-dev/protocol/sessions';

import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';

import { crewRowStarters, projectCrewRows, type CrewRows } from './crewRows';

/** Who is in a Crew, to read: its lead, the Sessions under it, then its Subagents, as one tree. */
export function CrewRosterList({ crew, titleOf, agentIdForRow, metaOf, density, testID }: Readonly<{
    crew: Pick<CrewArtifactV1, 'lead' | 'members' | 'name'>;
    titleOf: (row: CrewRowV1) => string;
    agentIdForRow: (row: CrewRowV1, starters: readonly CrewRowV1[]) => string | null;
    /** What a row starts with, beside its title. */
    metaOf?: (row: CrewRowV1) => string | undefined;
    density?: React.ComponentProps<typeof Item>['density'];
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const rows: CrewRows = React.useMemo(() => projectCrewRows(crew), [crew]);
    const topLevel = rows.children.get(undefined) ?? [];
    const members = [...topLevel.filter(row => row.as === 'session'), ...topLevel.filter(row => row.as === 'subagent')];
    // `continues` carries, per ancestor level, whether that level's connector runs on past this branch.
    const render = (entries: readonly CrewRowV1[], inTree: boolean, continues: readonly boolean[] = [], closes = true): React.ReactNode => entries.map((row, index) => {
        const isLead = row.rowId === crew.lead?.rowId;
        const last = closes && index === entries.length - 1;
        const agentId = agentIdForRow(row, crewRowStarters(rows, row));
        return <React.Fragment key={row.rowId}>
            <Item testID={testID ? `${testID}.row.${row.rowId}` : undefined} mode="info" showChevron={false} density={density}
                title={titleOf(row)} titleQualifier={isLead ? t('crews.lead') : row.as === 'subagent' ? t('crews.subagent') : undefined}
                titleMeta={metaOf?.(row)} subtitle={row.job || undefined} subtitleLines={0}
                treeGuide={inTree ? { continues, last } : undefined}
                treeHasChildren={(rows.children.get(row.rowId)?.length ?? 0) > 0 || (isLead && members.length > 0)}
                icon={agentId ? <AgentGlyphSlotMark agentId={agentId} slotPx={20} />
                    : <Icon name="users" size={20} color={theme.colors.text.tertiary} />} />
            {/* What the lead starts shares one level with the crew's other members, so its line runs on to them. */}
            {render(rows.children.get(row.rowId) ?? [], true, inTree ? [...continues, !last] : [], !isLead || members.length === 0)}
        </React.Fragment>;
    });
    return <>{crew.lead ? render([crew.lead], false) : null}{render(members, crew.lead !== undefined)}</>;
}
