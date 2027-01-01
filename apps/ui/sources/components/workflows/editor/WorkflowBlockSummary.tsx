import * as React from 'react';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { Pressable, View } from 'react-native';

import type { WorkflowBlock, WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowWaitLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';

import { useSessionAuthoringEngineSummary } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { resolveSessionAuthoringAgentId, type SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { useComposerFieldTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { readWorkflowStepRunsIn, resolveEffectiveWorkflowStepExecution, workflowStepWritesIntoExistingSession } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { formatWorkflowWaitRule } from '@/sync/domains/workflows/workflowWaitDate';
import { t } from '@/text';
import {
  resolveWorkflowUnnamedHeading,
  workflowBlockReferenceLabel,
} from '@/sync/domains/workflows/workflowBlockLabel';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import { WorkflowBlockHeading } from './WorkflowBlockHeading';
import { useWorkflowStepOptionsSummary } from './useWorkflowStepOptionsSummary';
import type { WorkflowStepRowPresentation } from './workflowActionRowPresentation';
import {
  WorkflowStepSessionDropZone,
  type WorkflowSessionDrop,
} from './WorkflowStepSessionDropZone';
import { workflowEditorStyles } from './workflowEditorStyles';
import { WorkflowKindCard } from './WorkflowKindCard';
import { WorkflowStepEngineChip, WorkflowStepOptionChips } from './WorkflowStepCardChips';
import { formatWorkflowWorkspaceLabel } from './WorkflowContinuityControls';

/** The catalog identity behind the authored step, including the Workflow's default Agent. */
export function resolveWorkflowStepAgentId(
  defaults: WorkflowEditorDraft['defaults'],
  step: WorkflowStep,
  facts: SessionAuthoringControlFacts | undefined,
): string | null {
  const { agentTarget } = resolveEffectiveWorkflowStepExecution({ defaults }, step);
  return resolveSessionAuthoringAgentId({ agentTarget, ...(facts === undefined ? {} : { facts }) });
}

/**
 * The least height a summary row holds (px), also before its words mount: its heading, one prompt
 * line and the line under it (a step's engine · options, a Wait's caption).
 */
export const WORKFLOW_SUMMARY_ROW_ESTIMATE = { step: 66, wait: 66 } as const;

/** A prompt at rest shows up to this many lines before it ends in an ellipsis (lab E1). */
const SUMMARY_PROMPT_LINES = 3;

/** A prompt at rest reads in the composer's own type for this pointer, so opening it to edit changes nothing. */
function SummaryPrompt(props: Readonly<{ text: string; lines: number; testID: string }>): React.ReactElement {
  const fieldTextStyle = useComposerFieldTextStyle();
  return (
    <Text testID={props.testID} numberOfLines={props.lines} style={[workflowEditorStyles.summaryPrompt, fieldTextStyle]}>
      {props.text}
    </Text>
  );
}

/**
 * A prompt block that is not being worked on (lab S1 "collapsed summary row", E1): its number, its
 * name, up to three lines of its prompt, a step's quiet engine · options line, its
 * overflow actions, and the problem it has, if any.
 *
 * A long workflow mounts one block editor, not one per block: activating this row (a press, the
 * keyboard, or the page's "focus the first issue") selects the block, which then opens its editor
 * in place and puts the caret in its prompt.
 */
export const WorkflowBlockSummary = React.memo(function WorkflowBlockSummary(
  props: Readonly<{
    block: WorkflowStep | WorkflowWaitLeafV1;
    /** The block's written prompt. */
    summary: string;
    /** A step's workflow, for the engine and options it inherits; the line is left out without it. */
    draft?: WorkflowEditorDraft | null;
    stepPresentation?: WorkflowStepRowPresentation;
    authoringFacts?: SessionAuthoringControlFacts;
    ordinal: number;
    visibleOrdinal: string | null;
    total: number;
    actions: readonly WorkflowBlockAction[];
    /** The block's first issue, once the page reveals issues. */
    issue: string | null;
    onSelect: (blockId: string) => void;
    registerPromptRef?: (blockId: string, focus: (() => void) | null) => void;
    requestPromptFocus?: (blockId: string) => void;
    sessionDrop?: WorkflowSessionDrop;
    /** Whether this block sits in a lane; a Wait at the root pauses the workflow. */
    inLane: boolean;
    /**
     * Not reached yet by a pointer or the keyboard (PERF-WF3B): the row is only its words, and its
     * `⋯` a resting mark, until the list mounts its controls.
     */
    resting?: boolean;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { block, registerPromptRef } = props;
  const latestRef = React.useRef(props);
  latestRef.current = props;
  // Opening a summary hands focus to the editor it becomes: this row gives up its focus target
  // first, so the request waits for the prompt the opened editor registers.
  const activate = React.useCallback(() => {
    const current = latestRef.current;
    current.registerPromptRef?.(current.block.id, null);
    current.onSelect(current.block.id);
    current.requestPromptFocus?.(current.block.id);
  }, []);
  React.useEffect(() => {
    registerPromptRef?.(block.id, activate);
    return () => registerPromptRef?.(block.id, null);
  }, [registerPromptRef, block.id, activate]);

  const displayName = workflowBlockReferenceLabel(block);
  const rowPrefix = `${props.testIDPrefix}-${block.kind}-${block.id}`;
  const row = (
    <View
      testID={`${rowPrefix}-summary`}
      style={workflowEditorStyles.summaryBody}
    >
      <WorkflowBlockHeading
        ordinal={props.ordinal}
        visibleOrdinal={props.visibleOrdinal}
        unnamed={resolveWorkflowUnnamedHeading(block)}
        displayName={displayName}
        accessibilityLabel={t('workflows.a11y.stepContext', {
          block: displayName,
          position: props.ordinal,
          total: props.total,
        })}
        issue={props.issue}
        actions={props.actions}
        actionsResting={props.resting === true}
        onSelect={activate}
        testID={`${rowPrefix}-label`}
        actionsTestID={`${rowPrefix}-actions`}
      />
      {/* The prompt line is where a person reaches to keep writing, so it opens the editor as the
          name does. The name stays the one focusable control; this is the pointer's larger target. */}
      <Pressable
        testID={`${rowPrefix}-summary-prompt`}
        accessible={false}
        focusable={false}
        tabIndex={-1}
        onPress={activate}
        style={workflowEditorStyles.summaryPress}
      >
        {block.kind === 'step' && (props.draft != null || props.stepPresentation !== undefined) ? (
          // An Agent step at rest is the editor's one card (owner 2026-11-15): what runs it, its prompt,
          // and its kind with its options, as an Action's card reads.
          <WorkflowStepSummaryCard step={block} draft={props.draft} stepPresentation={props.stepPresentation} summary={props.summary}
            {...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts })}
            resting={props.resting === true}
            onActivate={activate}
            testID={rowPrefix} />
        ) : (
          <SummaryPrompt testID={`${rowPrefix}-summary-text`} lines={SUMMARY_PROMPT_LINES} text={props.summary} />
        )}
        {block.kind === 'wait' ? (
          <Text style={workflowEditorStyles.metaText}>
            {formatWorkflowWaitRule(block) ?? t(props.inLane ? 'workflows.page.blocks.waitSub' : 'workflows.page.blocks.waitSubRoot')}
          </Text>
        ) : null}
        {props.issue === null ? null : (
          <View style={workflowEditorStyles.stepIssues}>
            <Text
              testID={`${rowPrefix}-issue`}
              style={workflowEditorStyles.issueText}
            >
              {props.issue}
            </Text>
          </View>
        )}
      </Pressable>
    </View>
  );
  // A Session carried onto a step binds its conversation whether or not the step is open.
  return block.kind === 'step' ? (
    <WorkflowStepSessionDropZone
      stepId={block.id}
      label={displayName}
      {...(props.sessionDrop === undefined
        ? {}
        : { sessionDrop: props.sessionDrop })}
      restingLayout={props.resting === true}
      testID={`${rowPrefix}-session-drop`}
    >
      {row}
    </WorkflowStepSessionDropZone>
  ) : (
    row
  );
});

/** A step card's prompt at rest: two lines, the rest one press away (lab round 1115 r16 "collapsed"). */
const STEP_CARD_PROMPT_LINES = 2;

/**
 * What runs a step, in words ("Claude · Opus 5.5", a role by its name): its List card and its Canvas card read it
 * here, so the two never word it apart.
 */
export function useWorkflowStepEngineSummary(params: Readonly<{
  step: WorkflowStep;
  defaults: WorkflowEditorDraft['defaults'];
  workflowRoles: WorkflowEditorDraft['roles'] | undefined;
  workflowInputs: WorkflowEditorDraft['inputs'] | undefined;
  authoringFacts?: SessionAuthoringControlFacts;
}>): string {
  const { step, defaults } = params;
  return useSessionAuthoringEngineSummary({
    values: resolveEffectiveWorkflowStepExecution({ defaults }, step),
    engine: step.execution?.participant ?? readWorkflowEngineChoiceV1(defaults, step.execution),
    workflowRoles: params.workflowRoles,
    workflowInputs: params.workflowInputs,
    ...(params.authoringFacts === undefined ? {} : { facts: params.authoringFacts }),
  });
}

/**
 * "Retry ×N" on a step's card, in the List and on the Canvas: what is configured (N retries after the first
 * attempt); a Run's own attempts are its occurrences' facts ("Attempt 2 of 3"), never this pill.
 */
export function WorkflowRetryPill(props: Readonly<{ block: WorkflowBlock; testID: string }>): React.ReactElement | null {
  const attempts = 'retry' in props.block ? props.block.retry?.maxAttempts : undefined;
  return attempts === undefined || attempts <= 1 ? null : (
    <StatusPill testID={props.testID} variant="neutral" hideDot size="compact" style={workflowEditorStyles.retryPill}
      label={t('workflows.canvas.retryCount', { count: attempts - 1 })} />
  );
}

/**
 * An Agent step at rest, in the editor's one card anatomy: the header names what runs it ("Claude ·
 * Opus 5.5", a role by its name), the body is its prompt, the foot says what kind of step it is and
 * what it changes from the workflow ("Workflow defaults").
 */
function WorkflowStepSummaryCard(props: Readonly<{
  step: WorkflowStep;
  draft?: WorkflowEditorDraft | null;
  stepPresentation?: WorkflowStepRowPresentation;
  summary: string;
  authoringFacts?: SessionAuthoringControlFacts;
  /** Not reached yet (PERF-WF3B): its "…" rests until a pointer or the keyboard reaches the row. */
  resting: boolean;
  onActivate: () => void;
  testID: string;
}>): React.ReactElement {
  const { step, draft, stepPresentation } = props;
  const defaults = draft?.defaults ?? stepPresentation?.defaults ?? {};
  const workflowRoles = draft?.roles ?? stepPresentation?.roles;
  const effective = resolveEffectiveWorkflowStepExecution({ defaults }, step);
  const engine = useWorkflowStepEngineSummary({ step, defaults, workflowRoles, workflowInputs: draft?.inputs ?? stepPresentation?.inputs,
    ...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts }) });
  const options = useWorkflowStepOptionsSummary(draft, step, stepPresentation);
  const latestActivate = React.useRef(props.onActivate);
  latestActivate.current = props.onActivate;
  const openStep = React.useCallback(() => latestActivate.current(), []);
  // The open card's own chips, read-only (owner 11-17, WF-REDESIGN-1116), so a step at rest still shows who runs
  // it and where it works, with the open card's geometry; any press opens the step, where they edit. Its "…" is the
  // row control PERF-WF3B rests until the row is reached; it sits at the chips' height, so reaching shifts nothing.
  if (step.execution?.participant === undefined) return (
    <WorkflowKindCard
      testID={`${props.testID}-card`}
      title={engine}
      titleControl={(
        <WorkflowStepEngineChip draft={draft} workflowRoles={workflowRoles} step={step} effective={effective}
          engine={readWorkflowEngineChoiceV1(defaults, step.execution)} editable={false}
          {...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts })}
          testIDPrefix={`${props.testID}-engine`} />
      )}
      footAccessory={(
        <WorkflowStepOptionChips editable={false} step={step} effective={effective} workflowSettings={defaults.settings} changes={options.changes}
          workflowProfileId={defaults.profileId}
          writesIntoExistingSession={draft ? workflowStepWritesIntoExistingSession(draft, step) : stepPresentation?.writesIntoExistingSession}
          runsIn={draft ? readWorkflowStepRunsIn(draft, step) : stepPresentation?.runsIn ?? null}
          onOpenOptions={openStep}
          optionsResting={props.resting}
          {...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts })}
          inheritedWorkspaceLabel={formatWorkflowWorkspaceLabel(draft, undefined)}
          blockLabel={workflowBlockReferenceLabel(step)} testIDPrefix={props.testID} />
      )}
    >
      <SummaryPrompt testID={`${props.testID}-summary-text`} lines={STEP_CARD_PROMPT_LINES} text={props.summary} />
    </WorkflowKindCard>
  );
  return (
    <WorkflowKindCard
      testID={`${props.testID}-card`}
      title={engine}
      // What the step changes from the workflow, in words; a step that inherits everything says what kind it is.
      {...(options.changed ? {
        footAccessory: (
          <Text testID={`${props.testID}-summary-meta`} numberOfLines={1} style={workflowEditorStyles.metaText}>{options.label}</Text>
        ),
      } : { note: t('workflows.editor.addStep') })}
    >
      <SummaryPrompt testID={`${props.testID}-summary-text`} lines={STEP_CARD_PROMPT_LINES} text={props.summary} />
    </WorkflowKindCard>
  );
}
