import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable, PieceMark } from '@happier-dev/plugin-ui/presentation';

import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { Text } from '@/components/ui/text/Text';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { useWorkTheme } from '@/components/work/workTheme';

import { WorkMapLead } from './SessionWorkGroupedMap';
import { SessionWorkMapView } from './SessionWorkMapView';
import { canChooseWork } from './workBoardEntries';
import { presentWorkItem } from './WorkItemRow';
import { readWorkMapGroups } from './workMapGroups';
import { projectSessionWorkMap } from './workMapProducer';
import { useWorkSelection } from './workSelection';
import type { WorkItem, WorkProjection } from './workProjection';

const TEST_ID = 'folder-work-map';

/**
 * The Map of a folder somebody leads (lab `agents-at-work`, "A Session each"): the lead, and every Session under it on
 * a line of its own, finished ones too. When some of them lead others, or there are very many, it's the Map of a job.
 */
export function FolderWorkMap(props: Readonly<{
    leadId: string;
    leadTitle: string;
    leadAgentId: string | null;
    projection: WorkProjection;
    phone: boolean;
    onOpenItem: (item: WorkItem) => void;
}>) {
    const { leadAgentId, leadId, leadTitle, projection } = props;
    const sessions = projection.sessions;
    const ofAJob = React.useMemo(() => {
        const keys = new Set(sessions.map(({ key }) => key));
        return readWorkMapGroups(projection) !== null || projection.agents.length + projection.backgroundRuns.length > 0
            || sessions.some(({ parentKey }) => parentKey !== null && keys.has(parentKey));
    }, [projection, sessions]);
    // Each Session of a folder is its own piece: the same state as on the Board.
    const states = React.useMemo(() => new Map(projection.pieces.map(({ key, group }) => [key, group])), [projection.pieces]);
    const theme = useWorkTheme();
    const { keys: chosen, several, toggle } = useWorkSelection();
    const map = React.useMemo(() => ofAJob ? projectSessionWorkMap({ managerSessionId: leadId, leadTitle, leadAgentId, projection }) : null,
        [leadAgentId, leadId, leadTitle, ofAJob, projection]);
    if (map) return <SessionWorkMapView map={map} projection={projection} showFacts={false} testIDPrefix={TEST_ID} agentsOnly={false} onOpenItem={props.onOpenItem} />;
    return (
        <View style={styles.map} testID={TEST_ID}>
            <View style={props.phone ? styles.leadOnPhone : styles.lead}><WorkMapLead lead={{ title: leadTitle, agentId: leadAgentId }} wide testIDPrefix={TEST_ID} /></View>
            <View style={styles.stem} />
            <View style={styles.lines}>
                {sessions.map(item => {
                    const state = states.get(item.key) ?? 'waiting';
                    return (
                        <HappierPressable key={item.key} accessibilityRole="button" accessibilityLabel={presentWorkItem(item).accessibilityLabel}
                            onPress={() => several && canChooseWork({ group: state, item }) ? toggle(item.key) : props.onOpenItem(item)}
                            testID={`${TEST_ID}-session:${item.key}`}
                            style={({ hovered, pressed }) => [styles.line, chosen.has(item.key) || hovered || pressed ? styles.pressed : null]}>
                            <AgentMarkGlyph agentId={item.agentId ?? null} size={15} />
                            <PieceMark state={state} size={15} theme={theme} />
                            <Text variant="body" emphasis="medium" numberOfLines={1} style={styles.name}>{item.title}</Text>
                            <Text variant="meta" numberOfLines={1} style={styles.state}>{describePieceGroup(state)}</Text>
                        </HappierPressable>
                    );
                })}
            </View>
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    map: { width: '100%', maxWidth: 560, alignSelf: 'center', alignItems: 'center' },
    lead: { maxWidth: '100%' },
    leadOnPhone: { maxWidth: '100%', width: 302 },
    stem: { width: 1.5, height: 28, backgroundColor: theme.colors.border.default },
    lines: { width: '100%', padding: 10, borderRadius: 16, backgroundColor: theme.colors.surface.inset },
    line: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36, paddingHorizontal: 8, borderRadius: 8 },
    pressed: { backgroundColor: theme.colors.surface.selected },
    name: { flex: 1, minWidth: 0 },
    state: { color: theme.colors.text.secondary, flexShrink: 0 },
}));
