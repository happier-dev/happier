import type { SDKResultMessage } from '@/backends/claude/sdk/types';
import { classifyClaudeConnectedServiceRuntimeAuthFailure } from '../connectedServices/classifyClaudeConnectedServiceRuntimeAuthFailure';
import { mapClaudeProviderFailureToUsageDetails } from '../connectedServices/mapClaudeRateLimitEventToUsageDetails';

export function createClaudeSdkResultFailure(result: SDKResultMessage) {
  const runtimeAuthClassification = classifyClaudeConnectedServiceRuntimeAuthFailure({ error: result })
    ?? classifyClaudeConnectedServiceRuntimeAuthFailure({
      error: result,
      details: mapClaudeProviderFailureToUsageDetails(result),
    });
  const detail = result.subtype === 'success'
    ? runtimeAuthClassification?.kind ?? 'error_during_execution'
    : String(result.subtype);
  return {
    detail,
    error: Object.assign(new Error(`Claude SDK error: ${detail}`), { runtimeAuthClassification }),
  };
}
