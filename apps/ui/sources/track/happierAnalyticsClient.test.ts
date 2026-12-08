import { performance } from 'node:perf_hooks';
import { afterEach, expect, it, vi } from 'vitest';

import { createHappierAnalyticsClient } from './happierAnalyticsClient';

const config = { url: 'https://collector.example/v1/analytics/events', key: 'pub_test' };

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

it('sends scalar screen and identity events in order, and drops queued events and identity on reset', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const client = createHappierAnalyticsClient({ ...config, metadata: { platform: 'ios', os: 'iOS', appVersion: '1.2.3' } });
    expect(vi.getTimerCount()).toBe(0);
    client.identify('anonymous-id', { count: 2, nested: { private: true } });
    client.group('device_user', 'device-id', { enabled: true });
    client.screen('Home');
    client.capture('message_sent', { sent: true });
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    await vi.runAllTimersAsync();
    expect(vi.getTimerCount()).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe(config.url);
    expect(request?.headers).toMatchObject({ authorization: 'Bearer pub_test' });
    expect(JSON.parse(String(request?.body)).events).toEqual([
        { id: expect.any(String), at: expect.any(Number), name: '$identify', actorId: 'anonymous-id', properties: { count: 2, platform: 'ios', os: 'iOS', appVersion: '1.2.3' } },
        { id: expect.any(String), at: expect.any(Number), name: '$group', actorId: 'anonymous-id', properties: { enabled: true, $group_type: 'device_user', $group_key: 'device-id', platform: 'ios', os: 'iOS', appVersion: '1.2.3' } },
        { id: expect.any(String), at: expect.any(Number), name: '$screen', actorId: 'anonymous-id', properties: { $screen_name: 'Home', platform: 'ios', os: 'iOS', appVersion: '1.2.3' } },
        { id: expect.any(String), at: expect.any(Number), name: 'message_sent', actorId: 'anonymous-id', properties: { sent: true, platform: 'ios', os: 'iOS', appVersion: '1.2.3' } },
    ]);
    client.capture('discard_on_opt_out');
    client.optOut();
    client.capture('discard_while_opted_out');
    await client.flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);

    client.reset();
    client.optIn();
    client.capture('new_account');
    await client.flush();
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)).events).toEqual([
        { id: expect.any(String), at: expect.any(Number), name: 'new_account', properties: { platform: 'ios', os: 'iOS', appVersion: '1.2.3' } },
    ]);
    expect(vi.getTimerCount()).toBe(0);
});

it('batches a synchronous 1,000-event burst, contains failures, and leaves no timers', async () => {
    vi.useFakeTimers();
    // Exercise the fallback used on native runtimes without AbortSignal.timeout.
    vi.stubGlobal('AbortSignal', {});
    const fetch = vi.fn<typeof globalThis.fetch>()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockImplementationOnce(async (_url, init) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
        }))
        .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const client = createHappierAnalyticsClient(config);
    const start = performance.now();
    for (let index = 0; index < 1000; index++) client.capture('message_sent', { index });
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(25);
    expect(fetch).not.toHaveBeenCalled();
    // The threshold initiates the send before the normal flush timer fires.
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(2999);
    expect(fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    await client.flush();

    const batches = fetch.mock.calls.map(([, request]) => JSON.parse(String(request?.body)).events as unknown[]);
    expect(batches).toHaveLength(20);
    expect(batches.every(batch => batch.length === 50)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(await client.flush()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(20);
    expect(vi.getTimerCount()).toBe(0);
    // Vitest also fails the run on any unhandled promise rejection.
    console.info(`1,000 synchronous capture calls: ${elapsed.toFixed(2)} ms`);
});

it('caps buffered events behind an in-flight batch', async () => {
    vi.useFakeTimers();
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(pending).mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const client = createHappierAnalyticsClient(config);
    client.capture('first');
    const flushing = client.flush();
    await Promise.resolve();
    for (let index = 0; index < 1500; index++) client.capture('buffered', { index });
    expect(fetch).toHaveBeenCalledTimes(1);
    release(new Response(null, { status: 200 }));
    await flushing;
    const buffered = fetch.mock.calls.slice(1).flatMap(([, request]) => JSON.parse(String(request?.body)).events as unknown[]);
    expect(buffered).toHaveLength(1000);
    expect(buffered[999]).toMatchObject({ properties: { index: 999 } });
    expect(vi.getTimerCount()).toBe(0);
});

it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])('honors browser privacy signals unless explicitly disabled', async signals => {
    vi.stubGlobal('navigator', signals);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response());
    vi.stubGlobal('fetch', fetch);
    const options = { url: 'https://example.test/v1/analytics/events', key: 'pub_test' };
    const create = createHappierAnalyticsClient;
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
