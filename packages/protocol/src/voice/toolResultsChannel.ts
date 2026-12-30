export const VOICE_TOOL_RESULTS_JSON_PREFIX = 'VOICE_TOOL_RESULTS_JSON:' as const;
export const VOICE_TOOL_RESULT_INSTRUCTIONS_PREFIX = 'VOICE_TOOL_RESULT_INSTRUCTIONS:' as const;

const TURN_CONTEXT_PREFIX = 'Context updates since your last voice turn:\n\n';
const TURN_CONTEXT_SEPARATOR = '\n\n---\n\n';
const TURN_USER_TEXT_SEPARATOR = '\n\nUser said:\n';

export function formatVoiceTurnContext(userText: string, context: readonly string[]): string {
  return `${TURN_CONTEXT_PREFIX}${context.join(TURN_CONTEXT_SEPARATOR)}${TURN_USER_TEXT_SEPARATOR}${userText}`;
}

/**
 * Formats the provider-facing JSON segment of a local voice tool-result follow-up.
 * Additional instruction-channel lines, when needed, are appended by the caller.
 */
export function formatVoiceToolResultsFollowUp(payload: unknown): string {
  return `${VOICE_TOOL_RESULTS_JSON_PREFIX}\n${JSON.stringify(payload)}`;
}

/**
 * Parses the canonical one-line JSON segment and ignores later channel lines.
 * Non-channel or malformed input fails closed instead of being treated as user speech.
 */
export function parseVoiceToolResultsFollowUp(text: unknown): unknown | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith(VOICE_TOOL_RESULTS_JSON_PREFIX)) return null;

  const remainder = trimmed.slice(VOICE_TOOL_RESULTS_JSON_PREFIX.length).trimStart();
  const lineEnd = remainder.indexOf('\n');
  const jsonText = (lineEnd >= 0 ? remainder.slice(0, lineEnd) : remainder).trim();
  if (jsonText.length === 0) return null;

  try {
    return JSON.parse(jsonText) as unknown;
  } catch {
    return null;
  }
}

/** An interrupted batch is the first context entry. Keep the person's words and all other context intact. */
export function readInterruptedVoiceTurnResults(text: string) {
  if (!text.startsWith(TURN_CONTEXT_PREFIX)) return null;
  const context = text.slice(TURN_CONTEXT_PREFIX.length);
  if (!context.startsWith(`${VOICE_TOOL_RESULTS_JSON_PREFIX}\n`)) return null;
  const payload = parseVoiceToolResultsFollowUp(context);
  if (typeof payload !== 'object' || payload === null
    || !('interruptedEffectId' in payload) || typeof payload.interruptedEffectId !== 'string'
    || !('toolResults' in payload)) return null;

  const jsonEnd = context.indexOf('\n', VOICE_TOOL_RESULTS_JSON_PREFIX.length + 1);
  if (jsonEnd < 0) return null;
  const tail = context.slice(jsonEnd);
  const userText = tail.startsWith(TURN_CONTEXT_SEPARATOR)
    ? TURN_CONTEXT_PREFIX + tail.slice(TURN_CONTEXT_SEPARATOR.length)
    : tail.startsWith(TURN_USER_TEXT_SEPARATOR) ? tail.slice(TURN_USER_TEXT_SEPARATOR.length) : null;
  return userText === null ? null : { userText, effectId: payload.interruptedEffectId, results: payload.toolResults };
}
