import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1, PluginWebhookEndpointBindingV1Schema, SLACK_HOME_APP_INSTALLATION_V1,
} from '@happier-dev/plugin-sdk/webhooks';

import { createSlackInstallationAuthorizeUrl, exchangeSlackInstallationCode } from './installationOAuth.js';
import { SLACK_PLUGIN_ID } from './slackPluginConstants.js';

const { localId, tokenFieldId } = SLACK_HOME_APP_INSTALLATION_V1.account;
const modeId = HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1;

export function createHostedBrokerContribution(settings: Readonly<Record<string, string>>, host: Readonly<{
    oauthRequest(http: Pick<HttpService, 'request'>, signal: AbortSignal): typeof fetch;
}>) {
    const { appId, clientId, clientSecret, scope } = settings;
    const oauth = {
        async begin({ state, callbackUrl }: { state: string; callbackUrl: string }) {
            return { authorizationUrl: createSlackInstallationAuthorizeUrl({ clientId, scope, redirectUri: callbackUrl, state }),
                attemptCredentials: {} };
        },
        async complete({ code, callbackUrl, http, signal }: { code: string; callbackUrl: string; http: Pick<HttpService, 'request'>; signal: AbortSignal }) {
            const result = await exchangeSlackInstallationCode({
                clientId, clientSecret, code, redirectUri: callbackUrl, request: host.oauthRequest(http, signal),
            });
            const binding = PluginWebhookEndpointBindingV1Schema.safeParse({
                kind: 'slackSharedInstallationV1', teamId: result?.teamId, appId: result?.appId,
            });
            if (!result || !binding.success || result.appId !== appId) throw new PluginError({ code: 'installation_conflict' });
            const { teamId, botToken, installerUserId } = result;
            return {
                providerAccountId: teamId, displayName: null,
                credentialValues: { [tokenFieldId]: botToken }, configurationValues: {},
                installation: { teamId, appId, ...(installerUserId === undefined ? {} : { installerUserId }) },
            };
        },
    };
    return {
        pluginId: SLACK_PLUGIN_ID, operations: [],
        oauthAuthenticationModeIds: { [localId]: [modeId] },
        readOAuth: (service: string, mode: string) => service === localId && mode === modeId ? oauth : undefined,
        readCredentialLifecycle: () => undefined,
    };
}
