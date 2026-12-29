import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import type { HostedBrokerContribution } from './privateBrokerJobs';

export const fixturePluginId = 'test.bundled-broker';
export const fixtureAction = 'describe';
export const fixtureActionId = formatQualifiedPluginActionId({ pluginId: fixturePluginId, localId: fixtureAction });
export const fixtureProviderOrigin = 'https://bundled-provider.example.test';

export const hostedBrokerContribution: HostedBrokerContribution = {
    pluginId: fixturePluginId,
    operations: [{
        id: fixtureAction,
        actionId: fixtureActionId,
        effect: 'read',
        authenticationModeIds: { fixture: ['oauth', 'token'] },
        prepare(input) {
            if (input === 'approved') return async ({ credentials }) => ({ grant: credentials[0]?.grant });
        },
    }],
    readCredentialLifecycle: () => ({
        async materialize({ credentialValues }) { return credentialValues.label ?? ''; },
        async refresh() { throw new Error('The fixture has no refresh'); },
    }),
    oauthAuthenticationModeIds: { fixture: ['oauth'] },
    readOAuth: (service, mode) => service === 'fixture' && mode === 'oauth' ? {
        async begin({ state, callbackUrl }) {
            const url = new URL('/authorize', fixtureProviderOrigin);
            url.search = new URLSearchParams({ state, redirect_uri: callbackUrl }).toString();
            return { authorizationUrl: url.href, attemptCredentials: {} };
        },
        async complete({ code }) {
            return { credentialValues: { label: code }, configurationValues: {},
                providerAccountId: 'fixture-subject', displayName: null };
        },
    } : undefined,
};
