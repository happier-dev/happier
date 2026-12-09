import { basename, dirname } from 'node:path';
import { z } from 'zod';
import { parseTimestampMs } from '@happier-dev/plugin-sdk';
import type { AgentExternalSessionsInvocation, AgentExternalSessionsReadAccountingRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { discoverAgentAccountingJsonlSource, readAgentAccountingJsonlSource } from '@happier-dev/plugin-sdk/sessions/file-stores';

export const QWEN_USAGE_SOURCE = 'qwen-native-token-usage';

const count = z.number().int().nonnegative();
const usageRecord = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  executionId: z.string().min(1).optional(),
  timestamp: z.string(),
  sessionId: z.string().min(1),
  model: z.string().min(1),
  authType: z.string(),
  inputTokens: count,
  outputTokens: count,
  cachedTokens: count,
  thoughtsTokens: count,
  totalTokens: count,
});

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
      const parsed = usageRecord.safeParse(value);
      if (!parsed.success) return { state, observations: [], incomplete: true };
      const record = parsed.data;
      const observedAt = parseTimestampMs(record.timestamp);
      if (observedAt === null) return { state, observations: [], incomplete: true };
      const outputIncludesReasoning = inclusiveOutput.has(record.authType) ? true
        : separateReasoning.has(record.authType) ? false : undefined;
      return { state, observations: [{
        nativeSessionId: record.sessionId,
        observedAt,
        ...(record.executionId ? { inferenceId: record.executionId } : {}),
        accounting: { inputIncludesCache: true, ...(outputIncludesReasoning === undefined ? {} : { outputIncludesReasoning }) },
        observation: {
          provider: 'qwen', source: QWEN_USAGE_SOURCE, scope: 'turn_delta', key: record.executionId ?? record.id,
          modelId: record.model === 'unknown' ? null : record.model,
          tokens: { input: record.inputTokens, output: record.outputTokens, cacheRead: record.cachedTokens,
            cacheWrite: null, reasoning: record.thoughtsTokens, total: record.totalTokens },
          cost: null, contextUsedTokens: null, contextWindowTokens: null,
        },
      }] };
    },
  });
}
