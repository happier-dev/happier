import { isLoopbackHostname } from './loopbackHostname.js';

const SERVER_URL_PROTOCOL_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

export const SERVER_URL_COMPARABLE_KEY_ERROR_CODE = 'invalid_server_url' as const;

export class ServerUrlComparableKeyError extends Error {
  readonly code = SERVER_URL_COMPARABLE_KEY_ERROR_CODE;

  constructor(message: string) {
    super(message);
    this.name = 'ServerUrlComparableKeyError';
  }
}

function normalizeLoopbackHost(rawHost: string): string {
  return isLoopbackHostname(rawHost)
    ? 'localhost'
    : String(rawHost ?? '').trim().toLowerCase().replace(/\.$/u, '');
}

function resolveComparablePort(protocol: string, explicitPort: string): string {
  if (!explicitPort) {
    return '';
  }

  if (protocol === 'https:' && explicitPort === '443') {
    return '';
  }

  if (protocol === 'http:' && explicitPort === '80') {
    return '';
  }

  return `:${explicitPort}`;
}

function parseServerUrlForIdentity(rawUrl: string): URL {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    throw new ServerUrlComparableKeyError('Invalid server URL: empty input');
  }

  const candidate = SERVER_URL_PROTOCOL_PATTERN.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ServerUrlComparableKeyError(`Invalid server URL: ${trimmed}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ServerUrlComparableKeyError(`Invalid server URL protocol: ${parsed.protocol}`);
  }

  return parsed;
}

export function canonicalizeServerUrlForIdentity(url: string): string {
  const parsed = parseServerUrlForIdentity(url);
  const protocol = parsed.protocol.toLowerCase();
  const host = normalizeLoopbackHost(parsed.hostname);
  const port = resolveComparablePort(protocol, parsed.port);

  return `${protocol}//${host}${port}`;
}

/** The TLS origin preserves literal host and port identity and rejects embedded credentials. */
export function readExplicitServerTlsOrigin(value: string | URL, allowSecureWebSocket = false): string | null {
  try {
    const url = typeof value === 'string' ? new URL(value) : value;
    if (url.username || url.password) return null;
    if (url.protocol === 'https:') return url.origin;
    if (allowSecureWebSocket && url.protocol === 'wss:') return `https://${url.host}`;
    return null;
  } catch {
    return null;
  }
}

export function createServerUrlComparableKey(url: string): string {
  return canonicalizeServerUrlForIdentity(url);
}

/** One gateway origin can serve several Homes, so a Home's address includes its path. */
export function createServerAddressComparableKey(url: string): string {
  return createServerUrlComparableKey(url) + parseServerUrlForIdentity(url).pathname.replace(/\/+$/u, '');
}
