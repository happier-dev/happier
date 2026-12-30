import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { BROKER_OAUTH_STATE_PLACEHOLDER_V1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { CanonicalGitHubHostV1Schema, GITHUB_APP_BROKER_MODE_V1, GITHUB_APP_MANIFEST_SETUP_PATH_V1 } from '@happier-dev/protocol/identity/githubApps';
import { z } from 'zod/mini';

import type { HostedBrokerOAuth } from '@/app/deployments/privateBroker/privateBrokerOAuth';
import { createHostedBrokerProviderFetch } from '@/app/plugins/readHostedBrokerContributions';

import { createGitHubAppManifest, exchangeGitHubAppManifest } from './githubAppManifestClient';

const text = z.string().check(z.trim(), z.minLength(1));
const manifestSettings = z.strictObject({
    appName: text,
    publicServerUrl: z.url().check(z.refine(url => new URL(url).protocol === 'https:')),
    githubOwner: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('account') }),
        z.strictObject({ kind: z.literal('organization'), login: text }),
    ]),
    enableChannels: z.optional(z.boolean()),
    /** The Home registration this App will become; GitHub returns the administrator there after they install it. */
    registrationId: z.optional(z.uuid()),
    signIn: z.optional(z.unknown()),
});

export const hostedGitHubAppManifest: HostedBrokerOAuth = {
    async begin({ configurationValues, destination, callbackUrl }) {
        const settings = manifestSettings.safeParse(configurationValues);
        const host = CanonicalGitHubHostV1Schema.safeParse(destination);
        if (!settings.success || !host.success) throw new PluginError({ code: 'github_app_not_configured' });
        const { appName, publicServerUrl, githubOwner, enableChannels, registrationId } = settings.data;
        const path = githubOwner.kind === 'organization'
            ? `/organizations/${encodeURIComponent(githubOwner.login)}/settings/apps/new` : '/settings/apps/new';
        const authorizationUrl = new URL(path, host.data);
        authorizationUrl.searchParams.set('state', BROKER_OAUTH_STATE_PLACEHOLDER_V1);
        const setupUrl = registrationId ? new URL(GITHUB_APP_MANIFEST_SETUP_PATH_V1, publicServerUrl) : undefined;
        setupUrl?.searchParams.set('registration_id', registrationId!);
        const manifest = createGitHubAppManifest({ appName, publicServerUrl, callbackUrl, userAuthorizationCallbackUrl: callbackUrl,
            ...(setupUrl ? { setupUrl: setupUrl.href } : {}), enableChannels });
        return { authorizationUrl: authorizationUrl.toString(), form: { manifest }, attemptCredentials: {} };
    },
    async complete({ code, destination, configurationValues, http, signal }) {
        const host = CanonicalGitHubHostV1Schema.safeParse(destination);
        const settings = manifestSettings.safeParse(configurationValues);
        if (!settings.success || !host.success) throw new PluginError({ code: 'github_app_not_configured' });
        const app = await exchangeGitHubAppManifest({
            code, githubHost: host.data, fetch: createHostedBrokerProviderFetch(http, signal), signal,
        });
        if (!app || (settings.data.githubOwner.kind === 'organization'
            && app.githubOwnerLogin.toLowerCase() !== settings.data.githubOwner.login.toLowerCase())) {
            throw new PluginError({ code: 'github_app_not_configured' });
        }
        const githubAppId = app.githubAppId.toString();
        return {
            providerAccountId: githubAppId,
            providerIssuer: host.data,
            displayName: app.githubAppSlug,
            credentialValues: {
                privateKey: app.secrets.privateKey, clientSecret: app.secrets.clientSecret,
                ...(app.secrets.webhookSecret ? { webhookSecret: app.secrets.webhookSecret } : {}),
            },
            configurationValues: {
                githubHost: host.data, githubAppId, githubClientId: app.githubClientId, githubAppSlug: app.githubAppSlug,
            },
            details: {
                githubAppId, githubHost: host.data, githubClientId: app.githubClientId, githubAppSlug: app.githubAppSlug,
                githubOwnerId: app.githubOwnerId.toString(), githubOwnerLogin: app.githubOwnerLogin,
            },
            // The App exists now. Its next keys are typed in, not created from this manifest again.
            replacement: { authenticationModeId: GITHUB_APP_BROKER_MODE_V1, settings: {
                githubAppId, ...(configurationValues.signIn === undefined ? {} : { signIn: configurationValues.signIn }),
            } },
        };
    },
};
