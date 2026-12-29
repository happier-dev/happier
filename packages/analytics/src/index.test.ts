import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import { createAnalyticsClient, HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS } from './index.js';

describe('@happier-dev/analytics', () => {
  it('tags serviceName/serviceVersion/metadata and batches asynchronously', async () => {
    const sent: Array<{ url: string; events: unknown[] }> = [];
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { events: unknown[] };
      sent.push({ url: String(input), events: body.events });
      return new Response('{"accepted":50}', { status: 200 });
    });
    const client = createAnalyticsClient({
      url: 'https://t.example.dev/v1/analytics/events',
      key: 'pub_test',
      serviceName: 'app-ios',
      serviceVersion: '1.4.2',
      metadata: { platform: 'ios', os: 'iOS' },
      fetch: fetchMock,
      flushOnPageHide: false,
    });

    const started = performance.now();
    for (let i = 0; i < HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS; i += 1) {
      client.capture('message_sent', { index: i });
    }
    const elapsedMs = performance.now() - started;
    expect(elapsedMs).toBeLessThan(25);

    await client.flush();
    expect(sent.length).toBe(20);
    expect(sent[0]?.events[0]).toMatchObject({
      name: 'message_sent',
      serviceName: 'app-ios',
      serviceVersion: '1.4.2',
      properties: { index: 0, platform: 'ios', os: 'iOS' },
    });
    client.dispose();
  });

  it('carries version context with each event and retains the signed-in actor', async () => {
    const batches: unknown[][] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { events: unknown[] };
      batches.push(body.events);
      return new Response(null, { status: 204 });
    });
    const client = createAnalyticsClient({
      url: 'https://t.example.dev/v1/analytics/events', key: 'pub_test', fetch, flushOnPageHide: false,
    });
    const pin = { kind: 'test', testId: 'buy', round: 1, allocationRevision: 3, version: 'B', visitorId: 'v1' } as const;
    const flag = { kind: 'flag', key: 'menu', version: 'new', revision: 1 } as const;
    try {
      client.capture('$version', undefined, { versionContext: [{ ...pin, outcome: 'assigned' }] });
      client.identify('member', undefined, { versionContext: [pin] });
      client.capture('buy', { amount: 12 }, { versionContext: [pin, flag] });
      client.capture('server-purchase', undefined, { actorId: 'another-member' });
      client.capture('ping');
      await client.flush();
      expect(batches[0]).toEqual([
        expect.objectContaining({ name: '$version', versionContext: [{ ...pin, outcome: 'assigned' }] }),
        expect.objectContaining({ name: '$identify', actorId: 'member', versionContext: [pin] }),
        expect.objectContaining({ name: 'buy', actorId: 'member', versionContext: [pin, flag], properties: { amount: 12 } }),
        expect.objectContaining({ name: 'server-purchase', actorId: 'another-member' }),
        expect.objectContaining({ name: 'ping', actorId: 'member' }),
      ]);
      expect(batches[0]?.[3]).not.toHaveProperty('versionContext');
      expect(batches[0]?.[4]).not.toHaveProperty('versionContext');
    } finally {
      client.dispose();
    }
  });

  it.each(['503', 'network error'])('replays the same pageviews after collector failure (%s)', async failure => {
    type Captured = { id: string; path: string; at: number };
    const accepted: Captured[] = [];
    const failed: Captured[] = [];
    let collectorAvailable = false;
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const { events } = JSON.parse(String(init?.body)) as { events: Captured[] };
      if (!collectorAvailable) {
        failed.push(...events);
        if (failure === 'network error') throw new TypeError('offline');
        return new Response('unavailable', { status: 503 });
      }
      accepted.push(...events);
      return new Response(JSON.stringify({ accepted: events.length }), { status: 200 });
    });
    const client = createAnalyticsClient({
      url: 'https://analytics.example.test/v1/analytics/events',
      key: 'pub_test', fetch, flushOnPageHide: false,
    });
    try {
      client.pageview('/outage-recover-one');
      await client.flush();
      client.pageview('/outage-recover-two');
      await client.flush();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(failed.map(event => event.path)).toContain('/outage-recover-two');

      collectorAvailable = true;
      client.pageview('/recovered-spa');
      await client.flush();
      await client.flush();

      expect(accepted.map(event => event.path)).toEqual([
        '/outage-recover-one', '/outage-recover-two', '/recovered-spa',
      ]);
      for (const replayed of accepted.slice(0, 2)) {
        expect(replayed).toEqual(failed.find(event => event.path === replayed.path));
      }
    } finally {
      client.dispose();
    }
  });

  it.each(['reset', 'optOut'] as const)('does not replay an in-flight batch discarded by %s', async discard => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }))
      .mockImplementationOnce(() => pending);
    const client = createAnalyticsClient({
      url: 'https://analytics.example.test/v1/analytics/events',
      key: 'pub_test', fetch, flushOnPageHide: false,
    });
    try {
      client.pageview('/discarded');
      const sending = client.flush();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      client[discard]();
      client.optIn();
      finish(new Response(null, { status: 503 }));
      await sending;

      client.pageview('/retained');
      await client.flush();
      const lastRequest = fetch.mock.calls.at(-1)?.[1];
      const { events } = JSON.parse(String(lastRequest?.body)) as { events: Array<{ path: string }> };
      expect(events.map(event => event.path)).toEqual(['/retained']);
    } finally {
      client.dispose();
    }
  });

  it('drops queued events on optOut and supports pageview, screen, identify, and group', async () => {
    const batches: unknown[][] = [];
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { events: unknown[] };
      batches.push(body.events);
      return new Response('{"accepted":4}', { status: 200 });
    });
    const client = createAnalyticsClient({
      url: 'https://t.example.dev/v1/analytics/events',
      key: 'pub_test',
      serviceName: 'website',
      fetch: fetchMock,
      flushOnPageHide: false,
    });

    client.identify('anon-1', { plan: 'pro' });
    client.pageview('/pricing');
    client.screen('Home');
    client.group('device_user', 'dev-1', { theme: 'dark' });
    await client.flush();

    expect(batches).toHaveLength(1);
    expect(batches[0]).toEqual([
      { id: expect.any(String), at: expect.any(Number), name: '$identify', actorId: 'anon-1', serviceName: 'website', properties: { plan: 'pro' } },
      { id: expect.any(String), at: expect.any(Number), name: '$pageview', path: '/pricing', actorId: 'anon-1', serviceName: 'website' },
      { id: expect.any(String), at: expect.any(Number), name: '$screen', actorId: 'anon-1', serviceName: 'website', properties: { $screen_name: 'Home' } },
      { id: expect.any(String), at: expect.any(Number), name: '$group', actorId: 'anon-1', serviceName: 'website', properties: { $group_type: 'device_user', $group_key: 'dev-1', theme: 'dark' } },
    ]);

    client.capture('queued_before_optout');
    client.optOut();
    await client.flush();
    expect(batches).toHaveLength(1);
    client.dispose();
  });
});

it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])('honors browser privacy signals unless explicitly disabled', async signals => {
    vi.stubGlobal('navigator', signals);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response());
    vi.stubGlobal('fetch', fetch);
    const options = { url: 'https://example.test/v1/analytics/events', key: 'pub_test' };
    const create = createAnalyticsClient;
    try {
        const privateClient = create(options);
        privateClient.optIn();
        privateClient.capture('private');
        await privateClient.flush();
        expect.soft(fetch).not.toHaveBeenCalled();
        const override = create({ ...options, respectDoNotTrack: false });
        override.capture('public');
        override.capture('public');
        await override.flush();
        const { events } = JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body));
        expect(events).toHaveLength(2);
        expect(events[0].id).toEqual(expect.any(String));
        expect(events[0].id).not.toBe(events[1].id);
    } finally { vi.unstubAllGlobals(); }
});

describe('browser analytics', () => {
  function browser() {
    const window = new EventTarget();
    const document = Object.assign(new EventTarget(), {
      referrer: 'https://user:password@Referrer.Example.Test:8443/entry?private=secret#fragment',
      visibilityState: 'visible',
    });
    const location = new URL('https://site.example.test/landing?private=secret&utm_source=campaign&utm_medium=social&utm_campaign=launch&utm_term=two%20words&utm_content=hero#fragment');
    const observers = new Map<string, TestObserver>();
    class TestObserver {
      static supportedEntryTypes = ['largest-contentful-paint', 'layout-shift', 'event', 'first-input'];
      records: Partial<PerformanceEntry>[] = [];

      constructor(private readonly callback: (list: { getEntries(): Partial<PerformanceEntry>[] }) => void) {}

      observe({ type }: PerformanceObserverInit) {
        if (type) observers.set(type, this);
      }

      deliver(entries: Partial<PerformanceEntry>[]) {
        this.callback({ getEntries: () => entries });
      }

      takeRecords() { return this.records.splice(0); }
      disconnect() {
        for (const [type, observer] of observers) {
          if (observer === this) observers.delete(type);
        }
      }
    }
    const events: unknown[] = [];
    function receive(body: string) {
      const batch = JSON.parse(body) as { events: unknown[] };
      events.push(...batch.events);
    }
    vi.stubGlobal('document', document);
    vi.stubGlobal('location', location);
    vi.stubGlobal('addEventListener', window.addEventListener.bind(window));
    vi.stubGlobal('removeEventListener', window.removeEventListener.bind(window));
    vi.stubGlobal('PerformanceObserver', TestObserver);
    vi.stubGlobal('performance', {
      interactionCount: 50,
      getEntriesByType: (type: string) => type === 'navigation' ? [{ responseStart: 800, type: 'navigate' }] : [],
      getEntriesByName: (name: string) => name === 'first-contentful-paint' ? [{ startTime: 1800 }] : [],
    });
    const sendBeacon = vi.fn((_url: string, body: string) => { receive(body); return true; });
    vi.stubGlobal('navigator', { sendBeacon });
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      receive(String(init?.body));
      return new Response();
    });
    return { window, document, location, observers, events, sendBeacon, fetch };
  }

  const options = { url: 'https://example.test/v1/analytics/events', key: 'pub_test' };

  it('sends one public write key when a browser ingest URL already has query parameters', async () => {
    const { fetch } = browser();
    const client = createAnalyticsClient({ ...options, fetch, url: `${options.url}?source=docs&key=pub_old#fragment` });
    try {
      client.capture('purchase');
      await client.flush();
      expect(fetch).toHaveBeenCalledTimes(1);
      const request = new URL(String(fetch.mock.calls[0]?.[0]));
      expect(request.searchParams.getAll('key')).toEqual([options.key]);
      expect(request.searchParams.get('source')).toBe('docs');
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it('finishes a visit already being sent when the visitor leaves and still sends large batches', async () => {
    const { window, events } = browser();
    // A browser drops ordinary requests with the page and refuses keepalive bodies above 64 KiB.
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => new Promise((resolve, reject) => {
      const body = String(init?.body);
      if (init?.keepalive && Buffer.byteLength(body) > 64 * 1024) return reject(new TypeError('keepalive body too large'));
      const arrive = setTimeout(() => {
        events.push(...(JSON.parse(body) as { events: unknown[] }).events);
        resolve(new Response());
      });
      if (!init?.keepalive) window.addEventListener('pagehide', () => { clearTimeout(arrive); reject(new TypeError('page closed')); });
    }));
    const client = createAnalyticsClient({ ...options, fetch, captureWebVitals: false });
    try {
      for (let index = 0; index < 50; index += 1) client.capture('large', { note: '\u20ac'.repeat(512) });
      await client.flush();
      expect(events).toHaveLength(50);
      client.pageview('/pricing');
      const sending = client.flush();
      await Promise.resolve();
      window.dispatchEvent(new Event('pagehide'));
      await sending;
      expect(events.at(-1)).toMatchObject({ name: '$pageview', path: '/pricing' });
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it('splits visits with much text into requests the receiver and the browser accept', async () => {
    const { window } = browser();
    const received: string[] = [];
    // The receiver refuses a body above 256 KiB, a browser refuses a beacon above 64 KiB.
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const body = String(init?.body);
      if (Buffer.byteLength(body) > 256 * 1024) return new Response(null, { status: 413 });
      received.push(...(JSON.parse(body) as { events: { name: string }[] }).events.map(event => event.name));
      return new Response();
    });
    const sendBeacon = vi.fn((_url: string, body: string) => {
      if (Buffer.byteLength(body) > 64 * 1024) return false;
      received.push(...(JSON.parse(body) as { events: { name: string }[] }).events.map(event => event.name));
      return true;
    });
    vi.stubGlobal('navigator', { ...globalThis.navigator, sendBeacon });
    const client = createAnalyticsClient({ ...options, fetch, captureWebVitals: false, batchSize: 100 });
    const capture = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => {
      const name = `${prefix}-${index}`;
      client.capture(name, Object.fromEntries(Array.from({ length: 6 }, (_, key) => [`note${key}`, (index % 2 ? '\u20ac' : 'a').repeat(index % 2 ? 200 : 450)])));
      return name;
    });
    try {
      const sent = capture('sent', 99);
      await client.flush();
      expect(received).toEqual(sent);
      const leaving = capture('leaving', 30);
      window.dispatchEvent(new Event('pagehide'));
      await client.flush();
      expect(received).toEqual([...sent, ...leaving]);
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it('keeps the visits a browser refuses while the page is leaving and sends them when it stays', async () => {
    const { window } = browser();
    const received: string[] = [];
    const receive = (body: string) => received.push(...(JSON.parse(body) as { events: { name: string }[] }).events.map(event => event.name));
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => { receive(String(init?.body)); return new Response(); });
    // All waiting beacons of a page share one budget of 64 KiB.
    let budget = 64 * 1024;
    vi.stubGlobal('navigator', { ...globalThis.navigator, sendBeacon: (_url: string, body: string) => {
      if (Buffer.byteLength(body) > budget) return false;
      budget -= Buffer.byteLength(body);
      receive(body);
      return true;
    } });
    const client = createAnalyticsClient({ ...options, fetch, captureWebVitals: false });
    try {
      const names = Array.from({ length: 34 }, (_, index) => `last-${index}`);
      for (const name of names) client.capture(name, Object.fromEntries(Array.from({ length: 5 }, (_, key) => [`note${key}`, 'a'.repeat(450)])));
      window.dispatchEvent(new Event('pagehide'));
      const leaving = [...received];
      expect(leaving.length).toBeGreaterThan(20);
      expect(leaving.length).toBeLessThan(names.length);
      // The timer sends the rest without another visit.
      await vi.waitFor(() => expect([...received].sort()).toEqual([...names].sort()), { timeout: 3000 });
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it('preserves the five campaign parameters and sends the document referrer only with the entry pageview', async () => {
    const { events, fetch, location } = browser();
    const client = createAnalyticsClient({ ...options, fetch });
    try {
      client.pageview(location.pathname);
      await client.flush();
      client.reset();
      client.pageview('/next?utm_content=article&token=secret#open', { navigationType: 'navigate' });
      client.pageview('/last?private=secret');
      await client.flush();
      expect(events).toEqual([
        { id: expect.any(String), at: expect.any(Number), name: '$pageview',
          path: '/landing', utm_source: 'campaign', utm_medium: 'social', utm_campaign: 'launch',
          referrer: 'referrer.example.test', properties: { utm_content: 'hero', utm_term: 'two words' } },
        { id: expect.any(String), at: expect.any(Number), name: '$pageview', path: '/next', properties: { navigationType: 'spa' } },
        { id: expect.any(String), at: expect.any(Number), name: '$pageview', path: '/last', properties: { navigationType: 'spa' } },
      ]);
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it('keeps acquisition data on the first admitted pageview and strips private URL parts', async () => {
    const { events, fetch } = browser();
    const client = createAnalyticsClient({ ...options, fetch });
    try {
      client.optOut();
      client.pageview('/private');
      client.optIn();
      client.pageview();
      await client.flush();
      expect(events).toEqual([{
        id: expect.any(String), at: expect.any(Number), name: '$pageview',
        path: '/landing', utm_source: 'campaign', utm_medium: 'social', utm_campaign: 'launch',
        referrer: 'referrer.example.test', properties: { utm_content: 'hero', utm_term: 'two words' },
      }]);
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it.each(['fetch', 'sendBeacon'])('projects only public attribution into the %s payload', async transport => {
    const { window, location, events, fetch, sendBeacon } = browser();
    const client = createAnalyticsClient({ ...options, fetch, captureWebVitals: false });
    try {
      location.search = new URLSearchParams({
        utm_source: 'linkedin',
        utm_campaign: 'launch-1-43',
        utm_medium: 'person@example.test',
        utm_term: '0123456789abcdef0123456789abcdef',
        utm_content: 'x'.repeat(129),
      }).toString();
      client.pageview(undefined, { utm_content: 'Bearer test-token', placement: 'header' });
      const query = new URLSearchParams({
        utm_campaign: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature',
        utm_content: 'https://user:pass@example.test/?token=private',
        utm_medium: 'azE6YjI3Y0Q4ZTVGOUcxMkgyMWk3TFE3',
        utm_term: 'two words',
      });
      client.pageview(`/next?${query}`);
      if (transport === 'fetch') await client.flush();
      else window.dispatchEvent(new Event('pagehide'));

      expect(transport === 'fetch' ? fetch : sendBeacon).toHaveBeenCalledTimes(1);
      expect(events).toEqual([
        { id: expect.any(String), at: expect.any(Number), name: '$pageview',
          path: '/landing', utm_source: 'linkedin', utm_campaign: 'launch-1-43', referrer: 'referrer.example.test',
          properties: { placement: 'header' } },
        { id: expect.any(String), at: expect.any(Number), name: '$pageview',
          path: '/next', properties: { navigationType: 'spa' } },
      ]);
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it('emits one final sample per metric for the document path and drains pending measurements before beacon delivery', () => {
    const { window, document, location, observers, events, sendBeacon, fetch } = browser();
    const client = createAnalyticsClient({ ...options, fetch });
    try {
      observers.get('largest-contentful-paint')?.deliver([{ startTime: 1200 }]);
      observers.get('largest-contentful-paint')?.records.push({ startTime: 3000 });
      const shift = (startTime: number, value: number, hadRecentInput = false) => ({ startTime, value, hadRecentInput });
      observers.get('layout-shift')?.deliver([shift(100, 0.125), shift(400, 0.0625), shift(500, 1, true), shift(1500, 0.125)]);
      const timing = (interactionId: number, duration: number) => ({ interactionId, duration });
      observers.get('event')?.deliver([timing(1, 200), timing(1, 600), timing(2, 400), timing(0, 900)]);
      location.pathname = '/spa-route';
      document.dispatchEvent(new Event('visibilitychange'));
      expect(events).toHaveLength(0);
      document.visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
      expect(sendBeacon).toHaveBeenCalledTimes(1);
      expect(events).toHaveLength(5);
      const sample = (metric: string, value: number, rating: string) => ({
        id: expect.any(String), at: expect.any(Number), name: '$web_vital', path: '/landing',
        properties: { metric, value, rating, navigationType: 'navigate' },
      });
      expect(events).toEqual(expect.arrayContaining([
        sample('LCP', 3000, 'needs-improvement'), sample('INP', 400, 'needs-improvement'),
        sample('CLS', 0.1875, 'needs-improvement'), sample('FCP', 1800, 'good'), sample('TTFB', 800, 'good'),
      ]));
      expect(observers.size).toBe(0);
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it('falls back to available paint and navigation timings on pagehide without performance observers', async () => {
    const { window, events, sendBeacon, fetch } = browser();
    vi.stubGlobal('PerformanceObserver', undefined);
    const client = createAnalyticsClient({ ...options, fetch, flushOnPageHide: false });
    try {
      window.dispatchEvent(new Event('pagehide'));
      await client.flush();
      expect(sendBeacon).not.toHaveBeenCalled();
      expect(events).toHaveLength(2);
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: '$web_vital', properties: expect.objectContaining({ metric: 'FCP', value: 1800 }) }),
        expect.objectContaining({ name: '$web_vital', properties: expect.objectContaining({ metric: 'TTFB', value: 800 }) }),
      ]));
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it.each(['opt-out', 'reset', 'dispose', 'privacy signal', 'disabled option'])('keeps discarded document vitals private (%s)', async mode => {
    const { window, observers, events, sendBeacon, fetch } = browser();
    if (mode === 'privacy signal') vi.stubGlobal('navigator', { sendBeacon, globalPrivacyControl: true });
    const client = createAnalyticsClient({ ...options, fetch, captureWebVitals: mode !== 'disabled option' });
    try {
      observers.get('largest-contentful-paint')?.deliver([{ startTime: 1200 }]);
      if (mode === 'opt-out') { client.optOut(); client.optIn(); }
      if (mode === 'reset') client.reset();
      if (mode === 'dispose') client.dispose();
      window.dispatchEvent(new Event('pagehide'));
      await client.flush();
      expect(events).toEqual([]);
      expect(observers.size).toBe(0);
    } finally { client.dispose(); vi.unstubAllGlobals(); }
  });

  it('derives the canonical events URL from the served script URL and auto-tracks initial + SPA pageviews', async () => {
    const { deriveEventsUrl, initBrowserAnalytics } = await import('./auto.js');
    expect(deriveEventsUrl('https://t.acme.dev/v1/analytics/script.js')).toBe('https://t.acme.dev/v1/analytics/events');
    expect(deriveEventsUrl('https://api.happier.dev/v1/hosted/analytics/script.js')).toBe('https://api.happier.dev/v1/hosted/analytics/events');
    expect(deriveEventsUrl('https://t.acme.dev/other.js')).toBeUndefined();

    const { window, events, fetch } = browser();
    vi.stubGlobal('fetch', fetch);
    const listeners = new Map<string, () => void>();
    vi.stubGlobal('addEventListener', (type: string, fn: () => void) => {
      listeners.set(type, fn);
      window.addEventListener(type, fn);
    });
    vi.stubGlobal('removeEventListener', (type: string, fn: () => void) => {
      window.removeEventListener(type, fn);
    });
    const fakeLocation = { pathname: '/landing', search: '?utm_source=newsletter&utm_campaign=launch&token=secret', href: 'https://app.acme.dev/landing' };
    vi.stubGlobal('location', fakeLocation);
    const fakeHistory = {
      pushState(_state: unknown, _title: string, url?: string | URL | null) {
        if (typeof url === 'string') {
          const [p, s] = url.split('?');
          fakeLocation.pathname = p ?? '/';
          fakeLocation.search = s ? `?${s}` : '';
        }
      },
      replaceState() {},
    };
    vi.stubGlobal('history', fakeHistory);

    const attrs: Record<string, string> = { 'data-key': 'pub_script_123' };
    const scriptEl = {
      src: 'https://t.acme.dev/v1/analytics/script.js',
      getAttribute: (name: string) => attrs[name] ?? null,
    } as unknown as HTMLScriptElement;

    const client = initBrowserAnalytics(scriptEl);
    expect(client).toBeDefined();
    try {
      fakeHistory.pushState({}, '', '/pricing?utm_source=ignored');
      await client!.flush();
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        name: '$pageview',
        path: '/landing', utm_source: 'newsletter', utm_campaign: 'launch',
        referrer: 'referrer.example.test',
      });
      expect(events[1]).toMatchObject({
        name: '$pageview',
        path: '/pricing',
        properties: expect.objectContaining({ navigationType: 'spa' }),
      });
      expect(events[1].referrer).toBeUndefined();
    } finally {
      client?.dispose();
      vi.unstubAllGlobals();
    }
  });
});

it('never sends events from a disposed client, even after optIn', async () => {
  const transport = vi.fn<typeof fetch>(async () => new Response());
  const client = createAnalyticsClient({ url: 'https://analytics.example.test/events', key: 'pub_test', fetch: transport });
  client.capture('queued_before_dispose');
  client.dispose();
  client.capture('capture_after_dispose');
  await client.flush();
  expect(transport).not.toHaveBeenCalled();

  client.reset();
  client.optIn();
  client.capture('capture_after_opt_in');
  client.pageview('/after-dispose');
  client.screen('settings');
  client.identify('anonymous');
  client.group('device', 'device-1');
  await client.flush();
  expect(transport).not.toHaveBeenCalled();
});
