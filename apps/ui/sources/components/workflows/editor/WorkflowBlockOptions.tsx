import type { WorkflowSettingId } from '@/components/settings/levels/offeredLeveledSettings';
import { hasOwnWorkSetting, WorkSettingOptions } from '@/components/settings/levels/WorkLeveledSettings';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import * as React from 'react';
import { Platform, ScrollView, StyleSheet as RNStyleSheet, View } from 'react-native';

import { PopoverBoundaryProvider } from '@/components/ui/popover/PopoverBoundary';
import { resolveVerticalScrollEdgeMaskStyle } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    HappierPressable,
    HAPPIER_PRESS_FEEDBACK_V1,
    parseHappierLocalDateTime,
    toHappierLocalDateTimeDraft,
    type HappierLocalDateTimeDraft,
} from '@happier-dev/plugin-ui/presentation';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';

import { LocalDateTimeEditor } from '@/components/ui/dateTime/LocalDateTimeEditor';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import {
    readWorkflowStepRunsIn,
    resolveEffectiveWorkflowStepExecution,
    resolveWorkflowIssueBlockId,
} from '@/sync/domains/workflows/workflowAuthoring';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { resolveSessionReminderPresetRule } from '@/sync/domains/session/organization/sessionReminderPreset';
import { formatWorkflowWaitTime } from '@/sync/domains/workflows/workflowWaitDate';
import { t } from '@/text';

import {
    findWorkflowBlockListRef,
    getWorkflowBlockList,
    getWorkflowDraftBlockIndex,
    removeWorkflowBlock,
    setWorkflowBlockOnlyWhen,
    setWorkflowLeafPauseForReview,
    setWorkflowStepExecutionField,
    setWorkflowStepExecutionTarget,
    setWorkflowStepTimeout,
    updateWorkflowBlock,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type {
    WorkflowBlock,
    WorkflowLeafExecutionTargetV1,
    WorkflowStep,
} from '@happier-dev/protocol/workflows/workflowV1';
import { declaresWorkflowReadingReportV1, WORKFLOW_READING_RESULT_FIELD_V1 } from '@happier-dev/protocol/workflows/workflowReportDeclarationV1';
import { resolveWorkflowStepResultContractV1, WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import {
    WORKFLOW_SKIPPED_REASONS_V1,
    type WorkflowSkippedReasonV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { SessionAuthoringControls } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import type { SessionAuthoringFieldId } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';

import type { WorkflowRunAsTargetKind } from '../run/workflowRunAsTargets';
import { formatWorkflowFieldLabel, formatWorkflowValueReference } from '../presentation/workflowValuePresentation';
import { findWorkflowActionSpec } from '@/components/workflows/presentation/workflowActionCatalog';
import { readContributedActionTitle } from '@/components/tools/renderers/system/contributedActionCallTitle';
import { formatWorkflowConditionSentence } from '../presentation/workflowConditionPresentation';
import { WorkflowConditionEditor } from './WorkflowConditionEditor';
import { formatWorkflowContinuitySummary, useWorkflowContinuedSessionLabel, WorkflowContinuityControls } from './WorkflowContinuityControls';
import { WorkflowGroupOptions } from './WorkflowGroupEditor';
import type { WorkflowInspectorProps } from './WorkflowInspector';
import { formatWorkflowGroupSentence, formatWorkflowLoopSentence } from '../presentation/workflowContainerSentences';
import { WorkflowLoopOptions, WorkflowRunLoopLimits } from './WorkflowLoopEditor';
import { formatWorkflowTimeLimit } from './WorkflowNumberField';
import { formatWorkflowResultSummary, formatWorkflowStepReplySummary, WorkflowFieldPair, WorkflowKindCardLabelTrack } from './WorkflowStepDataEditor';
import {
    WORKFLOW_SESSION_FIELD_IDS_BESIDE_ENGINE,
    WorkflowFieldReset,
    WorkflowQuietAction,
    WorkflowStepTimeoutField,
} from './WorkflowStepInspector';
import { listWorkflowStepSessionChanges } from './WorkflowStepCardChips';
import { workflowEditorStyles } from './workflowEditorStyles';
import { NO_DISCLOSURE, WorkflowInspectorGroup } from './workflowInspectorGroup';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import { WorkflowStepWorkspaceField } from './WorkflowProjectTargetControl';
import { useStepWorkSettings, useWorkflowStepRoleRefusals, useWorkflowStepTarget } from './useWorkflowWorkSettings';
import { useInheritedWorkflowStepApproval } from './useInheritedWorkflowStepApproval';
import { buildWorkflowStepWorkspace } from './workflowStepWorkspace';
import { hasWorkflowStepFailureOptions, WorkflowStepFailureOptions } from './WorkflowStepFailureOptions';
import { formatWorkflowIssueText } from './workflowIssueText';
import {
    insertWorkflowNotifyAfterAgent,
    readWorkflowNotifyReportOffer,
    setWorkflowNotifyReportOffer,
} from './workflowNotifyReportCondition';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';

/**
 * Step options: the block subject of the one inspector content (04 §5.2), for
 * every block kind. A header names the block (and, for an Agent step, whether
 * it differs from the workflow) with Done in the popover; Result and Only run
 * when push their editors into the same surface with Back.
 *
 * - Agent step: Conversation, Workspace (field selects with "Workflow default ·
 *   {value}" first), Agent and model, Runs in, Review before continuing,
 *   Result, Only run when, Advanced.
 * - Action: Only run when, Result (defined by the Action), Advanced.
 * - Run a workflow: Only run when, Result (what the child returns).
 * - Wait for you: Result (what the person supplies), Only run when.
 * - Repeat / Side by side: the container's own options, Only run when.
 * - If: its condition.
 *
 * Every edit goes through the protocol draft operations; nothing here keeps a
 * copy of the draft.
 */

type OptionsPage = 'main' | 'condition';

const BOTTOM_EDGE = { bottom: true } as const;

const styles = StyleSheet.create((theme) => ({
    /** The host bounds the surface's height; the header stays put and only the page scrolls. */
    root: {
        flexShrink: 1,
        minHeight: 0,
    },
    page: {
        flexShrink: 1,
        minHeight: 0,
    },
    subjectHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        // One text edge with the groups and rows below it, in the popover and its phone sheet (D8).
        paddingHorizontal: MENU_ROW_METRICS.paddingHorizontalPx,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s8,
        borderBottomWidth: RNStyleSheet.hairlineWidth,
        borderBottomColor: 'transparent',
    },
    /** Content has scrolled beneath the pinned header: the header gains its divider. */
    subjectHeaderScrolled: {
        borderBottomColor: theme.colors.border.default,
    },
    subjectText: {
        flexShrink: 1,
        flexGrow: 1,
        minWidth: 0,
    },
    subjectTitle: {
        ...Typography.variant('heading', 'semiBold'),
        color: theme.colors.text.primary,
    },
    subjectLocation: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    trailing: {
        marginLeft: 'auto',
    },
    /**
     * A row's control at its own width, on a line as tall as a field box, so a switch or a pushed value takes the
     * same row as a select or a segmented bar (lab round 1116b: one 32 px line a row).
     */
    trackControl: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        alignContent: 'center',
        columnGap: theme.space.s8,
        minHeight: 0,
        minWidth: 0,
    },
    waitDate: { width: '100%', minWidth: 0 },
    waitDateBelow: { paddingTop: theme.space.s12 },
    /** Round 7d 4px form rhythm: s12 under group title, s16 between fields, s20 before section divider. */
    fieldStack: {
        gap: theme.space.s16,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s20,
    },
    /** In pane/phone Step I/O presentation (`SidePaneInspectorSections`), align fields with ItemGroup's s16 title inset. */
    fieldStackPane: {
        paddingHorizontal: theme.space.s16,
    },
    paneHeading: { marginHorizontal: theme.space.s20, paddingTop: theme.space.s16, paddingBottom: theme.space.s4 },
    paneHeadingRuled: {
        marginTop: theme.space.s12,
        borderTopWidth: RNStyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    paneHeadingText: { ...Typography.variant('body', 'medium'), color: theme.colors.text.secondary },
    pushValue: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        maxWidth: '100%',
    },
    /** What a switch turns on, beside it (lab `.wc-inline`). */
    switchWords: { ...Typography.variant('body'), color: theme.colors.text.secondary, flexShrink: 1 },
    pushValueText: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
}));

function HeaderAction(props: Readonly<{ label: string; onPress: () => void; testID: string; trailing?: boolean }>): React.ReactElement {
    const { theme } = useUnistyles();
    return (
        <HappierPressable
            testID={props.testID}
            accessibilityRole="button"
            accessibilityLabel={props.label}
            onPress={props.onPress}
            style={(state) => [
                props.trailing === true ? styles.trailing : null,
                workflowEditorStyles.actionTarget,
                state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
            ]}
        >
            <Text style={workflowEditorStyles.metaAction}>{props.label}</Text>
        </HappierPressable>
    );
}

function blockTitle(block: WorkflowBlock): string {
    return workflowBlockReferenceLabel(block);
}

function subPageTitle(page: OptionsPage): string | null {
    if (page === 'condition') return t('workflows.condition.whenTitle');
    return null;
}

function blockCondition(block: WorkflowBlock): WorkflowCondition | undefined {
    return block.kind === 'if' ? block.when : block.onlyWhen;
}

/**
 * The one settings surface's frame (owner 2026-11-15: one settings popover, two scopes): a pinned
 * header — Back on a sub-page, what it edits and where, Done in the popover — over the page that
 * scrolls. Workflow settings and Step options both draw it.
 */
export function WorkflowSettingsFrame(props: Readonly<{
    title: string;
    /** Under the title: a sub-page's subject, or what the settings change. */
    location?: string;
    onBack?: () => void;
    onDone?: () => void;
    /** The host already names the subject (the Step I/O header): the pinned header is drawn only on a sub-page. */
    headerOnSubPageOnly?: boolean;
    /** Changes with each page, so a page opens at its top. */
    pageKey: string;
    testIDPrefix: string;
    children: React.ReactNode;
}>): React.ReactElement {
    const { testIDPrefix } = props;
    const [scrolled, setScrolled] = React.useState(false);
    // Each page opens at its top, so the header starts without its divider.
    const [shownPage, setShownPage] = React.useState(props.pageKey);
    if (shownPage !== props.pageKey) { setShownPage(props.pageKey); setScrolled(false); }
    // The frame keeps every menu opened inside it within its width (WF-ACCEPT-1118 item 1); the window
    // sets their height, so a short page (When should this run?) never cramps its value list to nothing
    // (FIN-DESIGN-ACCEPT-2 F7).
    const frameRef = React.useRef<View>(null);
    // The panel often ends at the window's edge, so its page fades out there while more lies below
    // (FIN-DESIGN-ACCEPT-3 F3), with the floating surface's own edge mask (it reads on glass).
    const fades = useScrollEdgeFades({ enabledEdges: BOTTOM_EDGE });
    const edgeMask = Platform.OS === 'web' ? resolveVerticalScrollEdgeMaskStyle(fades.visibility) : null;
    return (
        <PopoverBoundaryProvider boundaryRef={frameRef} axis="horizontal">
        <View ref={frameRef} collapsable={false} testID={`${testIDPrefix}-options`} style={styles.root}>
            {props.headerOnSubPageOnly === true && props.onBack === undefined ? null : (
            <View style={[styles.subjectHeader, scrolled ? styles.subjectHeaderScrolled : null]}>
                {props.onBack === undefined ? null : (
                    <HeaderAction label={t('workflows.page.inspector.back')} onPress={props.onBack} testID={`${testIDPrefix}-back`} />
                )}
                <View style={styles.subjectText}>
                    <Text style={styles.subjectTitle} numberOfLines={1}>{props.title}</Text>
                    {props.location === undefined ? null : (
                        <Text style={styles.subjectLocation} numberOfLines={1}>{props.location}</Text>
                    )}
                </View>
                {props.onDone === undefined ? null : (
                    <HeaderAction label={t('common.done')} onPress={props.onDone} testID={`${testIDPrefix}-done`} trailing />
                )}
            </View>
            )}
            <ScrollView
                key={props.pageKey}
                testID={`${testIDPrefix}-options-page`}
                style={[styles.page, edgeMask]}
                keyboardShouldPersistTaps="handled"
                // A bounded panel (an anchored popover held inside the editor pane) shows that more lies below.
                scrollEventThrottle={64}
                onLayout={fades.onViewportLayout}
                onContentSizeChange={fades.onContentSizeChange}
                onScroll={(event) => { setScrolled(event.nativeEvent.contentOffset.y > 0); fades.onScroll(event); }}
                onMomentumScrollEnd={fades.onMomentumScrollEnd}
            >
                {props.children}
            </ScrollView>
        </View>
        </PopoverBoundaryProvider>
    );
}

export function WorkflowBlockOptions(props: WorkflowInspectorProps & Readonly<{ block: WorkflowBlock }>): React.ReactElement {
    const { block, draft, onChange, testIDPrefix } = props;
    const [page, setPage] = React.useState<OptionsPage>('main');
    const subPage = subPageTitle(page);
    const unrunReference = props.validation?.issues.find(issue => issue.code === 'referenced_step_did_not_run'
        && resolveWorkflowIssueBlockId(draft, issue) === block.id);

    return (
        <WorkflowSettingsFrame
            // A sub-page leads with what it edits; the block it belongs to becomes its location, under the title (lab I1).
            title={subPage ?? (block.kind === 'if' ? t('workflows.condition.whenTitle') : blockTitle(block))}
            {...(subPage !== null ? { location: blockTitle(block) }
                : block.kind === 'step' ? { location: t('workflows.page.stepSettingsSubtitle') }
                    : {})}
            {...(page === 'main' ? {} : { onBack: () => setPage('main') })}
            {...(props.presentation === 'popover' && props.onDone !== undefined ? { onDone: props.onDone } : {})}
            // In the Step I/O overlay the header above names the step; only a pushed page needs its Back.
            headerOnSubPageOnly={props.presentation === 'pane'}
            pageKey={page}
            testIDPrefix={testIDPrefix}
        >
            {page === 'main' && unrunReference !== undefined ? (
                <SectionContentRow>
                    <Text style={workflowEditorStyles.actionFieldNote} testID={`${testIDPrefix}-unrun-reference-warning`}>
                        {formatWorkflowIssueText(unrunReference, draft)}
                    </Text>
                </SectionContentRow>
            ) : null}
            {page === 'condition' ? (
                <ItemGroup>
                    <SectionContentRow testID={`${testIDPrefix}-condition-row`}>
                        <WorkflowConditionEditor
                            label={block.kind === 'if' ? t('workflows.condition.ifWhen') : t('workflows.condition.onlyWhen')}
                            condition={blockCondition(block)}
                            draft={draft}
                            consumerBlockId={block.id}
                            required={block.kind === 'if'}
                            allowAnomaly={block.kind === 'action' && block.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID}
                            onChange={(condition) => {
                                if (block.kind === 'if') {
                                    if (condition !== undefined) {
                                        onChange(updateWorkflowBlock(draft, block.id, (current) => (
                                            current.kind === 'if' ? { ...current, when: condition } : current
                                        )));
                                    }
                                    return;
                                }
                                onChange(setWorkflowBlockOnlyWhen(draft, block.id, condition));
                            }}
                            testIDPrefix={`${testIDPrefix}-condition`}
                        />
                    </SectionContentRow>
                </ItemGroup>
            ) : <MainPage {...props} onOpenPage={setPage} />}
        </WorkflowSettingsFrame>
    );
}

/**
 * One Step options row on the label track (lab round 1116b "This step"): its label level with its control's line, the
 * control on the control column, and what the choice means beneath the whole row.
 */
function StepOptionRow(props: Readonly<{
    trackKey: string;
    label: string;
    note?: React.ReactNode;
    testID?: string;
    children: React.ReactNode;
}>): React.ReactElement {
    const stacked = React.useContext(WorkflowKindCardLabelTrack)?.stacked === true;
    return (
        <View style={[workflowEditorStyles.actionFieldRow, stacked ? workflowEditorStyles.actionFieldRowStacked : null]} {...(props.testID === undefined ? {} : { testID: props.testID })}>
            <WorkflowFieldPair label={props.label} trackKey={props.trackKey} labelAlign="control" note={props.note}>
                <View style={styles.trackControl}>{props.children}</View>
            </WorkflowFieldPair>
        </View>
    );
}

/** A row's value that opens its editor in the same surface ("Always ›", "Verdict, reason ›"). */
function StepOptionPushValue(props: Readonly<{ label: string; value: string; onPress: (() => void) | undefined; testID: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    return (
        <HappierPressable
            testID={props.testID}
            accessibilityRole="button"
            accessibilityLabel={`${props.label}: ${props.value}`}
            disabled={!props.onPress}
            onPress={() => props.onPress?.()}
            style={(state) => [styles.pushValue, workflowEditorStyles.actionTarget,
                state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
        >
            <Text style={styles.pushValueText} numberOfLines={2}>{props.value}</Text>
            <Icon name="caret-right" size={ICON_SIZE.xxs} color={theme.colors.text.tertiary} />
        </HappierPressable>
    );
}

/** A Settings tab section's name: quiet, over its rows; the line above it starts the next section (lab `io-agent-settings`). */
function PaneSectionHeading(props: Readonly<{ title: string; ruled?: boolean }>): React.ReactElement {
    return (
        <View style={[styles.paneHeading, props.ruled ? styles.paneHeadingRuled : null]}>
            <Text accessibilityRole="header" aria-level={2} style={styles.paneHeadingText}>{props.title}</Text>
        </View>
    );
}

/** "Only when" as a field: its condition, or the dashed place that adds one. Both open the condition editor. */
function OnlyWhenField(props: Readonly<{ draft: WorkflowEditorDraft; block: WorkflowBlock; onOpen: () => void; testIDPrefix: string }>): React.ReactElement {
    const condition = blockCondition(props.block);
    const label = t('workflows.run.stepIo.onlyWhen');
    const testID = `${props.testIDPrefix}-only-when`;
    return (
        <StepOptionRow trackKey="only-when" label={label}>
            {condition === undefined
                ? <WorkflowQuietAction testID={testID} leadingPlus place="plain" label={t('workflows.condition.addCondition')}
                    accessibilityLabel={`${label}: ${t('workflows.condition.addCondition')}`} onPress={props.onOpen} />
                : <StepOptionPushValue testID={testID} label={label} value={formatWorkflowConditionSentence(props.draft, condition)} onPress={props.onOpen} />}
        </StepOptionRow>
    );
}

/**
 * When the block runs, in one group: the previous step's outcome (Run when) and its own condition
 * (Only run when), plus Notify me's "only if the agent reported something" offer over that same
 * condition. Every row edits the block itself; none keeps a second state.
 */
function WhenItRunsGroup(props: Readonly<{
    draft: WorkflowEditorDraft;
    block: WorkflowBlock;
    onChange: (next: WorkflowEditorDraft) => void;
    onOpenCondition: () => void;
    onOpenBlock?: (blockId: string) => void;
    /** A step new in a running Run has no error branch of its own. */
    withoutErrorBranch: boolean | undefined;
    /** The Step I/O overlay's Settings tab: the field rows take ItemGroup's row inset, as the step's own do. */
    pane: boolean;
    testIDPrefix: string;
    /** The block's own field that leads the failure rows on their field stack. */
    firstField?: React.ReactNode;
    children?: React.ReactNode;
}>): React.ReactElement {
    const { draft, block, onChange, testIDPrefix } = props;
    return (
        <ItemGroup>
            {props.children}
            {/* The failure rows stand on the same field stack as a step's (When & failure), so their labels share the
                group's text edge with the rows around them. */}
            {hasWorkflowStepFailureOptions(block) ? (
                <BareSectionContent>
                    <View style={[styles.fieldStack, props.pane ? styles.fieldStackPane : null]}>
                        {props.firstField}
                        <OnlyWhenField draft={draft} block={block} onOpen={props.onOpenCondition} testIDPrefix={testIDPrefix} />
                        <WorkflowStepFailureOptions draft={draft} block={block} onChange={onChange} testIDPrefix={testIDPrefix} withoutErrorBranch={props.withoutErrorBranch}
                            {...(props.onOpenBlock === undefined ? {} : { onOpenBlock: props.onOpenBlock })} />
                    </View>
                </BareSectionContent>
            ) : <OnlyRunWhenRow draft={draft} block={block} onOpen={props.onOpenCondition} testIDPrefix={testIDPrefix} />}
            {block.kind === 'action' && block.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID
                ? <NotifyReportRow draft={draft} block={block} onChange={onChange} testIDPrefix={testIDPrefix} /> : null}
        </ItemGroup>
    );
}

/** Notify me's quiet offer (D7): a switch over the Only run when condition, never a state of its own. */
function NotifyReportRow(props: Readonly<{
    draft: WorkflowEditorDraft;
    block: WorkflowActionLeafV1;
    onChange: (next: WorkflowEditorDraft) => void;
    testIDPrefix: string;
}>): React.ReactElement | null {
    const { draft, block } = props;
    const offer = readWorkflowNotifyReportOffer(draft, block);
    if (offer === null) return null;
    return (
        <Item
            testID={`${props.testIDPrefix}-only-reported-row`}
            title={t('sessionWork.scheduled.notifyOnlyReported')}
            subtitle={!offer.available ? t('sessionWork.scheduled.notifyOnlyReportedNeedsResult')
                : offer.canonical !== null ? t('sessionWork.scheduled.notifyOnlyReportedDescription') : undefined}
            showChevron={false}
            rightElement={(
                <Switch
                    testID={`${props.testIDPrefix}-only-reported`}
                    accessibilityLabel={t('sessionWork.scheduled.notifyOnlyReported')}
                    value={offer.on}
                    disabled={!offer.available}
                    onValueChange={!offer.available ? undefined : (enabled) => props.onChange(
                        setWorkflowBlockOnlyWhen(draft, block.id, setWorkflowNotifyReportOffer(draft, block, enabled)),
                    )}
                />
            )}
        />
    );
}

const WAIT_DATE_START = { kind: 'relative_day', daysAhead: 1, minuteOfDay: 9 * 60 } as const;

/** Until when a Wait stays open: any time, or a date after which the Run goes on. A Wait only its date ends has just the date. */
function WaitDateRow(props: Readonly<{
    draft: WorkflowEditorDraft;
    block: Extract<WorkflowBlock, { kind: 'wait' }>;
    onChange: (next: WorkflowEditorDraft) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { block, draft, onChange, testIDPrefix } = props;
    const [nowMs] = React.useState(() => Date.now());
    // Half-typed text stays here; the step keeps its last whole date until the next one reads as a date.
    const [typed, setTyped] = React.useState<{ from: string; value: HappierLocalDateTimeDraft } | null>(null);
    if (block.waitEndsAtFrom !== undefined) return <Item
        title={t(block.dateOnly ? 'workflows.review.waitDateLabel' : 'workflows.review.answerBy')}
        subtitle={formatWorkflowValueReference(draft, block.waitEndsAtFrom)} mode="info" />;
    const write = (waitEndsAt: string | undefined) => onChange(updateWorkflowBlock(draft, block.id, (current) => {
        if (current.kind !== 'wait') return current;
        const { waitEndsAt: _previous, ...rest } = current;
        return waitEndsAt === undefined ? rest : { ...rest, waitEndsAt };
    }));
    const { waitEndsAt } = block;
    const editor = waitEndsAt === undefined ? null : (
        <View style={[styles.waitDate, block.dateOnly ? null : styles.waitDateBelow]}><LocalDateTimeEditor
            nowMs={nowMs}
            value={typed?.from === waitEndsAt ? typed.value : toHappierLocalDateTimeDraft(new Date(waitEndsAt))}
            onChange={(value) => {
                const instant = parseHappierLocalDateTime(value);
                const next = instant === null ? waitEndsAt : new Date(instant).toISOString();
                setTyped({ from: next, value });
                if (next !== waitEndsAt) write(next);
            }}
            testIDPrefix={`${testIDPrefix}-wait-date`}
            labels={{ date: t('sessionsList.reminders.dateLabel'), time: t('sessionsList.reminders.timeLabel'),
                pastInstant: t('sessionsList.reminders.futureTimeRequired') }}
        /></View>
    );
    return (
        <StepOptionRow trackKey="wait-date" testID={`${testIDPrefix}-wait-until`}
            label={t(block.dateOnly ? 'workflows.review.waitDateLabel' : 'workflows.review.answerBy')}
            note={waitEndsAt === undefined ? null : (
                <Text style={workflowEditorStyles.actionFieldNote}>{t(block.dateOnly ? 'workflows.review.waitGoesOnThen' : 'workflows.review.answerByNote')}</Text>
            )}>
            {block.dateOnly ? null : (
                <SegmentedTabBar<'any' | 'date'>
                    tabs={[{ id: 'any', label: t('workflows.review.answerAnyTime') }, { id: 'date', label: t('workflows.review.answerByDate') }]}
                    activeTabId={waitEndsAt === undefined ? 'any' : 'date'}
                    onSelectTab={(next) => {
                        if ((next === 'date') === (waitEndsAt !== undefined)) return;
                        write(next === 'any' ? undefined : new Date(resolveSessionReminderPresetRule(WAIT_DATE_START)).toISOString());
                    }}
                    segmentSizing="equal-or-label"
                    accessibilityLabel={t('workflows.review.answerBy')}
                    role="radiogroup"
                    testIDPrefix={`${testIDPrefix}-wait-until`}
                />
            )}
            {editor}
        </StepOptionRow>
    );
}

/** "Only run when · Always" or the condition sentence; the chevron pushes the condition editor. */
function OnlyRunWhenRow(props: Readonly<{
    draft: WorkflowEditorDraft;
    block: WorkflowBlock;
    onOpen: () => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const condition = blockCondition(props.block);
    return (
        <Item
            testID={`${props.testIDPrefix}-only-when`}
            title={props.block.kind === 'if' ? t('workflows.condition.ifWhen') : t('workflows.condition.onlyWhen')}
            subtitle={condition === undefined
                ? `${t('workflows.condition.always')} · ${t('workflows.condition.addCondition')}`
                : formatWorkflowConditionSentence(props.draft, condition)}
            onPress={props.onOpen}
        />
    );
}

function MainPage(props: WorkflowInspectorProps & Readonly<{
    block: WorkflowBlock;
    onOpenPage: (page: OptionsPage) => void;
}>): React.ReactElement {
    const { block, draft, onChange, testIDPrefix } = props;
    if (props.documentEditable === false && block.kind !== 'step') return <>{block.kind === 'action' ? <WorkflowActionApprovalGroup
        draft={draft} block={block} onChange={onChange} editable={false} pane={props.presentation === 'pane'} authoringFacts={props.authoringFacts} testIDPrefix={testIDPrefix} /> : null}<ItemGroup>
        {/* The step's header already says the Repeat as a sentence; here its rule reads under its own name, as where it is edited. */}
        {block.kind === 'loop' && block.repetition.kind === 'until' ? <SectionContentRow><WorkflowConditionEditor editable={false}
            label={t('workflows.condition.stopWhen')} condition={block.repetition.stopWhen} draft={draft} consumerBlockId={block.id} continuation
            onChange={() => {}} testIDPrefix={`${testIDPrefix}-loop-${block.id}-stop-condition`} /></SectionContentRow>
        : block.kind === 'loop' || block.kind === 'parallel' ? <SectionContentRow>
            <Text style={workflowEditorStyles.metaText}>{block.kind === 'loop' ? formatWorkflowLoopSentence(draft, block) : formatWorkflowGroupSentence(block)}</Text>
        </SectionContentRow> : null}
        {(block.kind === 'wait' || block.kind === 'action' || block.kind === 'workflow' || block.kind === 'code') ? <Item
            title={t('workflows.page.inspector.resultTitle')} subtitle={block.kind === 'code' ? formatWorkflowResultSummary(block.output) : 'result' in block ? formatWorkflowResultSummary(block.result) : t('workflows.page.inspector.resultFromWorkflow', { workflow: workflowBlockReferenceLabel(block) })}
            mode="info" /> : null}
        {block.kind === 'wait' && (block.waitEndsAt !== undefined || block.waitEndsAtFrom !== undefined) ? <Item
            title={t(block.dateOnly ? 'workflows.review.waitDateLabel' : 'workflows.review.answerBy')}
            subtitle={block.waitEndsAt !== undefined ? formatWorkflowWaitTime(block.waitEndsAt)
                : block.waitEndsAtFrom === undefined ? undefined : formatWorkflowValueReference(draft, block.waitEndsAtFrom)} mode="info" /> : null}
        <SectionContentRow><WorkflowConditionEditor editable={false}
            label={block.kind === 'if' ? t('workflows.condition.ifWhen') : t('workflows.condition.onlyWhen')}
            condition={blockCondition(block)} draft={draft} consumerBlockId={block.id} onChange={() => {}} testIDPrefix={`${testIDPrefix}-condition`} /></SectionContentRow>
    </ItemGroup>{block.kind === 'action' || block.kind === 'loop' ? <RunStepLimits {...props} block={block} /> : null}</>;
    const onlyRunWhen = (
        <WhenItRunsGroup draft={draft} block={block} onChange={onChange} pane={props.presentation === 'pane'} withoutErrorBranch={props.withoutErrorBranch}
            onOpenCondition={() => props.onOpenPage('condition')} {...(props.onOpenBlock === undefined ? {} : { onOpenBlock: props.onOpenBlock })} testIDPrefix={testIDPrefix} />
    );

    switch (block.kind) {
        case 'step':
            return <StepMainPage {...props} step={block} />;
        case 'action': {
            const spec = findWorkflowActionSpec(block.actionId);
            return (
                <>
                    {onlyRunWhen}
                    <WorkflowActionApprovalGroup draft={draft} block={block} onChange={onChange} editable pane={props.presentation === 'pane'}
                        authoringFacts={props.authoringFacts} testIDPrefix={testIDPrefix} />
                    <ItemGroup>
                        <Item
                            testID={`${testIDPrefix}-result`}
                            title={t('workflows.page.inspector.resultTitle')}
                            subtitle={[t('workflows.page.inspector.resultFromAction', { action: spec?.title ?? readContributedActionTitle(block.actionId)
                                ?? t('workflows.page.blocks.menuAction') }),
                                ...(declaresWorkflowReadingReportV1(block) ? [formatWorkflowFieldLabel(WORKFLOW_READING_RESULT_FIELD_V1)] : [])].join(' · ')}
                            showChevron={false}
                        />
                    </ItemGroup>
                    <AdvancedGroup {...props} />
                </>
            );
        }
        case 'workflow':
            return (
                <>
                    {onlyRunWhen}
                    <ItemGroup>
                        <Item
                            testID={`${testIDPrefix}-result`}
                            title={t('workflows.page.inspector.resultTitle')}
                            subtitle={t('workflows.page.inspector.resultFromWorkflow', { workflow: workflowBlockReferenceLabel(block) })}
                            showChevron={false}
                        />
                    </ItemGroup>
                    {offersOneAtATime(draft, block) ? <ItemGroup><OneAtATimeRow {...props} /></ItemGroup> : null}
                </>
            );
        case 'wait':
            return (
                <>
                    {/* A Wait only its date ends takes no answer, so it has nothing to return. */}
                    {block.dateOnly ? null : <ItemGroup>
                        <Item
                            testID={`${testIDPrefix}-result`}
                            title={t('workflows.page.inspector.resultTitle')}
                            subtitle={formatWorkflowResultSummary(block.result)}
                            onPress={props.onShowResult}
                        />
                    </ItemGroup>}
                    <WhenItRunsGroup draft={draft} block={block} onChange={onChange} pane={props.presentation === 'pane'} withoutErrorBranch={props.withoutErrorBranch}
                        onOpenCondition={() => props.onOpenPage('condition')} {...(props.onOpenBlock === undefined ? {} : { onOpenBlock: props.onOpenBlock })} testIDPrefix={testIDPrefix}
                        firstField={<WaitDateRow key={block.id} draft={draft} block={block} onChange={onChange} testIDPrefix={testIDPrefix} />} />
                </>
            );
        case 'loop':
            return (
                <>
                    <WorkflowLoopOptions draft={draft} block={block} onChange={onChange} testIDPrefix={testIDPrefix} />
                    {onlyRunWhen}
                </>
            );
        case 'parallel':
            return (
                <>
                    <WorkflowGroupOptions draft={draft} block={block} onChange={onChange} testIDPrefix={testIDPrefix} />
                    {onlyRunWhen}
                </>
            );
        case 'group':
            return onlyRunWhen;
        case 'code':
            return (
                <>
                    {onlyRunWhen}
                    <ItemGroup>
                        <Item
                            testID={`${testIDPrefix}-result`}
                            title={t('workflows.page.inspector.resultTitle')}
                            subtitle={formatWorkflowResultSummary(block.output)}
                            onPress={props.onShowResult}
                        />
                    </ItemGroup>
                    <AdvancedGroup {...props} />
                </>
            );
        case 'finish': {
            const finishOutcomeOptions: ReadonlyArray<{ id: WorkflowSkippedReasonV1; label: string }> = [
                { id: 'no_work', label: 'No work' },
                { id: 'unchanged', label: 'Unchanged' },
                { id: 'abstain', label: 'Abstain' },
                { id: 'stale', label: 'Stale' },
            ];
            const selectedOutcome = WORKFLOW_SKIPPED_REASONS_V1.includes(block.outcome) ? block.outcome : 'no_work';
            return (
                <>
                    <ItemGroup>
                        <SectionContentRow testID={`${testIDPrefix}-finish-outcome`}>
                            <SegmentedTabBar
                                tabs={finishOutcomeOptions}
                                activeTabId={selectedOutcome}
                                onSelectTab={(nextId) => {
                                    const outcome = nextId as WorkflowSkippedReasonV1;
                                    onChange(updateWorkflowBlock(draft, block.id, (current) => (
                                        current.kind === 'finish' ? { ...current, outcome } : current
                                    )));
                                }}
                                testIDPrefix={`${testIDPrefix}-finish-outcome`}
                            />
                        </SectionContentRow>
                    </ItemGroup>
                    {onlyRunWhen}
                </>
            );
        }
        case 'if':
            return (
                <ItemGroup>
                    <SectionContentRow testID={`${testIDPrefix}-condition-row`}>
                        <WorkflowConditionEditor
                            label={t('workflows.condition.ifWhen')}
                            condition={block.when}
                            draft={draft}
                            consumerBlockId={block.id}
                            required
                            onChange={(condition) => {
                                if (condition === undefined) return;
                                onChange(updateWorkflowBlock(draft, block.id, (current) => (
                                    current.kind === 'if' ? { ...current, when: condition } : current
                                )));
                            }}
                            testIDPrefix={`${testIDPrefix}-condition`}
                        />
                    </SectionContentRow>
                </ItemGroup>
            );
    }
}

/** Something else can run at the same time: a branch beside it, or the same steps for another item. One that is on stays reachable. */
function offersOneAtATime(draft: WorkflowEditorDraft, block: WorkflowBlock): boolean {
    if ('oneAtATime' in block && block.oneAtATime) return true;
    const { blocksById, parentBlockIdByBlockId } = getWorkflowDraftBlockIndex(draft);
    for (let id = parentBlockIdByBlockId.get(block.id); id !== undefined; id = parentBlockIdByBlockId.get(id)) {
        const around = blocksById.get(id);
        if (around?.kind === 'parallel' || (around?.kind === 'loop' && around.repetition.kind === 'items' && around.repetition.execution === 'parallel')) return true;
    }
    return false;
}

/** `track`: among the options of a step, each on the label track. */
function OneAtATimeRow({ block, draft, onChange, testIDPrefix, track = false }: WorkflowInspectorProps & Readonly<{ block: WorkflowBlock; track?: boolean }>): React.ReactElement | null {
    if (block.kind !== 'step' && block.kind !== 'action' && block.kind !== 'code' && block.kind !== 'workflow' || !offersOneAtATime(draft, block)) return null;
    const label = t('workflows.page.inspector.oneAtATime');
    const control = (
        <Switch
            testID={`${testIDPrefix}-one-at-a-time`}
            accessibilityLabel={label}
            value={block.oneAtATime === true}
            onValueChange={(enabled) => onChange(updateWorkflowBlock(draft, block.id, (current) => {
                if (current.kind !== 'step' && current.kind !== 'action' && current.kind !== 'code' && current.kind !== 'workflow') return current;
                if (enabled) return { ...current, oneAtATime: true };
                const { oneAtATime: _removed, ...rest } = current;
                return rest;
            }))}
        />
    );
    const words = t('workflows.page.inspector.oneAtATimeDescription');
    return track ? <StepOptionRow trackKey="one-at-a-time" label={label}>{control}<Text style={styles.switchWords}>{words}</Text></StepOptionRow>
        : <Item title={label} subtitle={words} showChevron={false} rightElement={control} />;
}

function AdvancedGroup(props: WorkflowInspectorProps & Readonly<{ block: WorkflowBlock }>): React.ReactElement | null {
    const { block, draft, onChange, testIDPrefix } = props;
    if (block.kind !== 'step' && block.kind !== 'action' && block.kind !== 'code') return null;
    const issues = (props.validation?.issues ?? []).filter((issue) => resolveWorkflowIssueBlockId(draft, issue) === block.id);
    return (
        <WorkflowInspectorGroup
            disclosure={props.groupDisclosure ?? NO_DISCLOSURE}
            {...(props.onChangeGroupDisclosure === undefined ? {} : { onChangeDisclosure: props.onChangeGroupDisclosure })}
            groupId={`block:${block.id}:advanced`}
            title={t('workflows.page.inspector.advancedTitle')}
            summary={block.timeoutMs === undefined || !Number.isFinite(block.timeoutMs)
                ? t('workflows.editor.noDeadline')
                : t('workflows.page.inspector.deadline', { duration: formatWorkflowTimeLimit(block.timeoutMs) })}
            attention={issues.some((issue) => issue.path.endsWith('/timeoutMs'))
                || (block.timeoutMs !== undefined && !Number.isFinite(block.timeoutMs))}
            valueSet={block.timeoutMs !== undefined}
            testID={`${testIDPrefix}-group-advanced`}
        >
            <SectionContentRow testID={`${testIDPrefix}-timeout-row`}>
                <WorkflowStepTimeoutField
                    timeoutMs={block.timeoutMs}
                    onChange={(timeoutMs) => onChange(setWorkflowStepTimeout(draft, block.id, timeoutMs))}
                    testIDPrefix={testIDPrefix}
                />
            </SectionContentRow>
            <OneAtATimeRow {...props} />
        </WorkflowInspectorGroup>
    );
}

/** The two limits a running Run still takes: how often a step or a Repeat tries, and how long it may take. */
function RunStepLimits(props: WorkflowInspectorProps & Readonly<{ block: WorkflowStep | WorkflowActionLeafV1 | Extract<WorkflowBlock, { kind: 'loop' }> }>): React.ReactElement | null {
    const { block, draft, onChange, openFields, testIDPrefix } = props;
    if (openFields === undefined || !(['retryLimit', 'timeLimit', 'maxIterations', 'maxElapsedMs'] as const).some(field => openFields.has(field))) return null;
    return <ItemGroup header="none"><BareSectionContent>
        <View style={[styles.fieldStack, props.presentation === 'pane' ? styles.fieldStackPane : null]}>
            {block.kind === 'loop' ? <WorkflowRunLoopLimits draft={draft} block={block} onChange={onChange} openFields={openFields} testIDPrefix={testIDPrefix} /> : <>
            {openFields.has('retryLimit') ? <WorkflowStepFailureOptions draft={draft} block={block} onChange={onChange}
                retryOnly consentFixed testIDPrefix={testIDPrefix} /> : null}
            {openFields.has('timeLimit') ? <WorkflowStepTimeoutField timeoutMs={block.timeoutMs}
                onChange={(timeoutMs) => onChange(setWorkflowStepTimeout(draft, block.id, timeoutMs))} testIDPrefix={testIDPrefix} /> : null}
            </>}
        </View>
    </BareSectionContent></ItemGroup>;
}

function runsInLabel(kind: WorkflowRunAsTargetKind | WorkflowLeafExecutionTargetV1['kind']): string {
    return kind === 'detached_run' ? t('workflows.page.sections.aBackgroundRun') : t('workflows.page.sections.aSession');
}

function StepMainPage(props: WorkflowInspectorProps & Readonly<{
    block: WorkflowBlock;
    step: WorkflowStep;
    onOpenPage: (page: OptionsPage) => void;
}>): React.ReactElement {
    const { draft, onChange, step, testIDPrefix } = props;
    const effectiveExecution = resolveEffectiveWorkflowStepExecution(draft, step);
    const ownTarget = step.execution?.executionTarget?.kind;
    const sessionBound = effectiveExecution.conversation?.kind === 'existing_session'
        || effectiveExecution.conversation?.kind === 'origin_session';
    const activeTarget = useWorkflowStepTarget(readWorkflowStepRunsIn(draft, step), props.executionTarget);
    const roleRefusals = useWorkflowStepRoleRefusals(draft, step);
    const continuedSessionLabel = useWorkflowContinuedSessionLabel(effectiveExecution.conversation);
    const workspace = React.useMemo(() => buildWorkflowStepWorkspace({ draft, step,
        write: (next) => onChange(setWorkflowStepExecutionField(draft, step.id, 'workspace', next)) }), [draft, onChange, step]);
    // A fitted value choice measures its labels (and becomes one field select only where they cannot fit).
    const fittedBar = React.useMemo(() => ({ label: t('common.more') }), []);
    if (props.documentEditable === false) return <>
        <ItemGroup title={t('workflows.page.sections.conversationTitle')}><SectionContentRow>
            <Text style={workflowEditorStyles.metaText}>{formatWorkflowContinuitySummary({ draft,
                conversation: effectiveExecution.conversation, workspace: effectiveExecution.workspace, existingSessions: props.existingSessions,
                sessionLabel: continuedSessionLabel })}</Text>
        </SectionContentRow></ItemGroup>
        <ItemGroup>
            <Item title={t('workflows.page.inspector.runsIn')} subtitle={runsInLabel(activeTarget)} mode="info" />
            <Item title={t('workflows.page.inspector.reviewTitle')} subtitle={t(step.pauseForReview ? 'common.yes' : 'common.no')} mode="info" />
            <Item title={t('workflows.page.inspector.resultTitle')} subtitle={formatWorkflowResultSummary(step.result)} mode="info" />
            <SectionContentRow><WorkflowConditionEditor editable={false} label={t('workflows.condition.onlyWhen')}
                condition={step.onlyWhen} draft={draft} consumerBlockId={step.id} onChange={() => {}} testIDPrefix={`${testIDPrefix}-condition`} /></SectionContentRow>
            {props.openFields?.has('timeLimit') ? null : <Item title={t('workflows.editor.timeoutTitle')} subtitle={step.timeoutMs === undefined ? t('workflows.editor.noDeadline')
                : t('workflows.page.inspector.deadline', { duration: formatWorkflowTimeLimit(step.timeoutMs) })} mode="info" />}
        </ItemGroup>
        <RunStepLimits {...props} block={step} />
        <ItemGroup title={t('workflows.page.sections.groupWho')}><BareSectionContent>
            <View style={[styles.fieldStack, props.presentation === 'pane' ? styles.fieldStackPane : null]}>
            <SessionAuthoringControls presentation="values" renderFieldRow={renderWorkflowCardFieldRow} disabled
                fields={WORKFLOW_SESSION_AUTHORING_SELECTION_FIELD_IDS}
                values={effectiveExecution} engine={readWorkflowEngineChoiceV1(draft.defaults, step.execution)} workflowRoles={draft.roles}
                onChangeField={() => {}} onChangeFields={() => {}} onChangeEngine={() => {}}
                facts={props.authoringFacts} testIDPrefix={`${testIDPrefix}-control`} />
            </View>
        </BareSectionContent></ItemGroup>
    </>;

    const detachedUnavailable = props.runAsTargets?.find((target) => target.kind === 'detached_run' && !target.available);
    // The Role's own refusal comes first: another machine would not change it.
    const detachedReason = roleRefusals.detached_run ?? (detachedUnavailable === undefined || detachedUnavailable.available ? null
        : t(`workflows.page.unavailable.${detachedUnavailable.unavailableReason}`));
    const runsInNotes = [...(sessionBound ? [t('workflows.page.inspector.runsInBoundBySession')] : []), roleRefusals.session,
        sessionBound ? null : detachedReason].filter((note) => note !== null);
    const insideEvaluator = isLoopEvaluator(draft.blocks, step.id);

    // The step's options (owner-approved round 1116b A): the Session settings as one compact chip set (each
    // chip opens its own picker, quiet while inherited, marked once changed, its picker leading with "Use
    // workflow's"), then where it runs and works, then this step's own choices (FIN-DESIGN-ACCEPT-2 F3: eight
    // field selects ahead of Workspace pushed This step below the fold). The engine is the card header's chip.
    // In the Step I/O overlay (`pane`) who runs the step is the Step tab's and Result is Output › Result's; this page
    // is the Settings tab: Where, then When & failure (Plan D OD-D3/OD-D5).
    const settingsTab = props.presentation === 'pane';
    const notifyList = resolveWorkflowStepResultContractV1(step).kind === 'text'
        ? findWorkflowBlockListRef(draft, step.id)
        : null;
    const notifySiblings = notifyList === null ? [] : getWorkflowBlockList(draft, notifyList) ?? [];
    const nextBlock = notifySiblings[notifySiblings.findIndex(block => block.id === step.id) + 1];
    const hasFollowingNotify = nextBlock?.kind === 'action' && nextBlock.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID;
    const whereSet = ownTarget !== undefined || step.execution?.conversation !== undefined || step.execution?.workspace !== undefined;
    const whereRows = (
                <BareSectionContent>
                    <View style={[styles.fieldStack, settingsTab ? styles.fieldStackPane : null]}>
                    {/* Where the value comes from reads in the control, as the chips do: the bar is quiet while it follows the
                        workflow, set once the step chooses, and the way back stands beside it then. */}
                    <StepOptionRow trackKey="runs-in" label={t('workflows.page.inspector.runsIn')} testID={`${testIDPrefix}-runs-in`}
                        note={runsInNotes.length === 0 ? null : runsInNotes.map((note) => (
                            <Text key={note} style={workflowEditorStyles.actionFieldNote}>{note}</Text>
                        ))}>
                        <SegmentedTabBar<WorkflowLeafExecutionTargetV1['kind']>
                            tabs={[
                                // An unavailable class stays visible with its reason; never downgraded.
                                { id: 'session', label: runsInLabel('session'),
                                    ...(roleRefusals.session === null ? {} : { disabled: true, unavailableReason: roleRefusals.session }) },
                                ...(sessionBound ? [] : [{
                                    id: 'detached_run' as const,
                                    label: runsInLabel('detached_run'),
                                    ...(detachedReason === null ? {} : { disabled: true, unavailableReason: detachedReason }),
                                }]),
                            ]}
                            activeTabId={activeTarget}
                            valueSource={ownTarget === undefined ? 'inherited' : 'set'}
                            // Choosing a value pins it, even one equal to the workflow's (F24); "Use workflow's" clears it.
                            onSelectTab={(next) => onChange(setWorkflowStepExecutionTarget(draft, step.id, next))}
                            // The bar spans the control column, ending on the fields' edge; "Use workflow's" goes under it.
                            segmentSizing="equal-or-label"
                            overflow={fittedBar}
                            accessibilityLabel={t('workflows.page.inspector.runsIn')}
                            role="radiogroup"
                            testIDPrefix={`${testIDPrefix}-runs-in`}
                        />
                        {ownTarget === undefined ? null : (
                            <WorkflowFieldReset testID={`${testIDPrefix}-runs-in-reset`}
                                onReset={() => onChange(setWorkflowStepExecutionTarget(draft, step.id, undefined))} />
                        )}
                    </StepOptionRow>
                    {/* Workspace is the sessions' checkout picker at step scope (round 1116b change a), on the label track. */}
                    <View testID={`${testIDPrefix}-workspace-row`}>
                        {renderWorkflowCardFieldRow('workspace', t('workflows.workspace.title'), (
                            <WorkflowStepWorkspaceField
                                target={props.place?.target}
                                machineName={props.place?.machineName ?? null}
                                {...(props.place?.machines === undefined ? {} : { machines: props.place.machines })}
                                {...(props.place?.accountLifetime === undefined ? {} : { accountLifetime: props.place.accountLifetime })}
                                workspace={workspace}
                                testIDPrefix={`${testIDPrefix}-workspace`}
                            />
                        ))}
                    </View>
                    <WorkflowContinuityControls
                        layout="track"
                        fillControlColumn
                        draft={draft}
                        consumerBlockId={step.id}
                        conversation={step.execution?.conversation}
                        workspace={step.execution?.workspace}
                        inherited={{ conversation: draft.defaults.conversation, workspace: draft.defaults.workspace }}
                        {...(props.existingSessions === undefined ? {} : { existingSessions: props.existingSessions })}
                        onSessionOptionsDemandChange={props.onSessionOptionsDemandChange}
                        sessionOptionsStatus={props.sessionOptionsStatus}
                        onRetrySessionOptions={props.onRetrySessionOptions}
                        onChangeConversation={(value) => onChange(setWorkflowStepExecutionField(draft, step.id, 'conversation', value))}
                        {...(props.bindExistingSession === undefined ? {} : {
                            onBindExistingSession: (sessionId: string) => props.bindExistingSession!(step.id, sessionId),
                        })}
                        testIDPrefix={`${testIDPrefix}-continuity`}
                    />
                    </View>
                </BareSectionContent>
    );
    return (
        <>
            {settingsTab ? null : <WorkflowStepWhoChips {...props} />}

            {settingsTab && !whereSet ? (
                // Everything here follows the workflow: one line says what it uses; opening it shows the rows,
                // and changing one makes it this step's own (then the group stays open).
                <><PaneSectionHeading title={t('workflows.run.stepIo.where')} /><ItemGroup header="none"><BareSectionContent><WorkflowInspectorGroup
                    presentation="line"
                    disclosure={props.groupDisclosure ?? NO_DISCLOSURE}
                    {...(props.onChangeGroupDisclosure === undefined ? {} : { onChangeDisclosure: props.onChangeGroupDisclosure })}
                    groupId={`block:${step.id}:where`}
                    title={t('workflows.run.stepIo.inheritedFromWorkflow')}
                    // Named, not "same as the workflow": the line already says whose these are.
                    summary={`${props.place?.machineName ? `${props.place.machineName} · ` : ''}${runsInLabel(activeTarget)} · ${formatWorkflowContinuitySummary({ draft,
                        conversation: effectiveExecution.conversation, workspace: draft.defaults.workspace ?? { kind: 'project_checkout' }, existingSessions: props.existingSessions,
                        sessionLabel: continuedSessionLabel })}`}
                    attention={roleRefusals[activeTarget] !== null}
                    valueSet={false}
                    testID={`${testIDPrefix}-group-where`}
                >{whereRows}</WorkflowInspectorGroup></BareSectionContent></ItemGroup></>
            ) : settingsTab ? (
                <><PaneSectionHeading title={t('workflows.run.stepIo.where')} /><ItemGroup header="none">{whereRows}</ItemGroup></>
            ) : (
                <ItemGroup title={t('workflows.page.sections.whereTitle')}>{whereRows}</ItemGroup>
            )}

            {/* This step (lab round 1116b bstep-v-Aopen): when it runs, then its own choices, each on the label track. */}
            {settingsTab ? <PaneSectionHeading ruled title={t('workflows.run.stepIo.whenAndFailure')} /> : null}
            <ItemGroup {...(settingsTab ? { header: 'none' as const } : { title: t('workflows.page.sections.thisStepTitle') })}>
                <BareSectionContent>
                    <View style={[styles.fieldStack, settingsTab ? styles.fieldStackPane : null]}>
                    <OnlyWhenField draft={draft} block={step} onOpen={() => props.onOpenPage('condition')} testIDPrefix={testIDPrefix} />
                    <WorkflowStepFailureOptions draft={draft} block={step} onChange={onChange} testIDPrefix={testIDPrefix} withoutErrorBranch={props.withoutErrorBranch}
                        {...(props.onOpenBlock === undefined ? {} : { onOpenBlock: props.onOpenBlock })} />
                    <WorkflowStepTimeoutField
                        timeoutMs={step.timeoutMs}
                        onChange={(timeoutMs) => onChange(setWorkflowStepTimeout(draft, step.id, timeoutMs))}
                        testIDPrefix={testIDPrefix}
                    />
                    <OneAtATimeRow {...props} block={step} track />
                    {/* The notification is the Action right after this step: the switch adds it and takes it away. */}
                    {notifyList === null ? null : (
                        <StepOptionRow trackKey="notify" label={t('workflows.triggers.then.notifyMe')}>
                            <Switch
                                testID={`${testIDPrefix}-notify-switch`}
                                accessibilityLabel={t('workflows.triggers.then.notifyMe')}
                                value={hasFollowingNotify}
                                onValueChange={(on) => {
                                    const next = on ? insertWorkflowNotifyAfterAgent(draft, { list: notifyList, afterBlockId: step.id })
                                        : hasFollowingNotify ? removeWorkflowBlock(draft, nextBlock!.id).draft : draft;
                                    if (next !== draft) onChange(next);
                                }}
                            />
                            <Text style={styles.switchWords}>{t('workflows.run.stepIo.notifyWords')}</Text>
                        </StepOptionRow>
                    )}
                    <StepOptionRow trackKey="review" label={t('workflows.run.stepIo.review')} testID={`${testIDPrefix}-review`}>
                        <Switch
                            testID={`${testIDPrefix}-review-switch`}
                            accessibilityLabel={t('workflows.page.inspector.reviewTitle')}
                            value={step.pauseForReview === true}
                            onValueChange={(on) => onChange(setWorkflowLeafPauseForReview(draft, step.id, on))}
                        />
                        <Text testID={`${testIDPrefix}-review-note`} style={styles.switchWords}>{insideEvaluator
                            ? t('workflows.page.inspector.reviewEvaluator')
                            : t('workflows.run.stepIo.reviewWords')}</Text>
                    </StepOptionRow>
                    {settingsTab ? null : <View style={workflowEditorStyles.actionFieldRow}>
                        <WorkflowQuietAction
                            testID={`${testIDPrefix}-add-input`}
                            leadingPlus
                            label={t('workflows.inputs.addInput')}
                            onPress={() => onChange(updateWorkflowBlock(draft, step.id, (current) => (
                                current.kind === 'step' ? { ...current, input: [...current.input, { kind: 'literal', value: '' }] } : current
                            )))}
                        />
                    </View>}
                    </View>
                </BareSectionContent>
            </ItemGroup>
            {settingsTab ? (
                <ItemGroup>
                    <BareSectionContent>
                        <View style={styles.fieldStackPane}>
                            <StepOptionRow trackKey="reply" label={t('workflows.run.stepIo.reply')}>
                                <StepOptionPushValue label={t('workflows.run.stepIo.reply')} value={formatWorkflowStepReplySummary(step)}
                                    onPress={props.onShowResult} testID={`${testIDPrefix}-replies`} />
                            </StepOptionRow>
                        </View>
                    </BareSectionContent>
                </ItemGroup>
            ) : null}
        </>
    );
}

/**
 * Who runs the step: the step's Session settings beside its engine as one compact chip set (owner-approved round
 * 1116b A), each chip opening its own picker, quiet while inherited and marked once changed. Step options lead with
 * it; the Step I/O overlay's Step tab shows it in parts (changed policy, then its two disclosures).
 */
export function WorkflowStepWhoChips(props: WorkflowInspectorProps & Readonly<{
    step: WorkflowStep;
    title?: string | null;
    /** A subset of the fields beside the engine (the Step tab splits them into its disclosures). */
    fields?: readonly SessionAuthoringFieldId[];
    /** Which of the step's work settings this subset also holds; the whole set always holds them all. */
    workSettings?: readonly WorkflowSettingId[];
}>): React.ReactElement {
    const { draft, onChange, step, testIDPrefix } = props;
    const effectiveExecution = resolveEffectiveWorkflowStepExecution(draft, step);
    const changedSessionFields = new Set(listWorkflowStepSessionChanges(step));
    const fields = props.fields ?? WORKFLOW_SESSION_FIELD_IDS_BESIDE_ENGINE;
    const inheritedApproval = useInheritedWorkflowStepApproval(draft, step);
    const target = useWorkflowStepTarget(readWorkflowStepRunsIn(draft, step), props.executionTarget);
    const { ids, decide } = useStepWorkSettings({ step, workflowSettings: draft.defaults.settings, workflowProfileId: draft.defaults.profileId,
        effective: effectiveExecution, facts: props.authoringFacts, target });
    const workSettings = props.workSettings ?? (props.fields === undefined ? ids : []);
    // What the step chose itself stands at the end; the rest stands with the approvals it takes from the workflow.
    const workOptions = (own: boolean) => <WorkSettingOptions
        ids={workSettings.filter(id => hasOwnWorkSetting(step.execution?.settings, id) === own)}
        settings={step.execution?.settings} decide={decide}
        resetLabel={t('workflows.page.useWorkflowsValue')} changedAccessibilityHint={t('workflows.page.changedForStep')}
        onChange={(settings) => onChange(setWorkflowStepExecutionField(draft, step.id, 'settings', settings))}
        testIDPrefix={`${testIDPrefix}-control`}
    />;
    return (
        // Every group's rows stand on the menu's text edge with no row padding of their own (BareSectionContent), so a
        // row is its label-track line alone: one pitch in all three groups, and the gap under a group's title is the
        // gap between its rows (WF-ACCEPT-1119 item 1).
        <ItemGroup {...(props.title === null ? {} : { title: props.title ?? t('workflows.page.sections.groupWho') })}>
            <BareSectionContent><View testID={`${testIDPrefix}-session-chips`}>
                <SessionAuthoringControls
                    presentation="chips"
                    fields={fields}
                    {...(inheritedApproval === null ? {} : { inheritedApprovalLabel: inheritedApproval.label })}
                    values={effectiveExecution}
                    overriddenFields={changedSessionFields}
                    engineChipBeside
                    overriddenAccessibilityHint={t('workflows.page.changedForStep')}
                    resetOverride={{ label: t('workflows.page.useWorkflowsValue'),
                        onResetField: (field) => onChange(setWorkflowStepExecutionField(draft, step.id, field, undefined)) }}
                    onChangeField={(field, value) => onChange(setWorkflowStepExecutionField(draft, step.id, field, value))}
                    {...(props.authoringFacts === undefined ? {} : { facts: props.authoringFacts })}
                    trailingAfter={{ field: 'approvalProfileId', options: workOptions(false) }}
                    trailing={workOptions(true)}
                    testIDPrefix={`${testIDPrefix}-control`}
                />
                {inheritedApproval?.note && fields.includes('approvalProfileId')
                    ? <Text testID={`${testIDPrefix}-approval-note`} style={workflowEditorStyles.actionFieldNote}>{inheritedApproval.note}</Text> : null}
            </View></BareSectionContent>
        </ItemGroup>
    );
}

/**
 * A direct Action's approval profile: the same control an Agent step has. An unset one says what the Action really gets.
 */
function WorkflowActionApprovalGroup(props: Pick<WorkflowInspectorProps, 'draft' | 'onChange' | 'authoringFacts' | 'testIDPrefix'> & Readonly<{
    block: Extract<WorkflowBlock, { kind: 'action' }>;
    editable: boolean;
    /** The Step I/O overlay's Settings tab: the chip takes ItemGroup's row inset, as the rows around it do. */
    pane: boolean;
}>): React.ReactElement {
    const { draft, onChange, block, testIDPrefix } = props;
    const own = block.execution?.approvalProfileId;
    const inheritedApproval = useInheritedWorkflowStepApproval(draft, block);
    const setProfile = (value: string | null | undefined) =>
        onChange(setWorkflowStepExecutionField(draft, block.id, 'approvalProfileId', value));
    return (
        // The chip spans the group under its title: beside a label column its value has no room on a phone.
        <ItemGroup title={t('inbox.approvals')}>
            <BareSectionContent>
                <View style={[styles.fieldStack, props.pane ? styles.fieldStackPane : null]} testID={`${testIDPrefix}-approval`}>
                    <SessionAuthoringControls
                        presentation="chips"
                        fields={ACTION_APPROVAL_FIELDS}
                        values={{ approvalProfileId: own !== undefined ? own : draft.defaults.approvalProfileId }}
                        overriddenFields={own === undefined ? NO_OVERRIDDEN_FIELDS : ACTION_APPROVAL_OVERRIDDEN}
                        overriddenAccessibilityHint={t('workflows.page.changedForStep')}
                        // Without its workflow's triggers, only the field's name is true.
                        inheritedApprovalLabel={inheritedApproval?.label ?? (own === undefined && draft.defaults.approvalProfileId === undefined
                            ? t('workflows.triggers.guided.profile.title') : undefined)}
                        resetOverride={{ label: t('workflows.page.useWorkflowsValue'), onResetField: () => setProfile(undefined) }}
                        onChangeField={(_field, value) => setProfile(value as string | null | undefined)}
                        disabled={!props.editable}
                        {...(props.authoringFacts === undefined ? {} : { facts: props.authoringFacts })}
                        testIDPrefix={`${testIDPrefix}-control`}
                    />
                    {inheritedApproval?.note ? <Text testID={`${testIDPrefix}-approval-note`} style={workflowEditorStyles.actionFieldNote}>{inheritedApproval.note}</Text> : null}
                </View>
            </BareSectionContent>
        </ItemGroup>
    );
}
const ACTION_APPROVAL_FIELDS = ['approvalProfileId'] as const;
const ACTION_APPROVAL_OVERRIDDEN: ReadonlySet<SessionAuthoringFieldId> = new Set(ACTION_APPROVAL_FIELDS);
const NO_OVERRIDDEN_FIELDS: ReadonlySet<SessionAuthoringFieldId> = new Set();

/** Whether a step is a Repeat's "until a step says stop" evaluator (its review waits per iteration). */
function isLoopEvaluator(blocks: readonly WorkflowBlock[], stepId: string): boolean {
    for (const block of blocks) {
        if (block.kind === 'loop') {
            if (block.repetition.kind === 'evaluate' && block.repetition.evaluator.id === stepId) return true;
            if (isLoopEvaluator(block.body, stepId)) return true;
        } else if (block.kind === 'parallel') {
            if (block.branches.some((branch) => isLoopEvaluator(branch.blocks, stepId))) return true;
        } else if (block.kind === 'if') {
            if (isLoopEvaluator(block.then, stepId) || isLoopEvaluator(block.otherwise, stepId)) return true;
        }
    }
    return false;
}
