import { join } from 'node:path';
import { isRecord, parseTimestampMs, readString } from '@happier-dev/plugin-sdk';
import { readAgentAccountingJsonlSource } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentExternalSessionsReadAccountingRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { resolveClaudeConfigDir, type ClaudeExternalSessionSource } from '../surfaces/sessions/external/source.js';
import { readClaudeProjectTranscriptPath } from '../surfaces/sessions/external/files.js';
import { buildClaudeAssistantUsageObservation, readClaudeUsageAccounting } from './buildAssistantObservation.js';
import { buildClaudeSdkResultUsageObservation, isClaudeSdkUsageResult } from './buildSdkResultObservation.js';
import { readClaudeTranscriptProviderSessionId } from '../../protocol/providerIdentity.js';

/** Rename this when a record's declaration changes: each saved source is then reread once.
 * That corrects the records a Home holds one by one. What it already added to a quarter-hour sum stays until the history is deleted and read again. */
const CLAUDE_ACCOUNTING_PROJECTION = 'reasoning-in-output,hour-long-cache-writes';

export function readClaudeNativeAccounting(request: AgentExternalSessionsReadAccountingRequest, source: ClaudeExternalSessionSource, env: NodeJS.ProcessEnv) {
  const root = join(resolveClaudeConfigDir({ source, env }), 'projects');
  return readAgentAccountingJsonlSource({ roots: [root], sourceKey: root, projection: CLAUDE_ACCOUNTING_PROJECTION, invocation: request,
    ...(request.cursor ? { cursor: request.cursor } : {}),
    projectRecord(record, state, filePath) {
      if (!isRecord(record)) return { state, observations: [], incomplete: true };
      const nativeSessionId = readClaudeTranscriptProviderSessionId(record) ?? state.sessionId;
      const cwd = readString(record.cwd) ?? (nativeSessionId === state.sessionId ? state.cwd : undefined);
      const nextState = nativeSessionId ? { sessionId: nativeSessionId, ...(cwd ? { cwd } : {}) } : state;
      // A fork starts with a copy of the conversation it came from, which counts its own replies.
      if (isRecord(record.forkedFrom)) return { state: nextState, observations: [] };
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
      if (!nativeSessionId || observedAt === null || !nativeRecordId) return { state: nextState, observations: [], incomplete: true };
      const modelId = readString(observation.modelId) ?? null;
      const transcript = readClaudeProjectTranscriptPath(root, filePath);
      const sessionSourceFields = transcript?.length === 2 && transcript[1] === `${nativeSessionId}.jsonl`
        && (!source.projectId || source.projectId === transcript[0])
        ? { projectId: transcript[0] } : undefined;
      return { state: nextState, observations: [{ nativeSessionId, observedAt, ...(observation.inferenceId ? { inferenceId: observation.inferenceId } : {}),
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
