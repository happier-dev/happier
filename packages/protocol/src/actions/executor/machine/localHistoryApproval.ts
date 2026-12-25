import { readActionFailureEnvelope } from '../actionFailureEnvelope.js';
import type { ActionId } from '../../actionIds.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import { LOCAL_HISTORY_ACTION as ids } from '../../specs/localHistoryActionIdsV1.js';
import {
  LocalHistoryRetentionSetInputV1Schema, LocalHistoryStatusResultV1Schema, localHistoryCleanupNeedsReview,
} from '../../../storage/localHistoryV1.js';

function readChange(actionId: ActionId, input: unknown) {
  if (actionId !== ids.setRetention) return null;
  return LocalHistoryRetentionSetInputV1Schema.safeParse(input).data ?? null;
}

export async function prepareLocalHistoryChangeInput(
  actionId: ActionId, input: unknown, context: ActionExecutorContext,
  machineStorageAction: ActionExecutorDeps['machineStorageAction'],
) {
  const change = readChange(actionId, input);
  if (!change || change.expectedCurrentDays !== undefined || change.days === 'never') return null;
  if (!machineStorageAction) return { ok: false as const, errorCode: 'unsupported_action', error: 'unsupported_action' };
  const { machineId, serverId, source } = change;
  const received = await machineStorageAction({ actionId: ids.status, input: { machineId, serverId }, context, signal: context.signal });
  const failure = readActionFailureEnvelope(received);
  if (failure) return failure;
  const status = LocalHistoryStatusResultV1Schema.safeParse(received);
  if (!status.success) return { ok: false as const, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
  const retention = status.data.sources.find(row => row.source.sourceKey === source.sourceKey && row.source.agentId === source.agentId)?.retention;
  if (!retention) return { ok: false as const, errorCode: 'local_history_source_unavailable', error: 'local_history_source_unavailable' };
  return { ok: true as const, input: { ...change, expectedCurrentDays: retention.currentDays } };
}

export async function prepareLocalHistoryApproval(
  actionId: ActionId, input: unknown, context: ActionExecutorContext,
  machineStorageAction: ActionExecutorDeps['machineStorageAction'],
) {
  const change = readChange(actionId, input);
  if (!change || !machineStorageAction) return null;
  const { machineId, serverId, expectedCurrentDays, source, days } = change;
  if (days === 'never' || !localHistoryCleanupNeedsReview(days, expectedCurrentDays)) return null;
  const received = await machineStorageAction({ actionId: ids.status, input: {
    machineId, serverId, retentionPreview: { source, days },
  }, context, signal: context.signal });
  const failure = readActionFailureEnvelope(received);
  if (failure) return failure;
  const status = LocalHistoryStatusResultV1Schema.safeParse(received);
  const current = status.data?.sources.find(row => row.source.sourceKey === source.sourceKey
    && row.source.agentId === source.agentId)?.retention?.currentDays;
  const count = current === expectedCurrentDays ? status.data?.retentionPreviewCount : undefined;
  if (count === undefined) return { ok: false as const, errorCode: 'local_history_policy_changed', error: 'local_history_policy_changed' };
  return { actionArgs: change, preview: { actionId, actionArgs: change,
    summary: `This change may permanently remove ${count} local Agent ${count === 1 ? 'session' : 'sessions'}.` } };
}
