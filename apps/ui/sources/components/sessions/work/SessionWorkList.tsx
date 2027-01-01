import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_WORK_PANE_METRICS, type PieceGroup } from '@happier-dev/plugin-ui/presentation';

import { WorkConnectedAccountCards } from './WorkFailureCards';
import { WorkPieceSection } from './WorkPieceRow';
import type { WorkPieceFilter } from './workPieces';
import type { WorkItem, WorkProjection, WorkStateGroups } from './workProjection';
import { COLUMN_AGENT_ROWS, useWorkListGroups, WORK_STATE_SECTIONS, WorkStateRows, WorkStateSection, type WorkRoster } from './WorkStateSection';

const NO_TEXTS: ReadonlyMap<string, string> = new Map();
const NO_ROWS: WorkRoster['rowByEntryId'] = new Map();
const NOOP = () => {};
const NO_FULL_PRESS = () => null;

/** The List over the whole width: one column of the pane's own groups and rows, in the middle. */
export const SessionWorkList = React.memo(function SessionWorkList(props: Readonly<{
    /** Null in a folder, which no Session owns. */
    sessionId: string | null; serverId: string | null; projection: WorkProjection; groups: WorkStateGroups; show: WorkPieceFilter; onOpenItem: (item: WorkItem) => void;
}>) {
    const { groups, onOpenItem, projection, serverId, sessionId, show } = props;
    const { stateGroups, agentsByColumn, titleTailStartByKey } = useWorkListGroups(projection, show, groups, false);
    const [opened, setOpened] = React.useState<ReadonlySet<PieceGroup>>(() => new Set());
    const roster = React.useMemo((): WorkRoster => ({
        sessionId, serverId, session: null, sessionAgentId: null, rowByEntryId: NO_ROWS, activityPreviewById: NO_TEXTS, originLabelById: NO_TEXTS,
        onOpenItem, onOpenPreview: NOOP, readFullPress: NO_FULL_PRESS, onLaunchTeammate: null,
    }), [onOpenItem, serverId, sessionId]);
    return (
        <View testID="session-work-wide-list" style={styles.column}>
            {show === 'agents' ? <WorkConnectedAccountCards projection={projection} /> : <WorkPieceSection projection={projection} serverId={serverId} onOpenItem={onOpenItem} agents={agentsByColumn ?? undefined}
                renderAgents={(column, items) => <WorkStateRows items={items} titleTailStartByKey={titleTailStartByKey} roster={roster}
                    collapsedRows={COLUMN_AGENT_ROWS} expanded={opened.has(column)} agentsAside testID={`session-work-wide-agents-${column}`}
                    onShowAll={() => setOpened(current => new Set([...current, column]))} />} />}
            {show === 'work' || stateGroups === null ? null : WORK_STATE_SECTIONS.filter(({ key }) => agentsByColumn === null || key === 'archived').map(section => (
                <WorkStateSection key={section.key} section={section} items={stateGroups[section.key]} loading={false}
                    loadArchivedRowContent={section.key === 'archived'} titleTailStartByKey={titleTailStartByKey} roster={roster} />
            ))}
        </View>
    );
});

/** As wide as a list is read easily, measured at its words. */
const READING_PX = 672;

const styles = StyleSheet.create((theme) => ({
    column: { width: '100%', maxWidth: READING_PX + 2 * HAPPIER_WORK_PANE_METRICS.rowInsetPx, alignSelf: 'center', gap: theme.space.s16 },
}));
