type SafeParseResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: Error }>;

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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTrimmedString(value: unknown, minLen: number, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

function safeParseClientAuth(value: unknown): SafeParseResult<OpenAiRealtimeClientAuthProviderResponse> {
  if (!isPlainRecord(value)) return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  for (const key of Object.keys(value)) {
    if (!TOP_KEYS.has(key)) return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  }
  const token = parseTrimmedString(value.value, 1, 16_384);
  if (token === null) return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  if (typeof value.expires_at !== 'number' || !Number.isSafeInteger(value.expires_at) || value.expires_at <= 0) {
    return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  }
  if (!isPlainRecord(value.session)) return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  const s = value.session;
  if (s.type !== 'realtime' || s.object !== 'realtime.session') {
    return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  }
  const id = parseTrimmedString(s.id, 1, 512);
  const model = parseTrimmedString(s.model, 1, 128);
  if (id === null || model === null) return { success: false, error: new Error('Invalid OpenAiRealtimeClientAuthProviderResponse') };
  // The provider response includes the created session. Its full evolving
  // configuration is bounded by the action's 64 KiB response limit; only the
  // stable discriminants are consumed before the session is projected away.
  return {
    success: true,
    data: {
      value: token,
      expires_at: value.expires_at,
      session: { ...s, type: 'realtime', object: 'realtime.session', id, model },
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
