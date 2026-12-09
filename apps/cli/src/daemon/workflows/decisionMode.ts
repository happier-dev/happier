import type { WorkflowDecisionModeV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowJsonValue } from './workflowValues';

export type WorkflowDecisionModeValidationResultV1 =
  | Readonly<{ ok: true; value: WorkflowJsonValue }>
  | Readonly<{ ok: false; reason: string }>;

/**
 * Validates and normalizes the output of a tool-free typed `decisionMode` step.
 * Accepts either a typed JSON object/primitive or a raw JSON string from a model turn.
 */
export function validateWorkflowDecisionModeResultV1(
  mode: WorkflowDecisionModeV1,
  rawResult: WorkflowJsonValue | undefined,
  encoding: 'raw_text' | 'typed',
): WorkflowDecisionModeValidationResultV1 {
  let candidate: unknown = rawResult;
  if (encoding === 'raw_text') {
    if (typeof rawResult !== 'string') {
      return { ok: false, reason: 'decisionMode expected string output for raw_text encoding' };
    }
    const trimmed = rawResult.trim();
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return { ok: false, reason: 'decisionMode output must be valid JSON matching the declared decision schema' };
    }
  }

  let value: unknown = candidate;
  let reason: string | undefined;
  if (candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate) && 'value' in candidate) {
    const record = candidate as Record<string, unknown>;
    value = record.value;
    if (record.reason !== undefined) {
      if (typeof record.reason !== 'string') {
        return { ok: false, reason: 'decisionMode reason must be a string when provided' };
      }
      reason = record.reason;
    }
  }

  if (mode.kind === 'yesno') {
    if (typeof value !== 'boolean') {
      return { ok: false, reason: 'decisionMode yesno requires a boolean value' };
    }
    return { ok: true, value: reason !== undefined ? { value, reason } : { value } };
  }

  if (mode.kind === 'choice') {
    if (typeof value !== 'string' || !mode.choices.includes(value)) {
      return {
        ok: false,
        reason: `decisionMode choice value must be one of: ${mode.choices.join(', ')}`,
      };
    }
    return { ok: true, value: reason !== undefined ? { value, reason } : { value } };
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value < mode.min || value > mode.max) {
    return {
      ok: false,
      reason: `decisionMode score value must be a finite number between ${mode.min} and ${mode.max}`,
    };
  }
  return { ok: true, value: reason !== undefined ? { value, reason } : { value } };
}
