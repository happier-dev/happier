function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/u, '');
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function parseProxyTarget(value: string): URL | null {
  const target = value.trim();
  if (!target) return null;
  // Tailscale accepts a bare port or a local host:port beside full URLs.
  if (/^\d+$/u.test(target)) return parseUrl(`http://127.0.0.1:${target}`);
  if (/^(?:localhost|127\.0\.0\.1|\[::1\]):\d+(?:[/?#]|$)/iu.test(target)) return parseUrl(`http://${target}`);
  return parseUrl(target);
}

function normalizeHttpsUrl(url: URL): string {
  const normalized = new URL(url);
  normalized.username = '';
  normalized.password = '';
  normalized.search = '';
  normalized.hash = '';
  return stripTrailingSlash(normalized.href);
}

type ServeSection = {
  url: URL;
  exposure: 'serve' | 'funnel';
  handlers: Array<{ path: string; proxyTarget: URL | null }>;
};

function readServeSections(status: string): ServeSection[] {
  const sections: ServeSection[] = [];
  let section: ServeSection | null = null;
  for (const rawLine of status.split(/\r?\n/u)) {
    const line = rawLine.trim();
    const header = /^(https?:\/\/\S+)(.*)$/iu.exec(line);
    if (header) {
      const url = parseUrl(header[1]);
      section = url ? {
        url,
        // The Funnel summary lists public addresses. The annotation labels this address.
        exposure: /\(Funnel on\)/iu.test(header[2]) ? 'funnel' : 'serve',
        handlers: [],
      } : null;
      if (section) sections.push(section);
      continue;
    }

    const handler = /^\|?--\s+(\S+)\s+(proxy|path|text)\s+(\S+)/iu.exec(line);
    if (!section || !handler) continue;
    section.handlers.push({
      path: handler[1],
      proxyTarget: handler[2].toLowerCase() === 'proxy' ? parseProxyTarget(handler[3]) : null,
    });
  }
  return sections;
}

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '[::1]']);

function comparableProxyTarget(url: URL): string {
  if (!loopbackHosts.has(url.hostname.toLowerCase())) return stripTrailingSlash(url.href);
  const localUrl = new URL(url);
  localUrl.hostname = 'localhost';
  return stripTrailingSlash(localUrl.href);
}

export type TailscaleServeRootSlot =
  | Readonly<{ kind: 'free' }>
  | Readonly<{ kind: 'exact'; httpsUrl: string | null }>
  | Readonly<{ kind: 'conflict'; exposure: 'serve' | 'funnel'; httpsUrl: string | null }>;

/**
 * Classify the root HTTPS mount on the default port that
 * `tailscale serve --bg <upstream>` would replace.
 */
export function classifyTailscaleServeRootSlot(
  statusText: string,
  internalServerUrl: string,
): TailscaleServeRootSlot {
  for (const { url, exposure, handlers } of readServeSections(statusText)) {
    if (url.protocol !== 'https:' || url.port) continue;
    const root = handlers.find(({ path }) => path === '/');
    if (!root) continue;

    const httpsUrl = normalizeHttpsUrl(url);
    const wanted = parseProxyTarget(internalServerUrl);
    if (root.proxyTarget && wanted && comparableProxyTarget(root.proxyTarget) === comparableProxyTarget(wanted)) {
      return { kind: 'exact', httpsUrl };
    }
    return { kind: 'conflict', exposure, httpsUrl };
  }
  return { kind: 'free' };
}

export function extractTailscaleServeHttpsUrl(serveStatusText: string): string | null {
  const first = readServeSections(serveStatusText).find(({ url }) => url.protocol === 'https:');
  return first ? normalizeHttpsUrl(first.url) : null;
}

export function parseTailscaleServeHttpsBaseUrlForPort(statusText: string, port: number): string | null {
  const wantedPort = Number.isFinite(port) && port > 0 ? String(Math.trunc(port)) : '';
  if (!wantedPort) return null;

  const section = readServeSections(statusText).find(({ url, handlers }) =>
    url.protocol === 'https:' && handlers.some(({ proxyTarget }) => proxyTarget?.port === wantedPort),
  );
  return section ? normalizeHttpsUrl(section.url) : null;
}

function handlerProxiesTarget(handler: ServeSection['handlers'][number], comparableTarget: string): boolean {
  return handler.proxyTarget !== null && comparableProxyTarget(handler.proxyTarget) === comparableTarget;
}

export function tailscaleServeStatusMatchesInternalServerUrl(
  serveStatusText: string,
  internalServerUrl: string,
): boolean {
  const raw = internalServerUrl.trim();
  if (!raw) return true;
  const target = parseProxyTarget(raw);
  if (!target) return false;

  const comparableTarget = comparableProxyTarget(target);
  return readServeSections(serveStatusText).some(({ handlers }) =>
    handlers.some((handler) => handlerProxiesTarget(handler, comparableTarget)),
  );
}

export function tailscaleServeHttpsUrlForInternalServerUrlFromStatus(
  serveStatusText: string,
  internalServerUrl: string,
  options: Readonly<{ httpsPort?: number; servePath?: string }> = {},
): string | null {
  const raw = internalServerUrl.trim();
  if (!raw) return extractTailscaleServeHttpsUrl(serveStatusText);
  const target = parseProxyTarget(raw);
  if (!target) return null;

  const comparableTarget = comparableProxyTarget(target);
  const wantedPath = options.servePath === undefined ? undefined : stripTrailingSlash(options.servePath) || '/';
  let mounted: string | null = null;
  for (const { url, handlers } of readServeSections(serveStatusText)) {
    if (url.protocol !== 'https:' || (options.httpsPort !== undefined && Number(url.port || 443) !== options.httpsPort)) continue;
    for (const handler of handlers) {
      const path = stripTrailingSlash(handler.path) || '/';
      if (wantedPath !== undefined && path !== wantedPath) continue;
      if (!handlerProxiesTarget(handler, comparableTarget)) continue;
      const httpsUrl = normalizeHttpsUrl(url);
      if (path === '/') return httpsUrl;
      if (!mounted) {
        url.pathname = path;
        mounted = normalizeHttpsUrl(url);
      }
    }
  }
  return mounted;
}
