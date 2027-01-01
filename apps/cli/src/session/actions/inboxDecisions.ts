import {
  type InboxDecisionRowV1, type InboxDecisionsInputV1, type InboxDecisionsResultV1, type InboxDecisionSourceV1,
} from '@happier-dev/protocol/actions/appShellActionFamily';
import { buildAgentRequestSemanticSummary, formatAgentRequestAskHeadline, resolveAgentRequestKind } from '@happier-dev/protocol/activity/agentRequestSummary';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationSourceV1';
import { SessionPermissionDecisionActorV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';
import { SessionQuestionHandlerV1Schema } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { readSessionReadBatchFailureCodeV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import {
  isRecord, listPendingRequests, readCompletedQuestionAnswer, readSharedMetadataActionConfirmationState,
  readSharedMetadataPresentationCompletedRequests,
} from '@happier-dev/session-core/pending';
import { AgentStateSchema } from '@happier-dev/session-core/state';

import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readHomeRefusalCode } from '@/api/client/httpStatusError';
import { withStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';
import type { StoredCredentials } from '@/persistence';
import { openSessionForRead } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionSnapshotsBatch } from '@/session/transport/http/sessionsHttp';
import { readSessionAgentState } from './cliActionDeps/sessionStateReaders';

function unavailable(sessionId: string, reason: string): InboxDecisionSourceV1 {
  return { sessionId, status: 'unavailable', reason, rows: [] };
}

function requestPresentation(tool: string, kind: unknown, args: unknown, questionV1: unknown, source: unknown) {
  const request = { toolName: tool, requestKind: kind, questionV1 };
  const requestKind = isSessionActionConfirmationRequest({ source: typeof source === 'string' ? source : undefined })
    ? 'permission' : resolveAgentRequestKind(request);
  const subject = formatAgentRequestAskHeadline(buildAgentRequestSemanticSummary({ ...request, kind: requestKind, toolInput: args }));
  return { kind: requestKind === 'user_action' ? 'question' as const : 'approval' as const, ...(subject ? { subject } : {}) };
}

export async function readInboxDecisions(params: Readonly<{
  credentials: StoredCredentials;
  sources: InboxDecisionsInputV1['sources'];
  signal?: AbortSignal;
}>): Promise<InboxDecisionsResultV1> {
  const { credentials, signal } = params;
  const sessionIds = [...new Set(params.sources)];
  if (!sessionIds.length) return { status: 'decisions', sources: [] };
  const token = credentials.token;
  const snapshots = await fetchSessionSnapshotsBatch({ token, sessionIds, signal, accessProjectionVersion: 1, includeTurns: true })
    .catch((error: unknown) => {
      signal?.throwIfAborted();
      return readHomeRefusalCode(error) ?? 'session_read_unavailable';
    });
  if (typeof snapshots === 'string') {
    return { status: 'decisions', sources: sessionIds.map(id => unavailable(id, snapshots)) };
  }
  const currentness = [...snapshots.values()].some(part => part.detail?.status === 200)
    ? await readAccountEncryptionCurrentnessForRead({ token, credentials, signal }).catch((error: unknown) => {
        signal?.throwIfAborted();
        return readHomeRefusalCode(error) ?? 'account_encryption_unavailable';
      })
    : null;
  const sources = await withStoredCredentialRecoveryHistory(credentials, async history => Promise.all(sessionIds.map(async (sessionId): Promise<InboxDecisionSourceV1> => {
    const part = snapshots.get(sessionId);
    if (!part?.detail) return unavailable(sessionId, 'session_read_unavailable');
    const { detail, turns } = part;
    if (detail.status !== 200) return unavailable(sessionId,
      readSessionReadBatchFailureCodeV1(detail.body) ?? `http_${detail.status}`);
    if (typeof currentness === 'string' || !currentness) {
      return unavailable(sessionId, currentness ?? 'account_encryption_unavailable');
    }
    const rawSession = detail.body.session;
    const role = readSessionAccessProjectionRoleV1(rawSession);
    if (role === 'unavailable') return unavailable(sessionId, 'session_access_unavailable');
    const opened = await openSessionForRead({ credentials, rawSession, history,
      accountEncryptionMode: currentness.mode, recipientEnvelopeReadiness: currentness.recipientEnvelopeReadiness,
    }).catch(() => null);
    signal?.throwIfAborted();
    if (!opened?.crypto) return unavailable(sessionId, 'encryption_material_unavailable');
    const layout = rawSession.metadataLayoutVersion;
    if (role === 'recipient' && (!opened.metadata || layout !== SESSION_METADATA_LAYOUT_VERSION_V1)) {
      return unavailable(sessionId, 'shared_projection_unavailable');
    }
    const state = role === 'owner' && rawSession.agentState !== null
      ? AgentStateSchema.safeParse(readSessionAgentState({ ...opened.crypto, rawSession })).data ?? null : null;
    const actionConfirmations = readSharedMetadataActionConfirmationState(opened.metadata, layout);
    const completed = role === 'owner' ? state?.completedRequests
      : readSharedMetadataPresentationCompletedRequests(opened.metadata, layout);
    const sessionTurns = turns?.status === 200 ? turns.body : null;
    const rows: InboxDecisionRowV1[] = [];
    let missingQuestionTurns = false;
    for (const request of listPendingRequests({
      sessionId, active: rawSession.active, archivedAt: rawSession.archivedAt,
      latestTurnId: rawSession.latestTurnId, latestTurnStatus: rawSession.latestTurnStatus, sessionTurns,
      agentState: state, actionConfirmations, presentationCompletedRequests: completed ?? null, projected: null,
    })) {
      if (!sessionTurns && request.kind === 'user_action' && request.turnId && request.turnId !== rawSession.latestTurnId) {
        missingQuestionTurns = true;
        continue;
      }
      rows.push({ sessionId, requestId: request.id, at: request.createdAt, status: 'pending',
        ...(request.turnId ? { turnId: request.turnId } : {}),
        ...(typeof request.createdAt === 'number' ? { requestCreatedAt: request.createdAt } : {}),
        ...requestPresentation(request.tool, request.kind, request.arguments, request.questionV1, request.source) });
    }
    for (const [requestId, value] of Object.entries(completed ?? {})) {
      if (!isRecord(value) || typeof value.tool !== 'string'
        || (value.status !== 'approved' && value.status !== 'denied' && value.status !== 'canceled')) continue;
      const presentation = requestPresentation(value.tool, value.kind, value.arguments, value.questionV1, value.source);
      const actor = SessionQuestionHandlerV1Schema.safeParse(value.answeredBy).data
        ?? SessionPermissionDecisionActorV1Schema.safeParse(value.permissionDecisionActorV1).data;
      const answer = presentation.kind === 'question' ? Object.values(readCompletedQuestionAnswer({
        arguments: value.arguments, result: value.result, structuredAnswersV1: value.structuredAnswersV1,
        answers: value.answers, answerDetails: value.answerDetails,
        secretAnsweredQuestionIds: Array.isArray(value.secretAnsweredQuestionIds)
          ? value.secretAnsweredQuestionIds.filter((id): id is string => typeof id === 'string') : undefined,
      }).described ?? {}).filter(Boolean).join('\n') : '';
      rows.push({ ...presentation, sessionId, requestId,
        ...(typeof value.turnId === 'string' ? { turnId: value.turnId } : {}),
        ...(typeof value.createdAt === 'number' ? { requestCreatedAt: value.createdAt } : {}),
        at: typeof value.completedAt === 'number' ? value.completedAt : null, status: value.status,
        ...(answer ? { answer } : {}), ...(actor ? { answeredBy: actor } : {}) });
    }
    rows.sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity) || a.requestId.localeCompare(b.requestId));
    if (role === 'recipient') return { sessionId, status: 'partial', reason: 'shared_projection', rows };
    if (rawSession.agentState !== null && !state) {
      return rows.length ? { sessionId, status: 'partial', reason: 'agent_state_unavailable', rows }
        : unavailable(sessionId, 'agent_state_unavailable');
    }
    if (missingQuestionTurns) return { sessionId, status: 'partial', rows,
      reason: turns && turns.status !== 200 ? readSessionReadBatchFailureCodeV1(turns.body) ?? `http_${turns.status}` : 'session_turns_unavailable' };
    return { sessionId, status: 'read', rows };
  })));
  return { status: 'decisions', sources };
}
