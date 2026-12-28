import {
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  conversationConnectionWebhookSourceInstanceIdV1,
} from '@happier-dev/channels-protocol/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';

import { TELEGRAM_CHANNEL_PLUGIN_ID, TELEGRAM_UPDATES_WEBHOOK_ID, TELEGRAM_UPDATES_WEBHOOK_VERIFIER } from './constants.js';
import { receiveTelegramWebhook } from './telegramWebhook.js';

function makeWebhookInput(payload: unknown, providerDeliveryId: string, connectionId = 'connection-1') {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  return {
    v: 1,
    endpoint: {
      webhookContribution: { pluginId: TELEGRAM_CHANNEL_PLUGIN_ID, localId: TELEGRAM_UPDATES_WEBHOOK_ID },
      sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1(connectionId),
      webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
    },
    delivery: {
      deliveryId: `delivery-${providerDeliveryId}`,
      attempt: 1,
      replay: 0,
      receivedAtMs: 1_700_000_000_000,
      providerDeliveryId,
    },
    request: {
      contentType: 'application/json',
      headers: [],
      rawBodyBytes: body.byteLength,
      rawBodyBase64: body.toString('base64'),
    },
    verified: { verifier: TELEGRAM_UPDATES_WEBHOOK_VERIFIER },
  };
}

function makeContext(execute: ReturnType<typeof vi.fn>): PluginInvocationContext {
  return {
    plugin: { id: TELEGRAM_CHANNEL_PLUGIN_ID, version: '0.0.0' },
    contribution: { id: TELEGRAM_UPDATES_WEBHOOK_ID, qualifiedId: `${TELEGRAM_CHANNEL_PLUGIN_ID}/${TELEGRAM_UPDATES_WEBHOOK_ID}` },
    surface: 'plugin',
    invokedAtMs: 1_700_000_000_000,
    signal: new AbortController().signal,
    caller: {
      kind: 'host',
      domain: 'ingress',
      originSurface: 'webhook',
      contribution: {
        id: TELEGRAM_UPDATES_WEBHOOK_ID,
        qualifiedId: `${TELEGRAM_CHANNEL_PLUGIN_ID}/${TELEGRAM_UPDATES_WEBHOOK_ID}`,
      },
    },
    services: {
      actions: { execute },
    },
  } as unknown as PluginInvocationContext;
}

describe('W35-D Telegram webhook pre-connectionRead admissibility short-circuit', () => {
  it('ignores non-admissible Telegram updates (callback_query, channel_post, channel chat, edited without edit_date) before calling connectionRead', async () => {
    const execute = vi.fn(async () => {
      throw new Error('connectionRead should not be invoked for non-admissible Telegram updates');
    });
    const ctx = makeContext(execute);

    // 1. callback_query / non-message update
    expect(await receiveTelegramWebhook(
      makeWebhookInput({ update_id: 2001, callback_query: { id: 'cb-1', data: 'ok' } }, '2001'),
      ctx,
    )).toEqual({ kind: 'settled', disposition: 'ignored' });

    // 2. channel_post update
    expect(await receiveTelegramWebhook(
      makeWebhookInput({ update_id: 2002, channel_post: { message_id: 1, date: 1_700_000_000, chat: { id: -1001, type: 'channel' }, text: 'hi' } }, '2002'),
      ctx,
    )).toEqual({ kind: 'settled', disposition: 'ignored' });

    // 3. message in unsupported 'channel' chat type
    expect(await receiveTelegramWebhook(
      makeWebhookInput({
        update_id: 2003,
        message: { message_id: 2, date: 1_700_000_000, chat: { id: -1002, type: 'channel' }, from: { id: 42, is_bot: false }, text: 'broadcast' },
      }, '2003'),
      ctx,
    )).toEqual({ kind: 'settled', disposition: 'ignored' });

    // 4. edited_message missing edit_date
    expect(await receiveTelegramWebhook(
      makeWebhookInput({
        update_id: 2004,
        edited_message: { message_id: 3, date: 1_700_000_000, chat: { id: 456, type: 'private' }, from: { id: 456, is_bot: false }, text: 'edit' },
      }, '2004'),
      ctx,
    )).toEqual({ kind: 'settled', disposition: 'ignored' });

    // BEFORE: 4 connectionRead IPC calls. AFTER: 0!
    expect(execute).toHaveBeenCalledTimes(0);

    // 5. Invalid providerDeliveryId mismatch still fails closed with deadLetter (never silently ignored).
    expect(await receiveTelegramWebhook(
      makeWebhookInput({ update_id: 2005, callback_query: { id: 'cb-2' } }, '9999'),
      ctx,
    )).toEqual({ kind: 'deadLetter', code: 'telegram_webhook_payload_invalid' });
    expect(execute).toHaveBeenCalledTimes(0);
  });

  it('still executes connectionRead and observationIngest for admissible Telegram message webhooks', async () => {
    const calls: string[] = [];
    const execute = vi.fn(async (action: Readonly<{ localId: string }> | string) => {
      if (action === 'automation.event.sources.list') {
        return { kind: 'page', revision: '1', definitions: [], nextCursor: null };
      }
      if (action === 'automation.event.source.status.report') return {};
      if (typeof action === 'string') throw new Error(`Unexpected Action: ${action}`);
      calls.push(action.localId);
      if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
        return {
          'connection-1': {
            v: 1,
            connectionId: 'connection-1',
            providerConnectionKey: 'telegram-bot:123',
            providerConfigVersion: 1,
            providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
            credentialRef: null,
            authorityEpoch: 2,
            enabled: true,
            deletionState: 'none',
            requiresFullSharedMessageContent: false,
          },
        };
      }
      return null;
    });

    const result = await receiveTelegramWebhook(
      makeWebhookInput({
        update_id: 3001,
        message: {
          message_id: 9,
          date: 1_700_000_000,
          chat: { id: 456, type: 'private' },
          from: { id: 456, is_bot: false, first_name: 'Alice' },
          text: 'Hello bot',
        },
      }, '3001'),
      makeContext(execute),
    );
    expect(result).toEqual({ kind: 'settled', disposition: 'accepted' });
    expect(calls).toEqual([
      CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead,
      CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest,
    ]);
  });
});
