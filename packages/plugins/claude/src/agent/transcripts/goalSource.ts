import { readClaudeProviderIdentityValue } from '../../protocol/providerIdentity.js';
import { isClaudeSidechainRuntimeEvidence } from '../hooks/sidechain.js';
import { readClaudeNativeSlashCommands } from './nativeCommands.js';
import { isClaudeSyntheticNoResponseRow } from './nativeSemanticProjection.js';
import { isSlashCommandSupported } from '@happier-dev/plugin-sdk/sessions';
import type { SessionWorkStateV1 } from '@happier-dev/plugin-sdk/sessions/work-state';

import {
  buildEmptyClaudeGoalWorkStateSnapshot,
  CLAUDE_GOAL_WORK_STATE_ITEM_ID,
  createClaudeGoalStatusWorkStateTracker,
  parseClaudeGoalStatusAttachment,
} from './goalStatus.js';

/**
 * Centralized Claude native `/goal` SOURCE wiring (ported by intent from
 * remote-dev's H6 `claudeGoalSource.ts`).
 *
 * The native Claude `/goal` feature surfaces goal state as a transcript
 * `attachment` record (`attachment.type === 'goal_status'`) and exposes the
 * `/goal` command through the system/init `slash_commands` list. Both signals
 * travel on the same raw-JSONL transcript stream that the unified-terminal
 * provider transcript follow loop already parses row by row.
 *
 * This module is the ONE place that knows how to turn those transcript signals
 * into a published `SessionWorkStateItemV1 kind:'goal'`. It wraps the latest-wins
 * goal tracker and the fail-closed `/goal` capability gate so the goal source is
 * wired identically wherever raw rows are observed — instead of each launcher
 * re-implementing the routing inline. The publish callback runs when the goal
 * changes or once for fresh evidence after an exact native command echo
 * (allocation-light; safe to call per row inside the shared file-follow row callback).
 */

export type ClaudeGoalWorkStateSource = Readonly<{
  /** Correlate subsequent native Goal evidence with this existing SDK user-message UUID. */
  beginGoalCommandObservation(nativeUserMessageId: string | null): void;
  /** Replayed history must encounter the command echo again after a file reset. */
  resetGoalCommandObservation(): void;
  /**
   * Observe one raw transcript row (a parsed `RawJSONLines` record or any
   * record-shaped message). Routes a `goal_status` attachment into the goal
   * work-state and reads the `/goal` capability from a system/init record's
   * `slash_commands` (fail-closed: unknown/missing commands leave it disabled).
   * Native user echoes can establish command admission; they never create Goal state.
   * Unknown attachment subtypes are ignored.
   *
   * Both native transports use this ingress. The unified-terminal follow loop
   * supplies raw JSONL rows. The SDK supplies live system-init capabilities and
   * file-only Goal attachments from its authenticated current transcript.
   */
  observeTranscriptMessage(message: unknown): void | Promise<void>;
  /**
   * Deterministically remove the published Claude goal work-state item (publishes an empty goal-owned
   * snapshot) AND record a goal-control CLEAR intent so the provider's continued ACTIVE re-evaluation
   * of the cleared goal does not resurrect it. Used by the ACTIVE-session clear effector because
   * Claude's `/goal clear` emits no `goal_status` attachment the source could observe — without this
   * the work-state keeps showing the last (now-stale) goal after a clear. Idempotent.
   */
  clearGoalWorkState(): void;
  /**
   * Record a goal-control SET intent (the ACTIVE-session set effector injects `/goal <objective>`).
   * Bumps the goal-control epoch so re-setting the SAME objective after a clear is accepted — the
   * resulting active `goal_status` is no longer treated as a stale post-clear replay (G2/QA-CHIP-4).
   * Does not publish; the goal item still comes from the subsequent observed `goal_status`.
   */
  recordGoalSetIntent(): void;
  /**
   * G-3/E restart continuity: seed the live-usage accumulator from the last-published goal work-state
   * item (read from session metadata at wiring time). Only an ACTIVE item with usage seeds; terminal
   * or usage-less items are ignored. Lets a fresh tracker continue a running total after a CLI restart
   * instead of restarting the mid-run usage from zero.
   */
  reseedActiveGoalUsageFromPublishedItem(
    item: Readonly<{ status?: unknown; tokensUsed?: unknown; timeUsedSeconds?: unknown; updatedAt?: unknown }> | null | undefined,
  ): void;
}>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Read the Claude transcript session id that ESTABLISHES the channel's identity, from a record.
 * Every record on a Claude session's transcript channel (system, assistant, user, …) carries the
 * Claude session id under `sessionId` (camelCase) — this is the id `goal_status` attachments are
 * matched against, NOT the Happier session id.
 *
 * `goal_status` attachments are intentionally excluded: an attachment must be VALIDATED against the
 * established channel id, so it cannot be allowed to self-authorize (which would defeat the
 * cross-session guard). Non-goal_status records define the session; the goal_status attachment is
 * the thing being guarded.
 */
function readEstablishingClaudeSessionIdFromMessage(message: unknown): string | null {
  const record = asRecord(message);
  if (!record) return null;
  const attachment = asRecord(record.attachment);
  if (attachment && attachment.type === 'goal_status') return null;
  return readClaudeProviderIdentityValue(record.sessionId);
}

/**
 * Read the additive per-message token cost from a raw `assistant` transcript row's `message.usage`.
 * G-3/E accumulates NEW tokens billed per turn — `input_tokens + output_tokens + cache_creation` —
 * deliberately excluding `cache_read_input_tokens` (re-reading the growing context each turn would
 * multiply-count it). The provider's authoritative `goal_status.tokens` WINS on completion, so this
 * mid-run figure is an honest estimate, not a precise accounting.
 */
function readAssistantTurnTokens(message: unknown): number {
  const record = asRecord(message);
  if (!record || record.type !== 'assistant') return 0;
  const inner = asRecord(record.message);
  const usage = asRecord(inner?.usage);
  if (!usage) return 0;
  const read = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
  return read(usage.input_tokens) + read(usage.output_tokens) + read(usage.cache_creation_input_tokens);
}

/**
 * G-3/E restart double-count guard: is a raw transcript row STRICTLY newer than `basisMs`?
 * Rows carry an ISO `timestamp`. Fail-closed — a row without a parseable timestamp returns `false`
 * (cannot be proven newer than the floor basis, so it is treated as already-counted and not re-folded).
 */
function isTranscriptRowNewerThanMs(message: unknown, basisMs: number): boolean {
  const raw = asRecord(message)?.timestamp;
  const timestampMs = typeof raw === 'string' ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(timestampMs) && timestampMs > basisMs;
}

/**
 * G-3/E turn-boundary detector for live goal-usage folding. Returns true only on a COMPLETED turn
 * boundary — a non-sidechain assistant row whose `message.stop_reason` is `end_turn` (excluding the
 * synthetic "No response requested." closure), or a MANUAL compact boundary. Mirrors the
 * `completion_candidate` cases of the shared Claude turn-signal reader; intentionally narrow (this
 * source only needs "did a turn just complete?", not the full lifecycle taxonomy — so it stays a
 * purpose-specific derivation rather than importing the runtime-layer lifecycle mapper).
 */
function isCompletedTurnBoundaryRow(message: unknown): boolean {
  const record = asRecord(message);
  if (!record) return false;
  if (record.type === 'assistant') {
    const inner = asRecord(record.message);
    const stopReason = inner && typeof inner.stop_reason === 'string' ? inner.stop_reason : '';
    return stopReason === 'end_turn' && !isClaudeSyntheticNoResponseRow(record);
  }
  if (record.type === 'system') {
    if (record.subtype !== 'compact_boundary') return false;
    const meta = asRecord(record.compactMetadata) ?? asRecord(record.compact_metadata);
    const trigger = meta && typeof meta.trigger === 'string' ? meta.trigger.trim().toLowerCase() : '';
    // Manual compaction is a completed turn boundary; auto-compaction is a continuation, not a boundary.
    return trigger !== 'auto';
  }
  return false;
}

export function createClaudeGoalWorkStateSource(params: Readonly<{
  backendId: string;
  agentId?: string;
  observeTerminalGoalAdmission?: boolean;
  publishWorkStateSnapshot: (snapshot: SessionWorkStateV1, goalControl?: 'set' | 'clear') => void | Promise<void>;
  /**
   * Optional seed for the active CLAUDE transcript session id used by the cross-session guard
   * (mirrors happy's `metadata.claudeSessionId`). This MUST be the Claude session id (the transcript
   * `sessionId`), NOT the Happier session id — the latter never matches a `goal_status` attachment's
   * `sessionId` and would drop every goal. The source also self-learns this id from the transcript
   * records it observes, so a `null` seed is fine (the guard is then a no-op until the channel's id
   * is established, exactly like happy when `claudeSessionId` is still unknown).
   * A change to this authenticated runtime identity invalidates the previous
   * transcript's learned id before observing the next row.
   */
  getCurrentClaudeSessionId: () => string | null;
  logError?: (message: string, error: unknown) => void;
  /** Injectable clock for the live-usage wall-time (G-3/E). Defaults to `Date.now`. */
  now?: () => number;
}>): ClaudeGoalWorkStateSource {
  const now = params.now ?? Date.now;
  const tracker = createClaudeGoalStatusWorkStateTracker({
    backendId: params.backendId,
    ...(params.agentId ? { agentId: params.agentId } : {}),
    // Fail-closed: `/goal` support is confirmed FACTUALLY from the runtime
    // `slash_commands` (see applySlashCommands), not assumed.
  });

  // The Claude session id this source guards against. Self-learned (latest-wins) from the channel's
  // establishing records; a changed injected identity starts a new channel. Null =>
  // guard is a no-op (accept), matching happy's behavior when the claude session id is still unknown.
  let observedClaudeSessionId: string | null = null;
  let goalCommandUserMessageId: string | null = null;
  let goalCommandSentAtMs = 0;
  let goalCommandObserved = false;
  let goalCommandEvidencePublished = false;
  // Claude writes a new Goal's row before the echo of the command that set it. The host saves the
  // person's conditions with the publication marked 'set', so this Goal waits for its echo instead
  // of being saved first without them.
  let preEchoGoal: Readonly<{ uuid: string; snapshot: SessionWorkStateV1 }> | null = null;
  // An SDK query that resumes a conversation reads its whole file again. Each earlier Goal on the way
  // would be saved as a change nobody made, so only the state they end in goes out, with the first row
  // written since. The terminal leaves those rows out itself.
  const holdsEarlierRows = params.observeTerminalGoalAdmission !== true;
  const startedAtMs = now();
  let earlierGoal: SessionWorkStateV1 | null = null;
  let lastInjectedClaudeSessionId = params.getCurrentClaudeSessionId();
  const resolveCurrentClaudeSessionId = (): string | null => {
    const current = params.getCurrentClaudeSessionId();
    // A fresh SDK query can rekey at authenticated SessionStart before its
    // first transcript row. The previous file's learned id cannot reject the
    // new file's sentinel, which precedes its establishing command echo.
    if (current !== lastInjectedClaudeSessionId) {
      observedClaudeSessionId = null;
      releasePreEchoGoal();
      lastInjectedClaudeSessionId = current;
    }
    return observedClaudeSessionId ?? current;
  };

  // G-3/E live-usage state. `goalSetAtMs` is the wall-clock time the current active goal was first
  // observed (basis for elapsed); `pendingTurnTokens` accrues the current in-flight turn's new tokens
  // and is folded into the goal item on the turn boundary, then reset.
  let goalSetAtMs: number | null = null;
  let pendingTurnTokens = 0;
  // G-3/E restart double-count guard. After a restart the scanner may re-feed transcript history on
  // the raw channel, so historical assistant turns can re-arrive here. The reseed floor ALREADY counts
  // those turns; re-folding them would inflate the token total. `reseedBasisMs` is the wall-time the
  // floor was last published at — an assistant turn whose transcript `timestamp` is at/before it was
  // already counted and must NOT re-fold.
  let reseedBasisMs: number | null = null;

  const readPublishedActiveGoalStatus = (snapshot: SessionWorkStateV1): 'active' | 'other' | 'none' => {
    const item = snapshot.items.find((candidate) => candidate.id === CLAUDE_GOAL_WORK_STATE_ITEM_ID);
    if (!item) return 'none';
    return item.status === 'active' ? 'active' : 'other';
  };

  const publish = (snapshot: SessionWorkStateV1 | null, goalControl?: 'set' | 'clear'): void => {
    if (!snapshot) return;
    // Track the active-goal lifecycle so live usage folds only during an active goal and elapsed is
    // measured from when THIS goal was set. A published active goal (re)starts the wall-time basis on
    // its first observation; a non-active or removed goal ends it.
    const status = readPublishedActiveGoalStatus(snapshot);
    if (status === 'active') {
      if (goalSetAtMs === null) goalSetAtMs = now();
    } else {
      goalSetAtMs = null;
      pendingTurnTokens = 0;
      // The goal lifecycle ended: a subsequent NEW goal in this process must count from scratch, so the
      // historical-replay guard basis no longer applies.
      reseedBasisMs = null;
    }
    try {
      void params.publishWorkStateSnapshot(snapshot, goalControl)?.catch((error) => {
        params.logError?.('failed to publish Claude goal work-state snapshot (non-fatal)', error);
      });
    } catch (error) {
      params.logError?.('failed to publish Claude goal work-state snapshot (non-fatal)', error);
    }
  };

  const releasePreEchoGoal = (goalControl?: 'set'): void => {
    const held = preEchoGoal;
    preEchoGoal = null;
    publish(held?.snapshot ?? null, goalControl);
  };

  /** A refresh of the waiting Goal waits with it. */
  const publishRefreshedGoal = (snapshot: SessionWorkStateV1 | null): void => {
    if (snapshot && preEchoGoal) preEchoGoal = { ...preEchoGoal, snapshot };
    else if (snapshot && earlierGoal) earlierGoal = snapshot;
    else publish(snapshot);
  };

  // G-3/E: on a turn boundary, fold the accrued turn tokens + elapsed wall-time into the active goal.
  const foldTurnUsageOnBoundary = (message: unknown): void => {
    // Subagent rows contribute neither tokens nor a completion boundary to the parent Goal.
    if (isClaudeSidechainRuntimeEvidence(message)) return;
    // Skip turns already accounted for by the reseed floor (historical rows re-fed by transcript
    // initial-replay after a restart). Fail-closed: a row without a parseable timestamp cannot be
    // proven newer than the floor basis, so it is treated as already-counted and does not re-fold.
    if (reseedBasisMs !== null && !isTranscriptRowNewerThanMs(message, reseedBasisMs)) return;

    const turnTokens = readAssistantTurnTokens(message);
    if (turnTokens > 0) pendingTurnTokens += turnTokens;

    // Only a completed turn boundary records a usage checkpoint (never per streaming delta).
    if (!isCompletedTurnBoundaryRow(message)) return;
    if (goalSetAtMs === null) {
      pendingTurnTokens = 0;
      return;
    }
    const elapsedSeconds = Math.max(0, (now() - goalSetAtMs) / 1000);
    const snapshot = tracker.foldActiveGoalUsage({
      updatedAt: now(),
      currentClaudeSessionId: resolveCurrentClaudeSessionId(),
      addTokens: pendingTurnTokens,
      timeUsedSeconds: elapsedSeconds,
    });
    pendingTurnTokens = 0;
    publishRefreshedGoal(snapshot);
  };

  const applySlashCommands = (slashCommands: unknown): void => {
    // A non-array carries no capability info: leave the current `/goal` support untouched rather than
    // flipping it off. The `goal`/`/goal` shape parity lives in the shared protocol helper (D2).
    if (!Array.isArray(slashCommands)) return;
    publishRefreshedGoal(tracker.setGoalCommandSupported(isSlashCommandSupported(slashCommands, 'goal'), {
      updatedAt: Date.now(),
      currentClaudeSessionId: resolveCurrentClaudeSessionId(),
    }));
  };

  let terminalGoalAdmission = false;
  return {
    beginGoalCommandObservation(nativeUserMessageId) {
      goalCommandUserMessageId = nativeUserMessageId;
      goalCommandSentAtMs = Date.now();
      goalCommandObserved = false;
      goalCommandEvidencePublished = false;
      releasePreEchoGoal();
    },
    resetGoalCommandObservation() {
      goalCommandObserved = false;
      goalCommandEvidencePublished = false;
      releasePreEchoGoal();
    },
    observeTranscriptMessage(message) {
      resolveCurrentClaudeSessionId();
      // Learn (and adopt, latest-wins) the Claude session id from this channel's ESTABLISHING
      // records (system/assistant/user — never the goal_status attachment itself) BEFORE the guard,
      // so the session's own `goal_status` attachments are never dropped while genuinely foreign
      // session ids (resume tail-bleed) are still rejected.
      const recordSessionId = readEstablishingClaudeSessionIdFromMessage(message);
      if (recordSessionId) observedClaudeSessionId = recordSessionId;
      const record = asRecord(message);
      if (goalCommandUserMessageId && record?.type === 'user' && record.isSidechain !== true
        && record.uuid === goalCommandUserMessageId && recordSessionId === params.getCurrentClaudeSessionId()) {
        // The transcript can start replaying after transport admission. The
        // exact native echo, rather than publication timing or objective text,
        // separates pre-command history from this command's evidence.
        goalCommandObserved = true;
        // Claude persists the Set sentinel before the supplied SDK UUID echo.
        // Its parent link proves this is the command's evidence, even when no
        // further active attachment arrives before native completion (R58).
        const isCommandGoal = preEchoGoal !== null && record.parentUuid === preEchoGoal.uuid;
        if (isCommandGoal) goalCommandEvidencePublished = true;
        releasePreEchoGoal(isCommandGoal ? 'set' : undefined);
      }

      const writtenAtMs = Date.parse(String(record?.timestamp));
      const event = parseClaudeGoalStatusAttachment(message);
      if (event) {
        const snapshot = tracker.applyAttachment(event, {
          updatedAt: Date.now(),
          currentClaudeSessionId: resolveCurrentClaudeSessionId(),
          republishUnchanged: goalCommandObserved && !goalCommandEvidencePublished,
        });
        // A row from before the command is an earlier Goal, read again.
        const waitsForEcho = goalCommandUserMessageId !== null && !goalCommandObserved
          && !(writtenAtMs < goalCommandSentAtMs)
          && record?.isSidechain !== true && event.attachment.sentinel === true
          && !event.attachment.met && event.sourceSessionId === params.getCurrentClaudeSessionId()
          && snapshot?.items.some(item => item.kind === 'goal' && item.status === 'active');
        if (snapshot) preEchoGoal = waitsForEcho ? { uuid: event.uuid, snapshot } : null;
        if (snapshot && goalCommandObserved) goalCommandEvidencePublished = true;
        const observedSet = (goalCommandObserved || terminalGoalAdmission)
          && snapshot?.items.some(item => item.kind === 'goal' && item.status === 'active');
        if (observedSet) terminalGoalAdmission = false;
        const isEarlier = holdsEarlierRows && writtenAtMs < startedAtMs && !observedSet;
        if (snapshot) earlierGoal = isEarlier ? snapshot : null;
        if (waitsForEcho) goalSetAtMs ??= now();
        else if (!isEarlier) publish(snapshot, observedSet ? 'set' : undefined);
      }
      if (earlierGoal && writtenAtMs >= startedAtMs && (event || recordSessionId)) {
        const ended = earlierGoal;
        earlierGoal = null;
        publish(ended);
      }
      // The system/init record carries the `slash_commands` list on the same
      // transcript stream; gate `/goal` capability (fail-closed) from it.
      const slashCommands = readClaudeNativeSlashCommands(message);
      if (slashCommands !== undefined) applySlashCommands(slashCommands);
      // G-3/E: accrue this turn's token usage and, on a turn boundary, fold live usage into the
      // active goal. Rides the SAME raw transcript channel (assistant rows carry `message.usage`).
      foldTurnUsageOnBoundary(message);
    },
    clearGoalWorkState() {
      terminalGoalAdmission = false;
      earlierGoal = null;
      tracker.recordGoalControlIntent({ kind: 'clear' });
      publish(buildEmptyClaudeGoalWorkStateSnapshot({
        backendId: params.backendId,
        ...(params.agentId ? { agentId: params.agentId } : {}),
        updatedAt: Date.now(),
      }), 'clear');
    },
    recordGoalSetIntent() {
      terminalGoalAdmission = params.observeTerminalGoalAdmission === true;
      tracker.recordGoalControlIntent({ kind: 'set' });
    },
    reseedActiveGoalUsageFromPublishedItem(item) {
      if (!item || item.status !== 'active') return;
      const tokensUsed = typeof item.tokensUsed === 'number' && item.tokensUsed >= 0 ? item.tokensUsed : undefined;
      const timeUsedSeconds = typeof item.timeUsedSeconds === 'number' && item.timeUsedSeconds >= 0 ? item.timeUsedSeconds : undefined;
      if (tokensUsed === undefined && timeUsedSeconds === undefined) return;
      tracker.reseedActiveGoalUsage({
        ...(tokensUsed !== undefined ? { tokensUsed } : {}),
        ...(timeUsedSeconds !== undefined ? { timeUsedSeconds } : {}),
      });
      // Record the floor's publish time as the historical-replay cutoff: assistant turns at/before it
      // were already counted into `tokensUsed`, so the initial-replay must not re-fold them.
      reseedBasisMs = typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : null;
    },
  };
}
