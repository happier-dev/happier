const BROWSER_SURFACE_SESSION_PREFIX = 'browser_surface:';
const ACCOUNT_SURFACE_PATTERN = /^browser_surface:account:([A-Za-z0-9_-]+):/;

/**
 * The Browser id of a page opened outside any Happier Session, naming the person it belongs to. People who share a
 * computer never share such a Browser. Any other id (a Happier Session) is returned unchanged.
 */
export function bindBrowserSurfaceSessionIdToAccountV1(browserSessionId: string, accountId: string | null | undefined): string {
  if (!accountId || !browserSessionId.startsWith(BROWSER_SURFACE_SESSION_PREFIX)) return browserSessionId;
  const surface = browserSessionId.replace(ACCOUNT_SURFACE_PATTERN, BROWSER_SURFACE_SESSION_PREFIX);
  const bound = `${BROWSER_SURFACE_SESSION_PREFIX}account:${accountId}:${surface.slice(BROWSER_SURFACE_SESSION_PREFIX.length)}`;
  return ACCOUNT_SURFACE_PATTERN.test(bound) ? bound : browserSessionId;
}

/** The person a sessionless Browser id belongs to, or null when the id names nobody. */
export function readBrowserSurfaceSessionAccountIdV1(browserSessionId: string): string | null {
  return ACCOUNT_SURFACE_PATTERN.exec(browserSessionId)?.[1] ?? null;
}
