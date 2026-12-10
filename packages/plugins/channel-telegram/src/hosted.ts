import { ConversationNotificationDestinationV1Schema, ConversationOutboundTextLimitV1Schema, ConversationProviderConnectionInputV1Schema } from '@happier-dev/channels-protocol/v1';
import { defineProtocolJsonValue, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

/** The selected connection and destination sealed by the Account for a scheduled delivery. */
export const HostedTelegramDeliveryMaterialV1Schema = defineProtocolObject({
    connection: ConversationProviderConnectionInputV1Schema,
    destination: ConversationNotificationDestinationV1Schema,
    // The Home arm validates the Workflow condition before accepting this subject.
    condition: defineProtocolJsonValue(),
    custody: defineProtocolObject({
        routingIdentityKey: defineProtocolString({ pattern: '^[A-Za-z0-9_-]{43}$' }),
        outboundTextLimit: ConversationOutboundTextLimitV1Schema.optional(),
    }, { policy: 'closed' }).optional(),
}, { policy: 'closed' });

export { deliverLeasedTelegramMessage } from './channelActions.js';
export {
    TELEGRAM_BOT_CREDENTIAL_PURPOSE, TELEGRAM_BOT_TOKEN_ENVIRONMENT_KEY,
    TELEGRAM_CHANNEL_PLUGIN_ID, TELEGRAM_UPDATES_WEBHOOK_ID, TELEGRAM_UPDATES_WEBHOOK_VERIFIER,
} from './constants.js';
export { createTelegramBotApi, readTelegramWebhookRouting } from './telegramBotApi.js';
export { describeTelegramHostedStatusNotice, sendTelegramHostedStatusNotice, TELEGRAM_HOSTED_STATUS_NOTICE_TEXT, type TelegramHostedStatusNotice } from './telegramDelivery.js';
