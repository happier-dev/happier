import { readActionFailureEnvelope } from '../actionFailureEnvelope.js';
import type { ActionId } from '../../actionIds.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import { areSameAgentRoutingIdentityV1 } from '../../../plugins/contributionIdentity.js';
import { LOCAL_HISTORY_ACTION as ids } from '../../specs/localHistoryActionIdsV1.js';
import {
  LocalHistoryCleanupPreviewResultV1Schema, LocalHistoryCleanupSetInputV1Schema, LocalHistoryRetentionSetInputV1Schema,
  LocalHistoryStatusResultV1Schema, localHistoryCleanupNeedsReview,
} from '../../../storage/localHistoryV1.js';

function readChange(actionId: ActionId, input: unknown) {
  if (actionId === ids.setRetention) {
    const result = LocalHistoryRetentionSetInputV1Schema.safeParse(input);
    if (result.success) return { kind: 'retention' as const, input: result.data };
  }
  if (actionId === ids.setCleanup) {
    const result = LocalHistoryCleanupSetInputV1Schema.safeParse(input);
    if (result.success && result.data.olderThanDays !== null) return { kind: 'cleanup' as const, input: result.data };
  }
  return null;
}

export async function prepareLocalHistoryChangeInput(
  actionId: ActionId, input: unknown, context: ActionExecutorContext,
  machineStorageAction: ActionExecutorDeps['machineStorageAction'],
) {
  const change = readChange(actionId, input);
  if (!change || change.input.expectedCurrentDays !== undefined) return null;
  if (change.kind === 'retention' && change.input.days === 'never') return null;
  if (!machineStorageAction) return { ok: false as const, errorCode: 'unsupported_action', error: 'unsupported_action' };
  const { machineId, serverId } = change.input;
  const received = await machineStorageAction({ actionId: ids.status, input: { machineId, serverId, ...(change.kind === 'cleanup' && { includeCleanupCapabilities: true }) }, context, signal: context.signal });
  const failure = readActionFailureEnvelope(received);
  if (failure) return failure;
  const status = LocalHistoryStatusResultV1Schema.safeParse(received);
  if (!status.success) return { ok: false as const, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
  let expectedCurrentDays: number | null;
  if (change.kind === 'retention') {
    const { source } = change.input;
    const retention = status.data.sources.find(row => row.source.sourceKey === source.sourceKey && areSameAgentRoutingIdentityV1(row.source.agentId, source.agentId))?.retention;
    if (!retention) return { ok: false as const, errorCode: 'local_history_source_unavailable', error: 'local_history_source_unavailable' };
    expectedCurrentDays = retention.currentDays;
  } else {
    const { agentId } = change.input;
    const sources = status.data.sources.filter(row => areSameAgentRoutingIdentityV1(row.source.agentId, agentId));
    const source = sources.find(row => row.cleanup?.allowed);
    if (!source) {
      const capability = sources[0]?.cleanup;
      const errorCode = capability && !capability.allowed ? capability.reason : 'local_history_cleanup_unsupported';
      return { ok: false as const, errorCode, error: errorCode };
    }
    expectedCurrentDays = source.olderThanDays;
  }
  return { ok: true as const, input: { ...change.input, expectedCurrentDays } };
}

export async function prepareLocalHistoryApproval(
  actionId: ActionId, input: unknown, context: ActionExecutorContext,
  machineStorageAction: ActionExecutorDeps['machineStorageAction'],
) {
  const change = readChange(actionId, input);
  if (!change || !machineStorageAction) return null;
  const { machineId, serverId, expectedCurrentDays } = change.input;
  let count: number | undefined;
  let effect: string;
  let actionArgs = change.input;
  if (change.kind === 'retention') {
    const { source, days } = change.input;
    if (days === 'never' || !localHistoryCleanupNeedsReview(days, expectedCurrentDays)) return null;
    const received = await machineStorageAction({ actionId: ids.status, input: {
      machineId, serverId, retentionPreview: { source, days },
    }, context, signal: context.signal });
    const failure = readActionFailureEnvelope(received);
    if (failure) return failure;
    const status = LocalHistoryStatusResultV1Schema.safeParse(received);
    const current = status.data?.sources.find(row => row.source.sourceKey === source.sourceKey
      && areSameAgentRoutingIdentityV1(row.source.agentId, source.agentId))?.retention?.currentDays;
    if (current === expectedCurrentDays) count = status.data?.retentionPreviewCount;
    effect = 'may permanently remove';
  } else {
    const { agentId, olderThanDays } = change.input;
    if (olderThanDays === null || !localHistoryCleanupNeedsReview(olderThanDays, expectedCurrentDays)) return null;
    const received = await machineStorageAction({ actionId: ids.preview, input: { machineId, serverId, agentId, olderThanDays },
      context, signal: context.signal });
    const failure = readActionFailureEnvelope(received);
    if (failure) return failure;
    const preview = LocalHistoryCleanupPreviewResultV1Schema.safeParse(received);
    if (preview.data?.annotationsIncomplete) {
      return { ok: false as const, errorCode: 'local_history_annotations_incomplete', error: 'local_history_annotations_incomplete' };
    }
    if (!preview.data?.reviewedBatch) {
      return { ok: false as const, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    }
    actionArgs = { ...change.input, reviewedBatch: preview.data.reviewedBatch };
    count = preview.data.count;
    effect = 'moves to Trash';
  }
  if (count === undefined) return { ok: false as const, errorCode: 'local_history_policy_changed', error: 'local_history_policy_changed' };
  return { actionArgs, preview: { actionId, actionArgs,
    summary: `This change ${effect} ${count} local Agent ${count === 1 ? 'session' : 'sessions'}.` } };
}
