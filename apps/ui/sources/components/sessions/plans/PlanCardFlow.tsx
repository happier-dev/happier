import * as React from 'react';
import { View } from 'react-native';
import { Collection, type CollectionAnatomy, type CollectionProps } from '@happier-dev/plugin-ui';
import { projectTaskFlow } from '@happier-dev/plugin-ui/components';
import { useHappierCollection } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { PlanCardStep, PlanStepAgentPicker } from './planCardModel';
import { PlanFlowParts, PlanFlowPartsCount, planFlowPartsHeight } from './PlanStepParts';
import { PlanStepAssignmentRow } from './PlanStepAssignmentRow';
import { readPlanStepAgent, readPlanStepAssignment } from './planStepPresentation';

const keyOf = (step: PlanCardStep) => step.id;
const passThroughScroller = (children: React.ReactNode) => <>{children}</>;

export function PlanCardFlow({ steps, leadMark, renderAgentPicker, testID }: Readonly<{
    steps: readonly PlanCardStep[]; leadMark?: React.ReactNode; renderAgentPicker?: PlanStepAgentPicker; testID: string;
}>) {
    const [openKey, setOpenKey] = React.useState<string | null>(null);
    const [allParts, setAllParts] = React.useState(false);
    // Pressing the open step closes it again.
    const onOpenChange = (key: string | null) => {
        setOpenKey(current => current === key ? null : key);
        setAllParts(false);
    };
    const model = useHappierCollection({
        items: steps, keyOf, selection: 'none', openKey, onOpenChange, expandable: false,
    });
    const byId = new Map(steps.map(step => [step.id, step]));
    const { before, columns, edges } = projectTaskFlow(steps.map(step => ({ id: step.id, blockedBy: step.blockedBy })));
    const dependenciesOf = (step: PlanCardStep) => (before.get(step.id) ?? []).map(id => byId.get(id)!);
    const after = (step: PlanCardStep) => {
        const [first, ...more] = dependenciesOf(step);
        return first === undefined ? undefined : t('stepIn.flow.waitsFor', { name: first.title, more: more.length });
    };
    const anatomy: CollectionAnatomy<PlanCardStep> = {
        columnTitles: { title: '' },
        title: step => step.title,
        glyph: step => readPlanStepAgent(step, leadMark).mark,
        titleMeta: step => readPlanStepAgent(step, leadMark).label,
        accessibilityLabel: step => [step.title, readPlanStepAgent(step, leadMark).label, readPlanStepAssignment(step)?.words, step.parts?.length ? t('session.planOutput.partsCount', { count: step.parts.length }) : null, after(step)].filter(Boolean).join('. '),
    };
    const flow: CollectionProps<PlanCardStep>['flow'] = {
        graphFit: 'width',
        nodeForItem: step => ({
            column: columns.get(step.id) ?? 0,
            ...(step.parts?.length ? { insideHeight: step.id === openKey ? planFlowPartsHeight(step.parts.length, allParts) : 0 } : {}),
        }),
        renderEnd: step => step.parts?.length ? <PlanFlowPartsCount count={step.parts.length} open={step.id === openKey} /> : null,
        renderInside: step => step.parts?.length
            ? <PlanFlowParts stepId={step.id} parts={step.parts} all={allParts} onToggleAll={() => setAllParts(all => !all)} /> : null,
        edges,
        isInset: step => step.who?.kind === 'lead',
    };
    const selected = openKey === null ? undefined : byId.get(openKey);
    const agent = selected && readPlanStepAgent(selected, leadMark);
    return (
        <CoreCollectionScope renderPageScroller={passThroughScroller}>
            <Collection model={model} anatomy={anatomy} accessibilityLabel={t('sessionWork.view.flow')} presentation="flow" flow={flow}
                scroll="page" detail="none" minListWidth={240} minDetailWidth={0} preferredListRatio={1} testID={testID} />
            {selected ? <View key={selected.id} style={styles.detail}>
                <Text accessibilityRole="header" style={styles.title}>{selected.title}</Text>
                {dependenciesOf(selected).map(step => <Text key={step.id} selectable style={styles.quiet}>{t('stepIn.flow.waitsFor', { name: step.title, more: 0 })}</Text>)}
                {selected.detail ? <Text selectable style={styles.quiet}>{selected.detail}</Text> : null}
                {selected.howTested ? <Text selectable style={styles.quiet}>{t('session.planOutput.howTested')}{': '}{selected.howTested}</Text> : null}
                {agent?.label ? renderAgentPicker?.(selected.id, agent.label, agent.mark) : null}
                <PlanStepAssignmentRow step={selected} />
            </View> : null}
        </CoreCollectionScope>
    );
}

const styles = StyleSheet.create(theme => ({
    detail: { gap: theme.space.s4, paddingTop: theme.space.s12 },
    title: { color: theme.colors.text.primary, ...Typography.variant('body', 'semiBold') },
    quiet: { color: theme.colors.text.secondary, ...Typography.variant('body') },
}));
