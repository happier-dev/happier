export type AnalyticsScalar = string | number | boolean;
export type AnalyticsProperties = Readonly<Record<string, unknown>>;

export type AnalyticsEventPayload = Readonly<{
  id?: string;
  at?: number;
  name: string;
  path?: string;
  referrer?: string;
  actorId?: string;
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
  /** Honor browser Do Not Track and Global Privacy Control (default true). */
  respectDoNotTrack?: boolean;
  /** Optional custom `fetch` implementation. */
  fetch?: typeof globalThis.fetch;
}>;

export type AnalyticsClient = Readonly<{
  capture(name: string, properties?: AnalyticsProperties): void;
  pageview(path?: string, properties?: AnalyticsProperties): void;
  screen(name: string, properties?: AnalyticsProperties): void;
  identify(actorId: string, properties?: AnalyticsProperties): void;
  group(type: string, key: string, properties?: AnalyticsProperties): void;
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

function extractScalars(input: AnalyticsProperties): Record<string, AnalyticsScalar> | undefined {
  const scalars: Record<string, AnalyticsScalar> = {};
  let count = 0;
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      scalars[key] = value;
      count += 1;
    }
  }
  return count > 0 ? scalars : undefined;
}

function buildBeaconUrl(url: string, key: string): string {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}key=${encodeURIComponent(key)}`;
}

export function createAnalyticsClient(options: AnalyticsClientOptions): AnalyticsClient {
  const batchSize = Math.min(100, Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE));
  const maxBuffered = Math.max(batchSize, options.maxBufferedEvents ?? HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS);
  const flushDelayMs = Math.max(0, options.flushIntervalMs ?? DEFAULT_FLUSH_DELAY_MS);
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const transport = options.fetch ?? globalThis.fetch;

  const queue: (AnalyticsEventPayload & { id: string; at: number })[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  let optedOut = false;
  let distinctId: string | undefined;

  function trackingDisabled() {
    const browser = typeof navigator === 'undefined' ? undefined : navigator as Navigator & { globalPrivacyControl?: boolean };
    return optedOut || (options.respectDoNotTrack !== false
      && (browser?.doNotTrack === '1' || browser?.globalPrivacyControl === true));
  }

  function clearTimer(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  async function send(events: AnalyticsEventPayload[]): Promise<void> {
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
      await transport(options.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ events }),
        credentials: 'omit',
        signal,
      });
    } catch {
      // Analytics must never interrupt or throw into the host application.
    } finally {
      if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
    }
  }

  function flush(): Promise<void> {
    clearTimer();
    if (inFlight) return inFlight;
    if (trackingDisabled()) queue.length = 0;
    if (!queue.length) return Promise.resolve();
    inFlight = Promise.resolve().then(async () => {
      try {
        while (queue.length && !trackingDisabled()) await send(queue.splice(0, batchSize));
        if (trackingDisabled()) queue.length = 0;
      } finally {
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
    const beaconUrl = buildBeaconUrl(options.url, options.key);
    while (queue.length) {
      const batch = queue.splice(0, batchSize);
      try {
        beacon(beaconUrl, JSON.stringify({ events: batch }));
      } catch {
        // Best-effort unload delivery.
      }
    }
  }

  const attachUnload = options.flushOnPageHide !== false
    && typeof globalThis.addEventListener === 'function'
    && typeof globalThis.removeEventListener === 'function';
  if (attachUnload) {
    globalThis.addEventListener('pagehide', flushWithBeacon);
  }

  function enqueue(
    name: string,
    actorId?: string,
    properties?: AnalyticsProperties,
    extra?: Readonly<{ path?: string; referrer?: string }>,
  ): void {
    if (trackingDisabled() || !name || queue.length >= maxBuffered) return;
    const scalars = extractScalars({ ...properties, ...options.metadata });
    const at = Date.now();
    const id = globalThis.crypto?.randomUUID?.() ?? `${at}-${Math.random()}-${Math.random()}`;
    queue.push({
      id, at, name,
      ...(extra?.path !== undefined ? { path: extra.path } : {}),
      ...(extra?.referrer !== undefined ? { referrer: extra.referrer } : {}),
      ...(actorId !== undefined ? { actorId } : {}),
      ...(options.serviceName ? { serviceName: options.serviceName } : {}),
      ...(options.serviceVersion ? { serviceVersion: options.serviceVersion } : {}),
      ...(scalars ? { properties: scalars } : {}),
    });
    if (inFlight) return;
    if (queue.length >= batchSize) void flush();
    else if (timer === undefined) timer = setTimeout(() => { void flush(); }, flushDelayMs);
  }

  function optOut(): void {
    optedOut = true;
    queue.length = 0;
    clearTimer();
  }

  return {
    capture: (name, properties) => enqueue(name, distinctId, properties),
    pageview(path, properties) {
      const resolvedPath = path ?? (typeof location !== 'undefined' ? location.pathname : undefined);
      const referrer = typeof document !== 'undefined' && document.referrer ? document.referrer : undefined;
      enqueue('$pageview', distinctId, properties, { path: resolvedPath, referrer });
    },
    screen: (name, properties) => enqueue('$screen', distinctId, { ...properties, $screen_name: name }),
    identify(id, properties) {
      if (trackingDisabled() || !id) return;
      distinctId = id;
      enqueue('$identify', id, properties);
    },
    group: (type, key, properties) =>
      enqueue('$group', distinctId, { ...properties, $group_type: type, $group_key: key }),
    flush,
    optIn: () => { optedOut = false; },
    optOut,
    reset() {
      distinctId = undefined;
      queue.length = 0;
      clearTimer();
    },
    dispose() {
      clearTimer();
      queue.length = 0;
      if (attachUnload) {
        globalThis.removeEventListener('pagehide', flushWithBeacon);
      }
    },
  };
}

export const createHappierAnalyticsClient = createAnalyticsClient;
