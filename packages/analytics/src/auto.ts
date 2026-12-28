import { createAnalyticsClient, type AnalyticsClient } from './index.js';

declare global {
  interface Window {
    happierAnalytics?: AnalyticsClient;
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
export function initBrowserAnalytics(scriptEl?: HTMLScriptElement | null): AnalyticsClient | undefined {
  try {
    const script = scriptEl ?? (typeof document !== 'undefined' ? (document.currentScript as HTMLScriptElement | null) : null);
    const key = script?.getAttribute('data-key')?.trim();
    const url = script?.getAttribute('data-url')?.trim() || (script?.src ? deriveEventsUrl(script.src) : undefined);
    if (!key || !url) return undefined;

    const serviceName = script?.getAttribute('data-service')?.trim() || undefined;
    const serviceVersion = script?.getAttribute('data-version')?.trim() || undefined;
    const client = createAnalyticsClient({ url, key, serviceName, serviceVersion });

    let lastPath = typeof location !== 'undefined' ? `${location.pathname}${location.search}` : undefined;
    client.pageview();

    let onRouteChange: ((restored?: boolean) => void) | undefined = (restored = false) => {
      try {
        if (typeof location === 'undefined') return;
        const nextPath = `${location.pathname}${location.search}`;
        if (!restored && nextPath === lastPath) return;
        lastPath = nextPath;
        client.pageview();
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
    if (typeof window !== 'undefined') window.happierAnalytics?.dispose?.();
    const restorePushState = wrapHistory('pushState');
    const restoreReplaceState = wrapHistory('replaceState');
    const onPopState = () => onRouteChange?.();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onRouteChange?.(true);
    };
    globalThis.addEventListener?.('popstate', onPopState);
    globalThis.addEventListener?.('pageshow', onPageShow);

    const browserClient: AnalyticsClient = {
      ...client,
      dispose() {
        onRouteChange = undefined;
        restorePushState?.();
        restoreReplaceState?.();
        globalThis.removeEventListener?.('popstate', onPopState);
        globalThis.removeEventListener?.('pageshow', onPageShow);
        client.dispose();
      },
    };
    if (typeof window !== 'undefined') window.happierAnalytics = browserClient;
    return browserClient;
  } catch {
    return undefined;
  }
}

if (typeof document !== 'undefined' && document.currentScript) {
  initBrowserAnalytics(document.currentScript as HTMLScriptElement);
}
