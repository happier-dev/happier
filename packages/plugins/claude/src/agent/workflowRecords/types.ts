/**
 * Claude-owned workflow normalizer constants + the per-event change observation (CWF2).
 *
 * The tracker is keyed PER RUN so two concurrent `Workflow` tool calls never merge their phases or
 * agents. The tracker's concrete internal run/phase/agent state lives in `tracker.ts` (mutable maps
 * for O(new events) updates); only the published `SessionWorkflowRunSnapshotV1` /
 * `SessionWorkflowActivityHeadlineV1` cross the boundary, so the internal shape is not re-declared
 * here to avoid a documentary copy that could drift.
 */
import type { ClaudeProviderTaskActivity } from '../runtime/remote/sdk/providerActivity.js';


export const CLAUDE_WORKFLOW_BACKEND_ID = 'claude' as const;

/**
 * Result of observing one raw transcript event: the run ids whose normalized snapshot changed
 * materially this event (so the publisher can debounce/coalesce per run), the run ids that were
 * created or changed status this event, and those that reached a terminal status (so the publisher
 * can flush immediately). All partitions are per-run so concurrent runs stay isolated.
 */
export type WorkflowActivityObservation = Readonly<{
  changedRunIds: readonly string[];
  startedRunIds: readonly string[];
  terminalRunIds: readonly string[];
  statusChangedRunIds: readonly string[];
  /** Exact provider-task membership changes derived at the Workflow correlation owner. */
  providerTaskActivities?: readonly ClaudeProviderTaskActivity[];
}>;
