import {
  ANALYTICS_CAMPAIGN_KEYS,
  browserReferrerHost,
  campaignKeys,
  campaignLabel,
  readPageviewAttribution,
  sanitizeAnalyticsCampaignLabel,
} from './attribution.js';

export { ANALYTICS_CAMPAIGN_KEYS, campaignKeys, campaignLabel, sanitizeAnalyticsCampaignLabel };

export type AnalyticsScalar = string | number | boolean;
export type AnalyticsProperties = Readonly<Record<string, unknown>>;

export type AnalyticsVersionOutcome = 'assigned' | 'shown' | 'couldnt_show';

export type AnalyticsVersionContext = Readonly<
  | { kind: 'test'; testId: string; round: number; allocationRevision: number; version: string; visitorId: string;
      outcome?: AnalyticsVersionOutcome }
  | ({ kind: 'flag'; key: string; revision: number; version: string } & (
      { visitorId: string; outcome: AnalyticsVersionOutcome } | { visitorId?: never; outcome?: never }
    ))
>;
export type AnalyticsCaptureOptions = Readonly<{ actorId?: string; versionContext?: readonly AnalyticsVersionContext[] }>;

export type AnalyticsEventPayload = Readonly<{
  id?: string;
  at?: number;
  name: string;
  path?: string;
  referrer?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  actorId?: string;
  versionContext?: readonly AnalyticsVersionContext[];
  serviceName?: string;
  serviceVersion?: string;
  properties?: Record<string, AnalyticsScalar>;
}>;

export type AnalyticsClientOptions = Readonly<{
  /** Full ingest URL, e.g. `https://t.example.dev/v1/analytics/events`. */
  url: string;
  /** Events-only public write key (`pub_…`) or server Bearer token. */
  key: string;
  /** Optional surface identifier (`website`, `docs`, `app-ios`, `app-desktop`, `cli`, `server`). */
  serviceName?: string;
  /** Optional app or release version. */
  serviceVersion?: string;
  /** Optional static metadata attached to every event as scalar properties. */
  metadata?: Readonly<{ platform?: string; os?: string; appVersion?: string }>;
  /** Events per HTTP batch (default 50). */
  batchSize?: number;
  /** Maximum buffered events while delivery is slow (default 1,000). */
  maxBufferedEvents?: number;
  /** Delay before flushing a partial batch (default 1,000 ms). */
  flushIntervalMs?: number;
  /** Per-request timeout in ms (default 3,000 ms). */
  timeoutMs?: number;
  /** Flush queued events via `navigator.sendBeacon` on browser `pagehide` (default true). */
  flushOnPageHide?: boolean;
  /** Capture final browser Web Vitals automatically (default true). */
  captureWebVitals?: boolean;
  /** Honor browser Do Not Track and Global Privacy Control (default true). */
  respectDoNotTrack?: boolean;
  /** Current page-view context for the installed browser tag. */
  readVersionContext?(): readonly AnalyticsVersionContext[] | undefined;
  /** Runs synchronously when the client explicitly withdraws tracking consent. */
  onOptOut?(): void;
  /** Optional custom `fetch` implementation. */
  fetch?: typeof globalThis.fetch;
}>;

export type AnalyticsClient = Readonly<{
  /** `actorId` names the person for this event only, for a server that handles many people at once. */
  capture(name: string, properties?: AnalyticsProperties, options?: AnalyticsCaptureOptions): void;
  pageview(path?: string, properties?: AnalyticsProperties, options?: AnalyticsCaptureOptions): void;
  screen(name: string, properties?: AnalyticsProperties, options?: AnalyticsCaptureOptions): void;
  identify(actorId: string, properties?: AnalyticsProperties, options?: Pick<AnalyticsCaptureOptions, 'versionContext'>): void;
  group(type: string, key: string, properties?: AnalyticsProperties, options?: AnalyticsCaptureOptions): void;
  flush(): Promise<void>;
  optIn(): void;
  optOut(): void;
  reset(): void;
  dispose(): void;
}>;

const DEFAULT_BATCH_SIZE = 50;
export const HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS = 20 * DEFAULT_BATCH_SIZE;
const DEFAULT_FLUSH_DELAY_MS = 1000;
const DEFAULT_TIMEOUT_MS = 3000;
/** The receiver refuses a larger request (ANALYTICS_INGEST_LIMITS_V1.bodyBytes). */
const MAX_REQUEST_BYTES = 256 * 1024;
/** Browsers refuse a larger body that has to outlive the page. */
const MAX_UNLOAD_BYTES = 64 * 1024;

function extractScalars(input: AnalyticsProperties): Record<string, AnalyticsScalar> | undefined {
  const scalars: Record<string, AnalyticsScalar> = {};
  let count = 0;
  for (const [key, raw] of Object.entries(input)) {
    const value = campaignKeys.has(key) ? campaignLabel(raw) : raw;
    if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      scalars[key] = value;
      count += 1;
    }
  }
  return count > 0 ? scalars : undefined;
}

function buildPublicWriteUrl(url: string, key: string): string {
  const hashIndex = url.indexOf('#');
  const target = hashIndex < 0 ? url : url.slice(0, hashIndex);
  const queryIndex = target.indexOf('?');
  const path = queryIndex < 0 ? target : target.slice(0, queryIndex);
  const query = new URLSearchParams(queryIndex < 0 ? '' : target.slice(queryIndex + 1));
  query.set('key', key);
  return `${path}?${query}${hashIndex < 0 ? '' : url.slice(hashIndex)}`;
}

const webVitalThresholds = {
  LCP: [2500, 4000],
  INP: [200, 500],
  CLS: [0.1, 0.25],
  FCP: [1800, 3000],
  TTFB: [800, 1800],
} as const;

type WebVitalMetric = keyof typeof webVitalThresholds;

function observeWebVitals(
  report: (metric: WebVitalMetric, value: number, navigationType: string | undefined) => void,
) {
  const timing = globalThis.performance as (Performance & { interactionCount?: number }) | undefined;
  const observers: Array<{ observer: PerformanceObserver; consume: (entries: PerformanceEntry[]) => void }> = [];

  function observe(type: string, consume: (entries: PerformanceEntry[]) => void, durationThreshold?: number): boolean {
    if (typeof PerformanceObserver !== 'function') return false;
    if (PerformanceObserver.supportedEntryTypes?.includes(type) === false) return false;
    const observer = new PerformanceObserver(list => consume(list.getEntries()));
    try {
      const options: PerformanceObserverInit & { durationThreshold?: number } = { type, buffered: true, durationThreshold };
      observer.observe(options);
    } catch {
      observer.disconnect();
      return false;
    }
    observers.push({ observer, consume });
    return true;
  }

  let lcp: number | undefined;
  let cls = 0;
  let shiftWindow = 0;
  let firstShift = -Infinity;
  let lastShift = -Infinity;
  const interactions = new Map<number, number>();

  observe('largest-contentful-paint', entries => {
    lcp = entries.at(-1)?.startTime ?? lcp;
  });
  const observesCls = observe('layout-shift', entries => {
    for (const { hadRecentInput, startTime, value } of entries as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) {
      if (hadRecentInput) continue;
      // A CLS session window spans less than five seconds, with less than a second between shifts.
      if (startTime - lastShift < 1000 && startTime - firstShift < 5000) {
        shiftWindow += value;
      } else {
        firstShift = startTime;
        shiftWindow = value;
      }
      lastShift = startTime;
      cls = Math.max(cls, shiftWindow);
    }
  });
  function recordInteractions(entries: PerformanceEntry[]): void {
    for (const { interactionId, duration } of entries as PerformanceEventTiming[]) {
      if (interactionId > 0) interactions.set(interactionId, Math.max(interactions.get(interactionId) ?? 0, duration));
    }
  }
  observe('event', recordInteractions, 16);
  observe('first-input', recordInteractions);

  function dispose(): void {
    for (const { observer } of observers) observer.disconnect();
    observers.length = 0;
    interactions.clear();
  }

  return {
    finish() {
      for (const { observer, consume } of observers) consume(observer.takeRecords());
      const navigation = timing?.getEntriesByType?.('navigation')[0] as (PerformanceNavigationTiming & { activationStart?: number }) | undefined;
      const activation = navigation?.activationStart ?? 0;
      const fcp = timing?.getEntriesByName?.('first-contentful-paint', 'paint')[0]?.startTime;
      // INP uses the longest event per interaction and excludes one outlier per 50 interactions.
      const durations = [...interactions.values()].sort((a, b) => b - a);
      const inp = durations[Math.min(durations.length - 1, Math.floor((timing?.interactionCount ?? durations.length) / 50))];
      if (lcp !== undefined) report('LCP', Math.max(0, lcp - activation), navigation?.type);
      if (inp !== undefined) report('INP', inp, navigation?.type);
      if (observesCls && fcp !== undefined) report('CLS', cls, navigation?.type);
      if (fcp !== undefined) report('FCP', Math.max(0, fcp - activation), navigation?.type);
      if (navigation && navigation.responseStart > 0) report('TTFB', Math.max(0, navigation.responseStart - activation), navigation.type);
    },
    dispose,
  };
}

export function browserTrackingRefused(): boolean {
  const browser = typeof navigator === 'undefined' ? undefined : navigator as Navigator & { globalPrivacyControl?: boolean };
  return browser?.doNotTrack === '1' || browser?.globalPrivacyControl === true;
}

export function createAnalyticsClient(options: AnalyticsClientOptions): AnalyticsClient & { isTrackingAllowed(): boolean } {
  const batchSize = Math.min(100, Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE));
  const maxBuffered = Math.max(batchSize, options.maxBufferedEvents ?? HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS);
  const flushDelayMs = Math.max(0, options.flushIntervalMs ?? DEFAULT_FLUSH_DELAY_MS);
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const transport = options.fetch ?? globalThis.fetch;

  const queue: (AnalyticsEventPayload & { id: string; at: number })[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let sending: typeof queue | undefined;
  let consent: 'allowed' | 'optedOut' | 'disposed' = 'allowed';
  let distinctId: string | undefined;
  let hasPageview = false;
  const browserDocument = typeof document === 'undefined' ? undefined : document;
  // Browser preflights omit Authorization. The events-only key identifies the collector in the URL.
  const postUrl = browserDocument && options.key.startsWith('pub_')
    ? buildPublicWriteUrl(options.url, options.key)
    : options.url;

  function trackingDisabled() {
    return consent !== 'allowed' || (options.respectDoNotTrack !== false && browserTrackingRefused());
  }

  function clearTimer(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  async function send(events: AnalyticsEventPayload[]): Promise<boolean> {
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      let signal: AbortSignal;
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        signal = AbortSignal.timeout(timeoutMs);
      } else {
        const controller = new AbortController();
        fallbackTimer = setTimeout(() => controller.abort(), timeoutMs);
        signal = controller.signal;
      }
      const body = JSON.stringify({ events });
      const response = await transport(postUrl, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.key}`, 'content-type': 'application/json' },
        body,
        // Finish sending after the visitor leaves. At most 3 bytes per character.
        keepalive: body.length * 3 <= MAX_UNLOAD_BYTES,
        credentials: 'omit',
        signal,
      });
      return response.status < 500;
    } catch {
      return false;
    } finally {
      if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
    }
  }

  /** Take the next events that fit one request, at most 3 bytes per character. A single event always goes. */
  function takeBatch(maxBytes: number): typeof queue {
    let characters = '{"events":[]}'.length;
    let count = 0;
    while (count < queue.length && count < batchSize) {
      characters += JSON.stringify(queue[count]).length + 1;
      if (count > 0 && characters * 3 > maxBytes) break;
      count += 1;
    }
    return queue.splice(0, count);
  }

  function flush(): Promise<void> {
    clearTimer();
    if (inFlight) return inFlight;
    if (trackingDisabled()) queue.length = 0;
    if (!queue.length) return Promise.resolve();
    inFlight = Promise.resolve().then(async () => {
      try {
        while (queue.length && !trackingDisabled()) {
          const batch = takeBatch(MAX_REQUEST_BYTES);
          sending = batch;
          if (!await send(batch)) {
            // Retry on the next capture or explicit flush, retaining the original event IDs.
            if (sending === batch && !trackingDisabled()) queue.unshift(...batch);
            break;
          }
        }
        if (trackingDisabled()) queue.length = 0;
      } finally {
        sending = undefined;
        inFlight = undefined;
      }
    });
    return inFlight;
  }

  function flushWithBeacon(): void {
    clearTimer();
    if (trackingDisabled()) queue.length = 0;
    if (!queue.length) return;
    const beacon = typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function'
      ? navigator.sendBeacon.bind(navigator) : null;
    if (!beacon) {
      void flush();
      return;
    }
    const beaconUrl = buildPublicWriteUrl(options.url, options.key);
    const refused: typeof queue = [];
    while (queue.length) {
      const batch = takeBatch(MAX_UNLOAD_BYTES);
      let accepted = false;
      try {
        accepted = beacon(beaconUrl, JSON.stringify({ events: batch }));
      } catch {
        // Best-effort unload delivery.
      }
      if (!accepted) refused.push(...batch);
    }
    // The browser's budget for all waiting beacons was used up. A page that stays sends the rest itself.
    if (!refused.length) return;
    queue.push(...refused);
    timer = setTimeout(() => { void flush(); }, flushDelayMs);
  }

  function enqueue(
    name: string,
    actorId?: string,
    properties?: AnalyticsProperties,
    extra?: Pick<AnalyticsEventPayload, 'path' | 'referrer' | 'utm_source' | 'utm_medium' | 'utm_campaign' | 'properties' | 'versionContext'>,
  ): boolean {
    if (trackingDisabled() || !name) return false;
    if (queue.length + (sending?.length ?? 0) >= maxBuffered) {
      if (!inFlight) void flush();
      return false;
    }
    const { properties: campaignDetails, versionContext: explicitContext, ...fields } = extra ?? {};
    const versionContext = explicitContext ?? options.readVersionContext?.();
    const scalars = extractScalars({ ...properties, ...options.metadata });
    const eventProperties = campaignDetails ? { ...campaignDetails, ...scalars } : scalars;
    const at = Date.now();
    const id = globalThis.crypto?.randomUUID?.() ?? `${at}-${Math.random()}-${Math.random()}`;
    queue.push({
      id, at, name,
      ...fields,
      ...(versionContext?.length ? { versionContext: versionContext.map(context => ({ ...context })) } : {}),
      ...(actorId !== undefined ? { actorId } : {}),
      ...(options.serviceName ? { serviceName: options.serviceName } : {}),
      ...(options.serviceVersion ? { serviceVersion: options.serviceVersion } : {}),
      ...(eventProperties ? { properties: eventProperties } : {}),
    });
    if (!inFlight) {
      if (queue.length >= batchSize) void flush();
      else if (timer === undefined) timer = setTimeout(() => { void flush(); }, flushDelayMs);
    }
    return true;
  }

  const documentPath = browserDocument && typeof location !== 'undefined' ? location.pathname : undefined;
  let vitals = options.captureWebVitals !== false && browserDocument?.visibilityState === 'visible' && !trackingDisabled()
    ? observeWebVitals((metric, value, navigationType) => {
      const [good, poor] = webVitalThresholds[metric];
      const rating = value <= good ? 'good' : value <= poor ? 'needs-improvement' : 'poor';
      enqueue('$web_vital', distinctId, { metric, value, rating, navigationType }, { path: documentPath });
    }) : undefined;

  function stopVitals(): void {
    if (!vitals) return;
    vitals.dispose();
    vitals = undefined;
    browserDocument?.removeEventListener('visibilitychange', onVisibilityChange);
  }

  function onPageHide(): void {
    const hadVitals = vitals !== undefined;
    if (!trackingDisabled()) vitals?.finish();
    stopVitals();
    if (options.flushOnPageHide !== false) flushWithBeacon();
    else if (hadVitals) void flush();
  }

  function onVisibilityChange(): void {
    if (browserDocument?.visibilityState === 'hidden') onPageHide();
  }

  const attachUnload = (options.flushOnPageHide !== false || vitals !== undefined)
    && typeof globalThis.addEventListener === 'function'
    && typeof globalThis.removeEventListener === 'function';
  if (attachUnload) globalThis.addEventListener('pagehide', onPageHide);
  if (vitals) browserDocument?.addEventListener('visibilitychange', onVisibilityChange);

  function discardTracking(): void {
    stopVitals();
    sending = undefined;
    queue.length = 0;
    clearTimer();
  }

  function optOut(): void {
    if (consent !== 'allowed') return;
    consent = 'optedOut';
    discardTracking();
    options.onOptOut?.();
  }

  return {
    capture: (name, properties, event) => void enqueue(name, event?.actorId ?? distinctId, properties, { versionContext: event?.versionContext }),
    pageview(path, properties, event) {
      const { pathname, campaign } = readPageviewAttribution(path, typeof location === 'undefined' ? undefined : location, !hasPageview);
      const { utm_source, utm_medium, utm_campaign, ...details } = campaign ?? {};
      const referrer = hasPageview ? undefined : browserReferrerHost(browserDocument?.referrer);
      const attributes = hasPageview ? { ...properties, navigationType: 'spa' } : properties;
      if (enqueue('$pageview', event?.actorId ?? distinctId, attributes, { versionContext: event?.versionContext, path: pathname, referrer, utm_source, utm_medium, utm_campaign,
        ...(Object.keys(details).length ? { properties: details } : {}),
      }) && browserDocument) {
        hasPageview = true;
      }
    },
    screen: (name, properties, event) => void enqueue('$screen', event?.actorId ?? distinctId, { ...properties, $screen_name: name }, { versionContext: event?.versionContext }),
    identify(id, properties, event) {
      if (trackingDisabled() || !id) return;
      distinctId = id;
      enqueue('$identify', id, properties, { versionContext: event?.versionContext });
    },
    group: (type, key, properties, event) =>
      void enqueue('$group', event?.actorId ?? distinctId, { ...properties, $group_type: type, $group_key: key }, { versionContext: event?.versionContext }),
    flush,
    isTrackingAllowed: () => !trackingDisabled(),
    optIn: () => { if (consent !== 'disposed') consent = 'allowed'; },
    optOut,
    reset() {
      distinctId = undefined;
      discardTracking();
    },
    dispose() {
      if (consent === 'disposed') return;
      consent = 'disposed';
      discardTracking();
      if (attachUnload) {
        globalThis.removeEventListener('pagehide', onPageHide);
      }
    },
  };
}

export const createHappierAnalyticsClient = createAnalyticsClient;

export { createDeploymentVersions, createServerDeploymentVersions, type DeploymentVersionAnswer, type DeploymentVersionAudience } from './versions.js';
