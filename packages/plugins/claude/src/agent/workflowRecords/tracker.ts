import {
  isTerminalWorkflowRunStatus as isTerminalRunStatus,
  isWorkflowRunSnapshotMaterialChange,
  SESSION_WORKFLOW_RUN_SNAPSHOT_PROJECTION_VERSION,
  SESSION_WORKFLOW_RUN_SNAPSHOT_TITLE_MAX,
  type SessionWorkflowAgentSnapshotV1,
  type SessionWorkflowAgentStatusV1,
  type SessionWorkflowPhaseSnapshotV1,
  type SessionWorkflowRunSnapshotV1,
  type SessionWorkflowRunStatusReasonV1,
  type SessionWorkflowRunStatusV1,
} from '@happier-dev/plugin-sdk/sessions/work-state';

import type { ClaudeProviderTaskActivity } from '../runtime/remote/sdk/providerActivity.js';
import {
  parseClaudeWorkflowFacts,
  type SubagentResultFact,
  type ClaudeWorkflowShapeDriftReporter,
  type SubagentStartFact,
  type TaskLifecycleFact,
  type WorkflowJournalFact,
  type WorkflowJournalAgentSpecFact,
  type WorkflowLaunchFact,
  type WorkflowProgressAgentFact,
  type WorkflowRunRecordFact,
  type WorkflowStartFact,
} from './correlation.js';
import type { WorkflowActivityObservation } from './types.js';

/**
 * CWF2 in-memory workflow activity tracker.
 *
 * Folds raw Claude transcript values into a PER-RUN `Map<runId>` and projects each changed run into
 * a provider-agnostic `SessionWorkflowRunSnapshotV1`. This is the single owner of run/phase/agent
 * correlation, status mapping (delegated to the protocol Claude status mapper via the fact parser),
 * and per-run material-change detection. It uses mutable maps internally for O(new events) updates
 * but exposes only immutable unpublished per-run snapshots and a per-run change observation. The
 * publisher is the only owner of committed `recordRevision` values.
 *
 * Invariants enforced here (never in UI):
 * - Two concurrent `Workflow` runs never merge phases/agents — agent rows are namespaced by run.
 * - `phases[]` are authoritative for phase title/order; an agent's `phaseTitle` is supplementary.
 * - Plain subagents, however many, never make a run: each is its own row on every other surface.
 * - `changedRunIds` advances only on a material normalized-snapshot change.
 */

type MutablePhase = {
  id: string;
  index: number;
  title?: string;
};

type MutableAgent = {
  id: string;
  vendorRef?: string;
  sidechainId?: string;
  title: string;
  status: SessionWorkflowAgentStatusV1;
  attempt?: number;
  parentId?: string;
  phaseIndex?: number;
  phaseTitle?: string;
  model?: string;
  summary?: string;
  resultPreview?: string;
  tokensUsed?: number;
  toolCalls?: number;
  timeUsedSeconds?: number;
  startedAt?: number;
  completedAt?: number;
  updatedAt: number;
};

type MutableRun = {
  runId: string;
  workflowToolUseId?: string;
  providerTaskId?: string;
  providerRunId?: string;
  status: SessionWorkflowRunStatusV1;
  statusReason?: SessionWorkflowRunStatusReasonV1;
  title: string;
  sourceSessionId?: string;
  startedAt?: number;
  completedAt?: number;
  tokensUsed?: number;
  toolCalls?: number;
  timeUsedSeconds?: number;
  phasesByIndex: Map<number, MutablePhase>;
  agentsById: Map<string, MutableAgent>;
  /**
   * The other name each agent row answers to.
   *
   * The live `task_progress` stream keys an agent by position while the sidecar journal keys the
   * same agent by its concrete hex id, and both feed this one tracker. This map is what lets the
   * second source find the row the first source already filed instead of opening a second one.
   */
  agentIdByVendorRef: Map<string, string>;
  /** Arrival order of agent ids, so snapshot agent order is stable/deterministic. */
  agentOrder: string[];
  journalAgentSpecs: WorkflowJournalAgentSpecFact[];
  journalSpecIndexByKey: Map<string, number>;
  journalSpecIndexByAgentId: Map<string, number>;
  nextJournalSpecIndex: number;
  childToolUseIds: Set<string>;
  reconciledCounts?: Readonly<{
    totalAgents: number;
    completedAgents: number;
    failedAgents?: number;
    blockedAgents?: number;
  }>;
  updatedAt: number;
};

/** One agent a dead process published as running, named by the roster it left behind. */
export type WorkflowInterruptedAgentSeed = Readonly<{
  agentId: string;
  sidechainId?: string;
  title: string;
  /** The agent's own last observed instant — never the moment recovery ran. */
  updatedAt: number;
  startedAt?: number;
}>;

export type WorkflowInterruptedRunSeed = Readonly<{
  runId: string;
  title: string;
  workflowToolUseId?: string;
  runTerminalStatus?: Extract<SessionWorkflowRunStatusV1, 'complete' | 'failed' | 'stopped' | 'cancelled'>;
  totalAgents: number;
  completedAgents: number;
  failedAgents?: number;
  blockedAgents?: number;
  /**
   * The agents that run left behind, when the evidence names them.
   *
   * The workflow headline is count-only, so a run rebuilt from it alone can name no agent at all.
   * The agent-activity headline published beside it DOES carry identities, and carrying them here is
   * the whole reason crash recovery can reach an agent-scoped surface.
   */
  orphanAgents?: readonly WorkflowInterruptedAgentSeed[];
}>;

export type ClaudeWorkflowActivityTracker = Readonly<{
  /** Fold one raw transcript value; returns the per-run change observation for the publisher. */
  observe(value: unknown, params: Readonly<{ updatedAt: number; live?: boolean; authenticatedHook?: true; startupReplay?: true; receiptAvailable?: boolean; historicalTimestampAvailable?: boolean }>): WorkflowActivityObservation;
  /** Materialize one stale persisted headline as a terminal run after startup replay missed it. */
  reconcileInterruptedRunFromHeadline(
    run: WorkflowInterruptedRunSeed,
    params: Readonly<{ updatedAt: number }>,
  ): WorkflowActivityObservation;
  /**
   * Resolve every non-terminal run and agent because the process that owned them is going away.
   *
   * Called from an OBSERVED death — a graceful query teardown — never from a timer or a silence
   * threshold. Runs, their agents and their `Task` children all live INSIDE the Claude query, so its
   * teardown IS the evidence that they are over. A run that already terminalized keeps its outcome.
   */
  finalizeInterruptedActivityOnShutdown(
    params: Readonly<{ updatedAt: number }>,
  ): WorkflowActivityObservation;
  /** Current projected snapshot for one run, or null if unknown. */
  getRunSnapshot(runId: string): SessionWorkflowRunSnapshotV1 | null;
  /** All current run snapshots keyed by runId. */
  getRunSnapshotMap(): ReadonlyMap<string, SessionWorkflowRunSnapshotV1>;
  /** Run ids whose latest published agents are workflow-owned (CWF4 suppression hook). */
  getWorkflowOwnedAgentToolUseIds(): ReadonlySet<string>;
}>;

const TERMINAL_AGENT_STATUSES: ReadonlySet<SessionWorkflowAgentStatusV1> = new Set([
  'complete',
  'failed',
  'cancelled',
]);

function isTerminalAgentStatus(status: SessionWorkflowAgentStatusV1): boolean {
  return TERMINAL_AGENT_STATUSES.has(status);
}

/** Map an agent status signal up to a whole-run status when a lifecycle/terminal event lands. */
function runStatusFromSignal(signal: SessionWorkflowAgentStatusV1): SessionWorkflowRunStatusV1 {
  switch (signal) {
    case 'complete':
      return 'complete';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'blocked':
      return 'blocked';
    case 'pending':
    case 'active':
      return 'active';
    default:
      return 'unknown';
  }
}

export function createClaudeWorkflowActivityTracker(params: Readonly<{
  backendId: string;
  agentId?: string;
  /**
   * Optional foreign-session guard. When provided and non-null, events whose source Claude session id
   * differs are rejected (mirrors the goal source's cross-session guard). Null/absent => accept all.
   */
  getCurrentClaudeSessionId?: () => string | null;
  /**
   * Report that a Claude-native shape this tracker folds is no longer readable.
   *
   * This tracker is the only reader that folds the WHOLE live stream, so it is where an undeclared
   * provider field going away becomes visible at all. Absent, the drift is simply not reported —
   * parsing is unchanged either way.
   */
  reportShapeDrift?: ClaudeWorkflowShapeDriftReporter;
}>): ClaudeWorkflowActivityTracker {
  const runs = new Map<string, MutableRun>();
  const runIdByWorkflowToolUseId = new Map<string, string>();
  const runIdByProviderRunId = new Map<string, string>();
  const runIdByChildToolUseId = new Map<string, string>();
  // Claude `task_updated` terminal events carry only `task_id` (no `tool_use_id`), so the run's
  // provider task id is learned from earlier lifecycle events that carry both and used to route.
  const runIdByTaskId = new Map<string, string>();
  const childToolUseIdByTaskId = new Map<string, {
    toolUseId?: string;
    background: boolean;
    liveInvocationAt?: number;
    terminalTimeKnown?: boolean;
    unroutedTerminal?: Readonly<{ fact: TaskLifecycleFact; updatedAt: number; historicalTimestampAvailable?: boolean }>;
  }>();
  const subagentToolUseIds = new Set<string>();
  const liveObservedRunIds = new Set<string>();
  /**
   * Subagents no `Workflow` run owns. They make no run; only their last status is kept, because a
   * resumed or settled native invocation is ordered against it.
   */
  const plainSubagents = new Map<string, Readonly<{ status: SessionWorkflowAgentStatusV1; updatedAt: number }>>();

  // Cache the last projected snapshot per run so revision bumps + change detection are stable.
  const lastSnapshotByRun = new Map<string, SessionWorkflowRunSnapshotV1>();

  function resolveGuardSessionId(): string | null {
    return params.getCurrentClaudeSessionId?.() ?? null;
  }

  function isForeignSource(sourceSessionId: string | undefined): boolean {
    const guard = resolveGuardSessionId();
    if (!guard) return false;
    if (!sourceSessionId) return false;
    return sourceSessionId !== guard;
  }

  function ensureRun(runId: string, init: Partial<MutableRun> & { title: string }): MutableRun {
    const existing = runs.get(runId);
    if (existing) return existing;
    const run: MutableRun = {
      runId,
      status: init.status ?? 'active',
      title: init.title,
      phasesByIndex: new Map(),
      agentsById: new Map(),
      agentIdByVendorRef: new Map(),
      agentOrder: [],
      journalAgentSpecs: [],
      journalSpecIndexByKey: new Map(),
      journalSpecIndexByAgentId: new Map(),
      nextJournalSpecIndex: 0,
      childToolUseIds: new Set(),
      updatedAt: init.updatedAt ?? 0,
      ...(init.workflowToolUseId ? { workflowToolUseId: init.workflowToolUseId } : {}),
      ...(init.sourceSessionId ? { sourceSessionId: init.sourceSessionId } : {}),
      ...(init.startedAt !== undefined ? { startedAt: init.startedAt } : {}),
    };
    runs.set(runId, run);
    return run;
  }

  function upsertPhase(run: MutableRun, index: number, title: string | undefined): void {
    const existing = run.phasesByIndex.get(index);
    if (existing) {
      // `phases[]` are authoritative: a present phase title is preserved; only fill when missing.
      if (title && !existing.title) existing.title = title;
      return;
    }
    run.phasesByIndex.set(index, {
      id: `phase:${index}`,
      index,
      ...(title ? { title } : {}),
    });
  }

  /**
   * Resolve the ONE roster row an incoming agent fact belongs to.
   *
   * Two sources are active at once on the journal-backed path and they name the same agent
   * differently: the live `task_progress` stream keys by POSITION (it can emit an agent before that
   * agent has a concrete id at all), while the sidecar journal keys by the concrete hex id. Left
   * alone that files `workflow-agent:1` BESIDE `ada15d97cdea9c7fd` — two rows, one agent, on every
   * agent of every journal-backed run.
   *
   * Whichever source named the agent FIRST owns the row identity, and the other name joins it as
   * `vendorRef`. The id is not rewritten, because this id is what `buildAgentActivityEntryId`
   * publishes into the agent-activity headline and what the client merges its local entries onto —
   * renaming a row that is already on screen would remount it and split its handle. Addressability
   * by either name is preserved separately, through `childToolUseIds` / `runIdByChildToolUseId`,
   * which already register both.
   */
  function resolveAgentRowId(run: MutableRun, id: string, vendorRef: string | undefined): string {
    if (run.agentsById.has(id)) return id;
    if (vendorRef) {
      const joined = run.agentIdByVendorRef.get(vendorRef);
      if (joined !== undefined && run.agentsById.has(joined)) return joined;
      if (run.agentsById.has(vendorRef)) return vendorRef;
    }
    return id;
  }

  function upsertAgent(run: MutableRun, agent: Readonly<{
    id: string;
    vendorRef?: string;
    sidechainId?: string;
    title: string;
    status: SessionWorkflowAgentStatusV1;
    attempt?: number;
    resumed?: true;
    parentId?: string;
    phaseIndex?: number;
    phaseTitle?: string;
    model?: string;
    summary?: string;
    resultPreview?: string;
    tokensUsed?: number;
    toolCalls?: number;
    timeUsedSeconds?: number;
    startedAt?: number;
    completedAt?: number;
    updatedAt: number;
  }>, rowId = resolveAgentRowId(run, agent.id, agent.vendorRef)): void {
    if (agent.phaseIndex !== undefined) upsertPhase(run, agent.phaseIndex, undefined);
    if (agent.vendorRef) run.agentIdByVendorRef.set(agent.vendorRef, rowId);
    const vendorRef = agent.vendorRef && agent.vendorRef !== rowId ? agent.vendorRef : undefined;
    const existing = run.agentsById.get(rowId);
    if (!existing) {
      const created: MutableAgent = {
        id: rowId,
        ...(vendorRef ? { vendorRef } : {}),
        ...(agent.sidechainId ? { sidechainId: agent.sidechainId } : {}),
        title: agent.title,
        status: agent.status,
        ...(agent.attempt !== undefined ? { attempt: agent.attempt } : {}),
        updatedAt: agent.updatedAt,
        ...(agent.parentId ? { parentId: agent.parentId } : {}),
        ...(agent.phaseIndex !== undefined ? { phaseIndex: agent.phaseIndex } : {}),
        ...(agent.phaseTitle ? { phaseTitle: agent.phaseTitle } : {}),
        ...(agent.model ? { model: agent.model } : {}),
        ...(agent.summary ? { summary: agent.summary } : {}),
        ...(agent.resultPreview ? { resultPreview: agent.resultPreview } : {}),
        ...(agent.tokensUsed !== undefined ? { tokensUsed: agent.tokensUsed } : {}),
        ...(agent.toolCalls !== undefined ? { toolCalls: agent.toolCalls } : {}),
        ...(agent.timeUsedSeconds !== undefined ? { timeUsedSeconds: agent.timeUsedSeconds } : {}),
        ...(agent.startedAt !== undefined ? { startedAt: agent.startedAt }
          : !isTerminalAgentStatus(agent.status) ? { startedAt: agent.updatedAt } : {}),
        ...(agent.completedAt !== undefined ? { completedAt: agent.completedAt }
          : isTerminalAgentStatus(agent.status) ? { completedAt: agent.updatedAt } : {}),
      };
      run.agentsById.set(rowId, created);
      run.agentOrder.push(rowId);
      return;
    }
    const existingAttempt = existing.attempt;
    const incomingAttempt = agent.attempt;
    const isNewAttempt = incomingAttempt !== undefined
      && (existingAttempt === undefined || incomingAttempt > existingAttempt);
    const shouldPreserveTerminalStatus = isTerminalAgentStatus(existing.status)
      && !isTerminalAgentStatus(agent.status)
      && !isNewAttempt
      && !agent.resumed;

    // Latest-wins merge for identity/detail fields; terminal status is sticky unless Claude reports
    // a strictly newer retry attempt. This suppresses stale progress replay after a done/failed row.
    existing.title = agent.title || existing.title;
    if (vendorRef) existing.vendorRef = vendorRef;
    if (agent.sidechainId) existing.sidechainId = agent.sidechainId;
    if (incomingAttempt !== undefined && (existingAttempt === undefined || incomingAttempt >= existingAttempt)) {
      existing.attempt = incomingAttempt;
    }
    if (!shouldPreserveTerminalStatus) {
      existing.status = agent.status;
      if ((isNewAttempt || agent.resumed) && !isTerminalAgentStatus(agent.status)) {
        delete existing.resultPreview;
        delete existing.summary;
        delete existing.completedAt;
      }
    }
    existing.updatedAt = agent.updatedAt;
    if (agent.parentId) existing.parentId = agent.parentId;
    if (agent.phaseIndex !== undefined) existing.phaseIndex = agent.phaseIndex;
    if (agent.phaseTitle) existing.phaseTitle = agent.phaseTitle;
    if (agent.model) existing.model = agent.model;
    if (agent.summary) existing.summary = agent.summary;
    if (agent.resultPreview) existing.resultPreview = agent.resultPreview;
    if (agent.tokensUsed !== undefined) existing.tokensUsed = agent.tokensUsed;
    if (agent.toolCalls !== undefined) existing.toolCalls = agent.toolCalls;
    if (agent.timeUsedSeconds !== undefined) existing.timeUsedSeconds = agent.timeUsedSeconds;
    if (agent.startedAt !== undefined) existing.startedAt = agent.startedAt;
    if (agent.completedAt !== undefined) existing.completedAt = agent.completedAt;
    else if (isTerminalAgentStatus(existing.status) && existing.completedAt === undefined) existing.completedAt = agent.updatedAt;
  }

  function applyWorkflowStart(fact: WorkflowStartFact, updatedAt: number): string | null {
    if (isForeignSource(fact.sourceSessionId)) return null;
    const correlatedRunId = runIdByWorkflowToolUseId.get(fact.workflowToolUseId)
      ?? fact.workflowToolUseId;
    const run = ensureRun(correlatedRunId, {
      title: fact.title,
      status: 'active',
      workflowToolUseId: fact.workflowToolUseId,
      ...(fact.sourceSessionId ? { sourceSessionId: fact.sourceSessionId } : {}),
      updatedAt,
      startedAt: updatedAt,
    });
    runIdByWorkflowToolUseId.set(fact.workflowToolUseId, run.runId);
    for (const phase of fact.phases ?? []) {
      upsertPhase(run, phase.index, phase.title);
    }
    if (fact.journalAgentSpecs?.length) {
      run.journalAgentSpecs = [...fact.journalAgentSpecs];
      run.journalSpecIndexByKey.clear();
      run.journalSpecIndexByAgentId.clear();
      run.nextJournalSpecIndex = 0;
    }
    run.updatedAt = updatedAt;
    return run.runId;
  }

  function applyWorkflowLaunch(
    fact: WorkflowLaunchFact,
    updatedAt: number,
    providerTaskActivities: ClaudeProviderTaskActivity[],
  ): string | null {
    if (isForeignSource(fact.sourceSessionId)) return null;
    const existingRunId = runIdByWorkflowToolUseId.get(fact.workflowToolUseId)
      ?? fact.workflowToolUseId;
    const existing = runs.get(existingRunId);
    if (!existing && !fact.confirmedLocalWorkflow) return null;
    let run = ensureRun(existingRunId, {
      title: fact.title ?? 'Workflow',
      status: 'active',
      workflowToolUseId: fact.workflowToolUseId,
      ...(fact.sourceSessionId ? { sourceSessionId: fact.sourceSessionId } : {}),
      updatedAt,
      startedAt: updatedAt,
    });
    runIdByWorkflowToolUseId.set(fact.workflowToolUseId, run.runId);

    if (fact.providerRunId) {
      const correlatedRunId = runIdByProviderRunId.get(fact.providerRunId);
      const correlatedRun = correlatedRunId ? runs.get(correlatedRunId) : undefined;
      if (correlatedRun && correlatedRun.runId !== run.runId) {
        const supersededRunId = run.runId;
        const priorProviderTaskId = correlatedRun.providerTaskId;
        const providerSessionId = correlatedRun.sourceSessionId ?? fact.sourceSessionId;
        if (priorProviderTaskId && priorProviderTaskId !== fact.taskId && providerSessionId) {
          providerTaskActivities.push({
            type: 'terminal',
            sessionId: providerSessionId,
            taskId: priorProviderTaskId,
          });
          runIdByTaskId.delete(priorProviderTaskId);
        }
        if (priorProviderTaskId && fact.taskId && priorProviderTaskId !== fact.taskId
          && isTerminalRunStatus(correlatedRun.status)) {
          correlatedRun.status = 'active';
          delete correlatedRun.completedAt;
          delete correlatedRun.statusReason;
          delete correlatedRun.reconciledCounts;
        }
        for (const [toolUseId, ownedRunId] of runIdByWorkflowToolUseId) {
          if (ownedRunId === supersededRunId) {
            runIdByWorkflowToolUseId.set(toolUseId, correlatedRun.runId);
          }
        }
        for (const [taskId, ownedRunId] of runIdByTaskId) {
          if (ownedRunId === supersededRunId) {
            runIdByTaskId.set(taskId, correlatedRun.runId);
          }
        }
        for (const [childToolUseId, ownedRunId] of runIdByChildToolUseId) {
          if (ownedRunId === supersededRunId) {
            runIdByChildToolUseId.set(childToolUseId, correlatedRun.runId);
          }
        }
        runs.delete(supersededRunId);
        lastSnapshotByRun.delete(supersededRunId);
        liveObservedRunIds.delete(supersededRunId);
        run = correlatedRun;
        runIdByWorkflowToolUseId.set(fact.workflowToolUseId, run.runId);
      }
      run.providerRunId = fact.providerRunId;
      runIdByProviderRunId.set(fact.providerRunId, run.runId);
    }
    if (fact.title) run.title = fact.title;
    if (fact.sourceSessionId && !run.sourceSessionId) run.sourceSessionId = fact.sourceSessionId;
    if (fact.taskId) {
      run.providerTaskId = fact.taskId;
      runIdByTaskId.set(fact.taskId, run.runId);
    }
    if (!isTerminalRunStatus(run.status)) run.status = 'active';
    run.updatedAt = updatedAt;
    const native = fact.taskId ? childToolUseIdByTaskId.get(fact.taskId) : undefined;
    if (native?.unroutedTerminal) {
      const terminal = native.unroutedTerminal;
      delete native.unroutedTerminal;
      applyTaskLifecycle(terminal.fact, terminal.updatedAt, providerTaskActivities, terminal);
    }
    return run.runId;
  }

  function applyTaskLifecycle(
    fact: TaskLifecycleFact,
    updatedAt: number,
    providerTaskActivities: ClaudeProviderTaskActivity[],
    context: Readonly<{ live?: boolean; authenticatedHook?: true; startupReplay?: true; receiptAvailable?: boolean; historicalTimestampAvailable?: boolean }>,
  ): string | null {
    if (isForeignSource(fact.sourceSessionId)) return null;
    const knownToolUseId = fact.toolUseId && (
      subagentToolUseIds.has(fact.toolUseId)
      || runIdByWorkflowToolUseId.has(fact.toolUseId)
      || runIdByChildToolUseId.has(fact.toolUseId)
      || runs.has(fact.toolUseId)
    ) ? fact.toolUseId : undefined;
    // Resumed-agent notifications can name the SendMessage invocation rather than the Agent
    // launch. That tool is not a child identity; the already correlated native task still is.
    const toolUseId = knownToolUseId
      ?? (fact.taskId ? childToolUseIdByTaskId.get(fact.taskId)?.toolUseId : undefined)
      ?? fact.toolUseId;
    const observedInvocation = fact.taskId ? childToolUseIdByTaskId.get(fact.taskId) : undefined;
    if (context.live === false && observedInvocation?.liveInvocationAt !== undefined
      && isTerminalRunStatus(runStatusFromSignal(fact.status))
      && (context.historicalTimestampAvailable === false || updatedAt <= observedInvocation.liveInvocationAt)) return null;
    if (fact.taskId && isTerminalRunStatus(runStatusFromSignal(fact.status)) && !fact.knownOnly
      && !knownToolUseId && !childToolUseIdByTaskId.get(fact.taskId)?.toolUseId && !runIdByTaskId.has(fact.taskId)) {
      // Trusted SDK/native delivery can settle while parent PostToolUse still awaits its ACK.
      // Keep that fact in the same native correlation record; it cannot synthesize a child.
      childToolUseIdByTaskId.set(fact.taskId, { background: false,
        unroutedTerminal: { fact, updatedAt, historicalTimestampAvailable: context.historicalTimestampAvailable } });
      return null;
    }
    if (toolUseId && subagentToolUseIds.has(toolUseId)) {
      if (fact.taskId) {
        const prior = childToolUseIdByTaskId.get(fact.taskId);
        childToolUseIdByTaskId.set(fact.taskId, { ...prior, toolUseId,
          background: prior?.background === true || fact.subtype === 'async-launch'
            || (fact.resumed === true && fact.knownOnly !== true),
          ...(isTerminalRunStatus(runStatusFromSignal(fact.status)) ? { terminalTimeKnown: context.historicalTimestampAvailable !== false } : {}) });
      }
      const plain = plainSubagents.get(toolUseId);
      const native = fact.taskId ? childToolUseIdByTaskId.get(fact.taskId) : undefined;
      if (native?.unroutedTerminal) {
        const terminal = native.unroutedTerminal;
        delete native.unroutedTerminal;
        return applyTaskLifecycle({ ...terminal.fact, toolUseId }, terminal.updatedAt, providerTaskActivities, terminal);
      }
      if (context.authenticatedHook && fact.subtype === 'async-launch' && fact.taskId && fact.sourceSessionId) {
        providerTaskActivities.push({ type: 'started', admission: 'launch',
          sessionId: fact.sourceSessionId, taskId: fact.taskId });
      }
      const owningRunId = runIdByChildToolUseId.get(toolUseId);
      const existing = plain ?? (owningRunId ? runs.get(owningRunId)?.agentsById.get(resolveAgentRowId(runs.get(owningRunId)!, toolUseId, toolUseId)) : undefined);
      if (fact.resumed && existing) {
        const terminal = isTerminalAgentStatus(existing.status);
        if (context.startupReplay && terminal && native?.terminalTimeKnown !== false && context.receiptAvailable !== false && updatedAt < existing.updatedAt) return null;
        // Startup receipts and native history use the existing wall-clock convention. A tie or
        // unavailable receipt cannot identify which invocation owns the terminal outcome.
        const ambiguous = context.startupReplay === true
          && (context.receiptAvailable === false || (terminal && (native?.terminalTimeKnown === false || updatedAt === existing.updatedAt)));
        if (context.startupReplay && existing.status === 'active' && native?.liveInvocationAt !== undefined
          && (context.receiptAvailable === false || updatedAt <= native.liveInvocationAt)) return null;
        if (context.authenticatedHook && native?.background && fact.taskId && fact.sourceSessionId) {
          providerTaskActivities.push({ type: 'started', admission: 'resume',
            sessionId: fact.sourceSessionId, taskId: fact.taskId,
            ...(ambiguous ? { confirmsActivity: false as const } : {}) });
          if (!ambiguous) native.liveInvocationAt = updatedAt;
        }
        if (plain) {
          plainSubagents.set(toolUseId, { status: ambiguous ? 'unknown' : 'active', updatedAt });
        } else if (ambiguous && owningRunId) {
          const owner = runs.get(owningRunId)!;
          const child = owner.agentsById.get(resolveAgentRowId(owner, toolUseId, toolUseId))!;
          upsertAgent(owner, { id: child.id, title: child.title, status: 'unknown', resumed: true, updatedAt });
          owner.updatedAt = updatedAt;
          return owner.runId;
        }
      }
      if (plain) {
        if (isTerminalRunStatus(runStatusFromSignal(fact.status))) {
          plainSubagents.set(toolUseId, { status: fact.status, updatedAt });
        }
        return null;
      }
    }
    // Route to an explicit Workflow run if the tool-use id names one, else to a child's owning run,
    // else via the run's learned provider task id (terminal `task_updated` carries only `task_id`).
    let run: MutableRun | undefined;
    if (toolUseId) {
      const workflowRunId = runIdByWorkflowToolUseId.get(toolUseId);
      run = workflowRunId ? runs.get(workflowRunId) : runs.get(toolUseId);
      if (!run) {
        const childRunId = runIdByChildToolUseId.get(toolUseId);
        if (childRunId) run = runs.get(childRunId);
      }
    }
    if (!run && fact.taskId) {
      const taskRunId = runIdByTaskId.get(fact.taskId);
      if (taskRunId) run = runs.get(taskRunId);
    }
    if (!run) return null;
    if (
      fact.taskId
      && run.providerTaskId
      && fact.taskId !== run.providerTaskId
      && !runIdByTaskId.has(fact.taskId)
      && !childToolUseIdByTaskId.has(fact.taskId)
    ) {
      return null;
    }

    // A lifecycle event addressed to a CHILD agent's tool-use id closes that agent, never the run.
    // Without this, one failed subagent inside a fan-out marked the whole run failed.
    if (
      toolUseId
      && toolUseId !== run.runId
      && toolUseId !== run.workflowToolUseId
      && runIdByChildToolUseId.get(toolUseId) === run.runId
      && run.agentsById.has(resolveAgentRowId(run, toolUseId, toolUseId))
    ) {
      const childStatus = runStatusFromSignal(fact.status);
      if (!isTerminalRunStatus(childStatus)) {
        if (fact.resumed) {
          const child = run.agentsById.get(resolveAgentRowId(run, toolUseId, toolUseId));
          if (child) {
            upsertAgent(run, { id: child.id, title: child.title, status: 'active', resumed: true, updatedAt });
            run.updatedAt = updatedAt;
          }
        }
        return run.runId;
      }
      applyChildAgentTerminal(run, {
        agentId: resolveAgentRowId(run, toolUseId, toolUseId),
        status: fact.status === 'unknown' ? 'unknown' : fact.status,
        updatedAt,
        ...(fact.summary ? { summary: fact.summary } : {}),
        ...(fact.resultPreview ? { resultPreview: fact.resultPreview } : {}),
        ...(fact.completedAt !== undefined ? { completedAt: fact.completedAt } : {}),
        ...(fact.usage.timeUsedSeconds !== undefined ? { timeUsedSeconds: fact.usage.timeUsedSeconds } : {}),
      });
      return run.runId;
    }

    // Learn the run's provider task id so a later id-only terminal event can route back to it.
    if (fact.taskId) {
      run.providerTaskId = fact.taskId;
      runIdByTaskId.set(fact.taskId, run.runId);
    }

    run.updatedAt = updatedAt;
    if (fact.sourceSessionId && !run.sourceSessionId) run.sourceSessionId = fact.sourceSessionId;
    if (fact.usage.tokensUsed !== undefined) run.tokensUsed = fact.usage.tokensUsed;
    if (fact.usage.toolCalls !== undefined) run.toolCalls = fact.usage.toolCalls;
    if (fact.usage.timeUsedSeconds !== undefined) run.timeUsedSeconds = fact.usage.timeUsedSeconds;
    if (fact.startedAt !== undefined && run.startedAt === undefined) run.startedAt = fact.startedAt;
    if (fact.completedAt !== undefined) run.completedAt = fact.completedAt;

    // Workflow phase/agent rows are the canonical Dynamic Workflow structure.
    for (const entry of fact.workflowProgress ?? []) {
      if (entry.kind === 'phase') {
        upsertPhase(run, entry.index, entry.title);
        continue;
      }
      applyWorkflowProgressAgent(run, entry, updatedAt);
    }

    // Whole-run status: a terminal lifecycle event closes the run; otherwise it stays active.
    const priorStatus = run.status;
    const runSignal = runStatusFromSignal(fact.status);
    if (isTerminalRunStatus(runSignal)) {
      run.status = runSignal;
      delete run.statusReason;
      delete run.reconciledCounts;
    } else if (!isTerminalRunStatus(run.status)) {
      run.status = runSignal === 'unknown' ? run.status : runSignal;
    }
    if (!isTerminalRunStatus(priorStatus) && isTerminalRunStatus(run.status)) {
      terminalizeRunAgents(run, updatedAt);
    }
    if (
      !isTerminalRunStatus(priorStatus)
      && isTerminalRunStatus(run.status)
      && run.sourceSessionId
      && run.providerTaskId
    ) {
      providerTaskActivities.push({
        type: 'terminal',
        terminalStatus: run.status === 'complete'
          ? 'completed'
          : run.status === 'failed'
            ? 'failed'
            : 'stopped',
        sessionId: run.sourceSessionId,
        taskId: run.providerTaskId,
      });
    }
    return run.runId;
  }

  function applyWorkflowProgressAgent(run: MutableRun, entry: WorkflowProgressAgentFact, updatedAt: number): void {
    plainSubagents.delete(entry.id);
    upsertAgent(run, {
      id: entry.id,
      ...(entry.vendorRef ? { vendorRef: entry.vendorRef } : {}),
      title: entry.title,
      status: entry.status,
      ...(entry.attempt !== undefined ? { attempt: entry.attempt } : {}),
      updatedAt,
      ...(entry.phaseIndex !== undefined ? { phaseIndex: entry.phaseIndex } : {}),
      ...(entry.phaseTitle ? { phaseTitle: entry.phaseTitle } : {}),
      ...(entry.model ? { model: entry.model } : {}),
      ...(entry.resultPreview ? { resultPreview: entry.resultPreview } : {}),
      ...(entry.tokensUsed !== undefined ? { tokensUsed: entry.tokensUsed } : {}),
      ...(entry.toolCalls !== undefined ? { toolCalls: entry.toolCalls } : {}),
      ...(entry.timeUsedSeconds !== undefined ? { timeUsedSeconds: entry.timeUsedSeconds } : {}),
    });
    run.childToolUseIds.add(entry.id);
    if (entry.vendorRef) run.childToolUseIds.add(entry.vendorRef);
    runIdByChildToolUseId.set(entry.id, run.runId);
    if (entry.vendorRef) runIdByChildToolUseId.set(entry.vendorRef, run.runId);
  }

  function resolveJournalPhaseIndex(run: MutableRun, phaseTitle: string | undefined): number | undefined {
    if (phaseTitle) {
      const normalized = phaseTitle.toLocaleLowerCase();
      for (const phase of run.phasesByIndex.values()) {
        if (phase.title?.toLocaleLowerCase() === normalized) return phase.index;
      }
      const nextIndex = Math.max(0, ...[...run.phasesByIndex.keys()]) + 1;
      upsertPhase(run, nextIndex, phaseTitle);
      return nextIndex;
    }
    if (run.phasesByIndex.size === 1) {
      return [...run.phasesByIndex.keys()][0];
    }
    return undefined;
  }

  function resolveJournalSpec(run: MutableRun, fact: WorkflowJournalFact): WorkflowJournalAgentSpecFact | undefined {
    if (fact.journalKey) {
      const existingIndex = run.journalSpecIndexByKey.get(fact.journalKey);
      if (existingIndex !== undefined) return run.journalAgentSpecs[existingIndex];
    }
    const existingAgentIndex = run.journalSpecIndexByAgentId.get(fact.agentId);
    if (existingAgentIndex !== undefined) {
      if (fact.journalKey) run.journalSpecIndexByKey.set(fact.journalKey, existingAgentIndex);
      return run.journalAgentSpecs[existingAgentIndex];
    }

    const assignedIndexes = new Set([...run.journalSpecIndexByKey.values(), ...run.journalSpecIndexByAgentId.values()]);
    const titleNormalized = fact.title.toLocaleLowerCase();
    const matchingIndex = run.journalAgentSpecs.findIndex((spec, index) => {
      if (assignedIndexes.has(index)) return false;
      return spec.label.toLocaleLowerCase() === titleNormalized;
    });
    const index = matchingIndex >= 0 ? matchingIndex : run.nextJournalSpecIndex;
    const spec = run.journalAgentSpecs[index];
    if (!spec) return undefined;
    if (matchingIndex < 0) run.nextJournalSpecIndex = index + 1;
    if (fact.journalKey) run.journalSpecIndexByKey.set(fact.journalKey, index);
    run.journalSpecIndexByAgentId.set(fact.agentId, index);
    return spec;
  }

  /**
   * Apply the run's durable record: the same structure the live stream reports, from the artifact
   * that outlived the process.
   *
   * Never synthesizes a run — the record is discovered from a run we already observed launching —
   * and never restates the run's ending: the record is written at terminal state, so a run whose
   * outcome the transcript already decided keeps it. Only phases and agents are filled in.
   *
   * The record's agents reach the SAME rows the journal filed: it carries both `index` and
   * `agentId`, and `resolveAgentRowId` joins on the second whichever name the row already answers
   * to.
   */
  function applyWorkflowRunRecord(fact: WorkflowRunRecordFact, updatedAt: number): string | null {
    if (isForeignSource(fact.sourceSessionId)) return null;
    const workflowRunId = runIdByWorkflowToolUseId.get(fact.workflowToolUseId) ?? fact.workflowToolUseId;
    const run = runs.get(workflowRunId);
    if (!run) return null;
    if (fact.sourceSessionId && !run.sourceSessionId) run.sourceSessionId = fact.sourceSessionId;
    for (const entry of fact.workflowProgress) {
      if (entry.kind === 'phase') {
        upsertPhase(run, entry.index, entry.title);
        continue;
      }
      applyWorkflowProgressAgent(run, entry, updatedAt);
    }
    run.updatedAt = updatedAt;
    return run.runId;
  }

  function applyWorkflowJournal(fact: WorkflowJournalFact, updatedAt: number): string | null {
    if (isForeignSource(fact.sourceSessionId)) return null;
    const workflowRunId = runIdByWorkflowToolUseId.get(fact.workflowToolUseId)
      ?? fact.workflowToolUseId;
    const run = runs.get(workflowRunId);
    if (!run) return null;
    if (fact.sourceSessionId && !run.sourceSessionId) run.sourceSessionId = fact.sourceSessionId;
    const journalSpec = resolveJournalSpec(run, fact);
    const rowId = resolveAgentRowId(run, fact.agentId, fact.agentId);
    const hasCurrentPhase = run.agentsById.get(rowId)?.phaseIndex !== undefined;
    const phaseTitle = fact.phaseTitle ?? (hasCurrentPhase ? undefined : journalSpec?.phaseTitle);
    const phaseIndex = !phaseTitle && hasCurrentPhase ? undefined : resolveJournalPhaseIndex(run, phaseTitle);
    upsertAgent(run, {
      id: fact.agentId,
      // The journal's own key IS the concrete id, so it is also the join key: if the live stream
      // already filed this agent by position, the row is found rather than duplicated.
      vendorRef: fact.agentId,
      title: fact.title === fact.agentId ? journalSpec?.label ?? fact.title : fact.title,
      status: fact.status,
      updatedAt,
      parentId: fact.workflowToolUseId,
      ...(phaseIndex !== undefined ? { phaseIndex } : {}),
      ...(phaseTitle ? { phaseTitle } : {}),
      ...(fact.summary ? { summary: fact.summary } : {}),
      ...(fact.resultPreview ? { resultPreview: fact.resultPreview } : {}),
    }, rowId);
    run.childToolUseIds.add(fact.agentId);
    runIdByChildToolUseId.set(fact.agentId, run.runId);
    run.updatedAt = updatedAt;
    return run.runId;
  }

  function applySubagentStart(fact: SubagentStartFact, updatedAt: number): string | null {
    if (isForeignSource(fact.sourceSessionId)) return null;
    subagentToolUseIds.add(fact.toolUseId);
    // A child whose parent is a known Workflow run attaches there.
    if (fact.parentToolUseId) {
      const parentRunId = runIdByWorkflowToolUseId.get(fact.parentToolUseId)
        ?? fact.parentToolUseId;
      const parentRun = runs.get(parentRunId);
      if (parentRun) {
        plainSubagents.delete(fact.toolUseId);
        upsertAgent(parentRun, {
          id: fact.toolUseId,
          title: fact.title,
          status: 'active',
          updatedAt,
          parentId: fact.parentToolUseId,
        });
        parentRun.childToolUseIds.add(fact.toolUseId);
        runIdByChildToolUseId.set(fact.toolUseId, parentRun.runId);
        parentRun.updatedAt = updatedAt;
        return parentRun.runId;
      }
    }

    // A duplicate start must not reopen a plain subagent whose outcome is already known.
    if (!plainSubagents.has(fact.toolUseId)) {
      plainSubagents.set(fact.toolUseId, { status: 'active', updatedAt });
    }
    return null;
  }

  /**
   * A plain subagent's `Task` tool_result — the only terminal evidence a SYNCHRONOUS subagent emits.
   *
   * Applied strictly to tool-use ids already observed as `subagent-start`, so a `Read`/`Bash` result
   * (which parses identically) can never close an agent. Success and error results close only
   * their correlated child; the explicit parent owns its separate workflow lifecycle.
   */
  function applySubagentResult(fact: SubagentResultFact, updatedAt: number): string | null {
    if (isForeignSource(fact.sourceSessionId)) return null;

    if (plainSubagents.has(fact.toolUseId)) {
      plainSubagents.set(fact.toolUseId, { status: fact.status, updatedAt });
      return null;
    }

    const runId = runIdByChildToolUseId.get(fact.toolUseId);
    if (!runId) return null;
    const run = runs.get(runId);
    if (!run?.agentsById.has(fact.toolUseId)) return null;

    applyChildAgentTerminal(run, {
      agentId: fact.toolUseId,
      status: fact.status,
      updatedAt,
      ...(fact.resultPreview ? { resultPreview: fact.resultPreview } : {}),
      ...(fact.timeUsedSeconds !== undefined ? { timeUsedSeconds: fact.timeUsedSeconds } : {}),
    });
    return run.runId;
  }

  /**
   * Close ONE agent inside a run. A child's outcome never decides its parent run's status: that is
   * owned by the run's own workflow lifecycle events.
   */
  function applyChildAgentTerminal(run: MutableRun, params: Readonly<{
    agentId: string;
    status: SessionWorkflowAgentStatusV1;
    updatedAt: number;
    summary?: string;
    resultPreview?: string;
    completedAt?: number;
    timeUsedSeconds?: number;
  }>): void {
    const existing = run.agentsById.get(params.agentId);
    upsertAgent(run, {
      id: params.agentId,
      title: existing?.title ?? params.agentId,
      status: params.status,
      updatedAt: params.updatedAt,
      ...(params.summary ? { summary: params.summary } : {}),
      ...(params.resultPreview ? { resultPreview: params.resultPreview } : {}),
      ...(params.completedAt !== undefined ? { completedAt: params.completedAt } : {}),
      ...(params.timeUsedSeconds !== undefined ? { timeUsedSeconds: params.timeUsedSeconds } : {}),
    });
    run.updatedAt = params.updatedAt;
  }

  function projectPhases(run: MutableRun, agents: readonly SessionWorkflowAgentSnapshotV1[]): SessionWorkflowPhaseSnapshotV1[] {
    const agentIdsByPhase = new Map<number, string[]>();
    for (const agent of agents) {
      if (agent.phaseIndex === undefined) continue;
      const members = agentIdsByPhase.get(agent.phaseIndex);
      if (members) members.push(agent.id);
      else agentIdsByPhase.set(agent.phaseIndex, [agent.id]);
    }
    return [...run.phasesByIndex.values()]
      .sort((a, b) => a.index - b.index)
      .map((phase) => ({
        id: phase.id,
        order: phase.index,
        agentIds: agentIdsByPhase.get(phase.index) ?? [],
        ...(phase.title ? { title: phase.title } : {}),
      }));
  }

  function projectAgentTitle(title: string): string {
    if (title.length <= SESSION_WORKFLOW_RUN_SNAPSHOT_TITLE_MAX) return title;

    let codePoints = 0;
    let end = 0;
    for (const character of title) {
      if (codePoints === SESSION_WORKFLOW_RUN_SNAPSHOT_TITLE_MAX) return title.slice(0, end);
      codePoints += 1;
      end += character.length;
    }
    return title;
  }

  function projectAgents(run: MutableRun): SessionWorkflowAgentSnapshotV1[] {
    return run.agentOrder
      .map((id) => run.agentsById.get(id))
      .filter((agent): agent is MutableAgent => agent !== undefined)
      .map((agent) => ({
        id: agent.id,
        ...(agent.vendorRef ? { vendorRef: agent.vendorRef } : {}),
        ...(agent.sidechainId ? { sidechainId: agent.sidechainId } : {}),
        title: projectAgentTitle(agent.title),
        status: agent.status,
        updatedAt: agent.updatedAt,
        ...(agent.parentId ? { parentId: agent.parentId } : {}),
        ...(agent.phaseIndex !== undefined ? { phaseIndex: agent.phaseIndex } : {}),
        ...(agent.phaseTitle ? { phaseTitle: agent.phaseTitle } : {}),
        ...(agent.model ? { model: agent.model } : {}),
        ...(agent.summary ? { summary: agent.summary } : {}),
        ...(agent.resultPreview ? { resultPreview: agent.resultPreview } : {}),
        ...(agent.tokensUsed !== undefined ? { tokensUsed: agent.tokensUsed } : {}),
        ...(agent.toolCalls !== undefined ? { toolCalls: agent.toolCalls } : {}),
        ...(agent.timeUsedSeconds !== undefined ? { timeUsedSeconds: agent.timeUsedSeconds } : {}),
        ...(agent.startedAt !== undefined ? { startedAt: agent.startedAt } : {}),
        ...(agent.completedAt !== undefined ? { completedAt: agent.completedAt } : {}),
      }));
  }

  function countAgents(agents: readonly SessionWorkflowAgentSnapshotV1[], status: SessionWorkflowAgentStatusV1): number {
    return agents.reduce((acc, agent) => (agent.status === status ? acc + 1 : acc), 0);
  }

  /**
   * Project the mutable run into an unpublished snapshot and report material change vs the last
   * projection. The publisher overwrites the placeholder recordRevision with the committed value.
   */
  function projectRun(run: MutableRun): { snapshot: SessionWorkflowRunSnapshotV1; material: boolean } {
    const agents = projectAgents(run);
    const phases = projectPhases(run, agents);
    const previous = lastSnapshotByRun.get(run.runId);

    const completedAgents = run.reconciledCounts?.completedAgents ?? countAgents(agents, 'complete');
    const failedAgents = run.reconciledCounts?.failedAgents ?? countAgents(agents, 'failed');
    const blockedAgents = run.reconciledCounts?.blockedAgents ?? countAgents(agents, 'blocked');
    const cancelledAgents = countAgents(agents, 'cancelled');

    const base: SessionWorkflowRunSnapshotV1 = {
      v: 1,
      projectionVersion: SESSION_WORKFLOW_RUN_SNAPSHOT_PROJECTION_VERSION,
      runId: run.runId,
      backendId: params.backendId,
      title: run.title,
      status: run.status,
      ...(run.statusReason ? { statusReason: run.statusReason } : {}),
      recordRevision: '0',
      updatedAt: run.updatedAt,
      totalAgents: run.reconciledCounts?.totalAgents ?? agents.length,
      completedAgents,
      phases,
      agents,
      ...(params.agentId ? { agentId: params.agentId } : {}),
      ...(run.workflowToolUseId ? { workflowToolUseId: run.workflowToolUseId } : {}),
      ...(run.sourceSessionId ? { sourceSessionId: run.sourceSessionId } : {}),
      ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
      ...(run.completedAt !== undefined ? { completedAt: run.completedAt } : {}),
      ...(failedAgents > 0 ? { failedAgents } : {}),
      ...(blockedAgents > 0 ? { blockedAgents } : {}),
      ...(cancelledAgents > 0 ? { cancelledAgents } : {}),
      ...(run.tokensUsed !== undefined ? { tokensUsed: run.tokensUsed } : {}),
      ...(run.toolCalls !== undefined ? { toolCalls: run.toolCalls } : {}),
      ...(run.timeUsedSeconds !== undefined ? { timeUsedSeconds: run.timeUsedSeconds } : {}),
    };

    const material = isWorkflowRunSnapshotMaterialChange(previous, base);
    if (material) {
      lastSnapshotByRun.set(run.runId, base);
    }
    return { snapshot: base, material };
  }

  function reconcileInterruptedRunFromHeadline(
    seed: WorkflowInterruptedRunSeed,
    reconcileParams: Readonly<{ updatedAt: number }>,
  ): WorkflowActivityObservation {
    const aliasedRunId = runIdByWorkflowToolUseId.get(seed.workflowToolUseId ?? seed.runId);
    if (aliasedRunId && aliasedRunId !== seed.runId) {
      return {
        changedRunIds: [seed.runId],
        startedRunIds: [],
        terminalRunIds: [],
        statusChangedRunIds: [],
      };
    }
    const existing = runs.get(seed.runId);
    if (existing && liveObservedRunIds.has(seed.runId)) {
      return { changedRunIds: [], startedRunIds: [], terminalRunIds: [], statusChangedRunIds: [] };
    }
    if (existing && isTerminalRunStatus(existing.status)) {
      // A finished run can still owe the roster rows: the previous process published agents that
      // never reported, and this process rebuilt the run from a transcript that closed it without
      // ever naming them. They are re-attached here so the republish REPLACES those rows rather
      // than leaving the metadata roster's copy of them spinning.
      materializeInterruptedAgents(existing, seed, reconcileParams.updatedAt);
      projectRun(existing);
      return {
        changedRunIds: [existing.runId],
        startedRunIds: [],
        terminalRunIds: [existing.runId],
        statusChangedRunIds: [existing.runId],
      };
    }
    const reconciledRunStatus = seed.runTerminalStatus ?? 'stopped';
    const run = existing ?? ensureRun(seed.runId, {
      title: seed.title,
      status: reconciledRunStatus,
      ...(seed.workflowToolUseId ? { workflowToolUseId: seed.workflowToolUseId } : {}),
      updatedAt: reconcileParams.updatedAt,
      startedAt: reconcileParams.updatedAt,
    });
    run.status = reconciledRunStatus;
    if (seed.runTerminalStatus) delete run.statusReason;
    else run.statusReason = 'interrupted';
    run.completedAt = reconcileParams.updatedAt;
    run.updatedAt = reconcileParams.updatedAt;
    // Attached BEFORE the sweep, so the agents the previous process left running are resolved by the
    // same rule as any other agent inside a finished run instead of quietly vanishing from the
    // roster.
    materializeInterruptedAgents(run, seed, reconcileParams.updatedAt);
    // The run is resolved, so its agents are too. Without this a run rebuilt by transcript replay
    // publishes `active` agents underneath a `stopped` run — one card contradicting itself.
    terminalizeRunAgents(run, reconcileParams.updatedAt);
    if (run.agentsById.size === 0) {
      run.reconciledCounts = {
        totalAgents: seed.totalAgents,
        completedAgents: seed.completedAgents,
        ...(seed.failedAgents !== undefined ? { failedAgents: seed.failedAgents } : {}),
        ...(seed.blockedAgents !== undefined ? { blockedAgents: seed.blockedAgents } : {}),
      };
    }
    projectRun(run);

    return {
      changedRunIds: [run.runId],
      startedRunIds: [],
      terminalRunIds: [run.runId],
      statusChangedRunIds: [run.runId],
    };
  }

  /**
   * Re-attach the agents a dead process published as running but this process never observed.
   *
   * The counterpart to `terminalizeRunAgents`, and the reason crash recovery can reach an
   * agent-scoped surface at all. A restarted process rebuilds a run from evidence that outlived it —
   * a transcript, or a headline seed — and that evidence names agents only when it happens to.
   * Everything else the previous process had already published about them lives in the roster it
   * left behind, and the seed carries it back so those rows are REPLACED with a truthful ending
   * instead of either spinning forever or disappearing from the session's history.
   *
   * Only agents this process has no record of are added: an agent already held here has been
   * observed by something with better evidence than a headline, and the sweep resolves it.
   */
  function materializeInterruptedAgents(
    run: MutableRun,
    seed: WorkflowInterruptedRunSeed,
    updatedAt: number,
  ): void {
    let touched = false;
    for (const orphan of seed.orphanAgents ?? []) {
      if (run.agentsById.has(orphan.agentId)) continue;
      upsertAgent(run, {
        id: orphan.agentId,
        title: orphan.title,
        ...(orphan.sidechainId ? { sidechainId: orphan.sidechainId } : {}),
        status: 'cancelled',
        // The agent's own last evidence, not the moment recovery ran: stamping the sweep clock here
        // would inflate every rebuilt row's elapsed time by however long the session was down.
        updatedAt: orphan.updatedAt,
        completedAt: orphan.updatedAt,
        ...(run.workflowToolUseId ? { parentId: run.workflowToolUseId } : {}),
        ...(orphan.startedAt !== undefined ? { startedAt: orphan.startedAt } : {}),
      });
      run.childToolUseIds.add(orphan.agentId);
      runIdByChildToolUseId.set(orphan.agentId, run.runId);
      touched = true;
    }
    if (touched) run.updatedAt = updatedAt;
  }

  /**
   * Resolve one run's still-running agents because the process that owned them is going away.
   *
   * `cancelled`, never `failed`: the agents did not fail, their host went away. A completion instant
   * that was never observed is dated at the agent's last observed instant rather than at the sweep's
   * — the teardown proves the agent stopped, not when it stopped doing work.
   */
  function terminalizeRunAgents(run: MutableRun, updatedAt: number): boolean {
    let touched = false;
    for (const agent of run.agentsById.values()) {
      if (isTerminalAgentStatus(agent.status)) continue;
      agent.status = 'cancelled';
      if (agent.completedAt === undefined) agent.completedAt = agent.updatedAt;
      agent.updatedAt = updatedAt;
      touched = true;
    }
    return touched;
  }

  function finalizeInterruptedActivityOnShutdown(
    finalizeParams: Readonly<{ updatedAt: number }>,
  ): WorkflowActivityObservation {
    const changedRunIds: string[] = [];
    const terminalRunIds: string[] = [];
    const statusChangedRunIds: string[] = [];

    for (const run of runs.values()) {
      const priorStatus = run.status;
      // A run that already terminalized normally has nothing left here; what this still catches is
      // an agent whose journal `started` landed during the follower's post-completion grace drain.
      let touched = terminalizeRunAgents(run, finalizeParams.updatedAt);

      if (!isTerminalRunStatus(run.status)) {
        run.status = 'stopped';
        run.statusReason = 'interrupted';
        run.completedAt = finalizeParams.updatedAt;
        touched = true;
      }

      if (!touched) continue;
      run.updatedAt = finalizeParams.updatedAt;
      const { material } = projectRun(run);
      if (material) changedRunIds.push(run.runId);
      if (run.status !== priorStatus) {
        statusChangedRunIds.push(run.runId);
        if (isTerminalRunStatus(run.status)) terminalRunIds.push(run.runId);
      }
    }

    return { changedRunIds, startedRunIds: [], terminalRunIds, statusChangedRunIds };
  }

  function observe(
    value: unknown,
    observeParams: Readonly<{ updatedAt: number; live?: boolean; authenticatedHook?: true; startupReplay?: true; receiptAvailable?: boolean; historicalTimestampAvailable?: boolean }>,
  ): WorkflowActivityObservation {
    const facts = parseClaudeWorkflowFacts(value, params.reportShapeDrift, (toolUseId) => subagentToolUseIds.has(toolUseId));
    if (facts.length === 0) {
      return { changedRunIds: [], startedRunIds: [], terminalRunIds: [], statusChangedRunIds: [] };
    }

    const priorRunIds = new Set(runs.keys());
    const priorStatusByRun = new Map<string, SessionWorkflowRunStatusV1>();
    for (const [runId, run] of runs) priorStatusByRun.set(runId, run.status);

    const touchedRunIds = new Set<string>();
    const providerTaskActivities: ClaudeProviderTaskActivity[] = [];
    for (const fact of facts) {
      let touchedRunId: string | null = null;
      if (fact.kind === 'workflow-start') {
        touchedRunId = applyWorkflowStart(fact, observeParams.updatedAt);
      } else if (fact.kind === 'workflow-launch') {
        touchedRunId = applyWorkflowLaunch(fact, observeParams.updatedAt, providerTaskActivities);
      } else if (fact.kind === 'task-lifecycle') {
        touchedRunId = applyTaskLifecycle(fact, observeParams.updatedAt, providerTaskActivities, observeParams);
      } else if (fact.kind === 'workflow-run-record') {
        touchedRunId = applyWorkflowRunRecord(fact, observeParams.updatedAt);
      } else if (fact.kind === 'workflow-journal') {
        touchedRunId = applyWorkflowJournal(fact, observeParams.updatedAt);
      } else if (fact.kind === 'subagent-result') {
        touchedRunId = applySubagentResult(fact, observeParams.updatedAt);
      } else {
        touchedRunId = applySubagentStart(fact, observeParams.updatedAt);
      }
      if (touchedRunId) {
        touchedRunIds.add(touchedRunId);
        if (observeParams.live !== false) liveObservedRunIds.add(touchedRunId);
      }
    }
    if (touchedRunIds.size === 0) {
      return { changedRunIds: [], startedRunIds: [], terminalRunIds: [], statusChangedRunIds: [],
        ...(providerTaskActivities.length > 0 ? { providerTaskActivities } : {}) };
    }

    const changedRunIds: string[] = [];
    const startedRunIds: string[] = [];
    const terminalRunIds: string[] = [];
    const statusChangedRunIds: string[] = [];

    for (const runId of touchedRunIds) {
      const run = runs.get(runId);
      if (!run) continue;
      const { material } = projectRun(run);
      const isNewRun = !priorRunIds.has(runId);
      if (material || isNewRun) changedRunIds.push(runId);
      if (isNewRun) startedRunIds.push(runId);
      const priorStatus = priorStatusByRun.get(runId);
      if (priorStatus !== undefined && priorStatus !== run.status) statusChangedRunIds.push(runId);
      if (isTerminalRunStatus(run.status) && (isNewRun || priorStatus !== run.status)) {
        terminalRunIds.push(runId);
      }
    }
    for (const priorRunId of priorRunIds) {
      if (!runs.has(priorRunId) && !changedRunIds.includes(priorRunId)) {
        changedRunIds.push(priorRunId);
      }
    }

    return {
      changedRunIds,
      startedRunIds,
      terminalRunIds,
      statusChangedRunIds,
      ...(providerTaskActivities.length > 0 ? { providerTaskActivities } : {}),
    };
  }

  function getRunSnapshot(runId: string): SessionWorkflowRunSnapshotV1 | null {
    const run = runs.get(runId);
    if (!run) return null;
    return lastSnapshotByRun.get(runId) ?? projectRun(run).snapshot;
  }

  function getRunSnapshotMap(): ReadonlyMap<string, SessionWorkflowRunSnapshotV1> {
    const map = new Map<string, SessionWorkflowRunSnapshotV1>();
    for (const runId of runs.keys()) {
      const snapshot = getRunSnapshot(runId);
      if (snapshot) map.set(runId, snapshot);
    }
    return map;
  }

  function getWorkflowOwnedAgentToolUseIds(): ReadonlySet<string> {
    const owned = new Set<string>();
    for (const run of runs.values()) {
      for (const childId of run.childToolUseIds) owned.add(childId);
    }
    return owned;
  }

  return {
    observe,
    reconcileInterruptedRunFromHeadline,
    finalizeInterruptedActivityOnShutdown,
    getRunSnapshot,
    getRunSnapshotMap,
    getWorkflowOwnedAgentToolUseIds,
  };
}
