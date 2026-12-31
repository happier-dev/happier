import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HappierWorkStatusWord, PieceMark, PiecePicture, type PiecePictureGroup, type PieceGroup } from '@happier-dev/plugin-ui/presentation';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { PieceGroupBoard } from '@/components/work/board/PieceGroupBoard';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { useWorkTheme } from '@/components/work/workTheme';
import { projectWorkflowRunItems, resolveWorkflowFlowOccurrenceStatus, type WorkflowRunItem, type WorkflowRunItemGroup } from '@/components/workflows/flow/workflowFlowLoopItems';
import { resolveWorkflowFlowScopedNodeId, type WorkflowFlowProjection } from '@/components/workflows/flow/workflowFlowProjection';
import type { WorkflowInvocationLifecycleContext } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { t } from '@/text';

import type { WorkflowInvocationOpenedEvidence } from './workflowInvocationStructure';

/** Whether a Run's definition has a step that goes over items; without one its page offers no Items. */
export function workflowGoesOverItems(definition: WorkflowDefinitionV1 | null, frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>>): boolean {
    return definition !== null && [definition, ...Object.values(frozenChildren ?? {})].some((entry) => (
        walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(entry)).some((block) => block.kind === 'loop' && block.repetition.kind === 'items')));
}

type ItemStatus = ReturnType<typeof resolveWorkflowFlowOccurrenceStatus>;
type ItemEntry = Readonly<{ key: string; group: PieceGroup; column?: PieceGroup; title: string; item: WorkflowRunItem | null; status: ItemStatus | null }>;

type ItemPictureEntry = ItemEntry | Readonly<{ key: string; group: 'unread'; title: string; item: null; status: null }>;

/** Items without opened records are unknown until their absence is known. */
type MissingItems = 'unread' | 'waiting' | 'stopped';

function groupItem(item: WorkflowRunItem, status: ItemStatus): PieceGroup {
    switch (item.lifecycle) {
        case 'completed': return 'done';
        case 'failed': return 'failed';
        case 'outcome_uncertain':
        case 'skipped':
        case 'cancelled': return 'stopped';
        default: return status.tone === 'attention' ? 'needs_you' : status.bucket === 'working' ? 'working' : 'waiting';
    }
}

/** The items a Run goes over: all of them as one picture, and the ones it has reached as a Board. */
export const WorkflowRunItems = React.memo(function WorkflowRunItems(props: Readonly<{
    invocations: readonly WorkflowRunInvocationIndexV1[];
    invocationEvidenceById: ReadonlyMap<string, WorkflowInvocationOpenedEvidence>;
    canInspectExecution: boolean;
    invocationStatusContext?: WorkflowInvocationLifecycleContext;
    flowProjection: WorkflowFlowProjection | null;
    agentMarkForNode: (node: { nodeId: string; blockId: string }) => React.ReactNode | null;
    /** Every page of the Run's history is here. */
    historyComplete: boolean;
    runEnded: boolean;
    notStartedLabel?: string;
    phone: boolean;
    onOpenItem: (invocationId: string) => void;
    testID: string;
}>) {
    const { invocations, invocationEvidenceById, canInspectExecution, invocationStatusContext } = props;
    const groups = React.useMemo(() => projectWorkflowRunItems({ invocations, invocationEvidenceById, canInspectExecution,
        ...(invocationStatusContext === undefined ? {} : { invocationStatusContext }) }),
    [canInspectExecution, invocationEvidenceById, invocationStatusContext, invocations]);
    if (groups.length === 0) {
        return <SurfaceStateCard testID={`${props.testID}-empty`} kind={props.historyComplete ? 'empty' : 'loading'} size="line"
            title={props.historyComplete ? props.notStartedLabel ?? t('workflows.invocationState.pending') : t('common.loading')} />;
    }
    const missing: MissingItems = !props.historyComplete ? 'unread' : props.runEnded ? 'stopped' : 'waiting';
    return <View style={styles.groups}>
        {groups.map((group) => <WorkflowRunItemGroupView key={JSON.stringify(group.path)} group={group} missing={missing}
            named={groups.length > 1} view={props} />)}
    </View>;
});

function WorkflowRunItemGroupView(props: Readonly<{
    group: WorkflowRunItemGroup;
    missing: MissingItems;
    named: boolean;
    view: React.ComponentProps<typeof WorkflowRunItems>;
}>) {
    const { group, missing } = props;
    const { agentMarkForNode, flowProjection, invocationStatusContext, notStartedLabel, onOpenItem, phone, testID } = props.view;
    const theme = useWorkTheme();
    const entries = React.useMemo((): readonly ItemPictureEntry[] => {
        const byIndex = new Map(group.items.map((item) => [item.index, item]));
        return Array.from({ length: group.total }, (_, index): ItemPictureEntry => {
            const item = byIndex.get(index) ?? null;
            const title = item?.label?.trim() || t('workStatus.items.number', { number: String(index + 1) });
            if (item === null) {
                const state = group.unreadIndexes.has(index) ? 'unread' : missing;
                return { key: String(index), group: state, title, item, status: null };
            }
            const status = resolveWorkflowFlowOccurrenceStatus({ lifecycle: item.lifecycle === 'running' ? item.stepLifecycle ?? item.lifecycle : item.lifecycle },
                (item.stepNodeId === null ? undefined : flowProjection?.nodesById.get(item.stepNodeId)?.kind) ?? 'step', invocationStatusContext);
            return { key: String(index), group: groupItem(item, status), ...(item.lifecycle === 'failed' ? { column: 'stopped' as const } : {}), title, item, status };
        });
    }, [flowProjection, group, invocationStatusContext, missing]);
    // An unread item is in the picture and in no column: nobody here knows which one it belongs in.
    const cards = React.useMemo(() => entries.filter((entry) => entry.group !== 'unread'), [entries]);
    const unreadCount = missing === 'unread' ? group.unknownCount : group.unreadIndexes.size;
    const numbers = { done: String(group.completedCount), total: String(group.total) };
    const heading = t('workStatus.items.done', numbers);
    const pathLabel = flowProjection?.nodesById.get(resolveWorkflowFlowScopedNodeId(group.path.blockId,
        group.path.scope.flatMap((entry) => entry.kind === 'workflow' ? [entry.blockId] : [])))?.label;
    const stateWord = React.useCallback((entry: ItemPictureEntry) => entry.status?.word
        ?? (entry.group === 'unread' ? t('workStatus.items.unread') : notStartedLabel ?? describePieceGroup(entry.group)), [notStartedLabel]);
    const picture = React.useMemo((): readonly PiecePictureGroup[] => [{
        key: 'items', title: '', summary: t('workStatus.items.tally', numbers), progress: 'now',
        marks: entries.map((entry) => ({ key: entry.key, state: entry.group, step: 0 })),
    }], [entries, group.completedCount, group.total]);
    const describe = React.useCallback((key: string) => {
        const entry = entries[Number(key)]!;
        const step = entry.item?.stepNodeId == null ? undefined : flowProjection?.nodesById.get(entry.item.stepNodeId)?.label;
        return { title: entry.title, state: stateWord(entry), ...(step === undefined ? {} : { detail: step }) };
    }, [entries, flowProjection, stateWord]);
    const open = React.useCallback((entry: ItemPictureEntry) => { if (entry.item !== null) onOpenItem(entry.item.invocationId); }, [onOpenItem]);
    const openMark = React.useCallback((key: string) => open(entries[Number(key)]!), [entries, open]);
    const anatomy = React.useMemo((): CollectionAnatomy<ItemEntry> => ({
        glyph: (entry) => <PieceMark state={entry.group} size={15} theme={theme} />,
        title: ({ title }) => title,
        accessibilityLabel: (entry) => `${entry.title}, ${stateWord(entry)}`,
        testID: ({ key }) => `${testID}-card:${key}`,
        columnTitles: { title: '' },
        card: {
            // The column says the state: the line says who is at which step, and the state's own word where that says more.
            facts: (entry) => {
                const nodeId = entry.item?.stepNodeId;
                // A finished item says no step: nobody is at one any more.
                if (entry.group === 'done') return null;
                const node = nodeId == null ? undefined : flowProjection?.nodesById.get(nodeId);
                const mark = nodeId == null ? null : agentMarkForNode({ nodeId, blockId: node?.blockId ?? nodeId });
                const word = entry.group === 'working' ? null : stateWord(entry);
                const own = word === null || (entry.column === undefined && word === describePieceGroup(entry.group)) ? null
                    : <HappierWorkStatusWord tone={entry.status?.tone ?? 'neutral'} theme={theme}>{word}</HappierWorkStatusWord>;
                if (mark === null && own === null && !node?.label) return null;
                return <>
                    {mark}
                    <View style={styles.doing}>
                        {own}
                        {node?.label ? <Text variant="meta" numberOfLines={2} style={styles.quiet}>{node.label}</Text> : null}
                    </View>
                </>;
            },
        },
    }), [agentMarkForNode, flowProjection, stateWord, testID, theme]);
    return <View style={styles.group} testID={`${testID}-group:${group.path.blockId}`}>
        <View style={styles.heading}>
            <Text variant="label" emphasis="semiBold" accessibilityRole="header">{props.named && pathLabel ? pathLabel : heading}</Text>
            {props.named && pathLabel ? <Text variant="meta" style={styles.quiet}>{heading}</Text> : null}
            {unreadCount === 0 ? null
                : <Text variant="meta" style={styles.quiet}>{t('workStatus.items.more', { count: String(unreadCount) })}</Text>}
        </View>
        <PiecePicture accessibilityLabel={heading} groups={picture} describe={describe} onOpen={openMark}
            emptyLabel={t('workStatus.items.tally', numbers)} theme={theme} testID={`${testID}-picture`} />
        <View style={phone ? styles.phoneBoard : null}>
            <PieceGroupBoard entries={cards} layout={phone ? 'tabs' : 'columns'} anatomy={anatomy} accessibilityLabel={heading}
                onOpen={open} testID={`${testID}-board`} />
        </View>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    groups: { gap: theme.space.s32 },
    group: { gap: theme.space.s16 },
    heading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8 },
    // On a phone the Board has the width of the screen, its cards the edges of the page.
    phoneBoard: { marginHorizontal: -theme.space.s16 },
    quiet: { color: theme.colors.text.secondary },
    doing: { flex: 1, minWidth: 0, gap: 2 },
}));
