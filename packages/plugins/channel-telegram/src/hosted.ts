import { ConversationNotificationDestinationV1Schema, ConversationOutboundTextLimitV1Schema, ConversationProviderConnectionInputV1Schema } from '@happier-dev/channels-protocol/v1';
import { defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

/** The selected connection and destination sealed by the Account for a scheduled delivery. */
const hostedDeliveryDestination = {
    connection: ConversationProviderConnectionInputV1Schema,
    destination: ConversationNotificationDestinationV1Schema,
    custody: defineProtocolObject({
        routingIdentityKey: defineProtocolString({ pattern: '^[A-Za-z0-9_-]{43}$' }),
        outboundTextLimit: ConversationOutboundTextLimitV1Schema.optional(),
    }, { policy: 'closed' }).optional(),
};
export const HostedTelegramDeliveryMaterialV1Schema = defineProtocolUnion([
    // The Home arm validates the Workflow condition before accepting an alert.
    defineProtocolObject({ ...hostedDeliveryDestination, condition: defineProtocolJsonValue() }, { policy: 'closed' }),
    defineProtocolObject({ ...hostedDeliveryDestination, intent: defineProtocolLiteral('digest') }, { policy: 'closed' }),
]);

export { deliverLeasedTelegramMessage } from './channelActions.js';
export {
    TELEGRAM_BOT_CREDENTIAL_PURPOSE, TELEGRAM_BOT_TOKEN_ENVIRONMENT_KEY,
    TELEGRAM_CHANNEL_PLUGIN_ID, TELEGRAM_UPDATES_WEBHOOK_ID, TELEGRAM_UPDATES_WEBHOOK_VERIFIER,
} from './constants.js';
export { createTelegramBotApi, readTelegramUpdate, readTelegramWebhookRouting } from './telegramBotApi.js';
export { describeTelegramHostedStatusNotice, sendTelegramHostedStatusNotice, TELEGRAM_HOSTED_STATUS_NOTICE_TEXT, type TelegramHostedStatusNotice } from './telegramDelivery.js';
