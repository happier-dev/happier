import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { isRecord, parseTimestampMs, readString } from '@happier-dev/plugin-sdk';
import { discoverAgentAccountingJsonlSource, readAgentAccountingJsonlSource } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { canonicalizePath, isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import type { AgentExternalSessionAccountingObservation, AgentExternalSessionsInvocation, AgentExternalSessionsReadAccountingRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { withCodexCompressedRolloutReadView } from '../rollout/discovery/compressed.js';
import { homeEntries } from '../rollout/discovery/homeEntries.js';
import { isCodexRolloutFilePath, resolveCodexLogicalRolloutPath } from '../rollout/discovery/indexData.js';
import type { CodexExternalSessionSource } from '../surfaces/sessions/external/models.js';
import { normalizeCodexTokenUsage } from './tokenCountMessage.js';
import { estimateUsageModelCost } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveUsageTokenCategories, type UsageObservationTokens } from '@happier-dev/plugin-sdk/agents/runtime';

export const CODEX_NATIVE_ACCOUNTING_SOURCE = 'codex-native-accounting';

/** Rename this when a record's declaration changes: each saved source is then reread once. */
const CODEX_ACCOUNTING_PROJECTION = 'own-requests-once';

const codexAccountingFileFormat = {
  retainsPlainFrontierInReadView: true,
  logicalFilePath(path: string) {
    return isCodexRolloutFilePath(path) ? resolveCodexLogicalRolloutPath(path) : null;
  },
  withReadView<T>(filePath: string, invocation: AgentExternalSessionsInvocation, read: (path: string) => Promise<T>) {
    return withCodexCompressedRolloutReadView([{ filePath }], invocation, ([view]) => read(view!.filePath));
  },
};

/** Codex ids are UUIDv7: up to the second dash they are the time they were made. Some older turns have another id. */
const isTimed = (id: string) => id[14] === '7';
const isMadeSince = (turnId: string, sessionId: string) => isTimed(turnId) && turnId.slice(0, 13) >= sessionId.slice(0, 13);

const tokenFacets = ['total', 'input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'] as const;

function subtractTokens(total: UsageObservationTokens, earlier: UsageObservationTokens | undefined): UsageObservationTokens {
  const beyond = (facet: keyof UsageObservationTokens) => total[facet] === null ? null : total[facet] - (earlier?.[facet] ?? 0);
  return { total: beyond('total'), input: beyond('input'), output: beyond('output'),
    cacheRead: beyond('cacheRead'), cacheWrite: beyond('cacheWrite'), reasoning: beyond('reasoning') };
}

/** Codex's last running total, and what of it isn't this conversation's own. Below zero, Codex forgot own requests. */
type CodexCounter = Readonly<{ total: UsageObservationTokens; start?: UsageObservationTokens }>;

function advanceCodexCounter(counter: CodexCounter | null, total: UsageObservationTokens, last: UsageObservationTokens | null,
  isFork: boolean): CodexCounter | null {
  if (!counter) {
    // A fork's running total goes on from the conversation it came from. Its first request says where it started.
    if (!isFork) return { total };
    return last && { total, start: subtractTokens(total, last) };
  }
  if (!tokenFacets.some(facet => total[facet] !== null && total[facet] < (counter.total[facet] ?? 0))) return { ...counter, total };
  // Codex can reopen a conversation with an earlier total, or none. Then only the last request is new. Without one
  // the fall is reported as it is, and the accounting says that something is unknown.
  return last ? { total, start: subtractTokens(subtractTokens(total, last), subtractTokens(counter.total, counter.start)) } : { total };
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

/** A change names the physical log. The cursor knows it by its path in the home, which can link the folder. */
async function toLogicalPaths(changedFiles: readonly string[], roots: readonly string[]): Promise<string[]> {
  const folders = await Promise.all(roots.map(async root => ({ root, physical: await canonicalizePath(root) })));
  return changedFiles.map(path => {
    const folder = folders.find(({ physical }) => isCanonicalAbsolutePathInsideRoot(physical, path));
    return folder ? join(folder.root, relative(folder.physical, path)) : path;
  });
}

export async function readCodexNativeAccounting(request: AgentExternalSessionsReadAccountingRequest, source: CodexExternalSessionSource, env: NodeJS.ProcessEnv) {
  const homes = await homeEntries({ source, env, signal: request.signal, deadlineAtMs: request.deadlineAtMs });
  const roots = accountingRoots(homes.map(({ codexHome }) => codexHome));
  const invocation = request.changedFiles?.length
    ? { ...request, changedFiles: await toLogicalPaths(request.changedFiles, roots) } : request;
  return readAgentAccountingJsonlSource({ roots, sourceKey: JSON.stringify(roots), projection: CODEX_ACCOUNTING_PROJECTION, invocation, fileFormat: codexAccountingFileFormat,
    ...(request.cursor ? { cursor: request.cursor } : {}),
    projectRecord(record, state, filePath, recordOffsetBytes) {
      if (!isRecord(record)) return { state, observations: [], incomplete: true };
      const payload = isRecord(record.payload) ? record.payload : null;
      if (record.type === 'session_meta' && payload) {
        const id = readString(payload.id);
        // The first header names the conversation this file belongs to. Another
        // one opens the history an older Codex copied in from its parent.
        if (id && state.sessionId && id !== state.sessionId) {
          return { state: { ...state, copying: 'true' }, observations: [] };
        }
        const forkedFrom = readString(payload.forked_from_id);
        const parent = forkedFrom ?? readString(payload.parent_thread_id);
        const cwd = readString(payload.cwd);
        return { state: { ...state, ...(id ? { sessionId: id } : {}), ...(cwd ? { cwd } : {}), ...(parent ? { parentSessionId: parent } : {}),
          // Codex can copy only the end of the parent's history, without its header.
          ...(id && !state.sessionId && forkedFrom && isTimed(id) ? { copying: 'true' } : {}) }, observations: [] };
      }
      const startedTurnId = record.type === 'turn_context' || (record.type === 'event_msg' && payload?.type === 'task_started')
        ? readString(payload?.turn_id) : null;
      if (state.copying && startedTurnId && state.sessionId && isMadeSince(startedTurnId, state.sessionId)) {
        // The copy ends where the first turn begins that is as old as the fork or younger.
        const { copying: _copying, ...own } = state;
        state = own;
      }
      if (record.type === 'turn_context' && payload) return { state: { ...state,
        ...(readString(payload.model) ? { model: String(payload.model) } : {}),
        ...(readString(payload.turn_id) ? { turnId: String(payload.turn_id) } : {}) }, observations: [] };
      const modern = record.type === 'token_usage_record' ? payload : null;
      const legacy = record.type === 'event_msg' && payload?.type === 'token_count' && isRecord(payload.info) ? payload.info : null;
      if (!modern && !legacy) return { state, observations: [] };
      let tokens = normalizeCodexTokenUsage(modern?.usage ?? legacy?.total_token_usage);
      if (legacy && tokens) {
        const counter = state.copying ? { total: tokens, start: tokens }
          : advanceCodexCounter(state.counter ? JSON.parse(state.counter) as CodexCounter : null, tokens,
            normalizeCodexTokenUsage(legacy.last_token_usage), Boolean(state.parentSessionId));
        if (counter) state = { ...state, counter: JSON.stringify(counter) };
        tokens = counter && subtractTokens(tokens, counter.start);
      }
      // The first conversation has a rollout of its own, with the copied replies and totals.
      if (state.copying) return { state, observations: [] };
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
      // A running total names no reply, but nothing of it is missing.
      return { state, observations: [observation], ...((scope === 'turn_delta' && !inferenceId) || !modelId ? { incomplete: true } : {}) };
    },
  });
}
