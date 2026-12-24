import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { isRecord, parseTimestampMs, readString } from '@happier-dev/plugin-sdk';
import { discoverAgentAccountingJsonlSource, readAgentAccountingJsonlSource } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { canonicalizePath } from '@happier-dev/plugin-sdk/fs';
import type { AgentExternalSessionAccountingObservation, AgentExternalSessionsInvocation, AgentExternalSessionsReadAccountingRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { withCodexCompressedRolloutReadView } from '../rollout/discovery/compressed.js';
import { homeEntries } from '../rollout/discovery/homeEntries.js';
import { isCodexRolloutFilePath, resolveCodexLogicalRolloutPath } from '../rollout/discovery/indexData.js';
import type { CodexExternalSessionSource } from '../surfaces/sessions/external/models.js';
import { normalizeCodexTokenUsage } from './tokenCountMessage.js';
import { estimateUsageModelCost } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveUsageTokenCategories, type UsageObservationTokens } from '@happier-dev/plugin-sdk/agents/runtime';

export const CODEX_NATIVE_ACCOUNTING_SOURCE = 'codex-native-accounting';

/** Longer than writing the next copied line takes, shorter than any answer from a model. */
const COPIED_HISTORY_PAUSE_MS = 500;

const codexAccountingFileFormat = {
  retainsPlainFrontierInReadView: true,
  logicalFilePath(path: string) {
    return isCodexRolloutFilePath(path) ? resolveCodexLogicalRolloutPath(path) : null;
  },
  withReadView<T>(filePath: string, invocation: AgentExternalSessionsInvocation, read: (path: string) => Promise<T>) {
    return withCodexCompressedRolloutReadView([{ filePath }], invocation, ([view]) => read(view!.filePath));
  },
};

/** What a running total holds beyond an earlier one, or null when nothing says so. */
function tokensBeyond(total: UsageObservationTokens, earlier: UsageObservationTokens | null): UsageObservationTokens | null {
  if (!earlier) return null;
  const beyond = (facet: keyof UsageObservationTokens) => {
    const value = total[facet];
    return value == null ? null : Math.max(0, value - (earlier[facet] ?? 0));
  };
  return { total: beyond('total'), input: beyond('input'), output: beyond('output'),
    cacheRead: beyond('cacheRead'), cacheWrite: beyond('cacheWrite'), reasoning: beyond('reasoning') };
}

function accountingRoots(homes: readonly string[]): string[] {
  return homes.flatMap(home => [join(home, 'sessions'), join(home, 'archived_sessions')]);
}

export async function discoverCodexNativeAccountingSource(homes: readonly string[], signal: AbortSignal) {
  // Materialized homes may link native history directories. Watch the physical
  // roots while keeping the accounting cursor's existing logical source paths.
  const roots = [...new Set(await Promise.all(accountingRoots(homes).map(canonicalizePath)))];
  const inventory = await discoverAgentAccountingJsonlSource(roots, signal, codexAccountingFileFormat.logicalFilePath);
  return { roots, inventory };
}

export async function readCodexNativeAccounting(request: AgentExternalSessionsReadAccountingRequest, source: CodexExternalSessionSource, env: NodeJS.ProcessEnv) {
  const homes = await homeEntries({ source, env, signal: request.signal, deadlineAtMs: request.deadlineAtMs });
  const roots = accountingRoots(homes.map(({ codexHome }) => codexHome));
  return readAgentAccountingJsonlSource({ roots, sourceKey: JSON.stringify(roots), invocation: request, fileFormat: codexAccountingFileFormat,
    ...(request.cursor ? { cursor: request.cursor } : {}),
    projectRecord(record, state, filePath, recordOffsetBytes) {
      if (!isRecord(record)) return { state, observations: [], incomplete: true };
      const payload = isRecord(record.payload) ? record.payload : null;
      if (record.type === 'session_meta' && payload) {
        const id = readString(payload.id);
        // The first header names the conversation this file belongs to. Another
        // one opens the history an older Codex copied in from its parent.
        if (id && state.sessionId && id !== state.sessionId) {
          return { state: { ...state, copiedAt: String(parseTimestampMs(record.timestamp) ?? 0) }, observations: [] };
        }
        const parent = readString(payload.forked_from_id) ?? readString(payload.parent_thread_id);
        const cwd = readString(payload.cwd);
        return { state: { ...state, ...(id ? { sessionId: id } : {}), ...(cwd ? { cwd } : {}), ...(parent ? { parentSessionId: parent } : {}) }, observations: [] };
      }
      if (state.copiedAt) {
        // The copy was written in one go, so it ends at the first pause.
        const { copiedAt, ...own } = state;
        const writtenAt = parseTimestampMs(record.timestamp) ?? Number(copiedAt);
        state = writtenAt - Number(copiedAt) < COPIED_HISTORY_PAUSE_MS ? { ...own, copiedAt: String(writtenAt) } : own;
      }
      if (record.type === 'turn_context' && payload) return { state: { ...state,
        ...(readString(payload.model) ? { model: String(payload.model) } : {}),
        ...(readString(payload.turn_id) ? { turnId: String(payload.turn_id) } : {}) }, observations: [] };
      const modern = record.type === 'token_usage_record' ? payload : null;
      const legacy = record.type === 'event_msg' && payload?.type === 'token_count' && isRecord(payload.info) ? payload.info : null;
      if (!modern && !legacy) return { state, observations: [] };
      let tokens = normalizeCodexTokenUsage(modern?.usage ?? legacy?.total_token_usage);
      if (legacy && tokens && state.parentSessionId) {
        // A forked conversation continues the running total of the one it came from,
        // which has a rollout of its own. Its first request says where it started.
        if (state.copiedAt) return { state: { ...state, inherited: JSON.stringify(tokens) }, observations: [] };
        const { inherited = JSON.stringify(tokensBeyond(tokens, normalizeCodexTokenUsage(legacy.last_token_usage))) } = state;
        state = { ...state, inherited };
        tokens = tokensBeyond(tokens, JSON.parse(inherited) as UsageObservationTokens | null);
      }
      const nativeSessionId = readString(modern?.thread_id) ?? state.sessionId;
      const observedAt = parseTimestampMs(record.timestamp);
      if (!tokens || !nativeSessionId || observedAt === null) return { state, observations: [], incomplete: true };
      const nativeTurnId = readString(modern?.turn_id);
      const witnessedContextModel = !modern || (nativeTurnId && nativeTurnId === state.turnId)
        ? state.model : undefined;
      const modelId = readString(modern?.model) ?? readString(modern?.model_id) ?? witnessedContextModel ?? null;
      const inferenceId = readString(modern?.response_id);
      const scope = modern ? 'turn_delta' as const : 'session_cumulative' as const;
      const estimate = estimateUsageModelCost(modelId, resolveUsageTokenCategories(tokens, { inputIncludesCache: true, outputIncludesReasoning: true }));
      const observation: AgentExternalSessionAccountingObservation = { nativeSessionId, observedAt,
        ...(state.cwd && nativeSessionId === state.sessionId ? { project: { rootPath: state.cwd } } : {}),
        accounting: { inputIncludesCache: true, outputIncludesReasoning: true },
        ...(inferenceId ? { inferenceId } : {}),
        ...(state.parentSessionId ? { parentNativeSessionId: state.parentSessionId } : {}),
        observation: { provider: 'codex', source: CODEX_NATIVE_ACCOUNTING_SOURCE, scope,
          key: inferenceId ?? `${createHash('sha256').update(filePath).digest('base64url')}:${recordOffsetBytes}:${createHash('sha256').update(JSON.stringify(record)).digest('base64url')}`, modelId, tokens,
          cost: estimate ? { reportedUsd: null, estimatedUsd: estimate.estimatedUsd, currency: 'USD', billingContext: 'unknown', costSource: 'pricing_estimate',
            ...(estimate.breakdown ? { breakdown: estimate.breakdown } : {}) } : null,
          contextUsedTokens: null, contextWindowTokens: null } };
      return { state, observations: [observation], ...(!inferenceId || !modelId ? { incomplete: true } : {}) };
    },
  });
}
