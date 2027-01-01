import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import * as React from 'react';
import { View } from 'react-native';
import { HappierFieldStepper, HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Switch } from '@/components/ui/forms/Switch';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
    type WorkflowStep,
    WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS,
} from '@happier-dev/protocol/workflows/workflowV1';
import { workflowSelectionChoosesEngineV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { withoutWorkflowAuthoringEngine } from '@/sync/domains/workflows/workflowAuthoringEngineSelection';

import type { SessionAuthoringFieldId } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';

import { formatWorkflowTimeLimit, isAuthoredPositiveInteger, parseWorkflowTimeLimit, useWorkflowNumberText } from './WorkflowNumberField';
import { WorkflowFieldPair, WorkflowKindCardLabelTrack } from './WorkflowStepDataEditor';
import { workflowEditorStyles } from './workflowEditorStyles';
import { Typography } from '@/constants/Typography';
import { fadeThemeColor } from '@/theme/parseThemeColor';

/**
 * A step's own options beside the workflow's: which Session fields form its engine, whether the step
 * chooses its own, the way back to the workflow's, and its deadline.
 */

/** What turning the limit on starts from (lab `tlOn`). */
const STARTING_TIME_LIMIT_MS = 15 * 60_000;

/** The units of `formatWorkflowTimeLimit`'s own grammar. A stored value that only milliseconds hold exactly adds `ms`. */
const TIME_LIMIT_UNITS = ['min', 'h', 's', 'd'] as const;
type TimeLimitUnit = typeof TIME_LIMIT_UNITS[number] | 'ms';

/** One duration text ("15 min") as its two controls: the number as typed and its unit. */
function splitTimeLimitText(text: string): Readonly<{ amount: string; unit: TimeLimitUnit }> {
    const match = /^(.*?)\s*(ms|min|h|s|d)$/u.exec(text);
    return match === null ? { amount: text, unit: 'min' } : { amount: match[1]!, unit: match[2] as TimeLimitUnit };
}

/**
 * A step's result-wait deadline (lab `timeRow`): a switch (off is omission, "no authored deadline"), then the exact
 * number the author types or steps, and its unit.
 */
export function WorkflowStepTimeoutField(props: Readonly<{
    timeoutMs: number | undefined;
    onChange: (timeoutMs: number | undefined) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { onChange, timeoutMs } = props;
    const { theme } = useUnistyles();
    const stacked = React.useContext(WorkflowKindCardLabelTrack)?.stacked === true;
    const [text, setText] = useWorkflowNumberText(timeoutMs, parseWorkflowTimeLimit, formatWorkflowTimeLimit);
    const { amount, unit } = splitTimeLimitText(text);
    const count = Number(amount.trim().replace(',', '.'));
    const write = (nextAmount: string, nextUnit: TimeLimitUnit) => {
        const next = `${nextAmount} ${nextUnit}`;
        setText(next);
        onChange(parseWorkflowTimeLimit(next));
    };
    const on = timeoutMs !== undefined;
    const invalid = on && !isAuthoredPositiveInteger(timeoutMs);
    const label = t('workflows.editor.timeoutTitle');
    const testID = `${props.testIDPrefix}-timeout`;
    const units = React.useMemo(() => (unit === 'ms' ? [...TIME_LIMIT_UNITS, unit] : TIME_LIMIT_UNITS)
        .map(id => ({ id, title: id === 'ms' ? id : t(`workflows.editor.timeoutUnits.${id}`) })), [unit]);
    return (
        <View style={[workflowEditorStyles.actionFieldRow, stacked ? workflowEditorStyles.actionFieldRowStacked : null]}>
            <WorkflowFieldPair
                label={label}
                trackKey="timeout"
                labelAlign="control"
                note={!on ? undefined : invalid ? (
                    <Text testID={`${testID}.error`} accessibilityRole="alert" style={workflowEditorStyles.issueText}>
                        {t('workflows.editor.timeoutAmountRequired')}
                    </Text>
                ) : <Text style={workflowEditorStyles.actionFieldNote}>{t('workflows.editor.timeoutFails')}</Text>}
            >
                <View style={styles.timeLimit}>
                    <Switch
                        testID={`${testID}-switch`}
                        accessibilityLabel={label}
                        accessibilityHint={t('workflows.editor.timeoutExplain')}
                        value={on}
                        onValueChange={(next) => onChange(next ? STARTING_TIME_LIMIT_MS : undefined)}
                    />
                    {on ? <>
                        <HappierFieldStepper
                            compact
                            colors={resolveFieldBoxColors(theme, invalid ? 'invalid' : 'idle')}
                            focusColor={theme.colors.border.focus}
                            decreaseLabel={`${t('common.decrease')} ${label}`}
                            increaseLabel={`${t('common.increase')} ${label}`}
                            canDecrement={count > 1}
                            canIncrement={!(count >= Number.MAX_SAFE_INTEGER)}
                            // From "1.5" a press goes to the whole number beside it.
                            onStep={(step) => write(String(!Number.isFinite(count) ? 1
                                : step === 1 ? Math.floor(count) + 1 : Math.max(1, Math.ceil(count) - 1)), unit)}
                            renderSymbol={(symbol) => <Text style={workflowEditorStyles.actionFieldLabel}>{symbol}</Text>}
                            testID={`${testID}-step`}
                        >
                            <TextInput
                                testID={testID}
                                style={[styles.timeLimitAmount, { width: 12 + 8 * Math.max(2, amount.length) }]}
                                value={amount}
                                keyboardType="decimal-pad"
                                selectTextOnFocus
                                accessibilityLabel={label}
                                {...(invalid ? { accessibilityHint: t('workflows.editor.timeoutAmountRequired') } : {})}
                                onChangeText={(next) => write(next, unit)}
                            />
                        </HappierFieldStepper>
                        <ValueFieldSelect
                            testID={`${testID}-unit`}
                            label={t('workflows.triggers.popover.interval.unit')}
                            items={units}
                            selectedId={unit}
                            compact
                            fieldSpan="intrinsic"
                            onSelect={(id) => write(amount, id as TimeLimitUnit)}
                        />
                    </> : <Text style={styles.timeLimitWords}>{t('workflows.editor.noDeadline')}</Text>}
                </View>
            </WorkflowFieldPair>
        </View>
    );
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
    timeLimit: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    timeLimitAmount: {
        ...Typography.variant('body', 'semiBold'),
        ...Typography.tabular(),
        color: theme.colors.text.primary,
        padding: 0,
        textAlign: 'center',
    },
    timeLimitWords: { ...Typography.variant('body'), color: theme.colors.text.secondary, flexShrink: 1 },
    place: {
        alignSelf: 'flex-start',
        gap: theme.space.s6,
        minHeight: 28,
        paddingStart: theme.space.s8,
        paddingEnd: theme.space.s10,
        borderRadius: theme.borderRadius.md,
        borderStyle: 'dashed',
        borderColor: fadeThemeColor(theme.colors.text.primary, 0.24),
    },
    placeFailure: {
        borderColor: fadeThemeColor(theme.colors.state.danger.foreground, 0.32),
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
