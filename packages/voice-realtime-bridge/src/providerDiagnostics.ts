import type { HostedVoiceConversationStopCause } from '@happier-dev/protocol/voice/hostedVoice';

const compatibleFinishReasons = new Set(['stop', 'length', 'tool_calls', 'function_call', 'content_filter', 'error']);
const geminiFinishReasons = new Set([
  'FINISH_REASON_UNSPECIFIED', 'STOP', 'MAX_TOKENS', 'SAFETY', 'RECITATION', 'LANGUAGE', 'OTHER', 'BLOCKLIST',
  'PROHIBITED_CONTENT', 'SPII', 'MALFORMED_FUNCTION_CALL', 'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_OTHER',
  'NO_IMAGE', 'IMAGE_RECITATION', 'UNEXPECTED_TOOL_CALL', 'TOO_MANY_TOOL_CALLS', 'MISSING_THOUGHT_SIGNATURE',
  'MALFORMED_RESPONSE', 'ESCALATION', 'PUP_LIMITED_DISABLED', 'CONTINUATION',
]);

type UpstreamCode = 'voice_upstream_failed' | 'voice_upstream_invalid_tool_call' | 'voice_upstream_invalid_pcm' | 'voice_upstream_disconnected';

export type VoiceFinishDiagnostic =
  | { provider: 'gemini'; reason: string }
  | { provider: 'compatible'; reason: string; nativeReason: string };

export type VoiceDiagnostic = { status?: unknown; closeStatus?: number | undefined; finish?: VoiceFinishDiagnostic | null };

export class VoiceUpstreamError extends Error {
  constructor(readonly code: UpstreamCode, readonly diagnostic?: VoiceDiagnostic) {
    super(code);
  }
}

export function warnVoiceBridge(
  event: 'reply failed' | 'speech recognition failed' | 'call ended',
  code: UpstreamCode | 'voice_stt_failed' | HostedVoiceConversationStopCause,
  diagnostic?: VoiceDiagnostic,
): void {
  const { status, closeStatus, finish } = diagnostic ?? {};
  const details: { status?: number; closeStatus?: number; finishReason?: string; nativeFinishReason?: string } = {};
  if (typeof status === 'number' && Number.isInteger(status)) details.status = status;
  if (closeStatus !== undefined) details.closeStatus = closeStatus;
  if (finish === null) details.finishReason = 'unknown';
  else if (finish) {
    const reasons = finish.provider === 'gemini' ? geminiFinishReasons : compatibleFinishReasons;
    details.finishReason = reasons.has(finish.reason) ? finish.reason : 'unknown';
    if (finish.provider === 'compatible' && finish.nativeReason) {
      const native = finish.nativeReason;
      details.nativeFinishReason = compatibleFinishReasons.has(native) || geminiFinishReasons.has(native) ? native : 'unknown';
    }
  }
  if (Object.keys(details).length) console.warn(`[voice-bridge] ${event}:`, code, details);
  else console.warn(`[voice-bridge] ${event}:`, code);
}
