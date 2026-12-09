import { basename, dirname } from 'node:path';
import { isRecord, parseTimestampMs, readString } from '@happier-dev/plugin-sdk';
import type { AgentExternalSessionsInvocation, AgentExternalSessionsReadAccountingRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { discoverAgentAccountingJsonlSource, readAgentAccountingJsonlSource } from '@happier-dev/plugin-sdk/sessions/file-stores';

export const QWEN_USAGE_SOURCE = 'qwen-native-token-usage';

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// Qwen v0.29.7 reports inclusive output with these auth modes and reports
// reasoning separately with its Gemini and Anthropic wire modes.
const inclusiveOutput = new Set(['openai', 'openai-responses', 'qwen-oauth', 'qwen-subscription']);
const separateReasoning = new Set(['gemini', 'vertex-ai', 'anthropic']);

function qwenUsageFileFormat(root: string) {
  return {
    logicalFilePath(path: string) {
      return dirname(path) === root && /^token-usage-[0-9]{4}-(0[1-9]|1[0-2])\.jsonl$/.test(basename(path)) ? path : null;
    },
    withReadView<T>(path: string, _invocation: AgentExternalSessionsInvocation, read: (path: string) => Promise<T>) {
      return read(path);
    },
  };
}

export function discoverQwenNativeAccountingSource(root: string, signal: AbortSignal) {
  return discoverAgentAccountingJsonlSource([root], signal, qwenUsageFileFormat(root).logicalFilePath);
}

export function readQwenNativeAccounting(request: AgentExternalSessionsReadAccountingRequest, root: string) {
  return readAgentAccountingJsonlSource({
    roots: [root], sourceKey: root, cursor: request.cursor, invocation: request, fileFormat: qwenUsageFileFormat(root),
    projectRecord(value, state) {
      if (!isRecord(value) || value.schemaVersion !== 1) return { state, observations: [], incomplete: true };
      const { authType, inputTokens, outputTokens, cachedTokens, thoughtsTokens, totalTokens } = value;
      const id = readString(value.id);
      const executionId = readString(value.executionId);
      const nativeSessionId = readString(value.sessionId);
      const model = readString(value.model);
      const observedAt = typeof value.timestamp === 'string' ? parseTimestampMs(value.timestamp) : null;
      if (!id || !nativeSessionId || !model || observedAt === null || typeof authType !== 'string'
        || (value.executionId !== undefined && executionId === null)
        || !isTokenCount(inputTokens) || !isTokenCount(outputTokens) || !isTokenCount(cachedTokens)
        || !isTokenCount(thoughtsTokens) || !isTokenCount(totalTokens)) {
        return { state, observations: [], incomplete: true };
      }
      const outputIncludesReasoning = inclusiveOutput.has(authType) ? true
        : separateReasoning.has(authType) ? false : undefined;
      return { state, observations: [{
        nativeSessionId,
        observedAt,
        ...(executionId ? { inferenceId: executionId } : {}),
        accounting: { inputIncludesCache: true, ...(outputIncludesReasoning === undefined ? {} : { outputIncludesReasoning }) },
        observation: {
          provider: 'qwen', source: QWEN_USAGE_SOURCE, scope: 'turn_delta', key: executionId ?? id,
          modelId: model === 'unknown' ? null : model,
          tokens: { input: inputTokens, output: outputTokens, cacheRead: cachedTokens,
            cacheWrite: null, reasoning: thoughtsTokens, total: totalTokens },
          cost: null, contextUsedTokens: null, contextWindowTokens: null,
        },
      }] };
    },
  });
}
