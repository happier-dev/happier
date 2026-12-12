function stripTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

// Decode each run of percent escapes once. An escape that is not part of valid
// UTF-8 ("%FF") is kept as literal text, so the proxy agent, which decodes the
// credentials again, receives "%FF" instead of throwing.
function decodeEscapesLeniently(value: string): string {
  return value.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      // Fall through: decode the valid sequences one by one.
    }
    let out = '';
    let i = 0;
    while (i < run.length) {
      let decoded: string | null = null;
      // A UTF-8 character is 1 to 4 bytes; try the longest sequence first.
      for (let bytes = 4; bytes >= 1 && decoded === null; bytes--) {
        const piece = run.slice(i, i + bytes * 3);
        if (piece.length !== bytes * 3) continue;
        try {
          decoded = decodeURIComponent(piece);
          i += piece.length;
        } catch {
          decoded = null;
        }
      }
      if (decoded === null) {
        out += run.slice(i, i + 3);
        i += 3;
      } else {
        out += decoded;
      }
    }
    return out;
  });
}

// URL.username / URL.password are already percent-encoded, except that a "%"
// not followed by two hex digits is left as it is. Escape those stray signs,
// decode once, and encode again, so an escape is never encoded a second time.
function encodeUserinfo(value: string): string {
  const escaped = value.replace(/%(?![0-9A-Fa-f]{2})/g, '%25');
  return encodeURIComponent(decodeEscapesLeniently(escaped));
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

  const auth = url.username || url.password
    ? `${encodeUserinfo(url.username)}${url.password ? `:${encodeUserinfo(url.password)}` : ''}@`
    : '';

  // WHATWG URL keeps the brackets on an IPv6 hostname ("[::1]").
  const host = url.hostname;
  return stripTrailingSlash(`${url.protocol}//${auth}${host}:${port}`);
}

