import { readNonBlankOpaqueIdentifier } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentAcpCompletionEvidenceOutcome,
  AgentAcpProviderTurnSink,
  AgentAcpProviderTurnSourceFactory,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { isAntigravityCliAtLeast, readAntigravityCliVersion } from '../install/cliReleases.js';
import { createAntigravityTranscriptModelReader } from './subagents/brainRecords.js';
import type { AntigravitySubagentWork } from './subagents/subagentWork.js';

type Update = Readonly<Record<string, unknown>>;
type ToolState = Readonly<{ status: unknown; kind: unknown; canDetach: boolean }>;
type ToolCalls = Map<string, ToolState>;

type Continuation = {
  sink: AgentAcpProviderTurnSink;
  tools: ToolCalls;
  sawAssistantOutput: boolean;
  pendingFinish: object | null;
  settle?: ReturnType<typeof setTimeout>;
  stall?: ReturnType<typeof setTimeout>;
  /** Whether a working subagent alone has already held this continuation past its stall deadline. */
  heldBySubagents?: boolean;
};

const progressUpdates = new Set<unknown>([
  'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan', 'user_message_chunk',
]);
const isTerminal = (status: unknown) => status === 'completed' || status === 'failed' || status === 'cancelled';
const toolId = (update: Update) => update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update'
  ? readNonBlankOpaqueIdentifier(update.toolCallId) : null;

function observeCall(tools: ToolCalls, id: string, update: Update, legacyWaitCanDetach: boolean): void {
  const previous = tools.get(id);
  if (isTerminal(previous?.status)) return;
  const kind = update.kind ?? previous?.kind;
  const raw = update.rawInput;
  const input = kind === 'execute' && raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown> : null;
  const wait = input?.WaitMsBeforeAsync;
  const canDetach = previous?.canDetach === true || input?.IsDaemon === true
    || (legacyWaitCanDetach && typeof wait === 'number' && Number.isFinite(wait) && wait >= 0);
  tools.set(id, { status: update.status ?? previous?.status, kind, canDetach });
}

function hasBlockingCalls(tools: ToolCalls): boolean {
  for (const { status, canDetach } of tools.values()) {
    if (!isTerminal(status) && (status !== 'in_progress' || !canDetach)) return true;
  }
  return false;
}

function timer(ms: number, callback: () => void): ReturnType<typeof setTimeout> {
  const scheduled = setTimeout(callback, ms);
  scheduled.unref?.();
  return scheduled;
}

/** The session's native records: the profile agy keeps them in and the owner of its subagent state. */
export type AntigravityNativeSessionRecords = Readonly<{
  profileDir: string;
  subagents: AntigravitySubagentWork;
  /** Reports a continuation a working subagent keeps open past its stall deadline (it has no limit of its own). */
  warn?: (message: string) => void;
}>;

/**
 * Agy resumes generation on the same connection after a background command finishes. ACP supplies no terminal frame for it.
 * With the session's records, a subagent launch stays open past its turn until agy's records say the subagent stopped,
 * and the model agy's transcript names for the latest step is the executed model.
 */
export function createAntigravityBackgroundContinuation(
  { settleMs = 2_000, stallMs = 5 * 60_000 } = {},
  records: AntigravityNativeSessionRecords | null = null,
): AgentAcpProviderTurnSourceFactory {
  return async host => {
    const subagents = records?.subagents ?? null;
    subagents?.attach(host.sessionId, records!.profileDir);
    const executedModel = records ? createAntigravityTranscriptModelReader(records.profileDir, host.sessionId) : null;
    const revise = (update: Update): Update => subagents?.reviseToolUpdate(update) ?? update;
    const hasWorkingSubagents = () => subagents?.hasWorkingSubagents() === true;
    const legacyWaitCanDetach = readAntigravityCliVersion(host.agentVersion) !== null
      && !isAntigravityCliAtLeast(host.agentVersion, 'awaitsNonDaemonCommands');
    const foreground: ToolCalls = new Map();
    const background = new Set<string>();
    const pendingWitnesses = new Map<string, boolean>();
    const pending: Update[] = [];
    /** Pending launch terminals read from agy's records rather than streamed by agy. */
    const recorded = new WeakSet<Update>();
    let observedBackground = false;
    let open: Continuation | null = null;
    let sequence = 0;
    let delivery = Promise.resolve();
    let stopped = false;
    /** Cards an earlier process left open are republished in a continuation of their own, which ends once delivered. */
    let finishAfterResumedCards = false;

    const current = () => !stopped && !host.signal.aborted;
    const enqueue = (work: () => Promise<void>) => {
      delivery = delivery.then(async () => { if (current()) await work(); }).catch(error => {
        if (!current()) return;
        stopped = true;
        host.fail(error instanceof Error ? error : new Error('Cannot deliver Antigravity continuation'));
      });
    };

    function stageWitnesses(tools: ToolCalls, finished: boolean): readonly string[] {
      const retain: string[] = [];
      for (const [id, { status }] of tools) {
        // A call still waiting for its permission answer outlives the turn too; the host keeps its request with it.
        const keep = finished && (status === 'in_progress' || status === 'pending');
        pendingWitnesses.set(id, keep);
        if (keep) {
          background.add(id);
          retain.push(id);
          observedBackground = true;
        }
      }
      tools.clear();
      return retain;
    }

    function registerWitnesses(): void {
      for (const [id, keep] of pendingWitnesses) {
        if (keep && !host.registerContinuation({ id, parentToolCallId: id })) {
          throw new Error('Antigravity continuation lost its originating tool call');
        }
      }
      host.releaseToolCalls([...pendingWitnesses.keys()]);
      pendingWitnesses.clear();
    }

    function finish(turn: Continuation, outcome: AgentAcpCompletionEvidenceOutcome): void {
      if (open !== turn || turn.pendingFinish) return;
      clearTimeout(turn.settle);
      clearTimeout(turn.stall);
      turn.settle = undefined;
      turn.stall = undefined;
      const finishRequest = {};
      turn.pendingFinish = finishRequest;
      enqueue(async () => {
        if (open !== turn || turn.pendingFinish !== finishRequest) return;
        open = null;
        const retainToolCallIds = stageWitnesses(turn.tools, outcome.kind === 'completed');
        registerWitnesses();
        await turn.sink.finish(outcome, { retainToolCallIds });
      });
    }

    function armStall(turn: Continuation): void {
      clearTimeout(turn.stall);
      turn.stall = timer(stallMs, () => {
        const blockingCall = hasBlockingCalls(turn.tools);
        if (!blockingCall && hasWorkingSubagents() && !turn.heldBySubagents) {
          turn.heldBySubagents = true;
          records?.warn?.(`[antigravity] Continuation reported no progress for ${stallMs}ms; kept open while a subagent still works`);
        }
        if (blockingCall || hasWorkingSubagents()) armStall(turn);
        else finish(turn, { kind: 'failed', message: 'Antigravity continuation stopped reporting progress' });
      });
    }

    function armSettle(turn: Continuation): void {
      if (hasBlockingCalls(turn.tools) || hasWorkingSubagents() || turn.settle || turn.pendingFinish) return;
      turn.settle = timer(settleMs, () => finish(turn, { kind: 'completed' }));
    }

    /** A launch's terminal update read from agy's records: it closes the call without being agy progress. */
    function deliverRecorded(turn: Continuation, update: Update): void {
      const id = toolId(update);
      if (id && background.has(id)) background.delete(id);
      else if (id) observeCall(turn.tools, id, update, legacyWaitCanDetach);
      // agy is between steps when it last spoke, or has not resumed in this continuation at all (no stall timer yet).
      const agentIdle = turn.sawAssistantOutput || !turn.stall;
      armStall(turn);
      enqueue(() => turn.sink.update(update));
      if (agentIdle) armSettle(turn);
    }

    function deliver(turn: Continuation, rawUpdate: Update): void {
      const update = revise(rawUpdate);
      const id = toolId(update);
      if (id && background.has(id)) {
        if (isTerminal(update.status)) background.delete(id);
      } else if (id) {
        observeCall(turn.tools, id, update, legacyWaitCanDetach);
      }
      if (update.sessionUpdate === 'usage_update') {
        if (turn.sawAssistantOutput) armSettle(turn);
      } else {
        turn.pendingFinish = null;
        clearTimeout(turn.settle);
        turn.settle = undefined;
        if (id || update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'user_message_chunk') {
          turn.sawAssistantOutput = false;
        } else if (update.sessionUpdate === 'agent_message_chunk') {
          turn.sawAssistantOutput = true;
        }
        armStall(turn);
      }
      // Agy may mirror a native user chunk. Use it only as progress evidence.
      if (update.sessionUpdate !== 'user_message_chunk') enqueue(() => turn.sink.update(update));
    }

    function admit(): void {
      if (open || !pending.length || pendingWitnesses.size > 0) return;
      const id = toolId(pending[0]);
      const sink = host.beginContinuation({
        ...(id && background.has(id) ? { id } : {}),
        turnId: `antigravity-continuation-${sequence + 1}`,
      });
      if (!sink) return;
      sequence += 1;
      open = { sink, tools: new Map(), sawAssistantOutput: false, pendingFinish: null };
      for (const update of pending.splice(0)) {
        if (recorded.has(update)) deliverRecorded(open, update);
        else deliver(open, update);
      }
      if (finishAfterResumedCards) {
        finishAfterResumedCards = false;
        finish(open, { kind: 'completed' });
      }
    }

    function observeForeground(rawUpdate: Update): void {
      const update = revise(rawUpdate);
      const id = toolId(update);
      if (!id) return;
      if (background.has(id)) {
        if (isTerminal(update.status)) background.delete(id);
      } else {
        observeCall(foreground, id, update, legacyWaitCanDetach);
      }
    }

    /**
     * Whether agy's records may have changed what this update's arrival makes visible: a step boundary
     * (a call, a usage report, a mirrored inbox message, a finished call) or work resuming outside any turn.
     */
    function shouldReadRecords(update: Update, foregroundActive: boolean): boolean {
      if (!subagents?.needsRecordsRead()) return false;
      const kind = update.sessionUpdate;
      // A reloaded agy records that its restart stopped every subagent when the session is next configured or prompted.
      if (kind === 'usage_update' || kind === 'tool_call' || kind === 'user_message_chunk' || kind === 'config_option_update') return true;
      if (kind === 'tool_call_update' && isTerminal(update.status)) return true;
      return !foregroundActive && !open && progressUpdates.has(kind);
    }

    /** Publish the terminal updates of launches whose subagents all stopped, through the turn that now owns the session. */
    function publishStoppedSubagents(foregroundActive: boolean): Promise<void> | null {
      const settled = subagents?.reconcile() ?? [];
      if (!settled.length) return null;
      if (open && !open.pendingFinish) {
        for (const update of settled) deliverRecorded(open, update);
        return null;
      }
      if (foregroundActive) {
        for (const update of settled) observeForeground(update);
        return host.releaseClaimedUpdates(settled);
      }
      for (const update of settled) recorded.add(update);
      pending.push(...settled);
      admit();
      return null;
    }

    /**
     * Reopen the cards of subagents an earlier process held open and agy's records show still at work. Runs once the
     * host has registered this source, so the continuation that republishes them can be admitted.
     */
    function publishResumedSubagents(): void {
      const resumed = current() ? subagents?.resumeRecordedWork() ?? [] : [];
      if (!resumed.length) return;
      pending.push(...resumed);
      finishAfterResumedCards = true;
      admit();
    }
    const resumeTimer = subagents ? timer(0, publishResumedSubagents) : undefined;

    async function releaseToForeground(): Promise<void> {
      if (!pending.length) return;
      const updates = pending.splice(0);
      finishAfterResumedCards = false;
      for (const update of updates) observeForeground(update);
      await host.releaseClaimedUpdates(updates);
    }

    function claim(update: Update, foregroundActive: boolean): boolean | Promise<boolean> {
      if (foregroundActive) {
        const release = pending.length ? releaseToForeground() : null;
        observeForeground(update);
        return release ? release.then(() => false) : false;
      }
      const kind = update.sessionUpdate;
      if (kind !== 'usage_update' && !progressUpdates.has(kind)) return false;
      if (open) {
        deliver(open, update);
        return true;
      }
      const id = toolId(update);
      const settlesBackground = id !== null && background.has(id) && isTerminal(revise(update).status);
      const beginsWork = observedBackground
        && (kind === 'tool_call' || kind === 'agent_message_chunk' || kind === 'agent_thought_chunk');
      if (!settlesBackground && !beginsWork && !pending.length) return false;
      pending.push(update);
      admit();
      return true;
    }

    return {
      async catchUp(input) {
        if (!current()) return;
        try {
          registerWitnesses();
          if (input?.foregroundActive) await releaseToForeground();
          else admit();
        } catch (error) {
          stopped = true;
          host.fail(error instanceof Error ? error : new Error('Cannot admit Antigravity continuation'));
          return;
        }
        await delivery;
      },
      claimLiveUpdate(update, { foregroundActive }) {
        if (!current()) return false;
        subagents?.observeLiveUpdate(update);
        const published = shouldReadRecords(update, foregroundActive) ? publishStoppedSubagents(foregroundActive) : null;
        const claimed = claim(update, foregroundActive);
        return published ? published.then(() => claimed) : claimed;
      },
      hasUnattributedWork: () => observedBackground,
      readExecutedModelId: () => executedModel?.read() ?? null,
      onForegroundTurnFinished: outcome => {
        const completed = outcome.kind === 'completed';
        // A launch whose turn was abandoned is no longer followed; it keeps the state agy reported.
        if (!completed) subagents?.release([...foreground.keys()]);
        const retained = stageWitnesses(foreground, completed);
        // Subagents that stopped during the turn close their launches once the retained calls are registered.
        if (completed && subagents?.needsRecordsRead()) void publishStoppedSubagents(false);
        return retained;
      },
      dispose() {
        stopped = true;
        clearTimeout(resumeTimer);
        if (open) {
          clearTimeout(open.settle);
          clearTimeout(open.stall);
        }
        open = null;
        foreground.clear();
        background.clear();
        pendingWitnesses.clear();
        pending.length = 0;
      },
    };
  };
}
