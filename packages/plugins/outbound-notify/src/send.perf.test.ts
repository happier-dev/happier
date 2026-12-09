import { describe, expect, it, vi } from 'vitest';
import type { NotificationSendRequest } from '@happier-dev/plugin-sdk/notifications';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { senders, type SendContext } from './send.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

const baseRequest: NotificationSendRequest = {
  clientRequestId: 'req-1',
  deliveryId: 'del-1',
  channelId: 'ch-1',
  title: 'Build passed',
  body: 'All checks green',
};

function createTrackedContext(options: {
  settings?: Record<string, string>;
  secrets?: Record<string, string>;
} = {}) {
  const settings = options.settings ?? {
    'ntfy-url': 'https://ntfy.example/base/',
    'ntfy-topic': 'ops',
    'gotify-url': 'https://gotify.example/base/',
  };
  const secrets = options.secrets ?? {
    'ntfy-token': 'ntfy-secret',
    'gotify-token': 'gotify-secret',
    'pushover-token': 'app-secret',
    'pushover-user': 'user-secret',
  };
  let inFlight = 0;
  let peakInFlight = 0;
  const track = async <T>(fn: () => T): Promise<T> => {
    inFlight += 1;
    peakInFlight = Math.max(peakInFlight, inFlight);
    await tick();
    inFlight -= 1;
    return fn();
  };
  const httpRequest = vi.fn(async () => ({
    status: 200,
    finalUrl: 'https://receiver.example/',
    headers: {},
    body: new TextEncoder().encode(JSON.stringify({ status: 1 })),
  }));
  const context: SendContext = {
    signal: new AbortController().signal,
    services: {
      logger: { warn: vi.fn() },
      http: createPluginHttpFixture({ request: httpRequest }),
      settings: {
        forScope: () => ({
          get: async (id: string) => track(() => settings[id] ?? null),
        }),
      },
      secrets: {
        status: async (id: string) => track(() => ({
          state: id in secrets ? ('configured' as const) : ('missing' as const),
          revision: '1',
        })),
        get: async (id: string) => track(() => {
          if (!(id in secrets)) throw new Error('secret unavailable');
          return secrets[id]!;
        }),
      },
    },
  };
  return { context, httpRequest, getPeakInFlight: () => peakInFlight };
}

describe('outbound-notify send perf cost contracts', () => {
  it('overlaps ntfy settings and token-status lookups into 1 wave instead of 3 serial IPC calls', async () => {
    const { context, httpRequest, getPeakInFlight } = createTrackedContext();
    const result = await senders.ntfy(baseRequest, context);
    expect(result).toEqual({ deliveryId: 'del-1', channelId: 'ch-1', status: 'accepted', evidence: 'provider' });
    expect(httpRequest).toHaveBeenCalledTimes(1);
    // BEFORE: peakInFlight === 1 (3 serial awaits: ntfy-url, ntfy-topic, secrets.status).
    expect(getPeakInFlight()).toBe(3);
  });

  it('overlaps gotify url and token lookups into 1 wave while preserving URL validation precedence', async () => {
    const { context, httpRequest, getPeakInFlight } = createTrackedContext();
    const result = await senders.gotify(baseRequest, context);
    expect(result).toEqual({ deliveryId: 'del-1', channelId: 'ch-1', status: 'accepted', evidence: 'provider' });
    expect(httpRequest).toHaveBeenCalledTimes(1);
    // BEFORE: peakInFlight === 1 (2 serial awaits: gotify-url, gotify-token).
    expect(getPeakInFlight()).toBe(2);

    // Invalid URL precedence preserved even when token is also missing.
    const invalid = createTrackedContext({ settings: { 'gotify-url': 'not a url' }, secrets: {} });
    const refused = await senders.gotify(baseRequest, invalid.context);
    expect(refused).toMatchObject({ status: 'failed', code: 'notification_configuration_invalid' });
  });

  it('overlaps pushover token and user secret lookups into 1 wave instead of 2 serial calls', async () => {
    const { context, httpRequest, getPeakInFlight } = createTrackedContext();
    const result = await senders.pushover(baseRequest, context);
    expect(result).toEqual({ deliveryId: 'del-1', channelId: 'ch-1', status: 'accepted', evidence: 'provider' });
    expect(httpRequest).toHaveBeenCalledTimes(1);
    // BEFORE: peakInFlight === 1 (2 serial awaits: pushover-token, pushover-user).
    expect(getPeakInFlight()).toBe(2);
  });
});
