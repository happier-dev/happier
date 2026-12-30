import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import * as z from 'zod/mini';
import axios from '@/api/client/credentialAxios';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { readCurrentSessionGoalConditionAnswersV1, readSessionWorkStatePrimaryGoalV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { SessionTurnInitiatorV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT } from '@happier-dev/protocol/actions/specs/session/transcript';
import { WorkflowSessionContextGoalV1Schema, WorkflowSessionContextV1Schema } from '@happier-dev/protocol/workflows/workflowSessionContextV1';
import type { WorkflowSessionContextV1 } from '@happier-dev/protocol/workflows';
import { projectWorkflowGoalCriterionV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import type { StoredCredentials } from '@/persistence';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getSessionTranscriptWithContext } from '@/session/services/getSessionTranscript';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { WorkflowInputResolutionError, type WorkflowValueResolutionRuntime } from './input';

type ContextReaderParams = Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  /** Origin from the immutable accepted snapshot, never the step conversation. */
  originSessionId: string | undefined;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: (request: Readonly<{ method: 'GET' | 'POST'; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
}>;

/** The server reconciles cumulative and delta observations; the daemon never accumulates usage. */
async function readUsage(params: ContextReaderParams, sessionId: string, startMs: number | undefined): Promise<WorkflowSessionContextV1['usage']> {
  if (startMs === undefined) return { kind: 'unavailable' };
  const path = '/v2/usage/query';
  const body: UsageAnalyticsQueryRequest = UsageAnalyticsQueryRequestSchema.parse({
    filters: { sessionIds: [sessionId] }, dateRange: { startMs }, includeSeries: false,
  });
  const headers = params.resolveAuthorizationHeaders?.({ method: 'POST', path, body })
    ?? (params.resolveAuthorizationHeaders ? null : { Authorization: `Bearer ${params.credentials.token}` });
  if (!headers) throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
  const response = await axios.post(`${resolveServerHttpBaseUrl()}${path}`, body, {
    headers: { ...headers, 'Content-Type': 'application/json' },
    ...(params.signal ? { signal: params.signal } : {}), validateStatus: () => true,
  });
  if (response.status !== 200) throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
  const query = UsageAnalyticsQueryResponseSchema.parse(response.data);
  const tokensUsed = resolveUsageMeasuredTokens(query.totals.tokens).total;
  return query.totals.eventCount === 0 || tokensUsed === null ? { kind: 'unavailable' }
    : { kind: 'accounted', tokensUsed };
}

const StrippedWorkflowSessionContextGoalSchema = lazyZodSchema(() => {
  const strip = <T extends z.ZodMiniObject>(schema: T) =>
    z.core.clone(schema, { ...schema._zod.def, catchall: undefined }) as z.ZodMiniObject<T['shape'], z.core.$strip>;
  return strip(WorkflowSessionContextGoalV1Schema);
});

const StrippedWorkflowSessionContextGoalCapabilitiesSchema = lazyZodSchema(() => {
  const strip = <T extends z.ZodMiniObject>(schema: T) =>
    z.core.clone(schema, { ...schema._zod.def, catchall: undefined }) as z.ZodMiniObject<T['shape'], z.core.$strip>;
  return strip(WorkflowSessionContextGoalV1Schema.shape.goalCapabilities._zod.def.innerType);
});

/** Authorized canonical Session/usage readers, refreshed for each preparation or condition evaluation. */
export function createProductionWorkflowSessionContextReader(params: ContextReaderParams): Required<Pick<WorkflowValueResolutionRuntime,
  'resolveSessionContext' | 'resolveSessionContextField' | 'createSessionContextFieldResolver'>> {
  const read = async (recentTurns: number, includeUsage = true): Promise<WorkflowSessionContextV1> => {
    try {
      params.signal?.throwIfAborted();
      if (!params.originSessionId) throw new WorkflowInputResolutionError('invalid_reference_scope');
      const target = await resolveSessionTransportContext({ reason: 'session-content', usage: 'read', exact: true, credentials: params.credentials, idOrPrefix: params.originSessionId,
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
      });
      if (!target.ok || target.sessionId !== params.originSessionId) throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
      const metadata = tryDecryptSessionOwnerMetadataView({ credentials: params.credentials,
        rawSession: target.rawSession, accountEncryptionMode: target.accountEncryptionCurrentness.mode });
      if (!metadata || metadata.machineId !== params.machineId) throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
      const workState = readSessionWorkStateV1FromMetadata(metadata);
      const goalItem = readSessionWorkStatePrimaryGoalV1(workState);
      // Project known goal fields through the existing owner schema and exclude native usage.
      const goal = goalItem ? StrippedWorkflowSessionContextGoalSchema.parse({ ...goalItem,
        ...(goalItem.conditions ? { conditions: goalItem.conditions.map(projectWorkflowGoalCriterionV1) } : {}),
        ...(goalItem.conditionAnswers ? { conditionAnswers: readCurrentSessionGoalConditionAnswersV1(goalItem) } : {}),

        ...(goalItem.goalCapabilities ? { goalCapabilities: StrippedWorkflowSessionContextGoalCapabilitiesSchema.parse(goalItem.goalCapabilities) } : {}),
      }) : undefined;
      const [usage, projection] = await Promise.all([
        includeUsage ? readUsage(params, target.sessionId, goal?.startedAt ?? goal?.createdAt).catch(error => {
          if (params.signal?.aborted) throw error;
          return { kind: 'unavailable' as const };
        }) : Promise.resolve({ kind: 'unavailable' as const }),
        recentTurns > 0
          ? fetchSessionTurnsProjection({ token: params.credentials.token, sessionId: target.sessionId,
              recentCommittedTurns: recentTurns,
              ...(params.signal ? { signal: params.signal } : {}),
              ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
            })
          : Promise.resolve(null),
      ]);
      const turns: WorkflowSessionContextV1['turns'] = [];
      let truncated = false;
      if (recentTurns > 0) {
        if (!projection) throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
        // A committed Turn may contain several user/assistant rows, or tools only.
        // Select Turn records first, then join the canonical transcript within their anchors.
        const selected = projection.turns.map((turn) => {
            const initiator = SessionTurnInitiatorV1Schema.safeParse(turn.initiator);
            const anchors = turn.transcriptAnchors;
            const exactSeqs = [...(anchors?.userMessageSeqs ?? []),
              ...(anchors?.startUserMessageSeq !== undefined ? [anchors.startUserMessageSeq] : []),
              ...(anchors?.finalAssistantMessageSeq != null ? [anchors.finalAssistantMessageSeq] : [])];
            const startSeq = anchors?.startSeqInclusive ?? (exactSeqs.length ? Math.min(...exactSeqs) : undefined);
            const endSeq = anchors?.endSeqInclusive ?? anchors?.finalAssistantMessageSeq;
            if (!initiator.success || !anchors || startSeq === undefined || endSeq == null || endSeq < startSeq) {
              throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
            }
            return { initiator: initiator.data, exactSeqSet: new Set(exactSeqs), startSeq, endSeq, parts: [] as { seq: number; text: string }[] };
          });
        const oldestStartSeq = selected.length ? Math.min(...selected.map((turn) => turn.startSeq)) : null;
        const newestEndSeq = selected.length ? Math.max(...selected.map((turn) => turn.endSeq)) : null;
        const exactSeqToTurn = new Map<number, (typeof selected)[number]>();
        for (const candidate of selected) {
          for (const seq of candidate.exactSeqSet) {
            if (!exactSeqToTurn.has(seq)) exactSeqToTurn.set(seq, candidate);
          }
        }
        const sortedIntervals = [...selected].sort((left, right) => left.startSeq - right.startSeq);
        let intervalsDisjoint = true;
        for (let i = 1; i < sortedIntervals.length; i += 1) {
          if (sortedIntervals[i - 1]!.endSeq >= sortedIntervals[i]!.startSeq) {
            intervalsDisjoint = false;
            break;
          }
        }
        const findTurnByInterval = (seq: number): (typeof selected)[number] | undefined => {
          if (!intervalsDisjoint) {
            return selected.find((candidate) => seq >= candidate.startSeq && seq <= candidate.endSeq);
          }
          let low = 0;
          let high = sortedIntervals.length - 1;
          while (low <= high) {
            const mid = (low + high) >>> 1;
            const candidate = sortedIntervals[mid]!;
            if (seq < candidate.startSeq) high = mid - 1;
            else if (seq > candidate.endSeq) low = mid + 1;
            else return candidate;
          }
          return undefined;
        };
        let cursor: string | null = newestEndSeq === null ? null : String(newestEndSeq + 1);
        let scannedBefore: number | null = null;
        let covered = selected.length === 0;
        while (!covered) {
          const page = await getSessionTranscriptWithContext({ credentials: params.credentials,
            limit: SESSION_TRANSCRIPT_GET_MAX_LIMIT, direction: 'before', cursor,
            roles: ['user', 'assistant'], maxCharsPerMessage: null,
            ...(params.signal ? { signal: params.signal } : {}),
            ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
          }, { ...target, ownerMetadata: metadata });
          if (!page.ok) throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
          for (const item of page.items) {
            if (item.role !== 'user' && item.role !== 'assistant') continue;
            const seq = item.seq;
            const turn = seq === undefined ? undefined
              : exactSeqToTurn.get(seq) ?? findTurnByInterval(seq);
            if (!turn) continue;
            if (seq === undefined || item.text === undefined) throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
            turn.parts.push({ seq, text: item.text });
            truncated ||= item.truncated === true;
          }
          scannedBefore = page.nextCursor === null ? null : Number(page.nextCursor);
          covered = !page.hasMore || (scannedBefore !== null && oldestStartSeq !== null && scannedBefore <= oldestStartSeq);
          truncated ||= page.diagnostics.scanLimitReached;
          if (covered || page.diagnostics.scanLimitReached || page.nextCursor === null) break;
          cursor = page.nextCursor;
        }
        for (const turn of selected) {
          // A scan-limited page cannot establish an unvisited older empty turn.
          if (!covered && turn.parts.length === 0 && (scannedBefore === null || turn.startSeq < scannedBefore)) continue;
          turns.push({ initiator: turn.initiator, text: turn.parts.sort((left, right) => left.seq - right.seq)
            .map((part) => part.text).join('\n\n') });
        }
      }
      params.signal?.throwIfAborted();
      return WorkflowSessionContextV1Schema.parse({ ...(goal ? { goal } : {}), usage, turns, truncated });
    } catch (error) {
      if (params.signal?.aborted || error instanceof WorkflowInputResolutionError) throw error;
      throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
    }
  };
  const createSessionContextFieldResolver: NonNullable<WorkflowValueResolutionRuntime['createSessionContextFieldResolver']> = () => {
    let session: Promise<WorkflowSessionContextV1> | undefined;
    let usage: Promise<WorkflowSessionContextV1['usage']> | undefined;
    return async field => {
      try {
        params.signal?.throwIfAborted();
        const context = await (session ??= read(0, false));
        if (field === 'goal.currentRevision') return context.goal?.revision ?? null;
        let value = context.goal?.tokenBudget;
        if (field === 'usage.tokensUsed') {
          // read established this exact origin before any usage disclosure.
          const accounted = await (usage ??= readUsage(params, params.originSessionId!, context.goal?.startedAt ?? context.goal?.createdAt));
          value = accounted.kind === 'accounted' ? accounted.tokensUsed : undefined;
        }
        params.signal?.throwIfAborted();
        if (value === undefined || value === null) throw new WorkflowInputResolutionError('missing_reference');
        return value;
      } catch (error) {
        if (params.signal?.aborted || error instanceof WorkflowInputResolutionError) throw error;
        throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
      }
    };
  };
  return {
    resolveSessionContext: read,
    resolveSessionContextField: field => createSessionContextFieldResolver()(field),
    createSessionContextFieldResolver,
  };
}
