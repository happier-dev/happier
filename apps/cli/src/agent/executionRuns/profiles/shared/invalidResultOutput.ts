import type { decodeExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';

import type { ExecutionRunProfileBoundedCompleteResult } from '../ExecutionRunIntentProfile';

type ResultDecodeFailure = Extract<ReturnType<typeof decodeExecutionRunProfileResult>, { ok: false }>;

/**
 * A refused result names why: the decoder's reason and where in the schema its first issue failed. Only the schema
 * side is kept (schema path, keyword, and AJV's schema-worded message), never the instance pointer, which can name a
 * key the model wrote, and only the one issue the summary reads (AUTO-FIX-W16 item 4, REVIEW-DELTA7 F2).
 */
export function describeInvalidProfileResult(decoded: ResultDecodeFailure, lead = 'Agent output did not match the required result contract') {
  const first = decoded.issues?.[0];
  const issue = first ? { schemaPath: first.schemaPath, keyword: first.keyword, message: first.message } : null;
  return {
    code: 'invalid_output',
    message: `${lead} (${decoded.reason}${issue ? `: ${issue.schemaPath} ${issue.message}` : ''}).`,
    reason: decoded.reason,
    ...(issue ? { issue } : {}),
  };
}

/** Says why a structured answer could not be read. An Agent that ended its turn early wrote nothing to read. */
export function describeUnreadableAnswer(intent: 'delegate' | 'plan' | 'review', rawText: string): string {
  return rawText.trim() ? `Invalid ${intent} output (expected strict JSON).` : 'The Agent ended its turn without an answer.';
}

/**
 * Asks once more for a structured answer. An Agent can end its turn in the middle of the work, for example at a refused
 * tool, so it may finish first: wrapping half a sentence as the result would report work that wasn't done.
 */
export function buildMissingResultPrompt(guidance: string, rawText: string): string {
  return [
    'Your previous response did not include the required final JSON object.',
    'If you finished the task, put your complete answer into the required JSON now.',
    'If you had not finished, for example because evidence is missing or a tool was refused, finish it first with the tools you may use.',
    'Return ONLY valid JSON (parsable by JSON.parse).',
    'Do not wrap it in markdown code fences. Do not include any extra text before or after the JSON.',
    guidance,
    '',
    'Content to convert:',
    rawText,
  ].join('\n');
}

export function invalidProfileResultOutput(lead: string, decoded: ResultDecodeFailure): ExecutionRunProfileBoundedCompleteResult {
  const { message, ...error } = describeInvalidProfileResult(decoded, lead);
  return {
    status: 'failed',
    summary: message,
    toolResultOutput: { error },
  };
}
