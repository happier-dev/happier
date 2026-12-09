import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { setupDiscordChannels, testDiscordConnection } from './discordActions.js';
import {
  DISCORD_BOT_CONNECTED_ACCOUNT_ID,
  DISCORD_BOT_TOKEN_ENVIRONMENT_KEY,
} from './discordPluginConstants.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function jsonResponse(value: unknown, status = 200) {
  return {
    status,
    finalUrl: 'https://discord.com/api/v10/',
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(value)),
  };
}

const credentialRef = {
  service: { pluginId: 'happier.channel.discord', localId: DISCORD_BOT_CONNECTED_ACCOUNT_ID },
  accountId: 'bot:discord-bot-1',
} as const;

function makeContext(request: (input: { url: string }) => Promise<ReturnType<typeof jsonResponse>>) {
  const controller = new AbortController();
  return {
    plugin: { id: 'happier.channel.discord', version: '0.0.0' },
    contribution: { id: 'channels/setup-v1', qualifiedId: 'happier.channel.discord/actions/channels/setup-v1' },
    surface: 'plugin' as const,
    invokedAtMs: 1_700_000_000_000,
    caller: {
      kind: 'plugin' as const,
      pluginId: 'happier.channels',
      occurrenceId: 'channels-gen-1',
      sourceCustody: { kind: 'managed', immutableGenerationId: 'channels-gen-1', installSource: 'npm' },
      contribution: { id: 'provider-setup', qualifiedId: 'happier.channels/actions/provider-setup' },
      materialization: { machineId: 'm1', materializationId: 'mat1', pluginId: 'happier.channels' },
    },
    signal: controller.signal,
    services: {
      connectedAccounts: {
        materialize: vi.fn(async () => ({
          kind: 'environment' as const,
          env: { [DISCORD_BOT_TOKEN_ENVIRONMENT_KEY]: 'bot-token' },
        })),
      },
      http: { request },
      actions: { execute: vi.fn() },
    } as unknown as PluginInvocationContext['services'],
  } satisfies PluginInvocationContext;
}

describe('W51-D Discord Actions performance contracts', () => {
  it('overlaps getIdentity and getGatewayBot in setupDiscordChannels and testDiscordConnection', async () => {
    for (const mode of ['setup', 'test'] as const) {
      let inFlight = 0;
      let maxInFlight = 0;
      const allThreeStarted = createDeferred();

      const ctx = makeContext(async (req) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (inFlight >= 3) allThreeStarted.resolve();
        await Promise.race([allThreeStarted.promise, new Promise((r) => setTimeout(r, 25))]);
        inFlight -= 1;
        if (req.url.endsWith('/oauth2/applications/@me')) return jsonResponse({ id: 'app-1', flags: 1 << 18 });
        if (req.url.endsWith('/users/@me')) return jsonResponse({ id: 'bot-1', username: 'Happier', bot: true });
        if (req.url.endsWith('/gateway/bot')) {
          return jsonResponse({
            url: 'wss://gateway.discord.gg',
            session_start_limit: { total: 1000, remaining: 999, reset_after: 1000, max_concurrency: 1 },
          });
        }
        throw new Error(`Unexpected URL: ${req.url}`);
      });

      if (mode === 'setup') {
        const res = await setupDiscordChannels({ credentialRef }, ctx);
        expect(res.providerConnectionKey).toBe('discord:application:app-1');
      } else {
        const res = await testDiscordConnection({
          v: 1,
          connectionId: 'conn-1',
          providerConnectionKey: 'discord:application:app-1',
          providerConfigVersion: 1,
          providerConfig: { applicationId: 'app-1', botUserId: 'bot-1' },
          credentialRef,
          selectedTransport: 'socket',
        }, ctx);
        expect(res.kind).toBe('ready');
      }
      console.log(`[W51-D METRIC] discord ${mode} maxInFlight=${maxInFlight}`);
      expect(maxInFlight).toBe(3);
    }
  });
});
