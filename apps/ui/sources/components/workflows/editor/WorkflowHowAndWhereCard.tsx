import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { setWorkflowDefaultField, setWorkflowInputs } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowWorkspaceSelection } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import {
  SessionAuthoringControls,
  useSessionAuthoringEngineSummary,
  useSessionAuthoringFieldSummary,
} from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { SESSION_COMPOSER_CHIP_FIELDS } from '@/components/sessions/new/sessionComposerChipFields';
import { WORKFLOW_SETTING_IDS, WORKFLOW_SETTINGS } from '@/components/settings/levels/offeredLeveledSettings';
import { describeOwnWorkSettings, WorkSettingField, type WorkSettingsReading } from '@/components/settings/levels/WorkLeveledSettings';
import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workflowDefaultsChooseAgent, type WorkflowExistingSessionOption } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';

import type {
  WorkflowRunAsTarget,
  WorkflowRunAsTargetKind,
} from '../run/workflowRunAsTargets';
import { formatWorkflowConversationLabel, formatWorkflowWorkspaceLabel, useWorkflowContinuedSessionLabel, WorkflowContinuityControls } from './WorkflowContinuityControls';
import {
  useWorkflowEditorSelector,
  type WorkflowEditorDraftStore,
} from './workflowEditorDraftStore';
import { WorkflowInputsEditor } from './WorkflowInputsEditor';
import { WorkflowCardGutterRow, WorkflowKindCard } from './WorkflowKindCard';
import { useWorkflowMoreSettingsSummary, WorkflowMoreSettings, WorkflowSettingsFoldHead, type WorkflowTriggerDispatchControl } from './WorkflowMoreSettings';
import { WorkflowMachinePresetReviewProvider } from './WorkflowRunEndEffectField';
import { renderWorkflowCardFieldRow } from './workflowCardFieldRow';
import {
  useWorkflowPlace,
  WorkflowProjectTargetControl,
  type WorkflowProjectTargetControlHandle,
  type WorkflowWhereRowRenderer,
} from './WorkflowProjectTargetControl';
import { useWorkflowSettingsReveal, type WorkflowSettingsReveal } from './workflowSettingsReveal';
import { WorkflowFieldPair } from './WorkflowStepDataEditor';
import { useWorkflowDefaultEngineWriters } from './useWorkflowDefaultEngineWriters';
import type { WorkflowSessionDrop } from './useWorkflowSessionBinding';
import { WorkflowDocumentGridContext, workflowEditorStyles } from './workflowEditorStyles';
import { useWorkflowOwnWorkSettings } from './useWorkflowWorkSettings';
import { useUnsetWorkflowApproval } from './useInheritedWorkflowStepApproval';
import type { WorkflowApprovalStarts } from '../presentation/workflowApprovalStarts';
import { resolveWorkflowInputTitle } from '../presentation/workflowBuiltinInputPresentation';
import { formatWorkflowFieldLabel } from '../presentation/workflowValuePresentation';

/**
 * "Who runs it" when every step chooses its own engine: what steps still inherit that no engine decides.
 * The connected service and permissions belong to an Agent, so without the workflow's engine they say nothing.
 */
const SESSION_FIELDS_WITHOUT_ENGINE: typeof SESSION_COMPOSER_CHIP_FIELDS = Object.freeze(['approvalProfileId', 'profileId']);
const SESSION_FIELDS_WITH_ENGINE: typeof SESSION_COMPOSER_CHIP_FIELDS = Object.freeze([...SESSION_COMPOSER_CHIP_FIELDS, 'profileId']);

const styles = StyleSheet.create((theme) => ({
  /** One meaning per group (lab round 1116: Where it runs, Who runs it, Each step, Workflow inputs), a hairline between them. */
  group: {
    gap: theme.space.s4,
    paddingVertical: theme.space.s8,
  },
  /** Machine and Folder are bordered fields: they part by the card's pair rhythm (`kindCardBody`), never edge to edge. */
  whereRows: {
    gap: theme.space.s8,
  },
  /** In Workflow settings every row keeps one step from the next, a select or a segmented choice. */
  whereRowsFlat: { gap: theme.space.s4 },
  groupRule: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  groupTitle: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
    paddingBottom: theme.space.s4,
  },
  /** In Workflow settings only the second group is named, in its rows' own quiet ink (lab io-wfset). */
  groupTitleQuiet: { color: theme.colors.text.secondary },
  note: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
}));

const readDefaults = (draft: WorkflowEditorDraft) => draft.defaults;
const readRoles = (draft: WorkflowEditorDraft) => draft.roles;
const readInputs = (draft: WorkflowEditorDraft) => draft.inputs;

/** Machine, Folder and Workspace on the card's label track. */
const renderWhereRow: WorkflowWhereRowRenderer = renderWorkflowCardFieldRow;

/**
 * "How and where it runs" (lab round 1116b with owner changes a–e): the page's second first card and the
 * one place for how the workflow runs. Where it runs (Machine, Folder and the Session checkout picker as
 * Workspace), Who runs it (New Session's composer chips as field selects), Each step (Runs in and
 * Conversation), the Workflow inputs table, and More settings for the long tail. Each part is its one
 * owner's; each group reads only its own draft slice.
 */
export function WorkflowHowAndWhereCard(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    documentEditable: boolean;
    showsWorkflowAgent: boolean;
    /** The main list holds an Agent step, so the card's spine reaches the steps. */
    hasSteps?: boolean;
    /** Something in the workflow takes its approval profile, so the profile shows even when nothing uses its engine. */
    usesApprovalProfile?: boolean;
    /** How the workflow starts, so an unset approval profile says what really applies. */
    approvals?: WorkflowApprovalStarts;
    /** What the places behind the workflow say for its work (null while that isn't known). */
    workSettings?: WorkSettingsReading | null;
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
    whereRef: React.RefObject<WorkflowProjectTargetControlHandle | null>;
    whereSaveReason?: string;
    projectTarget: WorkflowAuthoringTarget | null | undefined;
    machineName: string | null;
    projectMachines: readonly Machine[] | undefined;
    onChangeProjectTarget:
      | ((target: WorkflowAuthoringTarget) => void)
      | undefined;
    executionTarget: WorkflowRunAsTargetKind | undefined;
    runAsTargets: readonly WorkflowRunAsTarget[] | undefined;
    onChangeExecutionTarget:
      | ((kind: WorkflowRunAsTargetKind) => void)
      | undefined;
    authoringFacts: SessionAuthoringControlFacts | undefined;
    /** A card that folds; without a handler it stays open and draws no caret. */
    expanded?: boolean;
    onExpandedChange?: (expanded: boolean) => void;
    /** Where still needs a choice on a phone: it stays open, and `expanded` is the rest, folded to one line. */
    whereStaysOpen?: boolean;
    /**
     * Workflow settings' Defaults tab: flat on its panel, which is the edge, with what runs every step first and
     * where second. Inputs, Roles and the description stand on the panel's other tabs.
     */
    flat?: boolean;
    /** Conversation: an existing Session to continue, through the host's Session candidacy owner. */
    existingSessions?: readonly WorkflowExistingSessionOption[];
    sessionOptionsStatus?: React.ComponentProps<typeof WorkflowContinuityControls>['sessionOptionsStatus'];
    onRetrySessionOptions?: () => void;
    onSessionOptionsDemandChange?: (demanded: boolean) => void;
    bindExistingSession?: WorkflowSessionDrop['bind'];
    /** Saved source only: More settings' Last run. */
    workflowDefinitionId?: string;
    /** More settings' Priority and Concurrency limit, while the workflow runs automatically. */
    triggerDispatch?: WorkflowTriggerDispatchControl;
    description?: string;
    onChangeDescription?: (next: string) => void;
    /** `false`: the Sentence view's one card, which stands on the sentence's edge without the page's number column. */
    gutter?: boolean;
    /** The part of the settings a press on the Starts card asked for, brought into view. */
    reveal?: WorkflowSettingsReveal | null;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const id = `${props.testIDPrefix}-how-where`;
  const whereGroupRef = React.useRef<View | null>(null);
  const agentGroupRef = React.useRef<View | null>(null);
  useWorkflowSettingsReveal(whereGroupRef, 'defaults', props.reveal);
  useWorkflowSettingsReveal(agentGroupRef, 'agent', props.reveal);
  const defaults = useWorkflowEditorSelector(props.draftStore, readDefaults);
  const roles = useWorkflowEditorSelector(props.draftStore, readRoles);
  const inputs = useWorkflowEditorSelector(props.draftStore, readInputs);
  const unsetApproval = useUnsetWorkflowApproval(props.approvals, defaults.approvalProfileId, props.hasSteps === true);
  const values = React.useMemo(
    () =>
      resolveWorkflowStepSelectionV1({ defaults, purpose: 'authoring' })
        .selection,
    [defaults],
  );
  const agent = useSessionAuthoringEngineSummary({
    values,
    engine: readWorkflowEngineChoiceV1(defaults),
    workflowRoles: roles,
    workflowInputs: inputs,
    ...(props.authoringFacts === undefined
      ? {}
      : { facts: props.authoringFacts }),
  });
  const { summary: where } = useWorkflowPlace({
    target: props.projectTarget,
    conversation: defaults.conversation,
    machineName: props.machineName,
    machineHomeDir:
      props.projectMachines?.find(
        (machine) => machine.id === props.projectTarget?.machineId,
      )?.metadata?.homeDir ?? null,
  });
  // The sentence names the workflow's Agent only once one is chosen and a step uses it; it never
  // quotes the picker's "Choose an agent" placeholder (QA-WAVE-1115).
  const agentClause =
    props.showsWorkflowAgent && workflowDefaultsChooseAgent(defaults)
      ? agent
      : null;
  const compact = React.useContext(WorkflowDocumentGridContext) !== 'wide';
  const foldsRest = props.whereStaysOpen === true;
  const restOpen = !foldsRest || props.expanded === true;
  // What the person set beside the sentence, so nothing chosen folds away without a trace.
  const whoFields = React.useMemo(
    () => SESSION_FIELDS_WITH_ENGINE.filter((field) => field !== 'agentTarget' && Object.hasOwn(defaults, field)),
    [defaults],
  );
  const whoSummary = useSessionAuthoringFieldSummary({
    fields: whoFields, values, namesOthers: true,
    ...(props.authoringFacts === undefined ? {} : { facts: props.authoringFacts }),
  });
  const moreSummary = useWorkflowMoreSettingsSummary(props);
  const readWorkSetting = useWorkflowOwnWorkSettings({ reading: props.workSettings, defaults, facts: props.authoringFacts });
  const sessionLabel = useWorkflowContinuedSessionLabel(defaults.conversation);
  const restSummary = [
    ...(inputs.length === 0 ? [] : [`${t('workflows.canvas.inputs')} ${inputs.length}`]),
    ...whoSummary,
    ...(defaults.conversation === undefined ? [] : [formatWorkflowConversationLabel({
      draft: props.draftStore.get(), conversation: defaults.conversation, sessionLabel,
    })]),
    ...describeOwnWorkSettings(defaults.settings),
    ...moreSummary.chosen,
  ].join(' · ');
  const foldedSummary = [
    ...(defaults.workspace === undefined || defaults.workspace.kind === 'inherit' ? [] : [formatWorkflowWorkspaceLabel(null, defaults.workspace)]),
    ...(restSummary.length === 0 ? [] : [restSummary]),
  ].join(' · ');
  const executionTarget = props.executionTarget ?? 'session';
  const background = executionTarget === 'detached_run';
  const summary =
    where === null
      ? t(
          background
            ? 'workflows.page.sections.howWhereNoMachineBackground'
            : 'workflows.page.sections.howWhereNoMachineSession',
          { agent: agentClause },
        )
      : t(
          background
            ? 'workflows.page.sections.howWhereBackground'
            : 'workflows.page.sections.howWhereSession',
          { where, agent: agentClause },
        );
  const runsInTabs = React.useMemo(
    () =>
      (props.runAsTargets ?? []).map((target) => ({
        id: target.kind,
        label:
          target.kind === 'detached_run'
            ? t('workflows.page.sections.aBackgroundRun')
            : t('workflows.page.sections.aSession'),
        // An unavailable class stays visible with its reason; never downgraded.
        disabled: !target.available,
        ...(target.available
          ? {}
          : {
              unavailableReason: t(
                `workflows.page.unavailable.${target.unavailableReason}`,
              ),
            }),
      })),
    [props.runAsTargets],
  );
  const runsInReasons = runsInTabs.flatMap((tab) => ('unavailableReason' in tab && tab.unavailableReason !== undefined ? [tab.unavailableReason] : []));
  const readDraft = props.draftStore.get;
  const { onChange } = props;
  const readOnly = !props.documentEditable;

  // The workflow's Workspace is the Session checkout picker's choice (change a), written to its defaults.
  const workspace = React.useMemo(() => ({
    value: defaults.workspace,
    ...(readOnly ? {} : {
      onChange: (next: WorkflowWorkspaceSelection) => onChange(setWorkflowDefaultField(readDraft(), 'workspace', next)),
    }),
  }), [defaults.workspace, onChange, readDraft, readOnly]);

  // Who runs it: the composer's own chips and writers, as the Workflow settings agent group wrote them.
  const { changeEngine, changeFields, changeField } = useWorkflowDefaultEngineWriters({
    draftStore: props.draftStore, onChange, editable: props.documentEditable, authoringFacts: props.authoringFacts,
  });

  const whereFields = <>
    {props.whereSaveReason === undefined ? null : (
      <Text testID={`${id}-where-save-reason`} accessibilityLiveRegion="polite" style={workflowEditorStyles.actionFieldNote}>
        {props.whereSaveReason}
      </Text>
    )}
    <View testID={`${props.testIDPrefix}-where-chips`} style={props.flat === true ? styles.whereRowsFlat : styles.whereRows}>
    <WorkflowMachinePresetReviewProvider draftStore={props.draftStore}>
    <WorkflowProjectTargetControl
      accountLifetime={props.accountLifetime}
      purpose="workflow"
      ref={props.whereRef}
      presentation="rows"
      renderRow={renderWhereRow}
      workspace={workspace}
      target={props.projectTarget}
      conversation={defaults.conversation}
      machineName={props.machineName}
      {...(props.projectMachines === undefined
        ? {}
        : { machines: props.projectMachines })}
      {...(readOnly || props.onChangeProjectTarget === undefined
        ? {}
        : { onChange: props.onChangeProjectTarget })}
      testIDPrefix={props.testIDPrefix}
    />
    </WorkflowMachinePresetReviewProvider>
    </View>
  </>;
  const runsInRow = runsInTabs.length === 0 ||
  props.onChangeExecutionTarget === undefined ? null : (
    <View style={workflowEditorStyles.actionFieldRow}>
      <WorkflowFieldPair
        label={t('workflows.page.sections.runsInRow')}
        trackKey="runs-in"
        labelAlign="control"
      >
        {props.documentEditable ? (
          <SegmentedTabBar<WorkflowRunAsTargetKind>
            tabs={runsInTabs}
            activeTabId={executionTarget}
            onSelectTab={(next) => props.onChangeExecutionTarget?.(next)}
            segmentSizing="content"
            accessibilityLabel={t('workflows.page.sections.eachStepRunsIn')}
            role="radiogroup"
            testIDPrefix={`${props.testIDPrefix}-run-as`}
          />
        ) : (
          // A read-only value, not a disabled choice with a reason that asks to choose (M7).
          <FieldValueText testID={`${props.testIDPrefix}-run-as-readonly`}>
            {background ? t('workflows.page.sections.aBackgroundRun') : t('workflows.page.sections.aSession')}
          </FieldValueText>
        )}
        {/* An unavailable class stays visible with its reason; never downgraded. */}
        {props.documentEditable && runsInReasons.length > 0 ? (
          <Text style={styles.note}>{runsInReasons.join(' ')}</Text>
        ) : props.flat === true ? (
          <Text style={styles.note}>{t(background ? 'workflows.page.sections.eachStepBackground' : 'workflows.page.sections.eachStepSession')}</Text>
        ) : null}
      </WorkflowFieldPair>
    </View>
  );
  // Workflow settings: where an Agent runs follows the Agent (lab io-wfset).
  const runsInBesideAgent = props.flat === true && props.showsWorkflowAgent;
  const whoFieldsShown = props.showsWorkflowAgent || props.usesApprovalProfile === true;
  const whoControls = !whoFieldsShown ? null : <>
    <SessionAuthoringControls
      // What can't be changed here reads as name and value, like Runs in below (M7).
      presentation={readOnly ? 'values' : 'selects'}
      // Workflow settings names each one on its label track (lab io-wfset).
      {...(readOnly || props.flat === true ? { renderFieldRow: renderWorkflowCardFieldRow } : {})}
      {...(runsInBesideAgent ? { trailingAfter: { field: 'agentTarget' as const, options: runsInRow } } : {})}
      // The workflow's unset fields follow the Machine's defaults when a step runs (lab round 1116b bhow-card).
      inheritsUnsetValues
      {...(unsetApproval === null ? {} : { inheritedApprovalLabel: unsetApproval.label })}
      disabled={readOnly}
      fields={props.showsWorkflowAgent ? SESSION_FIELDS_WITH_ENGINE : SESSION_FIELDS_WITHOUT_ENGINE}
      values={values}
      engine={readWorkflowEngineChoiceV1(defaults)}
      workflowRoles={roles}
      onChangeEngine={changeEngine}
      onChangeFields={changeFields}
      onChangeField={changeField}
      {...(props.authoringFacts === undefined ? {} : { facts: props.authoringFacts })}
      testIDPrefix={`${props.testIDPrefix}-header-engine`}
    />
    {unsetApproval?.note ? <Text testID={`${id}-approval-note`} style={workflowEditorStyles.actionFieldNote}>{unsetApproval.note}</Text> : null}
  </>;
  const conversationField = readOnly ? null : (
    <WorkflowDefaultsConversation
      draftStore={props.draftStore}
      {...(props.existingSessions === undefined ? {} : { existingSessions: props.existingSessions })}
      onSessionOptionsDemandChange={props.onSessionOptionsDemandChange}
      sessionOptionsStatus={props.sessionOptionsStatus}
      onRetrySessionOptions={props.onRetrySessionOptions}
      onChangeConversation={(value) => onChange(setWorkflowDefaultField(readDraft(), 'conversation', value))}
      {...(props.bindExistingSession === undefined ? {} : {
        onBindExistingSession: (sessionId: string) => props.bindExistingSession!(null, sessionId),
      })}
      testIDPrefix={`${props.testIDPrefix}-defaults-continuity`}
    />
  );
  const workSettingRows = WORKFLOW_SETTING_IDS.map((settingId) => {
    const { work } = WORKFLOW_SETTINGS[settingId];
    return renderWorkflowCardFieldRow(work.testID, t(work.title),
      <WorkSettingField id={settingId} settings={defaults.settings} {...readWorkSetting(settingId)} readOnly={readOnly}
        onChange={(settings) => { if (!readOnly) onChange(setWorkflowDefaultField(readDraft(), 'settings', settings)); }}
        testID={`${id}-${work.testID}`} />, 2);
  });
  const moreSettings = (
    <WorkflowMoreSettings
      draftStore={props.draftStore}
      onChange={onChange}
      documentEditable={props.documentEditable}
      authoringFacts={props.authoringFacts}
      {...(props.workflowDefinitionId === undefined ? {} : { workflowDefinitionId: props.workflowDefinitionId })}
      {...(props.triggerDispatch === undefined ? {} : { triggerDispatch: props.triggerDispatch })}
      {...(props.description === undefined ? {} : { description: props.description })}
      {...(props.onChangeDescription === undefined ? {} : { onChangeDescription: props.onChangeDescription })}
      reveal={props.reveal ?? null}
      inSettingsPanel={props.flat === true}
      testIDPrefix={props.testIDPrefix}
    />
  );

  return (
    <WorkflowCardGutterRow icon={props.gutter === false ? null : 'laptop'} {...(props.hasSteps === true ? { spineTo: 'steps' as const } : {})}
      {...(props.flat === true ? { flat: true } : {})}>
      <WorkflowKindCard
        testID={id}
        title={t('workflows.page.sections.howWhereTitle')}
        // Closed on a phone, where a new workflow rests closed too, the sentence also says what is set inside.
        summary={compact && !foldsRest && props.expanded === false && foldedSummary.length > 0 ? `${summary} ${foldedSummary}` : summary}
        // Where stays open while it is missing, so the card itself has nothing to close.
        {...(props.onExpandedChange === undefined || foldsRest ? {} : {
          disclosure: { expanded: props.expanded ?? true, onExpandedChange: props.onExpandedChange },
        })}
        // Flat, it is the settings panel's page: the panel's title names it, so no title or summary repeats here.
        {...(props.flat === true ? { flat: true, header: false } : {})}
      >
        {props.flat === true ? <>
          {/* Workflow settings' Defaults: what runs every step, then where. */}
          <View ref={agentGroupRef} collapsable={false} style={styles.group} testID={`${id}-who`}>
            {whoControls}
            {runsInBesideAgent ? null : runsInRow}
            {workSettingRows}
            {moreSettings}
          </View>
          <View ref={whereGroupRef} collapsable={false} style={[styles.group, styles.groupRule]} testID={`${id}-where`}>
            <Text style={[styles.groupTitle, styles.groupTitleQuiet]}>{t('workflows.page.sections.groupWhere')}</Text>
            {whereFields}
            {conversationField}
          </View>
        </> : <>
        <View ref={whereGroupRef} collapsable={false} style={styles.group} testID={`${id}-where`}>
          <Text style={styles.groupTitle}>
            {t('workflows.page.sections.whereTitle')}
          </Text>
          {whereFields}
        </View>
        {foldsRest ? (
          <View style={[styles.group, styles.groupRule]} testID={`${id}-rest`}>
            <WorkflowSettingsFoldHead title={t('workflows.run.stepIo.workflowSettings')} summary={restSummary}
              open={restOpen} onToggle={() => props.onExpandedChange?.(!restOpen)} testID={`${id}-rest`} />
          </View>
        ) : null}
        {!restOpen ? null : <>
        {whoControls === null ? null : (
          <View style={[styles.group, styles.groupRule]} testID={`${id}-who`}>
            <Text style={styles.groupTitle}>
              {props.showsWorkflowAgent || props.hasSteps === true ? t('workflows.page.sections.groupWho') : t('inbox.approvals')}
            </Text>
            {whoControls}
          </View>
        )}
        <View style={[styles.group, styles.groupRule]} testID={`${id}-each-step`}>
          <Text style={styles.groupTitle}>
            {t('workflows.page.sections.groupEachStep')}
          </Text>
          {runsInRow}
          {conversationField}
          {workSettingRows}
        </View>
        <WorkflowInputsGroup draftStore={props.draftStore} onChange={onChange} editable={props.documentEditable} testIDPrefix={props.testIDPrefix} />
        {moreSettings}
        </>}
        </>}
      </WorkflowKindCard>
    </WorkflowCardGutterRow>
  );
}

/** What Run now asks for: the card's last group, and Workflow settings' Inputs tab as one card per input. */
export function WorkflowInputsGroup(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    presentation?: 'table' | 'cards';
    testIDPrefix: string;
  }>,
): React.ReactElement | null {
  const inputs = useWorkflowEditorSelector(props.draftStore, readInputs);
  const cards = props.presentation === 'cards';
  if (!props.editable && inputs.length === 0 && !cards) return null;
  return (
    <View style={[styles.group, cards ? null : styles.groupRule]} testID={`${props.testIDPrefix}-how-where-asks`}>
      {props.editable ? (
        <WorkflowInputsEditor
          title={t('workflows.inputs.title')}
          note={t('workflows.page.sections.asksNote')}
          inputs={inputs}
          onChange={(next) => props.onChange(setWorkflowInputs(props.draftStore.get(), next))}
          presentation={props.presentation}
          testIDPrefix={props.testIDPrefix}
        />
      ) : (
        <>
          {cards ? null : <Text style={styles.groupTitle}>{t('workflows.inputs.title')}</Text>}
          {cards && inputs.length === 0 ? <Text style={workflowEditorStyles.metaText}>{t('workflows.page.inspector.none')}</Text> : null}
          {/* Read-only, the declared inputs read by their titles, never their wire keys. */}
          {inputs.map((input) => (
            <Text key={input.name} style={workflowEditorStyles.metaText}>
              {formatWorkflowFieldLabel(input.name, resolveWorkflowInputTitle(input))}
            </Text>
          ))}
          <Text style={styles.note}>{t('workflows.page.sections.asksNote')}</Text>
        </>
      )}
    </View>
  );
}

const readWholeDraft = (draft: WorkflowEditorDraft) => draft;

/**
 * Each step's Conversation, the conversation part of the continuity owner on the card's label track.
 * The owner reads the whole draft (it names a continued step's conversation), so only this leaf
 * subscribes to it; the card keeps its own slices.
 */
function WorkflowDefaultsConversation(
  props: Readonly<{ draftStore: WorkflowEditorDraftStore }>
    & Omit<React.ComponentProps<typeof WorkflowContinuityControls>, 'draft' | 'conversation' | 'workspace' | 'layout'>,
): React.ReactElement {
  const { draftStore, ...controls } = props;
  const draft = useWorkflowEditorSelector(draftStore, readWholeDraft);
  return (
    <WorkflowContinuityControls
      {...controls}
      layout="track"
      draft={draft}
      conversation={draft.defaults.conversation}
      workspace={draft.defaults.workspace}
    />
  );
}
