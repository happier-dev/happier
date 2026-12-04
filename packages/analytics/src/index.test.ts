import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import { createAnalyticsClient, HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS } from './index.js';

describe('@happier-dev/analytics', () => {
  it('tags serviceName/serviceVersion/metadata, batches asynchronously, and never blocks or throws on failures', async () => {
    const sent: Array<{ url: string; events: unknown[] }> = [];
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { events: unknown[] };
      sent.push({ url: String(input), events: body.events });
      if (sent.length === 1) return new Response('unavailable', { status: 500 });
      if (sent.length === 2) throw new TypeError('offline');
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
