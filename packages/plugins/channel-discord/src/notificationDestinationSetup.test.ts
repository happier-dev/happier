import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
  CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationEndpointResolveInputV1Schema, ConversationProviderConnectionReadInputV1Schema,
} from '@happier-dev/channels-protocol/v1';
import { DISCORD_CHANNEL_ACTION_IDS, DISCORD_PLUGIN_ID } from './discordPluginConstants.js';
import { describe, expect, it, vi } from 'vitest';
import { resolveEffectiveInputFields } from '@happier-dev/plugin-sdk/actions';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { PLUGIN_MANIFEST, activate } from './plugin.js';

describe('notification destination picker admission', () => {
  it('admits the authored search form against the provider role input schema', () => {
    expect(() => parsePluginManifest(PLUGIN_MANIFEST)).not.toThrow();
  });

  it('asks only for the place, never for the connection the picker already supplied', () => {
    const setup = PLUGIN_MANIFEST.contributes.actions?.find(action => action.id === 'notifications/setup');
    const hints = setup?.inputHints as Parameters<typeof resolveEffectiveInputFields>[0]['inputHints'];
    // The host draws a schema field nobody declared under a generic name, so the connection stays declared.
    expect(hints?.fields.map(field => field.path)).toEqual(['connectionId', 'query']);
    expect(resolveEffectiveInputFields({ inputHints: hints }, { connectionId: 'connection-1' }).map(field => field.path))
      .toEqual(['query']);
  });
});

describe('notification destination credentials', () => {
  it.each([undefined, 'different-default'] as const)('searches with the selected personal bot when the default is %s', async defaultAccountId => {
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const setupActionId = DISCORD_CHANNEL_ACTION_IDS.notificationSetup;
      const setup = kit.registration('actions', setupActionId);
      const resolve = kit.registration('actions', DISCORD_CHANNEL_ACTION_IDS.endpointResolve);
      if (!setup || !resolve) throw new Error('Missing notification setup or endpoint Action');
      const pluginId = DISCORD_PLUGIN_ID;
      const selected = {
        v: 1, connectionId: 'selected-connection', providerConnectionKey: 'discord:application:application-1',
        providerConfigVersion: 1, providerConfig: { applicationId: 'application-1', botUserId: 'discord-bot-1' },
        credentialRef: { service: { pluginId, localId: 'discord-bot' }, accountId: 'selected-account' },
        authorityEpoch: 1, enabled: true, deletionState: 'none', requiresFullSharedMessageContent: false,
      };
      const saved = { ...selected, connectionId: 'saved-connection', providerConnectionKey: 'discord:application:application-2', providerConfig: { applicationId: 'application-2', botUserId: 'discord-bot-2' },
        credentialRef: { ...selected.credentialRef, accountId: 'saved-account' } };
      const channelsReads: string[] = [];
      const materialize = (boundAccountId: string | undefined): PluginInvocationContext['services']['connectedAccounts']['materialize'] =>
        async (_purpose, _request, options) => {
          if (boundAccountId !== 'selected-account' || options?.expectedAccount?.accountId !== boundAccountId) {
            throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope', message: 'No matching admitted account.' });
          }
          return { kind: 'environment', env: { DISCORD_BOT_TOKEN: 'selected-discord-token' } };
        };
      const http = { request: vi.fn(async (input: Parameters<PluginInvocationContext['services']['http']['request']>[0]) => {
        const url = new URL(input.url);
        const body = (() => {
          expect(url.pathname).toBe('/api/v10/channels/1000');
          expect(new Headers(input.headers).get('authorization')).toBe('Bot selected-discord-token');
          return { id: '1000', type: 1, recipients: [{ id: '3000', username: 'Selected Discord channel' }] };
        })();
        return { status: 200, finalUrl: input.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
      }) };
      const signal = new AbortController().signal;
      // Stand in for Action routing and credential opening. The real endpoint
      // Action runs with the binding declared by its manifest.
      const execute = async (action: { pluginId: string; localId: string }, value: unknown): Promise<unknown> => {
        if (action.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1 && action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
          const { connectionId } = ConversationProviderConnectionReadInputV1Schema.parse(value);
          channelsReads.push(connectionId);
          const connection = [selected, saved].find(row => row.connectionId === connectionId);
          return connection ? { [connectionId]: connection } : {};
        }
        expect(action).toEqual({ pluginId, localId: DISCORD_CHANNEL_ACTION_IDS.endpointResolve });
        const declaration = PLUGIN_MANIFEST.contributes.actions?.find(item => item.id === action.localId);
        const bindings = declaration?.connectedAccountPurposeBindings;
        const hasBinding = Array.isArray(bindings) && bindings.some((binding: unknown) =>
          typeof binding === 'object' && binding !== null && 'path' in binding && binding.path === 'credentialRef');
        const request = ConversationEndpointResolveInputV1Schema.parse(value);
        return await resolve(request, {
          ...context, surface: 'plugin', caller: { kind: 'plugin', pluginId, occurrenceId: 'provider-occurrence',
            sourceCustody: { kind: 'managed', immutableGenerationId: 'provider-generation', installSource: 'npm' },
            contribution: { id: setupActionId, qualifiedId: `${pluginId}/actions/${setupActionId}` } },
          services: { ...context.services, connectedAccounts: {
            ...context.services.connectedAccounts,
            materialize: materialize(hasBinding ? request.credentialRef?.accountId : defaultAccountId),
          } },
        });
      };
      const context = {
        plugin: { id: pluginId, version: PLUGIN_MANIFEST.version }, surface: 'ui', signal,
        services: { http, connectedAccounts: { materialize: materialize(defaultAccountId) }, actions: { execute } },
      } as unknown as PluginInvocationContext;

      expect(await setup({ connectionId: selected.connectionId, query: '1000' }, context)).toMatchObject({
        kind: 'resolved', destinations: [{ connectionId: selected.connectionId, endpoint: { id: 'discord:channel:1000' } }],
      });
      const providerReads = http.request.mock.calls.length;
      expect(await setup({ destination: { connectionId: saved.connectionId,
        endpoint: { id: 'discord:channel:2000', kind: 'shared', audience: 'shared' } } }, context)).toEqual({ kind: 'ready' });
      expect(channelsReads).toEqual([selected.connectionId, saved.connectionId]);
      expect(http.request).toHaveBeenCalledTimes(providerReads);
    } finally { await kit.dispose(); }
  });
});
