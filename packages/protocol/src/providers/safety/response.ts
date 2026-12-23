import type { ProviderErrorCodeV1 } from '../errors.js';

export function readProviderProbeRetryAfterMs(value: string | undefined, now: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value.trim());
  const delay = Number.isFinite(seconds)
    ? Math.max(0, Math.floor(seconds * 1_000))
    : Math.max(0, Date.parse(value) - now);
  return Number.isFinite(delay) ? delay : undefined;
}

export function classifyProviderProbeHttpStatus(status: number, input: Readonly<{
  credentialSent: boolean;
  authenticationFailureIsInvalid?: boolean;
}>): ProviderErrorCodeV1 | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401 || status === 403) {
    if (input.authenticationFailureIsInvalid) return 'provider_probe_response_invalid';
    return input.credentialSent ? 'provider_endpoint_unauthorized' : 'provider_endpoint_auth_required';
  }
  if (status === 429) return 'provider_endpoint_rate_limited';
  if (status >= 500 && status <= 599) return 'provider_endpoint_unavailable';
  return 'provider_probe_response_invalid';
}

export type ProviderProbeResponseEncoding = 'identity' | 'gzip' | 'deflate' | 'br';
export type ProviderProbeResponseContentKind = 'json' | 'strict-json-compat';

export type ProviderProbeResponseMetadata = Readonly<{
  compatibilityDiagnostic: boolean;
  contentKind: ProviderProbeResponseContentKind;
  encoding: ProviderProbeResponseEncoding;
}>;

const SUPPORTED_ENCODINGS = new Set<ProviderProbeResponseEncoding>([
  'identity',
  'gzip',
  'deflate',
  'br',
]);

export function validateProviderProbeResponseMetadata(params: Readonly<{
  contentType: string | undefined;
  contentEncoding: string | undefined;
}>): ProviderProbeResponseMetadata {
  const encoding = (params.contentEncoding ?? '').trim().toLowerCase() || 'identity';
  if (!SUPPORTED_ENCODINGS.has(encoding as ProviderProbeResponseEncoding)) {
    throw new Error('Provider probe response uses an unsupported content encoding.');
  }

  const mimeType = (params.contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const isJson = mimeType === 'application/json' || mimeType.endsWith('+json');
  const isStrictJsonCompat = mimeType === '' || mimeType === 'text/plain';
  if (!isJson && !isStrictJsonCompat) {
    throw new Error('Provider probe response must be JSON, JSON-compatible text, or an absent content type.');
  }
  return {
    compatibilityDiagnostic: isStrictJsonCompat,
    contentKind: isStrictJsonCompat ? 'strict-json-compat' : 'json',
    encoding: encoding as ProviderProbeResponseEncoding,
  };
}

