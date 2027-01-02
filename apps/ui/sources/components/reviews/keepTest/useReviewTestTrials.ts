import * as React from 'react';
import { SharedSavedSecretReferenceSelectionV1Schema, type SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunStateV1 } from '@happier-dev/protocol/workflows/workflowRunStateV1';
import { isWorkflowNotSetUpCodeV1, WORKFLOW_BROWSER_CHECK_NOT_MET } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import { readWorkflowTestStepCheckV1 } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { walkWorkflowBlocks, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { selectWorkflowTestStep, useWorkflowRunStepOutput } from '@/components/workflows/editor/useWorkflowTestRunPresentation';
import { readWorkflowActionStep } from '@/components/workflows/presentation/workflowActionStepReading';
import { describeWorkflowInvocationLifecycle, describeWorkflowRunState, workflowLifecycleAwaitsDecision } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { describeKnownWorkflowRunFailure, resolveWorkflowProblemPresentation, resolveWorkflowRunProblemPresentation, type WorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useWorkflowComposerStart } from '@/components/workflows/run/useWorkflowComposerStart';
import { useWorkflowRunComposerModal } from '@/components/workflows/run/useWorkflowRunComposerModal';
import { useWorkflowRunInvocationHistory, type WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import { useWorkflowRunNowController } from '@/components/workflows/run/useWorkflowRunNowController';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import { toWorkflowRunDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { refreshWorkflowRunById } from '@/sync/engine/workflows/refreshWorkflowRun';
import { workflowRunStoreKey, type WorkflowRunInvocations } from '@/sync/store/domains/workflowRuns';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** One test as it would be saved, to be tried: its definition, and the step of the report each of its blocks replays. */
export type ReviewTestTry = Readonly<{
  id: string;
  title: string;
  definition: WorkflowDefinitionV1;
  stepOf: ReadonlyMap<string, string>;
  decidedBy: ReadonlySet<string>;
}>;

export type ReviewTestTryMark = 'waiting' | 'running' | 'passed' | 'failed' | 'not_run';
export type ReviewTestTryStep = Readonly<{ mark: ReviewTestTryMark; ms: number }>;

/** What trying a test's steps came to. */
export type ReviewTestTrial = Readonly<{
  runId: string;
  savedSecrets?: ReadonlyMap<string, SharedSavedSecretReferenceSelectionV1>;
  /** `unfinished`: the steps couldn't be tried, which says nothing about the app. Absent while they run. */
  outcome: 'passed' | 'failed' | 'unfinished' | null;
  steps: ReadonlyMap<string, ReviewTestTryStep>;
  failedStep: string | null;
  /** The failed step was carried out and came out wrong. Otherwise the try stopped on the way to its check. */
  reachedCheck: boolean;
  /** What the page showed instead of what the failed check looks for. */
  seen: string | null;
  /** Why the failed step, or the whole try, stopped; `null` when nothing more is known than that it did. */
  reason: string | null;
  /** It stopped before the first step: the app's page didn't open. */
  notOpened: boolean;
  /** The page is no longer the one the tester used: nothing on it answers to the recorded element. */
  notOnPage: boolean;
  /** The Run stands still until the person answers: what it waits for, and at which step where that is known. */
  waits: Readonly<{ label: string; stepKey: string | null }> | null;
  ms: number;
}>;

export type ReviewTestTrials = Readonly<{
  /** The test that is being tried now, `null` when none is. */
  current: string | null;
  /** Those still to come after it. */
  waiting: ReadonlySet<string>;
  of: (id: string) => ReviewTestTrial | null;
  /** Tries them one after another, so that no test changes the app under another one. */
  start: (tries: readonly ReviewTestTry[]) => void;
  stop: () => void;
  /** The steps of a test changed: what an earlier try said no longer holds. */
  forget: (id: string) => void;
  problem: WorkflowProblemPresentation | null;
}>;

/** Every block of the test that does something, in the order it runs, with those that open the app first. */
function readBlockIds(definition: WorkflowDefinitionV1): readonly string[] {
  return walkWorkflowBlocks(definition.blocks).filter(block => block.kind === 'step' || block.kind === 'action').map(({ id }) => id);
}

const WAITS: ReadonlySet<WorkflowRunStateV1> = new Set(['waiting_for_review', 'paused']);
const trialRunEnded = (state: WorkflowRunStateV1) => isTerminalWorkflowRunState(state) || state === 'interrupted';

/** The Run read back per step of the report. The Run's own state decides how the try ended. */
export function projectReviewTestTrial(params: Readonly<{
  tried: ReviewTestTry;
  run: WorkflowRunSummaryV1;
  invocations: WorkflowRunInvocations | undefined;
  /** Its steps were read as the Run left them: an absent row or body stays absent. */
  settled: boolean;
  /** Its steps couldn't be read. */
  unread?: unknown;
}>): ReviewTestTrial {
  const { invocations, run, tried } = params;
  const facts = readBlockIds(tried.definition).flatMap(blockId => {
    const fact = selectWorkflowTestStep(invocations, tried.definition, blockId);
    return fact ? [{ blockId, fact, ms: Math.max(0, Date.parse(fact.updatedAt) - Date.parse(fact.createdAt)) }] : [];
  });
  const ended = trialRunEnded(run.state);
  const byStep = new Map<string, Readonly<{ mark: ReviewTestTryMark; ms: number }>[]>();
  for (const [blockId, key] of tried.stepOf) {
    const own = facts.find(item => item.blockId === blockId);
    const lifecycle = own?.fact.lifecycle;
    byStep.set(key, [...byStep.get(key) ?? [], { ms: own?.ms ?? 0, mark: run.state === 'succeeded' || lifecycle === 'completed' ? 'passed'
      : lifecycle === 'failed' ? 'failed' : ended ? 'not_run' : lifecycle === undefined || lifecycle === 'pending' ? 'waiting' : 'running' }]);
  }
  const steps = new Map([...byStep].map(([key, blocks]): [string, ReviewTestTryStep] => {
    const has = (mark: ReviewTestTryMark) => blocks.some(block => block.mark === mark);
    const rest: ReviewTestTryMark = ended ? 'not_run' : 'waiting';
    return [key, { ms: blocks.reduce((total, block) => total + block.ms, 0),
      mark: has('failed') ? 'failed' : has('running') ? 'running' : !has('passed') ? rest : !has(rest) ? 'passed' : ended ? rest : 'running' }];
  }));
  const stopped = facts.find(({ fact }) => fact.lifecycle === 'failed');
  const progress = stopped?.fact.opened?.index.contentRevision === stopped?.fact.contentRevision ? stopped?.fact.opened?.progress : undefined;
  const failedStep = stopped ? tried.stepOf.get(stopped.blockId) ?? null : null;
  const code = progress?.reason?.code;
  const reading = progress ? readWorkflowActionStep({ execution: progress.execution, result: progress.result }) : null;
  const block = stopped && walkWorkflowBlocks(tried.definition.blocks).find(block => block.id === stopped.blockId);
  const check = code === WORKFLOW_BROWSER_CHECK_NOT_MET && block && tried.decidedBy.has(block.id)
    ? block.kind === 'step' && progress?.result !== undefined ? readWorkflowTestStepCheckV1(block, progress.result) : reading?.check
    : undefined;
  const reachedCheck = check?.met === false;
  const outcome = !ended || !params.settled ? null : run.state === 'succeeded' ? 'passed'
    : failedStep !== null && run.state === 'failed' && !isWorkflowNotSetUpCodeV1(run.errorCode ?? code)
      && (block?.kind === 'action' || reachedCheck) ? 'failed' : 'unfinished';
  const waiting = ended ? undefined : facts.find(({ fact }) => workflowLifecycleAwaitsDecision(fact.lifecycle)) ?? facts.find(({ fact }) => fact.id === run.heldStep?.invocationId);
  return {
    runId: run.id, outcome, steps, failedStep, reachedCheck,
    seen: reachedCheck ? check.observed : null,
    reason: outcome === null || outcome === 'passed' ? null : params.unread ? resolveWorkflowProblemPresentation(params.unread).message
      : (code ? describeKnownWorkflowRunFailure(code, progress?.reason?.message)?.message : undefined)
        ?? (outcome === 'unfinished' ? resolveWorkflowRunProblemPresentation(run)?.message : undefined) ?? null,
    notOpened: outcome === 'unfinished' && stopped !== undefined && failedStep === null,
    notOnPage: code === 'selector_not_found',
    waits: !waiting && (ended || !run.attentionRequired && !WAITS.has(run.state)) ? null : {
      label: waiting && workflowLifecycleAwaitsDecision(waiting.fact.lifecycle) ? describeWorkflowInvocationLifecycle(waiting.fact.lifecycle).label : describeWorkflowRunState(run).label,
      stepKey: waiting ? tried.stepOf.get(waiting.blockId) ?? null : null },
    ms: facts.reduce((total, item) => total + item.ms, 0),
  };
}

/** Read the Run's stored observation through the already-inspected invocation history. */
export function useObservedReviewTestTrial({ tried, run, history, lifetime }: Readonly<{
  tried: ReviewTestTry | null;
  run: WorkflowRunSummaryV1 | null | undefined;
  history: WorkflowRunInvocationHistoryRead;
  lifetime: ServerAccountScopeLifetime | null;
}>): ReviewTestTrial | null {
  const runId = tried && lifetime ? run?.id ?? null : null;
  const key = runId === null || lifetime === null ? null : workflowRunStoreKey(runId, lifetime.scope);
  const demand = React.useMemo(() => ({ workflowRunInvocationsByRunId: key ? [key] : [] }), [key]);
  const invocations = useStorage(state => key === null ? undefined : state.workflowRunInvocationsByRunId[key], demand);
  const stoppedBlock = React.useMemo(() => tried ? readBlockIds(tried.definition).find(id =>
    selectWorkflowTestStep(invocations, tried.definition, id)?.lifecycle === 'failed') ?? null : null, [invocations, tried]);
  const stopped = useWorkflowRunStepOutput({ runId: stoppedBlock === null ? null : runId, definition: tried?.definition ?? null, blockId: stoppedBlock ?? '', history, lifetime });
  return React.useMemo(() => tried && run ? projectReviewTestTrial({ tried, run, invocations, unread: history.failure,
    settled: history.failure !== null || (invocations?.history.parentRevision ?? -1) >= run.revision && stopped.state !== 'loading' }) : null,
  [history.failure, invocations, run, stopped.state, tried]);
}

type Work = Readonly<{ tries: readonly ReviewTestTry[]; runId: string | null; savedSecrets?: ReviewTestTrial['savedSecrets'] }>;
const NOBODY: ReadonlySet<string> = new Set();
/** A value the test asks for at each run; its start form asks for it, as it will later. */
const asks = (definition: WorkflowDefinitionV1) => definition.inputs.some(input => input.required && input.default === undefined);

/**
 * Tries tests before they are saved: each is an ordinary Run of the unsaved definition on the person's checkout, read from
 * the Run's own record.
 */
export function useReviewTestTrials(params: Readonly<{ project: WorkflowProjectTargetV1 | null; lifetime: ServerAccountScopeLifetime }>): ReviewTestTrials {
  const { lifetime, project } = params;
  const mounted = useMountedRef();
  const [work, setWork] = React.useState<Work | null>(null);
  const [results, setResults] = React.useState<ReadonlyMap<string, ReviewTestTrial>>(new Map());
  const [stopProblem, setStopProblem] = React.useState<WorkflowProblemPresentation | null>(null);
  const runNow = useWorkflowRunNowController(lifetime);
  const composer = useWorkflowComposerStart({ project: project ?? undefined, accountLifetime: lifetime, testRun: true,
    onStarted: (result, _serverId, definition, _testStep, inputs) => {
      const savedSecrets = new Map<string, SharedSavedSecretReferenceSelectionV1>();
      for (const { name, inputType } of definition.inputs) {
        if (!inputType || !('hostType' in inputType) || inputType.hostType !== 'savedSecretReference') continue;
        const selected = SharedSavedSecretReferenceSelectionV1Schema.safeParse(inputs?.[name]);
        if (selected.success) savedSecrets.set(name, selected.data);
      }
      setWork(current => current && { ...current, runId: result.run.id, savedSecrets });
    } });
  const asking = composer.composerProps !== null;
  useWorkflowRunComposerModal({ open: asking, props: composer.composerProps, accountLifetime: lifetime, waitForStart: true });
  // The start form was closed without starting: nothing is being tried.
  React.useEffect(() => asking ? () => setWork(current => current?.runId === null ? null : current) : undefined, [asking]);

  const begin = useEventCallback(async (tries: readonly ReviewTestTry[]) => {
    const next = tries[0];
    if (!next || !lifetime.isCurrent()) { setWork(null); return; }
    setWork({ tries, runId: null });
    const definition = toWorkflowRunDefinition(next.definition);
    const source = { kind: 'inline' as const, definition };
    if (!project || asks(definition)) {
      if (!composer.start({ name: next.title, description: '', definition, source })) setWork(null);
      return;
    }
    const admitted = await runNow.runNow({ source, reviewedDefinition: definition, metadata: { title: next.title }, project, confirmed: true,
      refusal: 'inline', isInvocationCurrent: () => mounted.current });
    if (mounted.current) setWork(admitted ? { tries, runId: admitted.run.id } : null);
  });

  const runId = work?.runId ?? null;
  const tried = work?.tries[0] ?? null;
  const history = useWorkflowRunInvocationHistory(runId, lifetime);
  const key = runId === null ? null : workflowRunStoreKey(runId, lifetime.scope);
  const demand = React.useMemo(() => ({ workflowRunsById: key ? [key] : [] }), [key]);
  const run = useStorage(state => key === null ? undefined : state.workflowRunsById[key]?.summary, demand);
  const needsRunRefresh = history.failure !== null && run != null && !trialRunEnded(run.state);
  React.useEffect(() => {
    if (runId === null || !needsRunRefresh || !lifetime.isCurrent()) return;
    // A Home wake can reach the history reader before the summary is materialized. When history
    // fails, refresh the exact Run so its own state can settle the trial or keep the Stop control.
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    const fence = { isCurrent: () => !controller.signal.aborted && lifetime.isCurrent() };
    fireAndForget(refreshWorkflowRunById(runId, { accountLifetime: lifetime, signal: controller.signal, fence })
      .catch(error => { if (fence.isCurrent()) throw error; }), { tag: 'reviews.keepTest.refreshTrialRun' });
    return () => { controller.abort(); retirement.dispose(); };
  }, [history.attempt, lifetime, needsRunRefresh, runId]);

  const live = useObservedReviewTestTrial({ tried, run, history, lifetime });
  const cancelled = run?.state === 'cancelled';
  React.useEffect(() => {
    if (cancelled) { setWork(null); return; }
    if (!live?.outcome || !work || !tried) return;
    setResults(current => new Map(current).set(tried.id, { ...live, savedSecrets: work.savedSecrets }));
    void begin(work.tries.slice(1));
  }, [begin, cancelled, live, tried, work]);

  const start = useEventCallback((tries: readonly ReviewTestTry[]) => {
    if (work) return;
    setStopProblem(null);
    runNow.clearRefusal();
    setResults(current => new Map([...current].filter(([id]) => !tries.some(item => item.id === id))));
    void begin(tries);
  });
  const stop = useEventCallback(() => {
    if (!run) { runNow.pendingStop?.cancel(); return; }
    fireAndForget(createWorkflowRunDetailActions({ accountLifetime: lifetime }).cancelCurrentRun({ runId: run.id, expectedRevision: run.revision }, () => lifetime.isCurrent())
      .catch((error: unknown) => { if (mounted.current) setStopProblem(resolveWorkflowProblemPresentation(error)); }), { tag: 'reviews.keepTest.stopTrial' });
  });
  const forget = useEventCallback((id: string) => {
    runNow.clearRefusal();
    setResults(current => { const next = new Map(current); return next.delete(id) ? next : current; });
  });
  const problem = stopProblem ?? runNow.refusal;
  return React.useMemo(() => ({ current: tried?.id ?? null, waiting: work && work.tries.length > 1 ? new Set(work.tries.slice(1).map(({ id }) => id)) : NOBODY,
    of: id => tried?.id === id ? live : results.get(id) ?? null, start, stop, forget, problem }), [forget, live, problem, results, start, stop, tried, work]);
}
