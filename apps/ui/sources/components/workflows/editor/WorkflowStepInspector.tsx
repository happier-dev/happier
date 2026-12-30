import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import * as React from 'react';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
    type WorkflowStep,
    WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS,
} from '@happier-dev/protocol/workflows/workflowV1';
import { workflowSelectionChoosesEngineV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { withoutWorkflowAuthoringEngine } from '@/sync/domains/workflows/workflowAuthoringEngineSelection';

import type { SessionAuthoringFieldId } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';

import { WorkflowNumberField } from './WorkflowNumberField';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { workflowEditorStyles } from './workflowEditorStyles';
import { Typography } from '@/constants/Typography';
import { parseThemeColor } from '@/theme/parseThemeColor';

/**
 * A step's own options beside the workflow's: which Session fields form its engine, whether the step
 * chooses its own, the way back to the workflow's, and its deadline.
 */

/**
 * A step's result-wait deadline: the exact value the author types, in the unit
 * the field states; empty is omission ("no authored deadline").
 */
export function WorkflowStepTimeoutField(props: Readonly<{
    timeoutMs: number | undefined;
    onChange: (timeoutMs: number | undefined) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    // One row on the options' label track: the field on the control column at the shared field width (the same row as
    // Workspace beside it), its placeholder the one "No deadline". What it means is the
    // field's hint, not a paragraph in the row (WF-ACCEPT-1118B item 1, WF-ACCEPT-1119 item 1).
    return renderWorkflowCardFieldRow('timeout', t('workflows.editor.timeoutTitle'), (
        <WorkflowNumberField
            presentation="track"
            format="duration"
            label={t('workflows.editor.timeoutTitle')}
            value={props.timeoutMs}
            onChange={props.onChange}
            placeholder={t('workflows.editor.noDeadline')}
            accessibilityHint={t('workflows.editor.timeoutExplain')}
            testID={`${props.testIDPrefix}-timeout`}
        />
    ));
}

/** The Agent and model arm, set as one choice (the engine); the step's other Session fields sit beside it. */
export const WORKFLOW_ENGINE_FIELD_IDS = Object.freeze(['agentTarget', 'modelSelection', 'acpSessionModeId', 'sessionConfigOptionOverrides'] as const satisfies readonly SessionAuthoringFieldId[]);
export const WORKFLOW_SESSION_FIELD_IDS_BESIDE_ENGINE = Object.freeze(WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS.filter(
    (field) => !(WORKFLOW_ENGINE_FIELD_IDS as readonly string[]).includes(field)));
/**
 * The Step tab's split of those fields (lab round 7b): the policy a step usually takes from the workflow, shown as its
 * own field once changed and otherwise behind "Inherited from workflow"; the rest stays behind "More options".
 */
export const WORKFLOW_STEP_POLICY_FIELD_IDS = Object.freeze(['permissionMode', 'approvalProfileId', 'profileId', 'transcriptStorage'] as const satisfies readonly SessionAuthoringFieldId[]);
export const WORKFLOW_STEP_MORE_FIELD_IDS = Object.freeze(WORKFLOW_SESSION_FIELD_IDS_BESIDE_ENGINE.filter(
    (field) => !(WORKFLOW_STEP_POLICY_FIELD_IDS as readonly string[]).includes(field)));

/** Whether a step chooses its own engine (role, Agent, model, mode or effort) rather than the workflow's. */
export function isWorkflowStepEngineOverridden(step: WorkflowStep): boolean {
    return step.execution?.participant !== undefined || workflowSelectionChoosesEngineV1(step.execution)
        || WORKFLOW_ENGINE_FIELD_IDS.some(field => Object.hasOwn(step.execution ?? {}, field));
}

/** A step's own selection without its engine, so the step runs on the workflow's again. */
export function withoutWorkflowStepEngine(execution: WorkflowStep['execution']): NonNullable<WorkflowStep['execution']> {
    return withoutWorkflowAuthoringEngine(execution);
}

const QUIET_ACTION_START = { justifyContent: 'flex-start' } as const;

const styles = StyleSheet.create((theme) => ({
    place: {
        alignSelf: 'flex-start',
        gap: theme.space.s6,
        minHeight: 28,
        paddingStart: theme.space.s8,
        paddingEnd: theme.space.s10,
        borderRadius: theme.borderRadius.md,
        borderStyle: 'dashed',
        borderColor: parseThemeColor(theme.colors.text.primary)?.alpha(0.24).rgb().string() ?? theme.colors.border.strong,
    },
    placeFailure: {
        borderColor: parseThemeColor(theme.colors.state.danger.foreground)?.alpha(0.32).rgb().string() ?? theme.colors.state.danger.border,
    },
    placeLabel: { ...Typography.variant('meta', 'medium') },
}));

/**
 * The editor's quiet text action in a popover row: its words in the secondary tint, led by a + when it adds something
 * ("+ Add condition", "+ Add input"). One anatomy for every such action, so a row never grows a bare text button.
 */
export function WorkflowQuietAction(props: Readonly<{
    label: string;
    onPress: () => void;
    testID?: string;
    /** Spoken name when the visible words are not the whole action. Default: the words. */
    accessibilityLabel?: string;
    leadingPlus?: boolean;
    /** The dashed place of a thing not there yet (lab `.wc-add`); `failure` for a step's error branch. */
    place?: 'plain' | 'failure';
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const ink = props.place === 'failure' ? theme.colors.state.danger.textForeground : theme.colors.text.secondary;
    return (
        <HappierPressable
            {...(props.testID === undefined ? {} : { testID: props.testID })}
            accessibilityRole="button"
            accessibilityLabel={props.accessibilityLabel ?? props.label}
            onPress={props.onPress}
            style={(state) => [
                workflowEditorStyles.actionTarget,
                workflowEditorStyles.addRow,
                // Its words start on the row's edge (the target's centring is for its height, not across a stretched column).
                props.place === undefined ? QUIET_ACTION_START
                    : [styles.place, props.place === 'failure' ? styles.placeFailure : null],
                state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
            ]}
        >
            {props.leadingPlus === true ? <Icon name="plus" size={ICON_SIZE.xs} color={ink} /> : null}
            <Text style={props.place === undefined ? workflowEditorStyles.metaAction : [styles.placeLabel, { color: ink }]}>{props.label}</Text>
        </HappierPressable>
    );
}

/**
 * The way back to the workflow's value on a step row whose own control shows that it is changed (a segmented bar's set
 * state), beside that control, as a changed chip offers it in its menu.
 */
export function WorkflowFieldReset(props: Readonly<{ testID: string; onReset: () => void }>): React.ReactElement {
    return <WorkflowQuietAction testID={props.testID} label={t('workflows.page.useWorkflowsValue')}
        accessibilityLabel={t('workflows.editor.useWorkflowDefault')} onPress={props.onReset} />;
}
