import { PluginWebhookDiscordInstallationScopeV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { z } from 'zod/mini';

export const discordGatewayFrameSchema = z.strictObject({
    applicationId: z.string(),
    dispatch: z.strictObject({
        scope: PluginWebhookDiscordInstallationScopeV1Schema,
        parentChannelId: z.optional(z.string()),
        providerDeliveryId: z.string(),
        senderId: z.string(),
        observation: z.json(),
    }),
});

export const discordGatewayStopFrameSchema = z.strictObject({
    outcome: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('terminal'), reason: z.string() }),
        z.object({ kind: z.literal('messageContentIntentRecoveryRequired') }),
        z.object({ kind: z.literal('notReady'), failure: z.object({ reason: z.string() }) }),
    ]),
});
