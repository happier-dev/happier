import {
  cloneLooseObjectRecord,
  hasOnlyAllowedKeys,
  isObjectRecord,
  parseSafeIntegerInRange,
  parseTrimmedString,
  type PlainSafeParseResult,
} from '@happier-dev/plugin-sdk/validation';

export type OpenAiRealtimeClientAuthProviderResponse = {
  value: string;
  expires_at: number;
  session: {
    type: 'realtime';
    object: 'realtime.session';
    id: string;
    model: string;
    [key: string]: unknown;
  };
};

const TOP_KEYS: ReadonlySet<string> = new Set(['value', 'expires_at', 'session']);

function safeParseClientAuth(value: unknown): PlainSafeParseResult<OpenAiRealtimeClientAuthProviderResponse> {
  if (!isObjectRecord(value) || !hasOnlyAllowedKeys(value, TOP_KEYS)) {
    return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  }
  const token = parseTrimmedString(value.value, 1, 16_384);
  const expiresAt = parseSafeIntegerInRange(value.expires_at, 1, Number.MAX_SAFE_INTEGER);
  if (token === null || expiresAt === null) {
    return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  }
  if (!isObjectRecord(value.session)) {
    return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  }
  const s = value.session;
  if (s.type !== 'realtime' || s.object !== 'realtime.session') {
    return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  }
  const id = parseTrimmedString(s.id, 1, 512);
  const model = parseTrimmedString(s.model, 1, 128);
  if (id === null || model === null) {
    return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  }
  // The provider response includes the created session. Its full evolving
  // configuration is bounded by the action's 64 KiB response limit; only the
  // stable discriminants are consumed before the session is projected away.
  return {
    success: true,
    data: {
      value: token,
      expires_at: expiresAt,
      session: cloneLooseObjectRecord(s, {
        type: 'realtime' as const,
        object: 'realtime.session' as const,
        id,
        model,
      }),
    },
  };
}

export const OpenAiRealtimeClientAuthProviderResponseSchema = Object.freeze({
  safeParse: safeParseClientAuth,
  parse(value: unknown): OpenAiRealtimeClientAuthProviderResponse {
    const res = safeParseClientAuth(value);
    if (!res.success) throw res.error;
    return res.data;
  },
});
