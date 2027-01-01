import * as React from 'react';
import { ScrollView, StyleSheet as RNStyleSheet, View } from 'react-native';
import { HAPPIER_FILTER_CHIP_METRICS } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import {
  findWorkflowBlock,
  updateWorkflowBlock,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { removeWorkflowStepInputV1 } from '@happier-dev/protocol/workflows/workflowComposerDocumentV1';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';

import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import type { WorkflowSettingId } from '@/components/settings/levels/offeredLeveledSettings';
import { describeWorkSettingDecision, hasOwnWorkSetting } from '@/components/settings/levels/WorkLeveledSettings';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import {
  readWorkflowStepRunsIn,
  resolveEffectiveWorkflowStepExecution,
  workflowIssuesForBlock,
  workflowStepWritesIntoExistingSession,
  type WorkflowDraftValidation,
} from '@/sync/domains/workflows/workflowAuthoring';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
  withWorkflowAuthoringEngine,
  withWorkflowAuthoringEngineFields,
} from '@/sync/domains/workflows/workflowAuthoringEngineSelection';
import { t } from '@/text';

import type { WorkflowInspectorProps } from '../WorkflowInspector';
import { useSessionAuthoringFieldSummary } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import type { SessionAuthoringFieldId } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { WorkflowStepWhoChips } from '../WorkflowBlockOptions';
import {
  WORKFLOW_STEP_MORE_FIELD_IDS,
  WorkflowQuietAction,
  WORKFLOW_STEP_POLICY_FIELD_IDS,
  withoutWorkflowStepEngine,
} from '../WorkflowStepInspector';
import { approvalProfileTitle } from '@/components/approvals/builtInApprovalProfileTitle';
import { useInheritedWorkflowStepApproval } from '../useInheritedWorkflowStepApproval';
import { useStepWorkSettings, useWorkflowStepRoleRefusals, useWorkflowStepTarget } from '../useWorkflowWorkSettings';
import { WorkflowStepPlaceContext } from '../WorkflowProjectTargetControl';
import { listWorkflowStepSessionChanges, WorkflowStepEngineChip } from '../WorkflowStepCardChips';
import { NO_DISCLOSURE, WorkflowInspectorGroup } from '../workflowInspectorGroup';
import { WorkflowFieldPair, WorkflowKindCardLabelTrack, WorkflowStepDataEditor } from '../WorkflowStepDataEditor';
import { WorkflowStepPrompt } from '../WorkflowStepEditor';
import { formatWorkflowIssueText } from '../workflowIssueText';
import { workflowEditorStyles } from '../workflowEditorStyles';
import type { WorkflowAuthoringComposerCustody } from '@/components/sessions/authoring/authoringComposerCustody';
import {
  type WorkflowEditorDraftStore,
  useWorkflowEditorSelector,
} from '../workflowEditorDraftStore';
import type { WorkflowDocumentStepSlots } from '../workflowDocumentPresentation';
import { resolveWorkflowPromptReferenceStates } from '../workflowPromptSuggestions';
import { WorkflowStepIoPromptBox } from './WorkflowStepIoPromptBox';

const readDraft = (draft: WorkflowEditorDraft) => draft;

/**
 * The Step I/O overlay's Step tab (Plan D `OD-D3`): who runs the step (its Agent on one Option A row, then the
 * Session settings it changed), and the prompt and its inputs. Session settings close the tab as two quiet disclosures:
 * "Inherited from workflow" and "More options". The prompt edits the same custody entry as the step's card; while the overlay is open the card
 * shows its picture, so one composer is live.
 */
export function WorkflowStepIoStepTab(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    blockId: string;
    onChange: (
      next: WorkflowEditorDraft,
      label?: string,
      committed?: boolean,
    ) => void;
    onCommitChange?: () => void;
    readValidation: (draft: WorkflowEditorDraft) => WorkflowDraftValidation;
    revealIssues: boolean;
    composerCustody: WorkflowAuthoringComposerCustody;
    composerScope: AuthoringComposerScope;
    /** The Settings tab's own inspector props: the chip set reads the same facts and writes the same draft. */
    inspector: Omit<WorkflowInspectorProps, 'draft' | 'subject'>;
    editable: boolean;
    /** What a running Run still takes for this step while the rest only reads. */
    openFields?: WorkflowDocumentStepSlots['openFields'];
    openEngines?: WorkflowDocumentStepSlots['openEngines'];
    /** This person's own new step in somebody else's Run (`WorkflowStepPrompt`). */
    heldReferencesOnly?: boolean;
    testIDPrefix: string;
  }>,
): React.ReactElement | null {
  const { draftStore, blockId, onChange, testIDPrefix } = props;
  const draft = useWorkflowEditorSelector(draftStore, readDraft);
  const block = findWorkflowBlock(draft, blockId);
  if (block === null || block.kind !== 'step') return null;
  return (
    <StepTabBody
      {...props}
      draft={draft}
      step={block}
      onChange={onChange}
      testIDPrefix={testIDPrefix}
    />
  );
}

function StepTabBody(
  props: React.ComponentProps<typeof WorkflowStepIoStepTab> &
    Readonly<{ draft: WorkflowEditorDraft; step: WorkflowStep }>,
): React.ReactElement {
  const { draft, step, onChange, testIDPrefix, draftStore } = props;
  const writeStep = React.useCallback(
    (
      update: (current: WorkflowStep) => WorkflowStep,
      label?: string,
      committed?: boolean,
    ) => {
      onChange(
        updateWorkflowBlock(draftStore.get(), step.id, (current) =>
          current.kind === 'step' ? update(current) : current,
        ),
        label,
        committed,
      );
    },
    [draftStore, onChange, step.id],
  );
  const promptEditable = props.editable || props.openFields?.has('instructions') === true;
  const engineEditable = props.editable || props.openFields?.has('engine') === true;
  const effective = resolveEffectiveWorkflowStepExecution(draft, step);
  const engine = readWorkflowEngineChoiceV1(draft.defaults, step.execution);
  const issues = props.revealIssues
    ? workflowIssuesForBlock(props.readValidation(draft), step.id, draft)
    : [];
  // Each message stands under what repairs it: a missing or unusable Agent under its picker, the rest under the prompt.
  const agentIssues = issues.filter((issue) => issue.path.endsWith('/execution/agentTarget'));
  // A Role that can't work where the step runs is said at once: Start refuses it, and the choice stands on the Settings tab.
  const target = useWorkflowStepTarget(readWorkflowStepRunsIn(draft, step), props.inspector.executionTarget);
  const roleRefused = useWorkflowStepRoleRefusals(draft, step)[target] !== null;
  const promptIssues = issues.filter((issue) => !agentIssues.includes(issue));
  const referenceStates = resolveWorkflowPromptReferenceStates(step, issues);
  const readCurrentDraft = React.useCallback(
    () => draftStore.get(),
    [draftStore],
  );
  const stacked = React.useContext(WorkflowKindCardLabelTrack)?.stacked === true;
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.root} keyboardShouldPersistTaps="handled" testID={`${testIDPrefix}-step`}>
      <View style={styles.promptSection}>
        <View style={styles.promptHead}>
          <Text style={styles.sectionLabel}>{t('workflows.run.stepIo.prompt')}</Text>
          {/* Input stands beside it only in the columns. */}
          {!props.editable || stacked ? null : (
            <Text style={styles.promptHint} numberOfLines={1}>{t('workflows.run.stepIo.promptHint')}</Text>
          )}
        </View>
        <WorkflowStepIoPromptBox>
          <WorkflowStepPrompt
            heldReferencesOnly={props.heldReferencesOnly}
            step={step}
            readDraft={readCurrentDraft}
            custody={props.composerCustody.entryFor(step.id)}
            composerScope={props.composerScope}
            testID={`${testIDPrefix}-step-prompt`}
            {...(referenceStates === undefined ? {} : { referenceStates })}
            accessibilityLabel={`${t('workflows.run.stepIo.prompt')} · ${workflowBlockReferenceLabel(step)}`}
            editable={promptEditable}
            editing
            onChangeDocument={(document) =>
              writeStep(
                (current) => ({ ...current, document }),
                t('workflows.editor.history.document'),
                false,
              )
            }
            onChangeInput={(input) =>
              writeStep((current) => ({ ...current, input: [...input] }))
            }
            {...(props.onCommitChange === undefined
              ? {}
              : { onCommitDocument: props.onCommitChange })}
            onFocusPrompt={noop}
          />
        </WorkflowStepIoPromptBox>
        {/* The step's card in the List says the same: the values its prompt gets without naming them, then what to fix. */}
        <WorkflowStepDataEditor
          draft={draft}
          step={step}
          editable={props.editable}
          onChangeInput={(input) =>
            writeStep((current) => ({ ...current, input: [...input] }))
          }
          onRemoveInput={(index) =>
            writeStep((current) => removeWorkflowStepInputV1(current, index))
          }
          testIDPrefix={testIDPrefix}
        />
        {!props.editable ? null : (
          <WorkflowQuietAction testID={`${testIDPrefix}-step-add-input`} leadingPlus label={t('workflows.inputs.addInput')}
            onPress={() => writeStep(current => ({ ...current, input: [...current.input, { kind: 'literal', value: '' }] }))} />
        )}
        {!promptEditable || promptIssues.length === 0 ? null : (
          <View style={workflowEditorStyles.stepIssues}>
            {promptIssues.map((issue) => (
              <Text
                key={`${issue.code}:${issue.path}`}
                testID={`${testIDPrefix}-step-${step.id}-issue`}
                style={workflowEditorStyles.issueText}
              >
                {formatWorkflowIssueText(issue, draft)}
              </Text>
            ))}
          </View>
        )}
      </View>
      <View style={styles.fieldsSection}>
        <View style={[workflowEditorStyles.actionFieldRow, stacked ? workflowEditorStyles.actionFieldRowStacked : null]}>
          <WorkflowFieldPair
            label={t('workflows.run.stepIo.agent')}
            trackKey="agent"
            labelAlign="control"
            note={!engineEditable || (agentIssues.length === 0 && !roleRefused) ? null : <>{agentIssues.map((issue) => (
              <Text
                key={`${issue.code}:${issue.path}`}
                testID={`${testIDPrefix}-step-${step.id}-agent-issue`}
                style={workflowEditorStyles.issueText}
              >
                {formatWorkflowIssueText(issue, draft)}
              </Text>
            ))}
            {roleRefused ? (
              <Text testID={`${testIDPrefix}-step-${step.id}-role-refused`} style={workflowEditorStyles.issueText}>
                {t('workflows.problem.roleRunsAsMismatch')}
              </Text>
            ) : null}</>}
          >
            <WorkflowStepEngineChip
              presentation="selects"
              draft={draft}
              workflowRoles={draft.roles}
              step={step}
              effective={effective}
              engine={engine}
              engines={props.openEngines}
              agentAndModelOnly={!props.editable}
              editable={engineEditable}
              onChangeExecutionFields={(fields) =>
                writeStep((current) => ({
                  ...current,
                  execution: withWorkflowAuthoringEngineFields(
                    current.execution ?? {},
                    fields,
                  ),
                }))
              }
              onChangeEngine={(next) =>
                writeStep((current) => ({
                  ...current,
                  execution: withWorkflowAuthoringEngine(
                    current.execution ?? {},
                    next,
                  ),
                }))
              }
              onResetEngine={() =>
                writeStep((current) => ({
                  ...current,
                  execution: withoutWorkflowStepEngine(current.execution),
                }))
              }
              {...(props.inspector.authoringFacts === undefined
                ? {}
                : { authoringFacts: props.inspector.authoringFacts })}
              testIDPrefix={`${testIDPrefix}-step-engine`}
            />
          </WorkflowFieldPair>
        </View>
      </View>
      {/* Its chips say what the step really gets, which the workflow's place decides. */}
      {/* In a running Run they read on the Settings tab. */}
      {!props.editable && props.openFields !== undefined ? null : <WorkflowStepPlaceContext.Provider value={props.inspector.place ?? null}>
        <StepSessionFields
          inspector={props.inspector}
          draft={draft}
          step={step}
          effective={effective}
          onChange={onChange}
          testIDPrefix={testIDPrefix}
        />
      </WorkflowStepPlaceContext.Provider>}
    </ScrollView>
  );
}

/**
 * The step's Session settings beside its engine: a policy field it changed is its own field under the Agent; the
 * policy it takes from the workflow and the rarely changed rest are the two disclosures, each summarised while closed.
 */
function StepSessionFields(
  props: Readonly<{
    inspector: Omit<WorkflowInspectorProps, 'draft' | 'subject'>;
    draft: WorkflowEditorDraft;
    step: WorkflowStep;
    effective: ReturnType<typeof resolveEffectiveWorkflowStepExecution>;
    onChange: (next: WorkflowEditorDraft) => void;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { inspector, draft, step, onChange, testIDPrefix } = props;
  const stacked = React.useContext(WorkflowKindCardLabelTrack)?.stacked === true;
  const changedKey = listWorkflowStepSessionChanges(step).join('|');
  const [ownPolicy, inheritedPolicy] = React.useMemo(() => {
    const changed = new Set(changedKey.split('|'));
    return [
      WORKFLOW_STEP_POLICY_FIELD_IDS.filter((field) => changed.has(field)),
      WORKFLOW_STEP_POLICY_FIELD_IDS.filter((field) => !changed.has(field)),
    ];
  }, [changedKey]);
  const facts = inspector.authoringFacts === undefined ? {} : { facts: inspector.authoringFacts };
  // The approval profile as its chip says it, and no dash for a preset nobody chose.
  const approvals = React.useContext(WorkflowStepPlaceContext)?.approvals;
  const inheritedApproval = useInheritedWorkflowStepApproval(draft, step)?.label;
  const { approvalProfileId, profileId } = props.effective;
  const inheritedWords = React.useMemo(() => ({
    approvalProfileId: inheritedApproval ?? (approvalProfileId
      ? approvalProfileTitle(approvalProfileId, approvals?.profiles ?? []) : null) ?? null,
    ...(profileId ? {} : { profileId: null }),
  }), [approvalProfileId, approvals, inheritedApproval, profileId]);
  const inheritedSummary = useSessionAuthoringFieldSummary({ fields: inheritedPolicy, values: props.effective, words: inheritedWords, ...facts });
  // A policy this step sets but can't offer yet (its Agent isn't known) draws nothing, so it holds no room either.
  const ownSummary = useSessionAuthoringFieldSummary({ fields: ownPolicy, values: props.effective, words: OWN_APPROVAL, ...facts });
  const moreSummary = useSessionAuthoringFieldSummary({ fields: WORKFLOW_STEP_MORE_FIELD_IDS, values: props.effective, ...facts });
  const changeDisclosure = inspector.onChangeGroupDisclosure === undefined
    ? {}
    : { onChangeDisclosure: inspector.onChangeGroupDisclosure };
  const target = useWorkflowStepTarget(readWorkflowStepRunsIn(draft, step), inspector.executionTarget);
  const { ids, decide } = useStepWorkSettings({ step, workflowSettings: draft.defaults.settings, workflowProfileId: draft.defaults.profileId,
    writesIntoExistingSession: workflowStepWritesIntoExistingSession(draft, step), effective: props.effective, facts: inspector.authoringFacts, target });
  const ownWork = ids.filter((id) => hasOwnWorkSetting(step.execution?.settings, id));
  const inheritedWork = ids.filter((id) => !ownWork.includes(id));
  const chips = (fields: readonly SessionAuthoringFieldId[], prefix: string, workSettings: readonly WorkflowSettingId[] = []) => (
    <WorkflowStepWhoChips
      {...inspector}
      draft={draft}
      onChange={onChange}
      step={step}
      subject={{ kind: 'block', blockId: step.id }}
      title={null}
      fields={fields}
      workSettings={workSettings}
      testIDPrefix={prefix}
    />
  );
  return (
    <>
      {ownSummary.length === 0 && ownWork.length === 0 ? null : (
        <View style={[styles.chipsSection, stacked ? styles.chipsSectionStacked : null]}>{chips(ownPolicy, `${testIDPrefix}-step`, ownWork)}</View>
      )}
      <View style={styles.disclosures}>
        {inheritedPolicy.length === 0 && inheritedWork.length === 0 ? null : (
          <WorkflowInspectorGroup
            presentation="line"
            groupId={`block:${step.id}:inherited`}
            title={t('workflows.run.stepIo.inheritedFromWorkflow')}
            summary={[...inheritedSummary, ...inheritedWork.map((id) => describeWorkSettingDecision(id, decide(id)))].join(' · ')}
            attention={false}
            valueSet={false}
            disclosure={inspector.groupDisclosure ?? NO_DISCLOSURE}
            {...changeDisclosure}
            testID={`${testIDPrefix}-step-inherited`}
          >
            {chips(inheritedPolicy, `${testIDPrefix}-step-inherited`, inheritedWork)}
          </WorkflowInspectorGroup>
        )}
        <WorkflowInspectorGroup
          presentation="line"
          groupId={`block:${step.id}:more`}
          title={t('workflows.run.stepIo.moreOptions')}
          summary={moreSummary.join(' · ')}
          attention={false}
          valueSet={false}
          disclosure={inspector.groupDisclosure ?? NO_DISCLOSURE}
          {...changeDisclosure}
          testID={`${testIDPrefix}-step-more`}
        >
          {chips(WORKFLOW_STEP_MORE_FIELD_IDS, `${testIDPrefix}-step-more`)}
        </WorkflowInspectorGroup>
      </View>
    </>
  );
}

const OWN_APPROVAL = Object.freeze({ approvalProfileId: '' });

function noop(): void {}

const styles = StyleSheet.create((theme) => ({
  scroll: { flex: 1, minHeight: 0 },
  root: { paddingBottom: theme.space.s24 },
  promptSection: {
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s16,
    paddingBottom: theme.space.s16,
    gap: theme.space.s8,
    borderBottomWidth: RNStyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  promptHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: theme.space.s12 },
  promptHint: { ...Typography.variant('meta'), color: theme.colors.text.tertiary, flexShrink: 1 },
  sectionLabel: {
    ...Typography.variant('body', 'medium'),
    color: theme.colors.text.secondary,
  },
  fieldsSection: {
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s16,
    gap: theme.space.s16,
  },
  // The chips' ground starts where the Agent field above does, past their own inset and edge; their group brings the
  // room above them.
  chipsSection: {
    paddingStart: HAPPIER_FILTER_CHIP_METRICS.paddingHorizontalPx + 1,
  },
  // On a phone the field above already ends with room of its own (`actionFieldStack`), which counts toward the chips' gap.
  chipsSectionStacked: { marginTop: -theme.space.s8 },
  // The two quiet lines stand together below every field (lab `.wc-discs`).
  disclosures: {
    marginTop: theme.space.s24,
    gap: theme.space.s4,
  },
}));
