import { resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { actionTargetUnavailable } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readNonEmptyString, readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { projectOwnSessionCaptureRequestV1 } from '@happier-dev/protocol/workflows';
import { findSessionRollbackRange, readSessionRollbackRangesV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { readRetainedSessionWorkflowCaptureRuns } from '@/daemon/executionRunRegistry';
import { fetchEncryptedTranscriptMessagesPage, MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { openSessionMessageContent, readSessionMetadataViews, readSessionOwnerLocality, SessionMessageContentError } from '@/session/transport/encryption/sessionEncryptionContext';
import { resolveSessionTransportContext } from './resolveSessionTransportContext';

function captureReadRefusal(errorCode: string) {
  return { ok: false as const, errorCode, error: errorCode };
}

function projectRetainedHelperRun(run: ExecutionRunState, order: number) {
  const backendKey = readBackendTargetKeyV2(run.backendTarget);
  const target = AgentExecutionTargetV1Schema.safeParse(run.launch?.runnerAgentTarget
    ?? (backendKey ? parseBackendTargetKeyV2(backendKey) : undefined));
  const actor = target.success ? { kind: 'agent' as const, agentTarget: target.data }
    : run.roleId ? { kind: 'role' as const, roleId: run.roleId } : undefined;
  const historicalQuestion = run.roleId === 'second_opinion'
    ? readNonEmptyString(readRecord(readRecord(run.intentInput).input).question) : undefined;
  const requiredInputs = [
    ...Object.keys(run.launch?.secretReferenceOverlay?.bindings ?? {}).map(name => ({ name, kind: 'saved_secret' as const })),
    ...(run.launch?.startEnvironment?.names ?? []).map(name => ({ name, kind: 'key' as const })),
    ...(run.authoredConnectedServiceIds ?? []).map(name => ({ name, kind: 'account' as const })),
    ...(run.authoredWorkingFolder ? [{ name: 'Working folder', kind: 'folder' as const }] : []),
  ];
  return {
    id: `run:${run.runId}`,
    kind: 'helper_run' as const,
    title: run.display?.title ?? 'Helper run',
    requestText: run.authoredInstructions ?? historicalQuestion ?? '',
    ...(actor ? { actor } : {}),
    outcome: run.status,
    order,
    dependsOnIds: [],
    ...(requiredInputs.length ? { requiredInputs } : {}),
  };
}

/** Read the authorized Session and its local retained Runs without going through a live Session. */
export async function readSessionWorkflowCaptureSources(params: Omit<Parameters<typeof resolveSessionTransportContext>[0],
  'idOrPrefix' | 'reason' | 'exact' | 'usage'> & Readonly<{
  sessionId: string;
  requesterAccountId: string;
  homeId: string;
  localMachineId: string | null;
  readOnSessionMachine: (machineId: string) => Promise<unknown>;
}>) {
  const { sessionId, requesterAccountId, homeId, credentials, resolveAuthorizationHeaders, signal } = params;
  const target = await resolveSessionTransportContext({
    ...params, idOrPrefix: sessionId, exact: true, reason: 'session-content', usage: 'owner-read',
  });
  if (!target.ok) return captureReadRefusal(target.code);
  const { rawSession } = target;
  if (rawSession.effectiveAccess?.capabilities.readTranscript === false) return captureReadRefusal('session_access_denied');
  const accessRole = readSessionAccessProjectionRoleV1(rawSession);
  if (accessRole === 'unavailable') return captureReadRefusal('session_access_denied');
  const ownerAccountId = rawSession.ownerAccountId ?? (accessRole === 'owner' ? requesterAccountId : undefined);
  const fallbackViews = target.historyView ? null : readSessionMetadataViews({
    credentials, rawSession, accountEncryptionMode: target.accountEncryptionCurrentness.mode,
    recipientEnvelopeReadiness: target.accountEncryptionCurrentness.recipientEnvelopeReadiness,
    ...(target.ctx ? { ctx: target.ctx } : {}),
  });
  const metadata = target.historyView?.ownerMetadata ?? fallbackViews?.ownerMetadata ?? null;
  if (accessRole === 'owner') {
    if (!metadata || !ownerAccountId) return captureReadRefusal('encryption_material_unavailable');
    const machineId = readSessionOwnerLocality({ metadata, rawSession })?.machineId;
    if (!machineId) return actionTargetUnavailable('session_machine_absent');
    if (machineId !== params.localMachineId) return params.readOnSessionMachine(machineId);
    const work = readSessionWorkStateV1FromMetadata(metadata);
    const plan = (work?.items ?? [])
      .map((item, index) => ({ item, order: item.order ?? index }))
      .filter(({ item }) => item.kind === 'task' || item.kind === 'todo')
      .sort((left, right) => left.order - right.order)
      .map(({ item }, order) => {
        const agentId = item.agentId ?? work?.agentId;
        const agentTarget = agentId ? resolveAgentExecutionTargetFromSessionMetadata({ agent: agentId }, agentId) : null;
        return {
          id: `plan:${item.id}`,
          kind: 'plan_item' as const,
          title: item.title,
          requestText: item.title,
          ...(agentTarget ? { actor: { kind: 'agent' as const, agentTarget } } : {}),
          outcome: item.status,
          order,
          dependsOnIds: [],
        };
      });
    const retained = await readRetainedSessionWorkflowCaptureRuns({ sessionId, requesterAccountId, homeId });
    if (!retained) return captureReadRefusal('execution_run_state_unavailable');
    const helpers = [...retained]
      .filter(run => run.intent !== 'voice_agent')
      .sort((a, b) => a.startedAtMs - b.startedAtMs || a.runId.localeCompare(b.runId))
      .map((run, order) => projectRetainedHelperRun(run, plan.length + order));
    if (plan.length || helpers.length) return { kind: 'session_sources' as const, items: [...plan, ...helpers] };
  }
  if (!ownerAccountId) return captureReadRefusal('session_transcript_unavailable');
  const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(
    metadata ?? (target.presentation ?? fallbackViews?.presentation)?.metadata,
  );
  const ranges = readSessionRollbackRangesV1FromMetadata(metadata)?.ranges ?? [];
  const requests: NonNullable<ReturnType<typeof projectOwnSessionCaptureRequestV1>>[] = [];
  let afterSeq = 0;
  while (true) {
    const page = await fetchEncryptedTranscriptMessagesPage({
      token: credentials.token, resolveAuthorizationHeaders, sessionId, scope: 'main', roles: ['user'],
      limit: MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE, afterSeq, signal,
    });
    for (const row of page.messages) {
      if (findSessionRollbackRange(row.seq, ranges)) continue;
      let opened: unknown;
      try {
        opened = openSessionMessageContent({ ...target, content: row.content });
      } catch (error) {
        if (error instanceof SessionMessageContentError) return captureReadRefusal('session_transcript_content_unavailable');
        throw error;
      }
      const request = projectOwnSessionCaptureRequestV1({ sessionId, ownerAccountId, requesterAccountId, row, opened, agentTarget });
      if (request) requests.push(request);
    }
    if (!page.hasMore) return { kind: 'session_sources' as const, items: requests };
    if (page.nextAfterSeq === null || page.nextAfterSeq <= afterSeq) return captureReadRefusal('session_transcript_unavailable');
    afterSeq = page.nextAfterSeq;
  }
}
