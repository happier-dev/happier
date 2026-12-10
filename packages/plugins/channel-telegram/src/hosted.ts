import { ConversationNotificationDestinationV1Schema, ConversationOutboundTextLimitV1Schema, ConversationProviderConnectionInputV1Schema } from '@happier-dev/channels-protocol/v1';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

/** The selected connection and destination sealed by the Account for a scheduled delivery. */
export const HostedTelegramDeliveryMaterialV1Schema = defineProtocolObject({
    connection: ConversationProviderConnectionInputV1Schema,
    destination: ConversationNotificationDestinationV1Schema,
    custody: defineProtocolObject({
        routingIdentityKey: defineProtocolString({ pattern: '^[A-Za-z0-9_-]{43}$' }),
        outboundTextLimit: ConversationOutboundTextLimitV1Schema.optional(),
    }, { policy: 'closed' }).optional(),
}, { policy: 'closed' });

export { TELEGRAM_CHANNEL_PLUGIN_ID, TELEGRAM_UPDATES_WEBHOOK_ID, TELEGRAM_UPDATES_WEBHOOK_VERIFIER } from './constants.js';
export { createTelegramBotApi, readTelegramWebhookRouting } from './telegramBotApi.js';
export { describeTelegramHostedStatusNotice, sendTelegramHostedStatusNotice, TELEGRAM_HOSTED_STATUS_NOTICE_TEXT, type TelegramHostedStatusNotice } from './telegramDelivery.js';
