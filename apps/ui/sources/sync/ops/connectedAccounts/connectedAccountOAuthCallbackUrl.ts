import { CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1, CONNECTED_ACCOUNT_OAUTH_CALLBACK_URL_V1 } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import { MCP_OAUTH_CALLBACK_URL_V1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthClientIdentityV1';

type CallbackBrowser = Readonly<{
  location: Pick<Location, 'href'>;
  history: Pick<History, 'state' | 'replaceState'>;
}>;

let captured: Readonly<{ callbackUrl: string; originalUrl: string }> | null = null;

/**
 * The Connected Account relay this web app answers at: its own origin, which its Home advertises as the
 * attempt's redirect URI. A native universal link has no origin and answers for the hosted web app.
 * The daemon attempt still accepts only its own callback.
 */
export function resolveConnectedAccountOAuthCallbackPageUrl(
  origin: string | undefined = (globalThis as { location?: { origin?: string } }).location?.origin,
): string {
  return origin && /^https?:\/\//u.test(origin)
    ? `${origin}${CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1}` : CONNECTED_ACCOUNT_OAUTH_CALLBACK_URL_V1;
}

/** The callback can retain an attempt reference after the provider's answer has been used. */
export function readConnectedAccountOAuthContinuation(input: string, callbackUrl: string): string | undefined {
  const canonical = new URL(callbackUrl);
  let url: URL;
  try { url = new URL(input, canonical); } catch { return undefined; }
  if (url.origin !== canonical.origin || url.pathname !== canonical.pathname || url.hash) return undefined;
  const keys = [...url.searchParams.keys()];
  if (keys.length === 1 && keys[0] === 'attemptId') return url.searchParams.get('attemptId') || undefined;
  return undefined;
}

/** Take volatile custody before Expo reads the browser's initial URL. */
export function captureConnectedAccountOAuthCallbackUrl(
  browser: CallbackBrowser | undefined = typeof window === 'undefined' || !window.location || !window.history ? undefined : window,
): void {
  if (!browser) return;
  const url = new URL(browser.location.href);
  const pathname = url.pathname.replace(/\/+$/, '');
  const callbackUrl = [resolveConnectedAccountOAuthCallbackPageUrl(url.origin), MCP_OAUTH_CALLBACK_URL_V1]
    .find(callback => new URL(callback).pathname === pathname);
  if (!callbackUrl || !url.search || readConnectedAccountOAuthContinuation(url.href, callbackUrl)) return;
  captured = { callbackUrl, originalUrl: `${callbackUrl}${url.search}` };
  browser.history.replaceState(browser.history.state, '', new URL(callbackUrl).pathname);
}

/** Reading during render is repeatable, including StrictMode's initial render replay. */
export function readCapturedConnectedAccountOAuthCallbackUrl(callbackUrl: string): string | undefined {
  return captured?.callbackUrl === callbackUrl ? captured.originalUrl : undefined;
}

/** Once the mounted controller has custody, release the entry-point copy. */
export function releaseCapturedConnectedAccountOAuthCallbackUrl(callbackUrl: string): void {
  if (captured?.callbackUrl === callbackUrl) captured = null;
}
