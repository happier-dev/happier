import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';
import type { WorkflowCodeLeafV1, WorkflowFinishLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { Typography } from '@/constants/Typography';
import { resolveWorkflowUnnamedHeading, workflowBlockKindLabel, workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { t } from '@/text';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import { WorkflowBlockHeading, type WorkflowBlockNameEditor } from './WorkflowBlockHeading';
import type { WorkflowDocumentStepSlots } from './workflowDocumentPresentation';
import { WorkflowKindCard } from './WorkflowKindCard';
import { WorkflowStepOptionsMore } from './WorkflowStepOptionsChip';
import { workflowEditorStyles } from './workflowEditorStyles';

/** The card shows what the code starts with; the whole of it is edited in Step I/O. */
const CODE_PREVIEW_LINES = 3;

/**
 * A Code or Finish step in the List: the two steps no Agent runs and no card edits in place. Each is the leaf
 * steps' one anatomy (heading, then the kind card); Code shows its first lines, and pressing them, or "…", opens the
 * step in Step I/O.
 */
export function WorkflowCodeFinishBlockEditor(props: Readonly<{
    block: WorkflowCodeLeafV1 | WorkflowFinishLeafV1;
    ordinal: number;
    visibleOrdinal?: string | null;
    selected?: boolean;
    nameEditor?: WorkflowBlockNameEditor;
    total: number;
    actions: readonly WorkflowBlockAction[];
    onSelect: () => void;
    editable?: boolean;
    focusRegistration?: (focus: (() => void) | null) => void;
    /** The block's first revealed issue. */
    issue?: string;
    slots?: WorkflowDocumentStepSlots | null;
    /** Opens the step in Step I/O; absent when read-only. */
    onOpenOptions?: (anchorRef: React.RefObject<View | null>) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { block, testIDPrefix, onOpenOptions } = props;
    const { theme } = useUnistyles();
    const sourceRef = React.useRef<View>(null);
    const editable = props.editable !== false;
    const displayName = workflowBlockReferenceLabel(block);
    const rowPrefix = `${testIDPrefix}-${block.kind}-${block.id}`;
    const source = block.kind !== 'code' ? null : (
        // The inset is the frame's: padding on clamped text lets the next line show through it.
        <View style={styles.sourceFrame}>
            <Text testID={`${rowPrefix}-source`} style={styles.source} numberOfLines={CODE_PREVIEW_LINES}>{block.code.trim()}</Text>
        </View>
    );
    return (
        <View testID={rowPrefix} style={workflowEditorStyles.blockBody}>
            <WorkflowBlockHeading
                nameEditor={props.nameEditor}
                kindMark={<Icon name={WORKFLOW_BLOCK_KIND_GLYPH[block.kind]} size={ICON_SIZE.sm} />}
                ordinal={props.ordinal}
                selected={props.selected}
                unnamed={resolveWorkflowUnnamedHeading(block)}
                visibleOrdinal={props.visibleOrdinal ?? null}
                {...(props.focusRegistration === undefined ? {} : { focusRegistration: props.focusRegistration })}
                displayName={displayName}
                accessibilityLabel={t('workflows.a11y.stepContext', { block: displayName, position: props.ordinal, total: props.total })}
                actions={editable ? props.actions : []}
                accessory={props.slots?.state}
                onSelect={props.onSelect}
                testID={`${rowPrefix}-label`}
                actionsTestID={`${rowPrefix}-actions`}
            />
            {props.slots?.occurrenceSelector ?? null}
            <WorkflowKindCard
                testID={`${rowPrefix}-card`}
                mark={<Icon name={WORKFLOW_BLOCK_KIND_GLYPH[block.kind]} size={ICON_SIZE.sm} />}
                title={workflowBlockKindLabel(block.kind)}
                header={resolveWorkflowUnnamedHeading(block) !== 'card'}
                {...(block.kind === 'finish' ? { note: t('workflows.page.blocks.finishSub') } : {})}
                footAccessory={onOpenOptions === undefined || !editable ? undefined
                    : <WorkflowStepOptionsMore onOpen={onOpenOptions} blockLabel={displayName} testID={`${rowPrefix}-options`} />}
            >
                {source === null || onOpenOptions === undefined || !editable ? source : (
                    <View ref={sourceRef} collapsable={false}>
                        <HappierPressable
                            testID={`${rowPrefix}-open`}
                            accessibilityRole="button"
                            accessibilityLabel={`${t('workflows.page.blocks.codeTitle')} · ${displayName}`}
                            onPress={() => onOpenOptions(sourceRef)}
                            style={(state) => [styles.sourcePress,
                                state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
                        >
                            {source}
                        </HappierPressable>
                    </View>
                )}
            </WorkflowKindCard>
            {props.slots?.footer ?? null}
            {props.issue === undefined ? null
                : <Text testID={`${rowPrefix}-issue`} style={workflowEditorStyles.issueText}>{props.issue}</Text>}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    sourceFrame: { paddingVertical: theme.space.s8 },
    sourcePress: { borderRadius: theme.borderRadius.sm },
    source: {
        ...Typography.variant('meta'),
        ...Typography.mono(),
        color: theme.colors.text.primary,
    },
}));
