import { REVIEW_IMPROVE_STOP_REASON_V1, readReviewImproveStopReasonV1 } from '@happier-dev/protocol/reviews/reviewApplyV1';
import {
  getBuiltinWorkflowCatalogV1,
  type BuiltinWorkflowIconV1,
} from '@happier-dev/protocol/workflows/builtins/catalog';
import {
  WorkflowLoopOutcomeV1Schema,
  type WorkflowLoopOutcomeV1,
  type WorkflowRunStateV1,
  type WorkflowRunSummaryV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';

import { t, tLoose } from '@/text';

import { describeWorkflowRunState, type WorkflowRunStatePresentation } from './workflowLifecyclePresentation';
import { formatTriggerSummary } from '../triggers/formatTriggerSummary';

type AutomationRunCause = NonNullable<
  Extract<WorkflowRunSummaryV1['origin'], { kind: 'automation' }>['cause']
>;

export type WorkflowTriggerRunFoldInput = Readonly<{
  /** The accepted catalog source (`builtin:keep-going`), null for any other source or while unread. */
  catalogRef: string | null;
  /** The accepted private title of a non-catalog workflow. */
  workflowTitle: string | null;
  /** Origin-session turns the run wrote, from the transcript provenance reader. */
  turnCount: number;
  run: Readonly<{
    state: WorkflowRunStateV1;
    errorCode?: WorkflowRunSummaryV1['errorCode'];
    workflowCustodyState: WorkflowRunSummaryV1['workflowCustodyState'];
    hasFailedSteps?: WorkflowRunSummaryV1['hasFailedSteps'];
  }> | null;
  /** The run's final output; for both built-ins it is the `turns`/`rounds` loop's recorded outcome (08 §3.5, §4.4). */
  result: unknown;
  inputs: Readonly<Record<string, unknown>> | null;
  /** What Keep going's second opinion said (08 §3.1); null while the run's record of it is not read. */
  secondOpinionDisagreed: boolean | null;
  /** The run agreed the goal was met, but the Goal didn't take it (it changed meanwhile). */
  completionRefused?: boolean;
  trigger: AutomationRunCause | null | undefined;
}>;

export type WorkflowTriggerRunFoldPresentation = Readonly<{
  verb: string;
  /** "· {detail}" segments after the verb, outcome last. */
  details: readonly string[];
  /** The trailing fact: the workflow and its trigger ("Keep going until done · on turn end"). */
  meta: string | null;
  /** The built-in's own mark; `null` for the person's own workflows. */
  icon: BuiltinWorkflowIconV1 | null;
  /** The workflow's own name ("Review & converge"), when known. */
  workflowName: string | null;
  /** What started the run ("on turn end"), when it was a trigger. */
  trigger: string | null;
  /** The run's state from the one run-state presenter; the header draws its mark when the run failed. */
  runState: WorkflowRunStatePresentation | null;
}>;

export function readWorkflowFinalLoopOutcome(value: unknown): WorkflowLoopOutcomeV1 | null {
  const outcome = WorkflowLoopOutcomeV1Schema.safeParse(value);
  return outcome.success ? outcome.data : null;
}

export function formatWorkflowLoopExhaustion(rounds: number, catalogRef?: string | null): string {
  return t(catalogRef === REVIEW_AND_CONVERGE_CATALOG_REF
    ? 'workflows.triggerRunFold.reviewDidNotConverge'
    : 'workflows.triggerRunFold.stoppedAfterRounds', { count: rounds });
}

/**
 * Why a Review that fixes and reviews again ended, in the words every page uses: the Review, the transcript's line and
 * the Run page. Its Workflow recorded the reason; one without its own words ends like any other Run.
 */
export function formatReviewImproveEnd(outcome: WorkflowLoopOutcomeV1 | null | undefined): string | null {
  switch (readReviewImproveStopReasonV1(outcome)) {
    case REVIEW_IMPROVE_STOP_REASON_V1.unchangedWork: return t('reviewImprove.changedNothing');
    case REVIEW_IMPROVE_STOP_REASON_V1.nothingConfirmed: return t('reviewImprove.nothingConfirmed');
    case REVIEW_IMPROVE_STOP_REASON_V1.confirmedFindingsFixed: return t('reviewImprove.fixedConfirmed');
    default: return null;
  }
}

/** How a loop that recorded only its own end finished, in words; null when that end has none. */
export function formatWorkflowLoopEnd(outcome: WorkflowLoopOutcomeV1 | null | undefined, catalogRef?: string | null): string | null {
  return outcome?.kind === 'exhausted' ? formatWorkflowLoopExhaustion(outcome.rounds, catalogRef) : formatReviewImproveEnd(outcome);
}

/** The loop ended with work left: its rounds ran out, or a Review's fix changed nothing. */
export function workflowLoopEndedWithWorkLeft(outcome: WorkflowLoopOutcomeV1 | null | undefined): boolean {
  return outcome?.kind === 'exhausted' || readReviewImproveStopReasonV1(outcome) === REVIEW_IMPROVE_STOP_REASON_V1.unchangedWork;
}

function readCount(
  inputs: WorkflowTriggerRunFoldInput['inputs'],
  name: string,
  fallback: number,
): number {
  const value = inputs?.[name];
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : fallback;
}

/** What started the run, in the words Session Automations use for the same trigger ("When a turn ends"). */
function describeTrigger(
  cause: WorkflowTriggerRunFoldInput['trigger'],
): string | null {
  if (cause?.kind !== 'trigger') return null;
  if (cause.triggerKind === 'schedule')
    return t('workflows.triggers.summary.schedule');
  if (cause.triggerKind !== 'sessionLifecycle') return null;
  return formatTriggerSummary({ kind: 'sessionLifecycle', events: [cause.evidence.event] });
}

/**
 * One folded line for a run that continued this session (07 S15, U9).
 *
 * Outcomes come from the run's own recorded result and are always neutral; a
 * run that is not settled, or whose result is not read yet, says only its run
 * state word from the one run-state presenter, never a guessed arm.
 */
export function describeWorkflowTriggerRunFold(
  input: WorkflowTriggerRunFoldInput,
): WorkflowTriggerRunFoldPresentation {
  const entry =
    input.catalogRef === null
      ? undefined
      : getBuiltinWorkflowCatalogV1().find(
          (item) => item.id === input.catalogRef,
        );
  const workflowName = entry ? tLoose(entry.titleKey) : input.workflowTitle;
  const trigger = describeTrigger(input.trigger);
  const meta =
    workflowName && trigger
      ? t('workflows.triggerRunFold.meta', { workflow: workflowName, trigger })
      : workflowName;
  const finalLoopOutcome =
    input.run?.state === 'succeeded' ? readWorkflowFinalLoopOutcome(input.result) : null;
  const improveEnd = formatReviewImproveEnd(finalLoopOutcome);
  const outcome = improveEnd !== null || finalLoopOutcome?.kind === 'exhausted'
    || (finalLoopOutcome?.kind === 'stop_condition' && finalLoopOutcome.arm !== undefined)
    ? finalLoopOutcome : null;
  const runState = input.run
    ? describeWorkflowRunState({ state: input.run.state, errorCode: input.run.errorCode,
        // A recorded end already says how the run finished and stays neutral.
        ...(outcome === null && input.run.hasFailedSteps ? { hasFailedSteps: true } : {}) }, {
        workflowCustodyState: input.run.workflowCustodyState,
      })
    : null;
  const stateWord = runState?.label ?? null;
  // One anatomy for every fold: "{n} turns · {outcome}". No turns yet is not a fact worth saying.
  const turns = input.turnCount > 0 ? t('workflows.triggerRunFold.turns', { count: input.turnCount }) : null;
  const line = (...parts: readonly (string | null)[]) => parts.filter((part): part is string => part !== null && part !== '');

  // A built-in's own verb claims work that happened ("Kept going", "Reviewed"): it is said only when the run
  // recorded that work. A run that ended before any of it reads as its name and state, like any workflow.
  if (entry?.id === 'builtin:keep-going' && (outcome !== null || turns !== null)) {
    const said: string | null =
      outcome === null
        ? stateWord
        : outcome.kind === 'exhausted'
          ? formatWorkflowLoopExhaustion(outcome.rounds, input.catalogRef)
          : outcome.kind !== 'stop_condition' ? stateWord
          : outcome.arm === 0
            ? input.secondOpinionDisagreed === null
              ? stateWord
              : t(
                  input.secondOpinionDisagreed
                    ? 'workflows.triggerRunFold.secondOpinionDisagreed'
                    : input.completionRefused
                      ? 'goalControl.standing.stillOpen'
                      : 'workflows.triggerRunFold.goalReached',
                )
            : outcome.arm === 1
              ? t('workflows.triggerRunFold.outOfBudget')
              : outcome.arm === 2
                ? t('workflows.triggerRunFold.noProgress', {
                    count: readCount(input.inputs, 'strikes', 3),
                  })
                : stateWord;
    return {
      verb: t('workflows.triggerRunFold.keptGoing'),
      // A round limit is counted in rounds alone; turns beside it read as a second, disagreeing count.
      details: outcome?.kind === 'exhausted' ? line(said) : line(turns, said),
      meta,
      icon: entry.icon,
      workflowName,
      trigger,
      runState,
    };
  }
  if (entry?.id === 'builtin:review-and-converge' && outcome !== null) {
    // Its origin-session turns are the "Verify in this session" steps, which run before every round but the first.
    const said =
      outcome.kind === 'exhausted'
        ? formatWorkflowLoopExhaustion(outcome.rounds, input.catalogRef)
        : outcome.kind !== 'stop_condition' ? improveEnd ?? stateWord
        : outcome.arm === 0
          ? t('workflows.triggerRunFold.convergedInRounds', {
              count: input.turnCount + 1,
            })
          : outcome.arm === 1
            ? t('workflows.triggerRunFold.findingsReported')
            : stateWord;
    return {
      verb: t('workflows.triggerRunFold.reviewed'),
      details: said ? [said] : [],
      meta,
      icon: entry.icon,
      workflowName,
      trigger,
      runState,
    };
  }
  return {
    verb: workflowName ?? t('workflows.run.untitled'),
    details: line(turns, formatWorkflowLoopEnd(outcome) ?? stateWord),
    meta: trigger,
    icon: entry?.icon ?? null,
    workflowName,
    trigger,
    runState,
  };
}

/** The Review & converge catalog source: while it runs, the transcript shows its round card (cards-T3). */
export const REVIEW_AND_CONVERGE_CATALOG_REF = 'builtin:review-and-converge';

/**
 * A running Review & converge's round (07 S15, lab cards-T3): "round {n} of up to {max}".
 *
 * `roundsStarted` counts the rounds the run recorded; the limit is the run's own Stop after input
 * (prefilled 3), and Verify only runs one round. Before the first round starts there is no round.
 */
export function describeReviewAndConvergeRound(
  inputs: WorkflowTriggerRunFoldInput['inputs'],
  roundsStarted: number,
): string | null {
  if (roundsStarted < 1) return null;
  const max = inputs?.apply === 'report' ? 1 : readCount(inputs, 'maxRounds', 3);
  return t('workflows.transcriptCard.reviewRound', { round: Math.min(roundsStarted, max), max });
}
