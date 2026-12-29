import type { JsonValue } from '@happier-dev/plugin-sdk';
import { formatQualifiedPluginActionId } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import {
    discordProviderInstallationIdV1, HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1,
    PluginWebhookDiscordBrokerInstallationV1Schema, PluginWebhookDiscordInstallationTargetV1Schema,
    PluginWebhookEndpointDiscordRequestInputV1Schema,
} from '@happier-dev/plugin-sdk/webhooks';

import { createDiscordBotApi } from './discordApi.js';
import { DISCORD_CHANNEL_ACTION_IDS } from './discordPluginConstants.js';
import { DISCORD_HOME_GATEWAY_CONTRIBUTION, readDiscordGatewayParentScope, runDiscordGatewayConnection } from './homeGateway.js';
import { createDiscordHomeAuthorizeUrl, verifyDiscordHomeInstallation } from './homeInstallationOAuth.js';
import { answerInstalledDiscordRequestV1 } from './homeReply.js';

const { pluginId, localId } = DISCORD_HOME_GATEWAY_CONTRIBUTION;
const modeId = HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1;
const replyId = DISCORD_CHANNEL_ACTION_IDS.messageDeliver;
const conflict = () => new PluginError({ code: 'installation_conflict' });

function readTarget(value: JsonValue) {
    const parsed = PluginWebhookDiscordInstallationTargetV1Schema.safeParse(value);
    if (!parsed.success) throw conflict();
    return parsed.data;
}

type OAuthInput = { callbackUrl: string; configurationValues: Readonly<Record<string, JsonValue>> };

export function createHostedBrokerContribution(configuration: Readonly<Record<string, string>>, host: Readonly<{
    oauthRequest(http: Pick<HttpService, 'request'>, signal: AbortSignal): typeof fetch;
    openWebSocket: HttpService['openWebSocket'];
    reportUnavailable(reason: string): void;
}>) {
    const { applicationId, clientSecret, token } = configuration;
    function installationKey(value: JsonValue) {
        const installed = PluginWebhookDiscordBrokerInstallationV1Schema.safeParse(value);
        if (installed.success && installed.data.applicationId === applicationId) {
            return discordProviderInstallationIdV1(applicationId, installed.data.scope);
        }
    }

    const oauth = {
        async begin({ state, callbackUrl, configurationValues }: OAuthInput & { state: string }) {
            return { authorizationUrl: createDiscordHomeAuthorizeUrl({
                applicationId, redirectUri: callbackUrl, state, target: readTarget(configurationValues.target),
            }), attemptCredentials: {} };
        },
        async complete({ code, callbackUrl, configurationValues, http, signal }: OAuthInput & {
            code: string; http: Pick<HttpService, 'request'>; signal: AbortSignal;
        }) {
            const verified = await verifyDiscordHomeInstallation({
                applicationId, clientSecret, code, redirectUri: callbackUrl,
                target: readTarget(configurationValues.target), signal,
                request: host.oauthRequest(http, signal), bot: createDiscordBotApi({ token, http }),
            });
            const installation = PluginWebhookDiscordBrokerInstallationV1Schema.safeParse({ applicationId, ...verified });
            if (!installation.success) throw conflict();
            return {
                providerAccountId: discordProviderInstallationIdV1(applicationId, installation.data.scope),
                displayName: null, credentialValues: {}, configurationValues: {}, installation: installation.data,
            };
        },
    };
    return {
        pluginId, oauthAuthenticationModeIds: { [localId]: [modeId] },
        readOAuth: (service: string, mode: string) => service === localId && mode === modeId ? oauth : undefined,
        readCredentialLifecycle(service: string, mode: string) {
            if (service !== localId || mode !== modeId) return;
            return {
                materialize: async () => token,
                // The operator replaces this bot token in configuration.
                refresh: async () => { throw conflict(); },
            };
        },
        operations: [{
            id: replyId, actionId: formatQualifiedPluginActionId({ pluginId, localId: replyId }), effect: 'write' as const,
            authenticationModeIds: { [localId]: [modeId] },
            prepare(value: unknown) {
                const parsed = PluginWebhookEndpointDiscordRequestInputV1Schema.safeParse(value);
                if (!parsed.success || !('sourceInstanceId' in parsed.data) || parsed.data.request.name !== 'sendMessage') return;
                const input = parsed.data;
                return async ({ credentials, http, signal }: {
                    credentials: readonly { grant: string; installation: JsonValue }[];
                    http: Pick<HttpService, 'request'>; signal: AbortSignal;
                }) => {
                    const [credential] = credentials;
                    if (!credential || credentials.length !== 1) throw new PluginError({ code: 'broker_operation_unavailable' });
                    if (installationKey(credential.installation) !== discordProviderInstallationIdV1(input.applicationId, input.scope)) {
                        throw new PluginError({ code: 'discord_target_not_installed' });
                    }
                    const result = await answerInstalledDiscordRequestV1({ configuration: { token: credential.grant }, input, http, signal });
                    if (result.kind === 'unavailable') throw new PluginError({ code: result.code });
                    return result;
                };
            },
        }],
        operatorApp: {
            localId,
            stream: {
                authenticationModeId: modeId,
                installationKey,
                async run({ http, signal, emit }: {
                    http: Pick<HttpService, 'request'>; signal: AbortSignal;
                    emit(keys: readonly string[], event: JsonValue): Promise<void>;
                }) {
                    const outcome = await runDiscordGatewayConnection({
                        configuration: { applicationId, token }, signal,
                        http: { request: http.request, openWebSocket: host.openWebSocket },
                        reportUnavailable(value) {
                            host.reportUnavailable(value.kind === 'notReady' ? value.failure.reason
                                : value.kind === 'terminal' ? value.reason : value.kind);
                        },
                        async admit(dispatch) {
                            const parent = readDiscordGatewayParentScope(dispatch.scope, dispatch.parentChannelId);
                            const keys = [discordProviderInstallationIdV1(applicationId, dispatch.scope)];
                            if (parent) keys.push(discordProviderInstallationIdV1(applicationId, parent));
                            await emit(keys, { applicationId, dispatch });
                        },
                    });
                    if (outcome) return { outcome };
                },
            },
        },
    };
}
