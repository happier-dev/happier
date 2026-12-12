function stripTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

// URL.username / URL.password are already percent-encoded, except that a "%"
// not followed by two hex digits is left as it is. Escape those stray signs,
// decode once, and encode again, so an escape is never encoded a second time.
// A value that still does not decode (an escape that is not UTF-8, "%FF") is
// returned escaped as it is.
function encodeUserinfo(value: string): string {
  const escaped = value.replace(/%(?![0-9A-Fa-f]{2})/g, '%25');
  try {
    return encodeURIComponent(decodeURIComponent(escaped));
  } catch {
    return escaped;
  }
}

export function normalizeProxyUrl(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const withScheme = trimmed.includes('://') ? trimmed : `http://${trimmed}`;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const port = url.port
    ? url.port
    : url.protocol === 'http:'
      ? '80'
      : '443';

  const auth = url.username
    ? `${encodeUserinfo(url.username)}${url.password ? `:${encodeUserinfo(url.password)}` : ''}@`
    : '';

  // WHATWG URL keeps the brackets on an IPv6 hostname ("[::1]").
  const host = url.hostname;
  return stripTrailingSlash(`${url.protocol}//${auth}${host}:${port}`);
}

