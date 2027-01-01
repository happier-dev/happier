import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import {
    readWorkflowLocatorRepairSearchStepV1,
    WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1,
    WorkflowLocatorRepairResultV1Schema,
    workflowLocatorRepairAcceptedRunIdV1,
    workflowLocatorRepairSearchRunIdV1,
    type WorkflowLocatorRepairResultV1,
} from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import { readWorkflowStepResult } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import * as React from 'react';

import { reviewDeferredActionInPlace } from '@/components/approvals/executeWithInPlaceApprovalReview';
import { isTerminalWorkflowRunState, resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkflowRun } from '@/sync/domains/state/storage';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { refreshWorkflowRunById } from '@/sync/engine/workflows/refreshWorkflowRun';

import { readWorkflowLocatorFindings, type WorkflowLocatorFindings, type WorkflowMissingControl } from './workflowLocatorRepair';

/** The Agent the search's own Run recorded. */
export type WorkflowLocatorRepairAgentTarget = NonNullable<WorkflowMaterializedLeafV1['selection']['agentTarget']>;
type Targets = Parameters<typeof readWorkflowLocatorFindings>[0]['targets'];
/** The search that looked for the open control: its stored question and, once it is over, its stored answer. */
type OpenedSearch = Readonly<{ targets: Targets; result: WorkflowLocatorRepairResultV1 | null; agentTarget: WorkflowLocatorRepairAgentTarget | null }>;
type Waiting = Readonly<{ artifactId: string; serverId: string }>;
type Problem = Readonly<{
    during: 'search' | 'accept' | 'read';
    error: unknown;
    /** Of the definitions this decision writes, how many are saved. Null when nothing got that far. */
    saved: Readonly<{ done: number; total: number }> | null;
}>;

export type WorkflowLocatorRepairState =
    | Readonly<{ kind: 'checking' }>
    | Readonly<{ kind: 'unsearched' }>
    | Readonly<{ kind: 'looking'; searchRunId: string }>
    | Readonly<{ kind: 'search_stopped'; searchRunId: string; errorCode: string | null;
        agentTarget: WorkflowLocatorRepairAgentTarget | null; machineId: string | null }>
    | Readonly<{ kind: 'found' | 'nothing'; searchRunId: string; findings: WorkflowLocatorFindings }>
    | Readonly<{ kind: 'accepted'; run: WorkflowRunSummaryV1; findings: WorkflowLocatorFindings }>;

export type WorkflowLocatorRepairController = Readonly<{
    state: WorkflowLocatorRepairState;
    pending: 'search' | 'accept' | null;
    waiting: Waiting | null;
    problem: Problem | null;
    search: () => void;
    accept: () => void;
    retryRead: () => void;
}>;

type Answer = Readonly<{ state: 'done' }> | Readonly<{ state: 'failed'; error: unknown; saved: Problem['saved'] }>;

const failureError = (failure: ActionExecuteFailure) => new WorkflowActionError({ message: failure.error, rawCode: failure.errorCode,
    actionFailure: failure, ...(failure.details === undefined ? {} : { rawDetails: failure.details }) });

/**
 * The searches and the accepted Run of one missing control. Both have ids derived from the red Run, so a reopened page
 * or another device finds them by reading those ids, and the Account's own Run wake tells an open page about changes.
 * `control` is null unless a stopped test step with a missing locator is open, and nothing is read then.
 */
export function useWorkflowLocatorRepair(params: Readonly<{
    runId: string | null;
    control: WorkflowMissingControl | null;
    accountLifetime: ServerAccountScopeLifetime | null;
    /** Reads the failed steps this page doesn't hold yet, and answers with the control as it stands then. */
    onReadFailedSteps: () => Promise<WorkflowMissingControl | null>;
}>): WorkflowLocatorRepairController | null {
    const { accountLifetime, control, onReadFailedSteps } = params;
    const runId = control === null || accountLifetime === null ? null : params.runId;
    const identity = runId === null ? null : `${accountLifetime!.scope.serverId}\u0000${accountLifetime!.scope.accountId}\u0000${runId}`;
    const mounted = useMountedRef();
    const scope = accountLifetime?.scope ?? null;
    const [attempt, setAttempt] = React.useState(0);
    const [held, setHeld] = React.useState<Readonly<{ identity: string | null; searches: readonly string[]; checked: string | null }>>(
        { identity: null, searches: [], checked: null });
    const searches = React.useMemo(() => held.identity === identity ? held.searches : [], [held, identity]);
    const latest = searches.at(-1);
    const next = React.useMemo(() => runId === null ? null : workflowLocatorRepairSearchRunIdV1(runId, latest), [latest, runId]);
    const nextRow = useWorkflowRun(next, { scope });
    const nextExists = nextRow?.summary !== undefined && nextRow.summary !== null;
    const [problem, setProblem] = React.useState<(Problem & Readonly<{ identity: string }>) | null>(null);
    const report = React.useCallback((value: Problem | null) => {
        if (mounted.current && identity !== null) setProblem(value === null ? null : { ...value, identity });
    }, [identity, mounted]);

    React.useEffect(() => {
        if (identity === null || next === null) return;
        if (nextExists) {
            setHeld({ identity, searches: [...searches, next], checked: null });
            return;
        }
        if (held.identity === identity && held.checked === next) return;
        const controller = new AbortController();
        void refreshWorkflowRunById(next, { accountLifetime: accountLifetime!, fence: accountLifetime!, signal: controller.signal }).then(() => {
            if (!controller.signal.aborted) setHeld({ identity, searches, checked: next });
        }, (error: unknown) => {
            if (!controller.signal.aborted) report({ during: 'read', error, saved: null });
        });
        return () => controller.abort();
        // `attempt` asks again after a failed read.
    }, [accountLifetime, attempt, held.checked, held.identity, identity, next, nextExists, report, searches]);

    const [opened, setOpened] = React.useState<ReadonlyMap<string, OpenedSearch>>(() => new Map());
    const occurrences = control?.occurrences;
    // One Run can stop at two controls, each with searches of its own: the newest one that asked about this control counts.
    const { chosen, unopened } = React.useMemo(() => {
        for (const id of [...searches].reverse()) {
            const targets = opened.get(id)?.targets;
            if (targets === undefined) return { chosen: undefined, unopened: id };
            if (targets.some((target) => occurrences?.includes(target.occurrence))) return { chosen: id, unopened: undefined };
        }
        return { chosen: undefined, unopened: undefined };
    }, [occurrences, opened, searches]);
    const search = useWorkflowRun(chosen, { scope })?.summary ?? null;
    const searchOver = search !== null && isTerminalWorkflowRunState(search.state) && search.workflowCustodyState !== 'pending';
    const answer = chosen === undefined ? undefined : opened.get(chosen);
    const wanted = unopened ?? (searchOver && search?.state === 'succeeded' && answer?.result === null ? chosen : undefined);
    React.useEffect(() => {
        if (accountLifetime === null || wanted === undefined) return;
        const controller = new AbortController();
        const actions = createWorkflowRunDetailActions({ accountLifetime });
        void (async () => {
            const { authoredDefinition, acceptedContext } = await actions.getRun(wanted, controller.signal, { includeUsage: false });
            const read = readWorkflowLocatorRepairSearchStepV1(authoredDefinition);
            if (read === null) throw new WorkflowActionError({ message: 'content_unavailable', rawCode: 'content_unavailable' });
            const result = wanted === chosen ? await readResult(actions, wanted, read.step, controller.signal) : null;
            if (controller.signal.aborted) return;
            const agentTarget = acceptedContext?.materializedLeaves.find((leaf) => leaf.blockId === WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1)?.selection.agentTarget
                ?? read.step.execution?.agentTarget ?? null;
            setOpened((previous) => new Map(previous).set(wanted, { targets: [...read.marker.targets, ...(read.marker.refusals ?? [])], result, agentTarget }));
        })().catch((error: unknown) => {
            if (!controller.signal.aborted) report({ during: 'read', error, saved: null });
        });
        return () => controller.abort();
    }, [accountLifetime, attempt, chosen, report, wanted]);

    const locator = control?.locator;
    const findings = React.useMemo(() => answer?.result == null || locator === undefined ? null
        : readWorkflowLocatorFindings({ result: answer.result, targets: answer.targets, locator }), [answer, locator]);
    const newRunId = React.useMemo(() => chosen === undefined || findings === null || findings.accepted.length === 0 ? null
        : workflowLocatorRepairAcceptedRunIdV1(chosen, findings.accepted), [chosen, findings]);
    const newRow = useWorkflowRun(newRunId, { scope });
    const [newRunChecked, setNewRunChecked] = React.useState<string | null>(null);
    React.useEffect(() => {
        if (newRunId === null || accountLifetime === null || newRunChecked === newRunId) return;
        const controller = new AbortController();
        void refreshWorkflowRunById(newRunId, { accountLifetime, fence: accountLifetime, signal: controller.signal }).then(() => {
            if (!controller.signal.aborted) setNewRunChecked(newRunId);
        }, (error: unknown) => {
            if (!controller.signal.aborted) report({ during: 'read', error, saved: null });
        });
        return () => controller.abort();
    }, [accountLifetime, attempt, newRunChecked, newRunId, report]);

    const [pending, setPending] = React.useState<'search' | 'accept' | null>(null);
    const [waiting, setWaiting] = React.useState<Waiting | null>(null);
    const busy = React.useRef(false);
    const perform = React.useCallback((kind: 'search' | 'accept', work: (lifetime: ServerAccountScopeLifetime) => Promise<Answer>) => {
        if (busy.current || accountLifetime === null) return;
        busy.current = true;
        setPending(kind);
        report(null);
        void work(accountLifetime).catch((error: unknown): Answer => ({ state: 'failed', error, saved: null })).then((done) => {
            busy.current = false;
            if (!mounted.current) return;
            if (done.state === 'failed') report({ during: kind, error: done.error, saved: done.saved });
            setPending(null);
            setWaiting(null);
        });
    }, [accountLifetime, mounted, report]);

    /** Waits for a person's yes to exactly this part, which then runs it. False when nothing waits. */
    const settleApproval = React.useCallback(async (value: unknown, lifetime: ServerAccountScopeLifetime): Promise<boolean> => {
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(value);
        if (!approval.success) return false;
        const settled = await reviewDeferredActionInPlace({ result: { ok: true, result: approval.data }, actionId: approval.data.actionId as ActionId,
            lifetime, onPending: ({ artifactId, serverId }) => { if (mounted.current) setWaiting({ artifactId, serverId }); } });
        if (mounted.current) setWaiting(null);
        if (!settled.ok) throw failureError(settled);
        return true;
    }, [mounted]);

    const startSearch = React.useCallback(() => {
        if (runId === null || control === null || next === null) return;
        perform('search', async (lifetime) => {
            const { occurrences } = control.read === 'all' ? control : await onReadFailedSteps() ?? control;
            try {
                const started = await callWorkflowAction({ actionId: WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, accountLifetime: lifetime,
                    input: { runId, occurrences, ...(latest === undefined ? {} : { previousSearchRunId: latest }) },
                    parseResult: (value) => WorkflowActionOutputSchemasV1[WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1].parse(value) });
                await settleApproval(started, lifetime);
            } catch (error) {
                // Somebody else may have started it meanwhile; then their search is the answer, not this refusal.
                await refreshWorkflowRunById(next, { accountLifetime: lifetime, fence: lifetime }).catch(() => undefined);
                return { state: 'failed', error, saved: null };
            }
            await refreshWorkflowRunById(next, { accountLifetime: lifetime, fence: lifetime });
            return { state: 'done' };
        });
    }, [control, latest, next, onReadFailedSteps, perform, runId, settleApproval]);

    const accept = React.useCallback(() => {
        if (chosen === undefined || findings === null || newRunId === null) return;
        perform('accept', async (lifetime) => {
            for (;;) {
                const value = await callWorkflowAction({ actionId: WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1, accountLifetime: lifetime,
                    // The button names what it does, so this press is the person's yes to it.
                    confirmed: true, input: { runId: chosen, occurrences: findings.accepted }, parseResult: (result) => result });
                if (await settleApproval(value, lifetime)) continue;
                const { writes, rerun } = WorkflowActionOutputSchemasV1[WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1].parse(value);
                const saved = { done: writes.filter(({ outcome }) => 'revision' in outcome || 'digest' in outcome).length, total: writes.length };
                const outcomes = [...writes.map((write) => write.outcome), ...(rerun === undefined ? [] : [rerun])];
                const refused = outcomes.map((outcome) => ActionExecuteFailureSchema.safeParse(outcome)).find((read) => read.success);
                if (refused?.success) return { state: 'failed', error: failureError(refused.data), saved };
                const held = outcomes.find((outcome) => ActionApprovalRequestCreatedResultAnswerSchema.safeParse(outcome).success);
                if (held === undefined) {
                    await refreshWorkflowRunById(newRunId, { accountLifetime: lifetime, fence: lifetime });
                    return { state: 'done' };
                }
                // Accepting again after the yes keeps what is saved and goes on with the rest.
                try { await settleApproval(held, lifetime); }
                catch (error) { return { state: 'failed', error, saved }; }
            }
        });
    }, [chosen, findings, newRunId, perform, settleApproval]);

    const state = React.useMemo((): WorkflowLocatorRepairState => {
        // Until the last search is known, a control without an answer isn't "nothing searched" yet.
        const complete = held.identity === identity && held.checked === next && !nextExists;
        if (chosen === undefined) return complete && unopened === undefined ? { kind: 'unsearched' } : { kind: 'checking' };
        if (search === null) return { kind: 'checking' };
        // Invocation approvals have their own presentation. Use the Run lifecycle here.
        if (!searchOver && resolveWorkStatusTone({ kind: 'workflow_run', facts: { state: search.state, word: '' } }).bucket !== 'idle') {
            return { kind: 'looking', searchRunId: chosen };
        }
        if (search.state !== 'succeeded') return { kind: 'search_stopped', searchRunId: chosen, errorCode: search.errorCode ?? null,
            agentTarget: answer?.agentTarget ?? null, machineId: search.machineId ?? null };
        if (findings === null) return { kind: 'checking' };
        if (findings.accepted.length === 0) return { kind: 'nothing', searchRunId: chosen, findings };
        if (newRow?.summary) return { kind: 'accepted', run: newRow.summary, findings };
        return newRunChecked === newRunId ? { kind: 'found', searchRunId: chosen, findings } : { kind: 'checking' };
    }, [answer?.agentTarget, chosen, findings, held, identity, newRow?.summary, newRunChecked, newRunId, next, nextExists, search, searchOver, unopened]);
    // A yes covers the tests it names, so every failed step is here before anybody is asked.
    const readsMore = state.kind === 'found' && control?.read === 'more';
    React.useEffect(() => { if (readsMore) void onReadFailedSteps(); }, [onReadFailedSteps, readsMore]);
    const currentProblem = problem !== null && problem.identity === identity ? problem : null;
    // A search that exists by now answers a refusal to start one.
    const shownProblem = currentProblem?.during === 'search' && state.kind !== 'unsearched' && state.kind !== 'nothing' && state.kind !== 'search_stopped'
        || state.kind === 'accepted' ? null : currentProblem;
    const retryRead = React.useCallback(() => { setProblem(null); setAttempt((count) => count + 1); }, []);
    return React.useMemo(() => identity === null ? null
        : { state, pending, waiting, problem: shownProblem, search: startSearch, accept, retryRead },
    [accept, identity, pending, retryRead, shownProblem, startSearch, state, waiting]);
}

async function readResult(actions: ReturnType<typeof createWorkflowRunDetailActions>, runId: string,
    step: NonNullable<ReturnType<typeof readWorkflowLocatorRepairSearchStepV1>>['step'], signal: AbortSignal) {
    const page = await actions.listInvocations({ runId, includeContent: true }, signal);
    const progress = page.invocationDetails?.find((detail) => detail.progress.invocationPath.blockId === WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1)?.progress;
    if (progress?.result === undefined) throw new WorkflowActionError({ message: 'content_unavailable', rawCode: 'content_unavailable' });
    return WorkflowLocatorRepairResultV1Schema.parse(readWorkflowStepResult(step, progress.result).value);
}
