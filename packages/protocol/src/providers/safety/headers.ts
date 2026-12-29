import {
  isBaseCredentialDiagnosticKey,
  isUnsafeTelemetryDataKey,
  splitSensitiveDiagnosticKeySegments,
} from '../../common/sensitiveKeys.js';
import { compareProviderCanonicalStringsV1 } from '../canonicalOrderV1.js';

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const QUERY_NAME_PATTERN = /^[A-Za-z0-9._~-]+$/u;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

const TRANSPORT_OWNED_HEADER_NAMES = new Set([
  'connection',
  'content-length',
  'cookie',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
const OBJECT_KEY_POISON_HEADER_NAMES = new Set(['__proto__', 'prototype', 'constructor']);

function normalizeHeaderName(name: string): string {
  const normalized = name.trim().toLowerCase();
  if (
    !normalized
    || !HEADER_NAME_PATTERN.test(normalized)
    || OBJECT_KEY_POISON_HEADER_NAMES.has(normalized)
  ) {
    throw new Error('Invalid provider header name.');
  }
  return normalized;
}

export function isProviderSecretBearingHeaderName(name: string): boolean {
  if (isBaseCredentialDiagnosticKey(name) || isUnsafeTelemetryDataKey(name)) return true;
  const tokens = splitSensitiveDiagnosticKeySegments(name);
  return tokens.some((token) => [
    'auth',
    'authentication',
    'authorization',
    'credential',
    'credentials',
    'key',
    'password',
    'passwd',
    'secret',
    'token',
  ].includes(token));
}

export const PROVIDER_PUBLIC_HEADER_VALUE_ENCODING_ERROR = 'Use only Latin-1 characters in public header values.';

export function providerPublicHeaderValuesAreSendable(headers: Readonly<Record<string, string>>): boolean {
  return Object.values(headers).every(value => !/[^\u0000-\u00ff]/u.test(value));
}

export function hasOnlyAnthropicVersionHeader(headers: Readonly<Record<string, string>>): boolean {
  return Object.keys(headers).every(name => name === 'anthropic-version');
}

export function normalizeProviderPublicHeaders(
  headers: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const entries = Object.entries(headers);
  const normalized = new Map<string, string>();
  for (const [rawName, value] of entries) {
    const name = normalizeHeaderName(rawName);
    if (TRANSPORT_OWNED_HEADER_NAMES.has(name) || isProviderSecretBearingHeaderName(name)) {
      throw new Error('Provider public headers must not contain transport-owned or secret-bearing names.');
    }
    if (normalized.has(name)) throw new Error('Provider public headers contain a case-equivalent duplicate.');
    if (
      CONTROL_CHARACTER_PATTERN.test(value)
    ) {
      throw new Error('Invalid provider public-header value.');
    }
    normalized.set(name, value);
  }
  return Object.fromEntries([...normalized.entries()].sort(([a], [b]) =>
    compareProviderCanonicalStringsV1(a, b)));
}

export function normalizeProviderCredentialHeaderName(name: string): string {
  const normalized = normalizeHeaderName(name);
  if (TRANSPORT_OWNED_HEADER_NAMES.has(normalized)) {
    throw new Error('Provider credential destination cannot use a transport-owned header.');
  }
  return normalized;
}

export function normalizeProviderQueryParameterName(name: string): string {
  const normalized = name.trim();
  if (
    !normalized
    || CONTROL_CHARACTER_PATTERN.test(normalized)
    || !QUERY_NAME_PATTERN.test(normalized)
  ) {
    throw new Error('Invalid provider credential query-parameter name.');
  }
  return normalized;
}
