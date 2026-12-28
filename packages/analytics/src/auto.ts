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
    if (typeof window !== 'undefined') window.happierAnalytics = client;

    let lastPath = typeof location !== 'undefined' ? `${location.pathname}${location.search}` : undefined;
    client.pageview();

    const onRouteChange = (restored = false) => {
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

    if (typeof history !== 'undefined') {
      const wrapHistory = (method: 'pushState' | 'replaceState') => {
        const original = history[method];
        if (typeof original !== 'function') return;
        history[method] = function wrappedHistoryState(this: History, ...args: Parameters<History['pushState']>) {
          const result = original.apply(this, args);
          onRouteChange();
          return result;
        } as History['pushState'];
      };
      wrapHistory('pushState');
      wrapHistory('replaceState');
    }
    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('popstate', () => onRouteChange());
      globalThis.addEventListener('pageshow', (event) => {
        if (event.persisted) onRouteChange(true);
      });
    }
    return client;
  } catch {
    return undefined;
  }
}

if (typeof document !== 'undefined' && document.currentScript) {
  initBrowserAnalytics(document.currentScript as HTMLScriptElement);
}
