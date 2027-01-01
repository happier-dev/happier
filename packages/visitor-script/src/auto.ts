import { createAnalyticsClient, type AnalyticsClient, type AnalyticsVersionContext } from '@happier-dev/analytics';
import { initBrowserPageVersions } from './pageVersions.js';

export { createPageEditLoader, type PageEditResult, type PageEditSelection } from './pageEdits.js';

type InstalledAnalyticsClient = AnalyticsClient & Readonly<{
  /** Copy into an app request so its server can attribute a confirmed event. */
  readVersionContext(): readonly AnalyticsVersionContext[] | undefined;
}>;

declare global {
  interface Window {
    happierAnalytics?: InstalledAnalyticsClient;
  }
}

let disposeInstalledTag: (() => void) | undefined;

function resolveAnswerEndpoint(address: string | undefined, script: HTMLScriptElement | null): URL | undefined {
  if (!address || !script?.src || typeof document === 'undefined') return undefined;
  try {
    const endpoint = new URL(address, document.baseURI);
    return ['https:', 'http:'].includes(endpoint.protocol) && !endpoint.username && !endpoint.password ? endpoint : undefined;
  } catch {
    return undefined;
  }
}

export function deriveEventsUrl(scriptSrc: string): string | undefined {
  if (!scriptSrc) return undefined;
  try {
    const url = new URL(scriptSrc, typeof location === 'undefined' ? undefined : location.href);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    const pathname = url.pathname.replace(/\/script\.js$/u, '/events');
    if (pathname === url.pathname) return undefined;
    return `${url.origin}${pathname}`;
  } catch {
    return undefined;
  }
}

/**
 * Auto-initializes the canonical browser analytics client from `<script defer src=".../script.js" data-key="pub_...">`.
 * Captures initial `$pageview` (with UTM attribution and referrer host), tracks SPA `pushState`/`replaceState`/`popstate`
 * navigations and Back/Forward cache restores without repeating entry attribution, and reports final Web Vitals RUM.
 */
export function initBrowserAnalytics(scriptEl?: HTMLScriptElement | null): InstalledAnalyticsClient | undefined {
  try {
    const script = scriptEl ?? (typeof document !== 'undefined' ? (document.currentScript as HTMLScriptElement | null) : null);
    const key = script?.getAttribute('data-key')?.trim();
    const url = script?.getAttribute('data-url')?.trim() || (script?.src ? deriveEventsUrl(script.src) : undefined);
    const endpoint = resolveAnswerEndpoint(script?.getAttribute('data-versions-url')?.trim(), script);
    if ((!key || !url) && !endpoint) return undefined;

    const serviceName = script?.getAttribute('data-service')?.trim() || undefined;
    const serviceVersion = script?.getAttribute('data-version')?.trim() || undefined;
    const declaredConsent = script?.getAttribute('data-versions-consent') ?? null;
    let pageVersions: ReturnType<typeof initBrowserPageVersions> | undefined;
    // Added before the analytics client's own listener, so its last send takes the missing page events along.
    const onPageHide = () => pageVersions?.end();
    if (endpoint && script) globalThis.addEventListener?.('pagehide', onPageHide);
    const client = key && url ? createAnalyticsClient({
      url, key, serviceName, serviceVersion,
      ...(endpoint ? {
        readVersionContext: () => pageVersions?.readVersionContext(),
        onOptOut: () => { void pageVersions?.begin(document.location.pathname); },
      } : {}),
    }) : undefined;
    if (declaredConsent === 'refused') client?.optOut();
    if (endpoint && script) {
      pageVersions = initBrowserPageVersions({
        document, endpoint: endpoint.href, assetOrigin: new URL(script.src).origin, declaredConsent, client,
      });
    }

    let lastPath: string | undefined;
    let onRouteChange: ((restored?: boolean) => void) | undefined = (restored = false) => {
      try {
        if (typeof location === 'undefined') {
          client?.pageview();
          return;
        }
        const nextPath = `${location.pathname}${location.search}`;
        if (!restored && nextPath === lastPath) return;
        lastPath = nextPath;
        // begin clears the previous view before enqueueing the new view's single pageview.
        void pageVersions?.begin(location.pathname);
        client?.pageview();
      } catch {
        // Never interrupt host application navigation.
      }
    };

    const browserHistory = typeof history === 'undefined' ? undefined : history;
    const wrapHistory = (method: 'pushState' | 'replaceState') => {
      const original = browserHistory?.[method];
      if (!browserHistory || typeof original !== 'function') return;
      const wrapped: History[typeof method] = function (this: History, ...args) {
        const result = original.apply(this, args);
        onRouteChange?.();
        return result;
      };
      browserHistory[method] = wrapped;
      return () => {
        if (browserHistory[method] === wrapped) browserHistory[method] = original;
      };
    };

    // The global represents the browser script installed on this document.
    disposeInstalledTag?.();
    if (typeof window !== 'undefined') window.happierAnalytics?.dispose?.();
    const restorePushState = wrapHistory('pushState');
    const restoreReplaceState = wrapHistory('replaceState');
    const onPopState = () => onRouteChange?.();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onRouteChange?.(true);
    };
    globalThis.addEventListener?.('popstate', onPopState);
    globalThis.addEventListener?.('pageshow', onPageShow);

    function dispose() {
      if (!onRouteChange) return;
      onRouteChange = undefined;
      restorePushState?.();
      restoreReplaceState?.();
      globalThis.removeEventListener?.('popstate', onPopState);
      globalThis.removeEventListener?.('pageshow', onPageShow);
      globalThis.removeEventListener?.('pagehide', onPageHide);
      pageVersions?.dispose();
      client?.dispose();
      if (disposeInstalledTag === dispose) disposeInstalledTag = undefined;
    }

    disposeInstalledTag = dispose;
    const browserClient: InstalledAnalyticsClient | undefined = client ? {
      ...client,
      dispose,
      readVersionContext() {
        if (!client.isTrackingAllowed()) return undefined;
        const context = pageVersions?.readVersionContext();
        return context?.length ? context.map(entry => ({ ...entry })) : undefined;
      },
    } : undefined;
    if (typeof window !== 'undefined') window.happierAnalytics = browserClient;
    onRouteChange();
    return browserClient;
  } catch {
    return undefined;
  }
}

if (typeof document !== 'undefined' && document.currentScript) {
  initBrowserAnalytics(document.currentScript as HTMLScriptElement);
}
