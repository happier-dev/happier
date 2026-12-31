import type { WorkSuggestionNoticeFactsV1, WorkSuggestionSourceCoverageV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { formatQualifiedPluginActionId, type QualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
  isJoinedSessionWorkSuggestionWorkflowV1, WORK_SUGGESTION_JOIN_BLOCK_ID, WORK_SUGGESTION_SESSION_BRANCH_ID,
  WORK_SUGGESTION_SESSION_READ_BLOCK_ID, WORK_SUGGESTION_SOURCE_BRANCH_ID, WORK_SUGGESTION_SOURCE_READ_BLOCK_ID,
} from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { TriageScanResultV1Schema } from '@happier-dev/triage-protocol/v1';
import type { WorkflowCoordinatorStore } from './coordinator';
import { isWorkflowJsonObject, type WorkflowJsonValue } from './input';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import type { StoredCredentials } from '@/persistence';
import type { SessionWorkStateItemV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { SessionWorkStateGetResponseV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';

type WorkSuggestionObservation = Readonly<{ kind: 'incomplete' }> | Readonly<{ kind: 'empty' }> | Readonly<{
  kind: 'blocked' | 'complete';
  observedAtMs: number;
  itemTitle: SessionWorkStateItemV1['title'];
  sessionTitle: string | null;
  reason: WorkSuggestionNoticeFactsV1['reason'];
  fingerprint: string;
}>;

export function readWorkSuggestionObservation(value: unknown, itemId: string): WorkSuggestionObservation {
  const parsed = SessionWorkStateGetResponseV1Schema.safeParse(value);
  if (!parsed.success || !parsed.data.workState || parsed.data.workState.truncated
    || Object.keys(parsed.data.workState.sourceTruncations ?? {}).length > 0) {
    return { kind: 'incomplete' };
  }
  const item = parsed.data.workState.items.find(item => item.id === itemId);
  if (item?.status !== 'blocked' && item?.status !== 'complete') return { kind: 'empty' };
  const reason: WorkSuggestionNoticeFactsV1['reason'] = item.status === 'blocked'
    ? { kind: 'item_blocked', sinceMs: item.updatedAt, statusReason: item.statusReason ?? null }
    : { kind: 'item_completed', sinceMs: item.completedAt ?? item.updatedAt };
  return { kind: item.status, observedAtMs: item.updatedAt, itemTitle: item.title,
    sessionTitle: parsed.data.sessionTitle ?? null, reason,
    fingerprint: JSON.stringify([item.id, item.status, item.statusReason ?? null]) };
}

export async function readJoinedWorkSuggestionAction(definition: WorkflowDefinitionV1): Promise<QualifiedPluginActionId | undefined> {
  if (definition.blocks[0]?.id !== WORK_SUGGESTION_JOIN_BLOCK_ID) return undefined;
  const actionId = await readConnectedWorkSuggestionActionId();
  return isJoinedSessionWorkSuggestionWorkflowV1(definition, actionId) ? actionId : undefined;
}

export async function readConnectedWorkSuggestionActionId(): Promise<QualifiedPluginActionId> {
  const { PLUGIN_MANIFEST, SENTRY_ACTION_IDS } = await import('@happier-dev/plugins-sentry/manifest');
  return formatQualifiedPluginActionId({ pluginId: PLUGIN_MANIFEST.id, localId: SENTRY_ACTION_IDS.scan });
}

function readConnectedCoverage(outcome: WorkflowJsonValue | undefined, actionId: QualifiedPluginActionId,
  triageSchema?: typeof TriageScanResultV1Schema): Readonly<{
  coverage: WorkSuggestionSourceCoverageV1;
  fingerprint?: readonly string[];
}> {
  if (outcome && isWorkflowJsonObject(outcome) && outcome.status === 'failed' && typeof outcome.reason === 'string') {
    return { coverage: { actionId, kind: 'refused', reason: outcome.reason } };
  }
  const value = outcome && isWorkflowJsonObject(outcome) && outcome.results && isWorkflowJsonObject(outcome.results)
    ? outcome.results[WORK_SUGGESTION_SOURCE_READ_BLOCK_ID] : undefined;
  const parsed = triageSchema?.safeParse(value);
  if (!parsed) return { coverage: { actionId, kind: 'refused', reason: 'content_unavailable' } };
  if (!parsed.success) return { coverage: { actionId, kind: 'refused', reason: 'content_unavailable' } };
  const scan = parsed.data;
  if (scan.kind === 'failed') return { coverage: { actionId, kind: 'refused', reason: scan.failure.code } };
  if (scan.evidence.kind !== 'walkFinished') {
    return { coverage: { actionId, kind: 'partial', reason: scan.evidence.reason } };
  }
  if (scan.kind !== 'complete') return { coverage: { actionId, kind: 'partial', reason: 'content_unavailable' } };
  const facts: string[] = [];
  for (const observation of scan.observations) {
    if (observation.kind === 'unresolved') {
      return { coverage: { actionId, kind: 'partial', reason: observation.failure.code } };
    }
    const identity = [observation.localRef.kindId, observation.localRef.collisionScope, observation.localRef.entryId];
    facts.push(JSON.stringify(observation.kind === 'present'
      ? [identity, 'present', observation.snapshot.state]
      : [identity, 'merged', observation.successor.kindId, observation.successor.collisionScope, observation.successor.entryId]));
  }
  return { coverage: { actionId, kind: 'complete' }, fingerprint: facts.sort() };
}

export function readWorkSuggestionEvidence(value: WorkflowJsonValue | undefined, itemId: string, actionId?: QualifiedPluginActionId,
  triageSchema?: typeof TriageScanResultV1Schema) {
  if (!actionId) {
    const observation = readWorkSuggestionObservation(value, itemId);
    return { observation, fingerprint: 'fingerprint' in observation ? observation.fingerprint : null };
  }
  const branches = Array.isArray(value) ? value : [];
  const find = (branchId: string) => branches.find(branch => isWorkflowJsonObject(branch) && branch.branchId === branchId);
  const session = find(WORK_SUGGESTION_SESSION_BRANCH_ID);
  const sessionRead = session && isWorkflowJsonObject(session) && session.results && isWorkflowJsonObject(session.results)
    ? session.results[WORK_SUGGESTION_SESSION_READ_BLOCK_ID] : undefined;
  const observation = readWorkSuggestionObservation(sessionRead, itemId);
  const connected = readConnectedCoverage(find(WORK_SUGGESTION_SOURCE_BRANCH_ID), actionId, triageSchema);
  return {
    observation, sourceCoverage: connected.coverage,
    fingerprint: connected.fingerprint !== undefined && 'fingerprint' in observation
      ? [observation.fingerprint, [...connected.fingerprint]] : null,
  };
}

export async function readJoinedWorkSuggestionSessionInvocation(
  store: Pick<WorkflowCoordinatorStore, 'readByLogicalInvocation' | 'readCurrent'>,
  runId: string, joinedInvocationId: string,
) {
  const joined = await store.readByLogicalInvocation(joinedInvocationId);
  if (!joined) return undefined;
  const scope: Parameters<WorkflowCoordinatorStore['readCurrent']>[0]['scope'] = [
    { kind: 'branch', blockId: WORK_SUGGESTION_JOIN_BLOCK_ID, branchId: WORK_SUGGESTION_SESSION_BRANCH_ID },
  ];
  const branch = await store.readCurrent({ runId, blockId: WORK_SUGGESTION_JOIN_BLOCK_ID, scope, parentKey: joined.key, memberOrdinal: '0' });
  if (!branch) return undefined;
  return await store.readCurrent({ runId, blockId: WORK_SUGGESTION_SESSION_READ_BLOCK_ID, scope, parentKey: branch.key, memberOrdinal: '0' });
}

export async function publishWorkSuggestion(params: Readonly<{
  accountId: string;
  credentials: StoredCredentials;
  serverId: string;
  sessionId: string;
  itemId: string;
  runId: string;
  invocationId: string;
  observation: Extract<ReturnType<typeof readWorkSuggestionObservation>, { fingerprint: string }>;
  sourceCoverage?: WorkSuggestionSourceCoverageV1;
  signal?: AbortSignal;
}>) {
  const { accountId, credentials, serverId, sessionId, itemId, runId, invocationId, observation, signal } = params;
  return await createCredentialedAccountArtifactStore(credentials, { serverIdentityId: serverId }).writeNotice({
    accountId,
    source: { kind: 'host', topic: 'work_suggestion', sourceInstanceId: JSON.stringify([serverId, sessionId]),
      subject: itemId, operation: { kind: 'new_session', target: { serverId } } },
    type: 'update',
    title: observation.itemTitle,
    resolved: observation.kind === 'complete',
    suggestion: {
      fingerprint: observation.fingerprint,
      observation: { runId, stepId: invocationId },
      itemTitle: observation.itemTitle,
      sessionTitle: observation.sessionTitle,
      reason: observation.reason,
      observedAtMs: observation.observedAtMs,
      ...(params.sourceCoverage ? { sourceCoverage: params.sourceCoverage } : {}),
    },
    signal,
  });
}
