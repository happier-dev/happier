import { join } from 'node:path';
import { isRecord, parseTimestampMs, readString } from '@happier-dev/plugin-sdk';
import { readAgentAccountingJsonlSource } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionsReadAccountingRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { resolveClaudeConfigDir, type ClaudeExternalSessionSource } from '../surfaces/sessions/external/source.js';
import { readClaudeProjectTranscriptPath } from '../surfaces/sessions/external/files.js';
import { buildClaudeAssistantUsageObservation, readClaudeUsageAccounting } from './buildAssistantObservation.js';
import { buildClaudeSdkResultUsageObservation, isClaudeSdkUsageResult } from './buildSdkResultObservation.js';
import { readClaudeProviderIdentityValue, readClaudeTranscriptProviderSessionId } from '../../protocol/providerIdentity.js';
import { readClaudeTranscriptMessageText } from '../transcripts/visibility.js';

/** Rename this when a record's declaration changes: each saved source is then reread once.
 * That corrects the records a Home holds one by one. What it already added to a quarter-hour sum stays until the history is deleted and read again. */
const CLAUDE_ACCOUNTING_PROJECTION = 'reasoning-in-output,hour-long-cache-writes,copied-replies-once';

export function readClaudeNativeAccounting(request: AgentExternalSessionsReadAccountingRequest, source: ClaudeExternalSessionSource, env: NodeJS.ProcessEnv) {
  const root = join(resolveClaudeConfigDir({ source, env }), 'projects');
  return readAgentAccountingJsonlSource({ roots: [root], sourceKey: root, projection: CLAUDE_ACCOUNTING_PROJECTION, invocation: request,
    ...(request.cursor ? { cursor: request.cursor } : {}),
    projectRecord(record, state, filePath) {
      if (!isRecord(record)) return { state, observations: [], incomplete: true };
      const nativeSessionId = readClaudeTranscriptProviderSessionId(record) ?? state.sessionId;
      const cwd = readString(record.cwd) ?? (nativeSessionId === state.sessionId ? state.cwd : undefined);
      const writtenInSessionId = readClaudeProviderIdentityValue(record.session_id);
      const isForkedCopy = isRecord(record.forkedFrom);
      const isClear = readClaudeTranscriptMessageText(record)?.startsWith('<command-name>/clear</command-name>');
      // After /clear and /branch, Claude goes on in a new log, but until it ends, session_id keeps naming the
      // conversation before it: the one the copy names, or the next one named. Empty means that it isn't known yet.
      const keptSessionId = isClear || isForkedCopy || state.keptSessionId === ''
        ? writtenInSessionId ?? (isClear ? '' : state.keptSessionId ?? '') : state.keptSessionId;
      const nextState = nativeSessionId ? { sessionId: nativeSessionId, ...(cwd ? { cwd } : {}),
        ...(keptSessionId === undefined ? {} : { keptSessionId }) } : state;
      // A fork starts with a copy of the conversation it came from, which counts its own replies.
      if (isForkedCopy) return { state: nextState, observations: [] };
      // A branch that Claude makes itself has no such mark, but its copied replies still name the first conversation in
      // session_id. They count there, also when its own log is gone, and the Home counts a reply it knows only once.
      const countedSessionId = writtenInSessionId && writtenInSessionId !== keptSessionId ? writtenInSessionId : nativeSessionId;
      const message = isRecord(record.message) ? record.message : null;
      const observedAt = parseTimestampMs(record.timestamp);
      const nativeRecordId = readString(record.uuid);
      const usage = message && isRecord(message.usage) ? message.usage : null;
      const observation = record.type === 'assistant' && usage
        ? buildClaudeAssistantUsageObservation({ usage, modelId: readString(message?.model), nativeRecordId, inferenceId: readString(message?.id), ...(observedAt === null ? {} : { observedAtMs: observedAt }) })
        : record.type === 'result'
          ? buildClaudeSdkResultUsageObservation({ result: record, modelId: readString(record.model) ?? '', ...(observedAt === null ? {} : { observedAtMs: observedAt }) })
          : null;
      if (!observation) return { state: nextState, observations: [],
        ...(isClaudeSdkUsageResult(record) ? { incomplete: true } : {}) };
      // Claude sets some copied replies to 0 and leaves only their details. Such a copy must not take the place of the reply's own record.
      if (observation.tokens.total === 0) return { state: nextState, observations: [] };
      if (!countedSessionId || observedAt === null || !nativeRecordId) return { state: nextState, observations: [], incomplete: true };
      const modelId = readString(observation.modelId) ?? null;
      const transcript = readClaudeProjectTranscriptPath(root, filePath);
      const sessionSourceFields = transcript?.length === 2 && transcript[1] === `${countedSessionId}.jsonl`
        && (!source.projectId || source.projectId === transcript[0])
        ? { projectId: transcript[0] } : undefined;
      return { state: nextState, observations: [{ nativeSessionId: countedSessionId, observedAt, ...(observation.inferenceId ? { inferenceId: observation.inferenceId } : {}),
        ...(sessionSourceFields ? { sessionSourceFields } : {}),
        ...(cwd ? { project: { rootPath: cwd } } : {}),
        accounting: readClaudeUsageAccounting(observation),
        observation: { provider: observation.provider, source: observation.source, scope: observation.scope,
          key: observation.inferenceId ? observation.key : nativeRecordId,
          modelId, tokens: observation.tokens, cost: observation.cost,
          contextUsedTokens: observation.contextUsedTokens, contextWindowTokens: observation.contextWindowTokens } }],
          ...(modelId === null || (observation.scope === 'turn_delta' && !observation.inferenceId) ? { incomplete: true } : {}) };
    },
  });
}
