import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { resolveDiscordEndpoint } from './discordActions.js';
import { DISCORD_BOT_CONNECTED_ACCOUNT_ID, DISCORD_BOT_TOKEN_ENVIRONMENT_KEY } from './discordPluginConstants.js';

const credentialRef = {
  service: { pluginId: 'happier.channel.discord', localId: DISCORD_BOT_CONNECTED_ACCOUNT_ID },
  accountId: 'bot:discord-bot-1',
} as const;

function jsonResponse(value: unknown, status = 200) {
  return {
    status,
    finalUrl: 'https://discord.com/api/v10/',
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(value)),
  };
}

function createContext(request: (req: Readonly<{ url: string; method?: string }>, signal?: AbortSignal) => Promise<ReturnType<typeof jsonResponse>>) {
  return {
    plugin: { id: 'happier.channel.discord', version: '0.0.0' },
    contribution: { id: 'channels/endpoint-resolve-v1', qualifiedId: 'happier.channel.discord/actions/channels/endpoint-resolve-v1' },
    surface: 'plugin' as const,
    invokedAtMs: 1_700_000_000_000,
    caller: { kind: 'plugin', pluginId: 'happier.channels', occurrenceId: 'channels-occurrence',
      sourceCustody: { kind: 'managed', immutableGenerationId: 'channels-generation', installSource: 'npm' },
      contribution: { id: 'fixture', qualifiedId: 'happier.channels/actions/fixture' } },
    signal: new AbortController().signal,
    services: {
      connectedAccounts: {
        materialize: vi.fn(async () => ({
          kind: 'environment' as const,
          env: { [DISCORD_BOT_TOKEN_ENVIRONMENT_KEY]: 'bot-token' },
        })),
      },
      http: {
        async request(req: Readonly<{ url: string; method?: string }>, opts?: Readonly<{ signal?: AbortSignal }>) {
          return await request(req, opts?.signal);
        },
      },
      actions: { execute: vi.fn() },
    } as unknown as PluginInvocationContext['services'],
  } satisfies PluginInvocationContext;
}

describe('W16-A Discord resolveDiscordEndpoint cost contracts', () => {
  it('verifies permissions across multiple guilds concurrently while preserving exact candidate order', async () => {
    const guildCount = 16;
    const guilds = Array.from({ length: guildCount }, (_, i) => ({
      id: `${1000 + i}`,
      name: `Guild ${i}`,
    }));
    const fullPermissions = String((1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 38n));

    let inFlightGuildMemberReads = 0;
    let maxConcurrentGuildMemberReads = 0;

    const context = createContext(async (req) => {
      if (req.url.endsWith('/users/@me')) return jsonResponse({ id: 'discord-bot-1', username: 'Happier', bot: true });
      if (req.url.endsWith('/oauth2/applications/@me')) return jsonResponse({ id: 'application-1', name: 'Happier' });
      if (req.url.includes('/users/@me/guilds')) return jsonResponse(guilds);

      const guildChannelsMatch = req.url.match(/\/guilds\/(\d+)\/channels$/);
      if (guildChannelsMatch) {
        const gid = guildChannelsMatch[1]!;
        return jsonResponse([{
          id: `${gid}01`,
          type: 0,
          guild_id: gid,
          name: 'alerts',
          permission_overwrites: [],
        }]);
      }

      const activeThreadsMatch = req.url.match(/\/guilds\/(\d+)\/threads\/active$/);
      if (activeThreadsMatch) return jsonResponse({ threads: [] });

      const memberMatch = req.url.match(/\/guilds\/(\d+)\/members\/discord-bot-1$/);
      if (memberMatch) {
        inFlightGuildMemberReads += 1;
        maxConcurrentGuildMemberReads = Math.max(maxConcurrentGuildMemberReads, inFlightGuildMemberReads);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlightGuildMemberReads -= 1;
        return jsonResponse({ user: { id: 'discord-bot-1', username: 'Happier', bot: true }, roles: ['role-1'] });
      }

      const rolesMatch = req.url.match(/\/guilds\/(\d+)\/roles$/);
      if (rolesMatch) {
        const gid = rolesMatch[1]!;
        return jsonResponse([
          { id: gid, permissions: '0' },
          { id: 'role-1', permissions: fullPermissions },
        ]);
      }

      throw new Error(`Unexpected Discord URL: ${req.url}`);
    });

    const result = await resolveDiscordEndpoint({
      v: 1,
      connectionId: 'conn-1',
      providerConnectionKey: 'discord:application:application-1',
      providerConfigVersion: 1,
      providerConfig: { applicationId: 'application-1', botUserId: 'discord-bot-1' },
      credentialRef,
      query: 'alerts',
    }, context);

    expect(result.kind).toBe('resolved');
    if (result.kind === 'resolved') {
      expect(result.candidates).toHaveLength(guildCount);
      // Canonical order preserved
      expect(result.candidates.map((c) => c.id)).toEqual(
        guilds.map((g) => `discord:channel:${g.id}01`),
      );
    }
    // Proves bounded concurrency (BEFORE = 1 strictly sequential)
    expect(maxConcurrentGuildMemberReads).toBeGreaterThanOrEqual(4);
    expect(maxConcurrentGuildMemberReads).toBeLessThanOrEqual(8);
  });

  it('memoizes missing thread parent getChannel lookups across sibling threads', async () => {
    const fullPermissions = String((1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 38n));
    let parentChannelGets = 0;

    const context = createContext(async (req) => {
      if (req.url.endsWith('/users/@me')) return jsonResponse({ id: 'discord-bot-1', username: 'Happier', bot: true });
      if (req.url.endsWith('/oauth2/applications/@me')) return jsonResponse({ id: 'application-1', name: 'Happier' });
      if (req.url.includes('/users/@me/guilds')) return jsonResponse([{ id: '2000', name: 'Guild' }]);
      if (req.url.endsWith('/guilds/2000/channels')) return jsonResponse([]);
      if (req.url.endsWith('/guilds/2000/threads/active')) {
        return jsonResponse({
          threads: [
            { id: '3001', type: 11, guild_id: '2000', parent_id: '2500', name: 'alerts-a' },
            { id: '3002', type: 11, guild_id: '2000', parent_id: '2500', name: 'alerts-b' },
            { id: '3003', type: 11, guild_id: '2000', parent_id: '2500', name: 'alerts-c' },
          ],
        });
      }
      if (req.url.endsWith('/channels/2500')) {
        parentChannelGets += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return jsonResponse({ id: '2500', type: 0, guild_id: '2000', name: 'parent', permission_overwrites: [] });
      }
      if (req.url.endsWith('/guilds/2000/members/discord-bot-1')) {
        return jsonResponse({ user: { id: 'discord-bot-1', username: 'Happier', bot: true }, roles: ['role-1'] });
      }
      if (req.url.endsWith('/guilds/2000/roles')) {
        return jsonResponse([{ id: '2000', permissions: '0' }, { id: 'role-1', permissions: fullPermissions }]);
      }
      throw new Error(`Unexpected Discord URL: ${req.url}`);
    });

    const result = await resolveDiscordEndpoint({
      v: 1,
      connectionId: 'conn-1',
      providerConnectionKey: 'discord:application:application-1',
      providerConfigVersion: 1,
      providerConfig: { applicationId: 'application-1', botUserId: 'discord-bot-1' },
      credentialRef,
      query: 'alerts',
    }, context);

    expect(result.kind).toBe('resolved');
    if (result.kind === 'resolved') {
      expect(result.candidates).toHaveLength(3);
    }
    expect(parentChannelGets).toBe(1);
  });
});
