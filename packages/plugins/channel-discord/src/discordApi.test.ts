import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';

import {
  DISCORD_APPLICATION_GATEWAY_MESSAGE_CONTENT_FLAG,
  DISCORD_APPLICATION_GATEWAY_MESSAGE_CONTENT_LIMITED_FLAG,
  createDiscordBotApi,
  readDiscordApplicationMessageContentIntentPermission,
} from './discordApi.js';

function response(value: unknown, status = 200) {
  return {
    status,
    finalUrl: 'https://discord.com/api/v10/',
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(value)),
  };
}

describe('Discord Gateway Bot snapshot', () => {
  it('creates one multipart message with selected channel text and chart bytes', async () => {
    const request = vi.fn(async (input: { url: string; headers?: Readonly<Record<string, string>>; body?: Uint8Array }) => {
      expect(new URL(input.url).pathname).toBe('/api/v10/channels/301/messages');
      expect(input.headers?.['content-type']).toMatch(/^multipart\/form-data; boundary=/u);
      const body = new TextDecoder().decode(input.body);
      expect(body).toContain('name="payload_json"');
      expect(body).toContain('name="files[0]"; filename="chart.png"');
      expect(body).toContain('"content":"Report"');
      return response({ id: '601', channel_id: '301' });
    });
    const api = createDiscordBotApi({ token: 'fixture-token', http: { request } });
    await expect(api.sendMessage({ channelId: '301', payload: { content: 'Report', allowed_mentions: { parse: [] } },
      attachments: [{ filename: 'chart.png', mime: 'image/png', bytes: Uint8Array.from([1, 2, 3]) }] }))
      .resolves.toEqual({ kind: 'sent', messageId: '601', channelId: '301' });
    expect(request).toHaveBeenCalledOnce();
  });
  it.each(['Report', 'x'.repeat(2_000)])('sends the text once more without a file Discord finds too large', async (content) => {
    const messages: { content: string }[] = [];
    const api = createDiscordBotApi({ token: 'fixture-token', http: { async request(input) {
      if (input.headers?.['content-type'] !== 'application/json') return { ...response({ message: 'Request entity too large', code: 40005 }), status: 413 };
      messages.push(JSON.parse(new TextDecoder().decode(input.body)));
      return response({ id: '601', channel_id: '301' });
    } } });
    await expect(api.sendMessage({ channelId: '301', payload: { content, allowed_mentions: { parse: [] } },
      attachments: [{ filename: 'chart.png', mime: 'image/png', bytes: Uint8Array.from([1, 2, 3]) }] }))
      .resolves.toEqual({ kind: 'sent', messageId: '601', channelId: '301' });
    expect(messages).toHaveLength(1);
    expect(messages[0]!.content.startsWith(content.slice(0, 1_900))).toBe(true);
    expect(messages[0]!.content).toMatch(/too large/u);
    expect(messages[0]!.content.length).toBeLessThanOrEqual(2_000);
  });
  it('retains a safe send failure cause without replaying an uncertain effect', async () => {
    const privateDetails = 'private-token-and-message';
    const warn = vi.fn();
    const request = vi.fn(async () => { throw Object.assign(new Error(privateDetails), { code: 'ECONNRESET' }); });
    const api = createDiscordBotApi({ token: privateDetails, http: { request }, logger: { warn } });
    await expect(api.sendMessage({ channelId: '301', payload: { content: privateDetails, allowed_mentions: { parse: [] } } }))
      .resolves.toEqual({ kind: 'outcomeUnknown' });
    expect(request).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.any(String), { failureCause: expect.objectContaining({ errorCode: 'ECONNRESET' }) });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(privateDetails);
  });

  it('pages every bot guild and discovers supported guild channels and active threads', async () => {
    const requests: URL[] = [];
    const api = createDiscordBotApi({ token: 'fixture-token', http: { async request(input) {
      const url = new URL(input.url);
      requests.push(url);
      if (url.pathname.endsWith('/users/@me/guilds')) {
        return response(url.searchParams.has('after') ? [{ id: '201' }] : Array.from({ length: 200 }, (_, index) => ({ id: String(index + 1) })));
      }
      if (url.pathname.endsWith('/channels')) return response([
        { id: '301', type: 0, name: 'General', permission_overwrites: [] },
        { id: '302', type: 2, name: 'Voice' },
      ]);
      if (url.pathname.endsWith('/threads/active')) return response({ threads: [{ id: '303', type: 11, name: 'Review', parent_id: '301' }], members: [] });
      throw new Error(`Unexpected Discord path: ${url.pathname}`);
    } } });
    await expect(api.listGuilds()).resolves.toEqual(Array.from({ length: 201 }, (_, index) => String(index + 1)));
    expect(requests.map(url => url.search)).toEqual(['?limit=200', '?limit=200&after=200']);
    await expect(api.getGuildChannels({ guildId: '201' })).resolves.toEqual([
      { channelId: '301', kind: 'shared', label: 'General', guildId: '201', permissionOverwrites: [] },
    ]);
    await expect(api.getGuildActiveThreads({ guildId: '201' })).resolves.toEqual([
      { channelId: '303', kind: 'thread', label: 'Review', guildId: '201', parentChannelId: '301' },
    ]);
  });

  it.each([
    { name: 'malformed guild list', body: {}, read: (api: ReturnType<typeof createDiscordBotApi>) => api.listGuilds() },
    { name: 'cross-guild channel', body: [{ id: '301', type: 0, guild_id: 'another-guild' }], read: (api: ReturnType<typeof createDiscordBotApi>) => api.getGuildChannels({ guildId: 'guild-1' }) },
    { name: 'malformed active-thread envelope', body: [], read: (api: ReturnType<typeof createDiscordBotApi>) => api.getGuildActiveThreads({ guildId: 'guild-1' }) },
  ])('keeps $name distinct from an empty discovery result', async ({ body, read }) => {
    const api = createDiscordBotApi({ token: 'fixture-token', http: { request: async () => response(body) } });
    await expect(read(api)).resolves.toMatchObject({ kind: 'notReady', reason: 'invalidConfiguration' });
  });

  it('creates an explicitly public thread without a starter message and verifies its parent', async () => {
    const requests: { url: string; body?: Uint8Array }[] = [];
    const api = createDiscordBotApi({ token: 'fixture-token', http: { async request(input) {
      requests.push(input);
      return response({ id: 'thread-1', type: 11, parent_id: 'parent-1', name: 'Brief' }, 201);
    } } });
    await expect(api.createThread({ channelId: 'parent-1', name: 'Brief' }))
      .resolves.toEqual({ kind: 'created', channelId: 'thread-1' });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://discord.com/api/v10/channels/parent-1/threads');
    expect(JSON.parse(new TextDecoder().decode(requests[0]?.body))).toEqual({ name: 'Brief', type: 11 });
  });

  it.each([
    { status: 403, body: { code: 50013, message: 'Missing Permissions' }, expected: { kind: 'notSent', retry: 'never' } },
    { status: 429, body: { retry_after: 9 }, expected: { kind: 'notSent', retry: 'after', retryAfterMs: 9000 } },
    { status: 503, body: {}, expected: { kind: 'outcomeUnknown' } },
    { status: 201, body: { id: 'thread-1', type: 12, parent_id: 'other' }, expected: { kind: 'outcomeUnknown' } },
  ])('classifies native thread creation without retrying HTTP ($status)', async ({ status, body, expected }) => {
    const request = vi.fn(async () => response(body, status));
    const api = createDiscordBotApi({ token: 'fixture-token', http: { request } });
    await expect(api.createThread({ channelId: 'parent-1', name: 'Brief' })).resolves.toMatchObject(expected);
    expect(request).toHaveBeenCalledOnce();
  });

  it('accepts the native 100-code-point thread name boundary and rejects longer names before HTTP', async () => {
    const request = vi.fn(async () => response({ id: 'thread-1', type: 11, parent_id: 'parent-1' }, 201));
    const api = createDiscordBotApi({ token: 'fixture-token', http: { request } });
    await expect(api.createThread({ channelId: 'parent-1', name: '🦉'.repeat(100) }))
      .resolves.toEqual({ kind: 'created', channelId: 'thread-1' });
    await expect(api.createThread({ channelId: 'parent-1', name: '🦉'.repeat(101) }))
      .resolves.toMatchObject({ kind: 'notSent', retry: 'never' });
    expect(request).toHaveBeenCalledOnce();
  });

  it('accepts a slow REST response while the caller remains active', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const api = createDiscordBotApi({ token: 'bot-token', http: {
        request(input, options) {
          expect(options?.signal).toBe(controller.signal);
          return new Promise((resolve, reject) => {
            const responseTimer = setTimeout(() => resolve(response({
              url: 'wss://gateway.discord.gg', shards: 1,
              session_start_limit: { total: 1_000, remaining: 1_000, reset_after: 0, max_concurrency: 1 },
            })), 15_001);
            if (input.timeoutMs !== undefined) setTimeout(() => {
              clearTimeout(responseTimer);
              reject(new Error('HTTP deadline exceeded'));
            }, input.timeoutMs);
          });
        },
      } });
      const result = api.getGatewayBot({ signal: controller.signal });
      await vi.advanceTimersByTimeAsync(15_001);
      await expect(result).resolves.toMatchObject({ gatewayUrl: 'wss://gateway.discord.gg/?v=10&encoding=json' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels an outstanding REST request with its caller', async () => {
    const controller = new AbortController();
    const cancelled = new Error('connection retired');
    const api = createDiscordBotApi({ token: 'bot-token', http: {
      request(_input, options) {
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
        });
      },
    } });
    const result = api.getGatewayBot({ signal: controller.signal });
    controller.abort(cancelled);
    await expect(result).rejects.toBe(cancelled);
  });

  it('does not convert retired HTTP host generations into retryable Discord network failures', async () => {
    const error = new PluginError({ code: 'plugin_final_generation_retired', message: 'Retired HTTP host' });
    const api = createDiscordBotApi({ token: 'bot-token', http: { request: async () => { throw error; } } });
    await expect(api.getChannel({ channelId: 'channel-1' })).rejects.toBe(error);
  });

  it.each([1_000, 0])('accepts reset_after zero with %i remaining starts', async (remaining) => {
    const api = createDiscordBotApi({
      token: 'bot-token',
      http: { request: vi.fn(async () => response({
        url: 'wss://gateway.discord.gg',
        shards: 1,
        session_start_limit: { total: 1_000, remaining, reset_after: 0, max_concurrency: 1 },
      })) },
    });

    await expect(api.getGatewayBot()).resolves.toEqual({
      gatewayUrl: 'wss://gateway.discord.gg/?v=10&encoding=json',
      sessionStartLimit: { total: 1_000, remaining, resetAfterMs: 0, maxConcurrency: 1 },
    });
  });

  it.each([-1, 0.5, '0'])('refuses an invalid reset_after %s', async (resetAfter) => {
    const api = createDiscordBotApi({
      token: 'bot-token',
      http: { request: vi.fn(async () => response({
        url: 'wss://gateway.discord.gg',
        session_start_limit: { total: 1_000, remaining: 1_000, reset_after: resetAfter, max_concurrency: 1 },
      })) },
    });

    await expect(api.getGatewayBot()).resolves.toMatchObject({
      kind: 'notReady',
      reason: 'invalidConfiguration',
    });
  });
});

describe('Discord application Message Content preflight', () => {
  it('uses both flags fields and fails closed on malformed or inconsistent permission evidence', () => {
    expect(readDiscordApplicationMessageContentIntentPermission({
      flags: DISCORD_APPLICATION_GATEWAY_MESSAGE_CONTENT_FLAG,
      flags_new: String(DISCORD_APPLICATION_GATEWAY_MESSAGE_CONTENT_FLAG),
    })).toEqual({ kind: 'enabled', source: 'flagsAndFlagsNew' });
    expect(readDiscordApplicationMessageContentIntentPermission({
      flags: 0,
      flags_new: '0',
    })).toEqual({ kind: 'disabled', source: 'flagsAndFlagsNew' });
    expect(readDiscordApplicationMessageContentIntentPermission({
      flags: DISCORD_APPLICATION_GATEWAY_MESSAGE_CONTENT_LIMITED_FLAG,
    })).toEqual({ kind: 'enabled', source: 'flags' });
    expect(readDiscordApplicationMessageContentIntentPermission({
      flags: 0,
      flags_new: String(DISCORD_APPLICATION_GATEWAY_MESSAGE_CONTENT_FLAG),
    })).toEqual({ kind: 'unknown', reason: 'inconsistent' });
    expect(readDiscordApplicationMessageContentIntentPermission({ flags: 'not-a-number' })).toEqual({
      kind: 'unknown',
      reason: 'malformed',
    });
    expect(readDiscordApplicationMessageContentIntentPermission({})).toEqual({ kind: 'unknown', reason: 'missing' });
  });

  it('reads current bot-member roles from Discord’s exact member route and does not trust a mismatched returned user', async () => {
    const request = vi.fn(async () => response({
      user: { id: 'bot-1' },
      roles: ['role-1', 'role-2'],
    }));
    const api = createDiscordBotApi({ token: 'bot-token', http: { request } });

    await expect(api.getGuildMember({ guildId: 'guild-1', userId: 'bot-1' })).resolves.toEqual({
      roleIds: ['role-1', 'role-2'],
    });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://discord.com/api/v10/guilds/guild-1/members/bot-1',
        method: 'GET',
        headers: expect.objectContaining({ authorization: 'Bot bot-token' }),
      }),
      undefined,
    );

    const routeAuthenticated = createDiscordBotApi({
      token: 'bot-token',
      http: { request: vi.fn(async () => response({ roles: ['role-3'] })) },
    });
    await expect(routeAuthenticated.getGuildMember({ guildId: 'guild-1', userId: 'bot-1' })).resolves.toEqual({
      roleIds: ['role-3'],
    });

    const mismatched = createDiscordBotApi({
      token: 'bot-token',
      http: { request: vi.fn(async () => response({ user: { id: 'other-bot' }, roles: ['role-1'] })) },
    });
    await expect(mismatched.getGuildMember({ guildId: 'guild-1', userId: 'bot-1' })).resolves.toEqual({
      kind: 'notReady',
      reason: 'invalidConfiguration',
      diagnostic: 'Discord returned invalid current bot-member role evidence.',
    });
  });

  it('keeps exact Discord role-lookup failure classes distinct from an absent member', async () => {
    const rateLimited = createDiscordBotApi({
      token: 'bot-token',
      http: {
        request: vi.fn(async () => response({ message: 'You are being rate limited.', retry_after: 1.25 }, 429)),
      },
    });
    await expect(rateLimited.getGuildMember({ guildId: 'guild-1', userId: 'bot-1' })).resolves.toEqual({
      kind: 'notReady',
      reason: 'rateLimited',
      retryAfterMs: 1_250,
      diagnostic: 'You are being rate limited.',
    });

    const forbidden = createDiscordBotApi({
      token: 'bot-token',
      http: { request: vi.fn(async () => response({ message: 'Missing Access' }, 403)) },
    });
    await expect(forbidden.getGuildMember({ guildId: 'guild-1', userId: 'bot-1' })).resolves.toEqual({
      kind: 'notReady',
      reason: 'permissionMissing',
      diagnostic: 'Missing Access',
    });

    const unavailable = createDiscordBotApi({
      token: 'bot-token',
      http: { request: vi.fn(async () => { throw new Error('socket unavailable'); }) },
    });
    await expect(unavailable.getGuildMember({ guildId: 'guild-1', userId: 'bot-1' })).resolves.toEqual({
      kind: 'notReady',
      reason: 'network',
    });

    const malformed = createDiscordBotApi({
      token: 'bot-token',
      http: { request: vi.fn(async () => response({ user: { id: 'bot-1' }, roles: ['role-1', 7] })) },
    });
    await expect(malformed.getGuildMember({ guildId: 'guild-1', userId: 'bot-1' })).resolves.toEqual({
      kind: 'notReady',
      reason: 'invalidConfiguration',
      diagnostic: 'Discord returned invalid current bot-member role evidence.',
    });
  });
});

describe('Discord channel lookup', () => {
  it.each([15, 16])('decodes channel type %i only as permission-bearing thread-parent evidence', async (type) => {
    const api = createDiscordBotApi({
      token: 'bot-token',
      http: {
        request: vi.fn(async () => response({
          id: 'parent-1',
          type,
          guild_id: 'guild-1',
          name: 'Forum parent',
          permission_overwrites: [],
        })),
      },
    });

    await expect(api.getChannel({ channelId: 'parent-1' })).resolves.toEqual({
      channelId: 'parent-1',
      kind: 'permissionParent',
      guildId: 'guild-1',
      permissionOverwrites: [],
    });
  });

  it('keeps an authoritative 404 distinct from malformed successful channel responses', async () => {
    const absent = createDiscordBotApi({
      token: 'bot-token',
      http: { request: vi.fn(async () => response({ message: 'Unknown Channel' }, 404)) },
    });
    await expect(absent.getChannel({ channelId: 'channel-1' })).resolves.toBeNull();
    const unsupported = createDiscordBotApi({
      token: 'bot-token',
      http: { request: vi.fn(async () => response({ id: 'channel-1', type: 2 })) },
    });
    await expect(unsupported.getChannel({ channelId: 'channel-1' })).resolves.toMatchObject({
      kind: 'notReady', reason: 'unsupported',
    });

    const malformedResponses = [
      ['mismatched channel id', { id: 'other-channel', type: 1 }],
      ['missing channel id', { type: 1 }],
      ['missing channel type', { id: 'channel-1' }],
      ['thread without a usable parent', { id: 'channel-1', type: 11, parent_id: '' }],
      [
        'malformed permission overwrites',
        { id: 'channel-1', type: 0, permission_overwrites: [{ id: 'role-1', type: 0, allow: '0', deny: 7 }] },
      ],
    ] as const;

    for (const [name, body] of malformedResponses) {
      const api = createDiscordBotApi({
        token: 'bot-token',
        http: { request: vi.fn(async () => response(body)) },
      });

      await expect(api.getChannel({ channelId: 'channel-1' }), name).resolves.toEqual({
        kind: 'notReady',
        reason: 'invalidConfiguration',
        diagnostic: 'Discord returned an invalid channel response.',
      });
    }
  });
});

describe('Discord identity concurrency', () => {
  it('fetches /oauth2/applications/@me and /users/@me in parallel', async () => {
    let inFlight = 0;
    let maxConcurrent = 0;
    const api = createDiscordBotApi({
      token: 'bot-token',
      http: {
        request: vi.fn(async (input) => {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 15));
          inFlight -= 1;
          if (input.url.endsWith('/oauth2/applications/@me')) {
            return response({ id: 'app-1', flags: 1 << 18 });
          }
          if (input.url.endsWith('/users/@me')) {
            return response({ id: 'bot-1', username: 'Happier', bot: true });
          }
          throw new Error(`Unexpected URL: ${input.url}`);
        }),
      },
    });
    await expect(api.getIdentity()).resolves.toMatchObject({
      applicationId: 'app-1',
      botUserId: 'bot-1',
      botLabel: 'Happier',
    });
    expect(maxConcurrent).toBe(2);
  });
});
