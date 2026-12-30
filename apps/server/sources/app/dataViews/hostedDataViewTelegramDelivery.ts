import type { ConversationDeliveryInputV1 } from '@happier-dev/channels-protocol/v1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

import { warn } from '@/utils/logging/log';
import type { renderHostedDataViewAttachment } from './hostedDataViewReport';

export const hostedDeliveryCustodyRequired = { kind: 'refused', code: 'offline_delivery_requires_home_custody' } as const;

export async function sendHostedDataViewTelegram(input: ConversationDeliveryInputV1, options: Readonly<{
    http: ReturnType<typeof createFetchPluginHttpRuntime>;
    signal: AbortSignal;
    credential: string;
    report?: Awaited<ReturnType<typeof renderHostedDataViewAttachment>>;
}>) {
    const telegram = await import('@happier-dev/plugins-channel-telegram/hosted');
    return await telegram.deliverLeasedTelegramMessage(input, {
        signal: options.signal,
        ...(options.report ? { report: options.report } : {}),
        services: {
            http: options.http,
            logger: { warn(message, details) { warn({ module: 'hosted-data-view-alert', ...details }, message); } },
            connectedAccounts: { async materialize(purpose, request, materializeOptions) {
                if (purpose !== telegram.TELEGRAM_BOT_CREDENTIAL_PURPOSE || request.kind !== 'environment'
                    || request.keys.length !== 1 || request.keys[0] !== telegram.TELEGRAM_BOT_TOKEN_ENVIRONMENT_KEY
                    || !input.credentialRef || !materializeOptions?.expectedAccount
                    || !sameQualifiedConnectedAccountRef(input.credentialRef, materializeOptions.expectedAccount)) {
                    throw new PluginError({ code: hostedDeliveryCustodyRequired.code, retryable: false });
                }
                return { kind: 'environment', env: { [telegram.TELEGRAM_BOT_TOKEN_ENVIRONMENT_KEY]: options.credential } };
            } },
        },
    });
}
