function stripTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

// URL.username / URL.password are already percent-encoded. Decode them once so
// encodeURIComponent below does not encode the escapes a second time; keep a
// value that is not valid percent-encoding (a stray "%") as it is.
function decodeUserinfo(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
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
    ? `${encodeURIComponent(decodeUserinfo(url.username))}${url.password ? `:${encodeURIComponent(decodeUserinfo(url.password))}` : ''}@`
    : '';

  // WHATWG URL keeps the brackets on an IPv6 hostname ("[::1]").
  const host = url.hostname;
  return stripTrailingSlash(`${url.protocol}//${auth}${host}:${port}`);
}

