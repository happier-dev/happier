function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function normalizeHttpsUrl(raw: string): string | null {
  const value = String(raw ?? '').trim();
  if (!value) return null;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) {
    parsed.username = '';
    parsed.password = '';
  }
  parsed.search = '';
  parsed.hash = '';
  return stripTrailingSlash(parsed.toString());
}

function tryParseProxyTargetFromLine(line: string): URL | null {
  const trimmed = String(line ?? '').trim();
  const match = trimmed.match(/\bproxy\s+(\S+)/i);
  const raw = match?.[1] ? String(match[1]).trim() : '';
  if (!raw) return null;

  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

export type TailscaleServeRootSlot =
  | Readonly<{ kind: 'free' }>
  | Readonly<{ kind: 'exact'; httpsUrl: string | null }>
  | Readonly<{ kind: 'conflict'; exposure: 'serve' | 'funnel'; httpsUrl: string | null }>;

function isRootProxyLine(line: string): boolean {
  return /^\|?--\s+\/\s+proxy\s+/iu.test(String(line ?? '').trim());
}

function proxyTargetMatchesInternalServerUrl(target: URL, internalServerUrl: string): boolean {
  let wanted: URL;
  try {
    wanted = new URL(internalServerUrl);
  } catch {
    return false;
  }
  if (target.toString().replace(/\/+$/u, '') === wanted.toString().replace(/\/+$/u, '')) return true;
  const loopbackSpellings = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '[::1]', '::1']);
  return Boolean(
    wanted.port
    && target.port === wanted.port
    && loopbackSpellings.has(target.hostname.toLowerCase())
    && loopbackSpellings.has(wanted.hostname.toLowerCase()),
  );
}

function isDefaultHttpsPort(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:' && (parsed.port === '' || parsed.port === '443');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Classify only the root HTTPS mount that `tailscale serve --bg <upstream>`
 * would replace. Other paths and non-443 HTTPS ports may coexist and are
 * therefore not conflicts.
 */
export function classifyTailscaleServeRootSlot(
  statusText: string,
  internalServerUrl: string,
): TailscaleServeRootSlot {
  let currentHttpsUrl: string | null = null;
  let currentIsDefaultHttpsPort = false;
  let pendingExposure: 'serve' | 'funnel' = 'serve';
  let currentExposure: 'serve' | 'funnel' = 'serve';
  const lines = String(statusText ?? '').split(/\r?\n/u);
  for (const rawLine of lines) {
    const line = String(rawLine ?? '').trim();
    if (!line) continue;

    if (line.startsWith('#')) {
      if (/\bfunnel\b/iu.test(line)) {
        pendingExposure = 'funnel';
      } else if (/\bserve\b/iu.test(line)) {
        pendingExposure = 'serve';
      }
      continue;
    }

    const maybeSectionUrl = line.match(/^(https?:\/\/\S+)/iu)?.[1];
    if (maybeSectionUrl && !line.toLowerCase().includes('proxy')) {
      currentHttpsUrl = normalizeHttpsUrl(maybeSectionUrl);
      currentIsDefaultHttpsPort = isDefaultHttpsPort(maybeSectionUrl);
      if (/\bfunnel\b/iu.test(line)) {
        currentExposure = 'funnel';
      } else if (/\btailnet\s+only\b/iu.test(line)) {
        currentExposure = 'serve';
      } else {
        currentExposure = pendingExposure;
      }
      continue;
    }
    if (!currentIsDefaultHttpsPort) continue;
    if (!isRootProxyLine(line)) continue;

    const target = tryParseProxyTargetFromLine(line);
    if (target && proxyTargetMatchesInternalServerUrl(target, internalServerUrl)) {
      return { kind: 'exact', httpsUrl: currentHttpsUrl };
    }
    return {
      kind: 'conflict',
      exposure: currentExposure,
      httpsUrl: currentHttpsUrl,
    };
  }
  return { kind: 'free' };
}

export function extractTailscaleServeHttpsUrl(serveStatusText: string): string | null {
  const line = String(serveStatusText ?? '')
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find((value) => value.toLowerCase().includes('https://'));
  if (!line) return null;

  const match = line.match(/https:\/\/\S+/i);
  if (!match) return null;
  return normalizeHttpsUrl(match[0]);
}

export function parseTailscaleServeHttpsBaseUrlForPort(statusText: string, port: number): string | null {
  const wantedPort = Number.isFinite(port) && port > 0 ? String(Math.trunc(port)) : '';
  if (!wantedPort) return null;

  let currentBase: string | null = null;
  const lines = String(statusText ?? '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = String(rawLine ?? '').trim();
    if (!line) continue;

    const maybeHttps = line.match(/^(https:\/\/\S+)/i)?.[1];
    if (maybeHttps && !line.toLowerCase().includes('proxy')) {
      currentBase = normalizeHttpsUrl(maybeHttps);
      continue;
    }

    if (!currentBase) continue;
    const proxyTarget = tryParseProxyTargetFromLine(line);
    if (!proxyTarget) continue;
    if (proxyTarget.port === wantedPort) {
      return currentBase;
    }
  }

  return null;
}

export function tailscaleServeStatusMatchesInternalServerUrl(
  serveStatusText: string,
  internalServerUrl: string,
): boolean {
  const raw = String(internalServerUrl ?? '').trim();
  if (!raw) return true;

  // Exact URL match with a boundary so e.g. :3005 does not match :30050.
  const normalizedRaw = stripTrailingSlash(raw);
  const exactUrlRe = new RegExp(
    String.raw`(?:^|[\s=])${escapeRegExp(normalizedRaw)}(?=$|[\s/?#])`,
    'i',
  );
  if (exactUrlRe.test(serveStatusText)) return true;

  // Tailscale typically prints proxy targets like:
  //   |-- / proxy http://127.0.0.1:3005
  let port = '';
  try {
    port = new URL(raw).port;
  } catch {
    port = '';
  }
  if (!port) return false;

  const re = new RegExp(String.raw`\bproxy\s+https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0):${port}\b`, 'i');
  return re.test(serveStatusText);
}

export function tailscaleServeHttpsUrlForInternalServerUrlFromStatus(
  serveStatusText: string,
  internalServerUrl: string,
): string | null {
  const raw = String(internalServerUrl ?? '').trim();
  if (!raw) {
    return extractTailscaleServeHttpsUrl(serveStatusText);
  }

  try {
    const port = new URL(raw).port;
    if (port) {
      return (
        parseTailscaleServeHttpsBaseUrlForPort(serveStatusText, Number(port)) ??
        (tailscaleServeStatusMatchesInternalServerUrl(serveStatusText, internalServerUrl)
          ? extractTailscaleServeHttpsUrl(serveStatusText)
          : null)
      );
    }
  } catch {
    // fall through to the looser match below
  }

  const https = extractTailscaleServeHttpsUrl(serveStatusText);
  if (!https) return null;
  return tailscaleServeStatusMatchesInternalServerUrl(serveStatusText, internalServerUrl) ? https : null;
}
