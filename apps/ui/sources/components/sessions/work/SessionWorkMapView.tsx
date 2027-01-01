import * as React from 'react';

import { WorkConnectedAccountCards } from './WorkFailureCards';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveHappierWorkMapNodePosition, joinHappierFacts, type HappierWorkMapNodePresentation } from '@happier-dev/plugin-ui/presentation';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { WorkMapView } from '@/components/work/map/WorkMapView';
import { workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { t } from '@/text';

import { SessionWorkGroupedMap } from './SessionWorkGroupedMap';
import { readWorkMapGroups } from './workMapGroups';
import { readWorkFoldedFromMap, type SessionWorkMap, type SessionWorkMapNode } from './workMapProducer';
import type { WorkItem, WorkProjection } from './workProjection';
import { WorkPieceMarks } from './WorkPieceRow';

/**
 * The Work tab's Map (lab `session-A2`, `session-B`): the lead and what it started, drawn by the one
 * neutral map renderer. This producer supplies only its words — the state word in the status slot and
 * each node's spoken position — and opens a node exactly where its Work row opens.
 */

const stylesheet = StyleSheet.create((theme) => ({
    subtitle: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    root: {
        gap: theme.space.s8,
    },
    foldNote: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        paddingHorizontal: theme.space.s8,
    },
    status: {
        // The map's trailing slot caps the word's width; a long word truncates before the name does.
        flexShrink: 1,
        minWidth: 0,
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    statusWithPieces: {
        flexDirection: 'row',
        flexShrink: 1,
        alignItems: 'center',
        gap: theme.space.s8,
        minWidth: 0,
    },
}));

type SessionWorkMapViewProps = Readonly<{
    map: SessionWorkMap;
    projection: WorkProjection;
    /**
     * Each node's quiet facts under its name. The sidebar map (lab `session-A2`) draws one line per
     * node (mark, name, state); the Details pane (lab `session-B`) has the room for the facts.
     */
    showFacts: boolean;
    testIDPrefix: string;
    /** Show leaves only the agents: they stand without their pieces. */
    agentsOnly?: boolean;
    onOpenItem: (item: WorkItem) => void;
    canOpenItem?: (item: WorkItem) => boolean;
}>;

export const SessionWorkMapView = React.memo((props: SessionWorkMapViewProps) => {
    const groups = React.useMemo(() => readWorkMapGroups(props.projection), [props.projection]);
    const lead = props.map.nodesById.get(props.map.rootNodeIds[0] ?? '');
    return <>
        <WorkConnectedAccountCards projection={props.projection} />
        {groups && lead?.kind === 'lead'
        ? <SessionWorkGroupedMap groups={groups} lead={{ title: lead.label, agentId: lead.agentId }} projection={props.projection} showPieces={!props.agentsOnly}
            testIDPrefix={props.testIDPrefix} onOpenItem={props.onOpenItem} canOpenItem={props.canOpenItem} />
        : <SessionWorkCardMap {...props} />}
    </>;
});

/** A few agents: a card for each, under whoever it reports to. */
const SessionWorkCardMap = React.memo((props: SessionWorkMapViewProps) => {
    const styles = stylesheet;
    const { map, projection, onOpenItem, canOpenItem, showFacts } = props;
    const itemByKey = React.useMemo(() => {
        const byKey = new Map<string, WorkItem>();
        for (const item of [...projection.sessions, ...projection.workflows, ...projection.backgroundRuns, ...projection.agents, ...projection.projectCommands]) {
            byKey.set(item.key, item);
        }
        return byKey;
    }, [projection]);

    const accessibilityLabelForNode = React.useCallback((node: SessionWorkMapNode) => {
        const position = resolveHappierWorkMapNodePosition(map, node);
        return [
            node.label,
            node.status?.word ?? null,
            position.parent
                ? t('sessionWork.map.positionUnder', { position: position.position, total: position.total, parent: position.parent.label })
                : null,
        ].filter(Boolean).join(', ');
    }, [map]);
    // Its pieces are small marks at their agent, beside its state: a lane's narrow card has no other line.
    const { piecesByWorkerKey } = projection;
    const renderStatus = React.useCallback((node: SessionWorkMapNode) => {
        const word = node.status ? (
            <Text
                numberOfLines={1}
                style={[
                    styles.status,
                    workStatusWordStyle(node.status.tone),
                ]}
            >
                {node.status.word}
            </Text>
        ) : null;
        const pieces = piecesByWorkerKey.get(node.nodeId);
        return pieces ? <View style={styles.statusWithPieces}>{word}<WorkPieceMarks workerKey={node.nodeId} pieces={pieces} /></View> : word;
    }, [piecesByWorkerKey, styles]);
    const onOpen = React.useCallback((node: SessionWorkMapNode) => {
        const item = itemByKey.get(node.nodeId);
        if (item) onOpenItem(item);
    }, [itemByKey, onOpenItem]);
    const isNodeDisabled = React.useCallback((node: SessionWorkMapNode) => {
        const item = itemByKey.get(node.nodeId);
        return !item || canOpenItem?.(item) === false;
    }, [canOpenItem, itemByKey]);
    // The lead's reports sit side by side under it (lab `session-A2`); a report's own reports stack
    // under it. Each node carries its own tone, and the shared treatment decides what that draws; the
    // lead has no state, so it is never tinted for what its reports need (S-6).
    const presentNode = React.useCallback((node: SessionWorkMapNode): HappierWorkMapNodePresentation => ({
        appearance: 'card',
        childLayout: node.kind === 'lead' ? 'lanes' : 'sequence',
        tone: node.status?.tone ?? 'neutral',
        // A settled report is drawn in the quiet ink so it never reads like work still going.
        muted: node.settled,
    }), []);
    const renderLeading = React.useCallback((node: SessionWorkMapNode) => (
        <ExecutionRunAgentMark agentId={node.agentId} size={28} />
    ), []);
    const renderSubtitle = React.useCallback((node: SessionWorkMapNode) => (
        node.facts.length > 0 ? <Text numberOfLines={1} style={styles.subtitle}>{joinHappierFacts(...node.facts)}</Text> : null
    ), [styles]);

    // Finished work leaves the map and is named once under it (lab `session-A2`, `session-B`); List keeps it.
    const foldNote = React.useMemo(() => {
        const folded = readWorkFoldedFromMap(projection);
        if (folded.length === 0) return null;
        const runs = folded.filter((item) => item.kind === 'background_run').length;
        const names = folded.filter((item) => item.kind !== 'background_run').map((item) => item.title);
        if (runs > 0) names.push(t('sessionWork.map.backgroundRuns', { count: runs }));
        return t('sessionWork.map.folded', { names: names.join(', ') });
    }, [projection]);

    return (
        <View style={styles.root}>
        <WorkMapView
            map={map}
            selectedNodeId={null}
            testIDPrefix={props.testIDPrefix}
            accessibilityLabelForNode={accessibilityLabelForNode}
            renderStatus={renderStatus}
            renderLeading={renderLeading}
            renderSubtitle={showFacts ? renderSubtitle : undefined}
            presentNode={presentNode}
            isNodeDisabled={isNodeDisabled}
            onOpen={onOpen}
        />
        {foldNote ? <Text testID={`${props.testIDPrefix}-fold-note`} style={styles.foldNote}>{foldNote}</Text> : null}
        </View>
    );
});
