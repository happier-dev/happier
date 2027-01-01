import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { PluginWebhookActionInputSchemasV1, PluginWebhookActionOutputSchemasV1, PluginWebhookEndpointReadResultV1Schema, type PluginWebhookPresentUserActionIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { PLUGIN_WEBHOOK_ENDPOINT_READ_ACTION_ID_V1, PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/plugins/webhooks/endpointActionIdsV1';
import { PluginWebhookAccountSafeStatusResultV1Schema, PluginWebhookDeliveryDiscardInputV1Schema, PluginWebhookDeliveryDiscardResultV1Schema, PluginWebhookDeliveryReplayInputV1Schema, PluginWebhookDeliveryReplayResultV1Schema, type PluginWebhookAccountStatusRequestV1 } from '@happier-dev/protocol/plugins/webhooks/statusV1';

import { serverFetch, type ServerFetch } from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';

export function createPluginWebhookActionRefusal(code: string, phase: string, status?: number): HappyError {
    const failureCause = { phase, errorClass: 'Error' as const, errorCode: code, httpStatus: status ?? null };
    return new HappyError(code, false, {
        code, status, failureCause,
        cause: { ok: false, errorCode: code, error: code, failureCause },
    });
}

export type PluginWebhookEndpointUiActionExecutor = <TActionId extends PluginWebhookPresentUserActionIdV1>(
    actionId: TActionId,
    input: unknown,
    options?: Readonly<{ signal?: AbortSignal; authorityCeiling?: 'account_automation' }>,
) => Promise<unknown>;

export function createPluginWebhookEndpointHttpActionExecutor(params: Readonly<{
    request?: ServerFetch;
}> = {}): PluginWebhookEndpointUiActionExecutor {
    const request = params.request ?? serverFetch;
    return async (actionId, input, options) => {
        const parsedInput = PluginWebhookActionInputSchemasV1[actionId].parse(input);
        const transport = getActionSpec(actionId).serverTransport;
        if (!transport) throw new TypeError(`Unsupported plugin webhook Action transport: ${actionId}`);
        const response = await request(transport.path, {
            method: transport.method,
            headers: { 'Content-Type': 'application/json',
                ...(options?.authorityCeiling ? { [AUTHORITY_CEILING_HEADER_V1]: options.authorityCeiling } : {}) },
            body: JSON.stringify(parsedInput),
            ...(options?.signal === undefined ? {} : { signal: options.signal }),
        }, { includeAuth: true });
        const payload: unknown = await response.json();
        if (!response.ok) {
            const record = typeof payload === 'object' && payload !== null
                ? payload as Record<string, unknown>
                : {};
            const code = readActionErrorCodeV1({ code: record.error });
            if (code) throw createPluginWebhookActionRefusal(code, actionId, response.status);
            throw new Error('plugin_webhook_endpoint_request_failed');
        }
        return PluginWebhookActionOutputSchemasV1[actionId].parse(payload);
    };
}

export async function readHostedPushWebhookVerifier(request: ServerFetch, webhookEndpointId: string, signal?: AbortSignal) {
    const endpoint = await createPluginWebhookEndpointHttpActionExecutor({ request })(
        PLUGIN_WEBHOOK_ENDPOINT_READ_ACTION_ID_V1, { webhookEndpointId, includeBrokerVerifier: true }, { signal });
    return PluginWebhookEndpointReadResultV1Schema.parse(endpoint).brokerVerifier;
}

export type PluginWebhookAdministrationHttpClient = Readonly<{
    executeAction: PluginWebhookEndpointUiActionExecutor;
    readStatus: (input: PluginWebhookAccountStatusRequestV1) => Promise<ReturnType<typeof PluginWebhookAccountSafeStatusResultV1Schema.parse>>;
    replayDelivery: (input: unknown) => Promise<ReturnType<typeof PluginWebhookDeliveryReplayResultV1Schema.parse>>;
    discardDelivery: (input: unknown) => Promise<ReturnType<typeof PluginWebhookDeliveryDiscardResultV1Schema.parse>>;
}>;

export function createPluginWebhookAdministrationHttpClient({ executeAction }: Readonly<{
    executeAction: (
        actionId: PluginWebhookPresentUserActionIdV1 | typeof PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1,
        input: unknown,
        options?: Readonly<{ signal?: AbortSignal }>,
    ) => Promise<unknown>;
}>): PluginWebhookAdministrationHttpClient {
    return Object.freeze({
        executeAction,
        readStatus: async (input: PluginWebhookAccountStatusRequestV1) => {
            return answerReader(PluginWebhookAccountSafeStatusResultV1Schema).parse(await executeAction(
                PLUGIN_WEBHOOK_STATUS_READ_ACTION_ID_V1,
                input,
            ));
        },
        replayDelivery: async (input: unknown) => {
            const parsed = PluginWebhookDeliveryReplayInputV1Schema.parse(input);
            return PluginWebhookDeliveryReplayResultV1Schema.parse(await executeAction(
                'plugin.webhook.delivery.replay',
                parsed,
            ));
        },
        discardDelivery: async (input: unknown) => {
            const parsed = PluginWebhookDeliveryDiscardInputV1Schema.parse(input);
            return PluginWebhookDeliveryDiscardResultV1Schema.parse(await executeAction(
                'plugin.webhook.delivery.discard',
                parsed,
            ));
        },
    });
}
