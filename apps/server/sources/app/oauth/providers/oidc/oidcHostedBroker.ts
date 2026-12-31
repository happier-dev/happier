import * as oidcClient from 'openid-client';

import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import {
    OIDC_BROKER_ACTIONS, OIDC_BROKER_PLUGIN_ID, OIDC_BROKER_SECRET_MODE, OIDC_BROKER_SERVICE_ID,
    OidcBrokerSignInBindingV1Schema,
} from '@happier-dev/protocol/identity/oidcBrokerV1';

import { evaluateOidcEligibility } from '@/app/auth/providers/oidc/oidcEligibility';
import type { HostedBrokerCredentialLifecycle } from '@/app/deployments/privateBroker/privateBrokerEntryRenewal';
import { brokerProviderNetworkPolicy } from '@/app/deployments/privateBroker/privateBrokerJobs';
import type { HostedBrokerSignIn } from '@/app/deployments/privateBroker/privateBrokerOAuth';
import { createHostedBrokerProviderFetch, type BundledHostedBrokerContribution } from '@/app/plugins/readHostedBrokerContributions';

import { discoverOidcConfigurationWithFetch } from './oidcDiscovery';
import { createOidcSignInFlow } from './oidcOAuthProvider';

const unavailable = () => new PluginError({ code: 'broker_operation_unavailable' });

function signInFlow(input: Parameters<HostedBrokerSignIn['begin']>[0] | Parameters<HostedBrokerSignIn['complete']>[0]) {
    const binding = OidcBrokerSignInBindingV1Schema.safeParse(input.binding);
    const clientSecret = input.credentialValues.clientSecret;
    if (input.owner.kind !== 'team' || !binding.success || binding.data.issuer !== input.destination || !clientSecret) {
        throw unavailable();
    }

    const instance = { ...binding.data, clientSecret, redirectUrl: input.callbackUrl, storeRefreshToken: false };
    const fetch = createHostedBrokerProviderFetch(input.http, input.signal);
    let discovery: Promise<oidcClient.Configuration> | undefined;
    const flow = createOidcSignInFlow(instance, () =>
        discovery ??= discoverOidcConfigurationWithFetch(instance, fetch, brokerProviderNetworkPolicy));
    return { flow, scope: instance.scopes, allow: instance.allow };
}

const oidcSignIn: HostedBrokerSignIn = {
    actionId: OIDC_BROKER_ACTIONS.signIn,
    authenticationModeIds: { [OIDC_BROKER_SERVICE_ID]: [OIDC_BROKER_SECRET_MODE] },
    async begin(input) {
        const { flow, scope } = signInFlow(input);
        const nonce = oidcClient.randomNonce();
        const authorizationUrl = await flow.resolveAuthorizeUrl({
            state: input.state, scope, codeChallenge: input.pkce.challenge, codeChallengeMethod: input.pkce.method, nonce,
        });
        return { authorizationUrl, attemptCredentials: { nonce } };
    },
    async complete(input) {
        const nonce = input.attemptCredentials.nonce;
        if (!nonce) throw unavailable();
        const { flow, allow } = signInFlow(input);
        const tokens = await flow.exchangeCodeForAccessToken({
            code: input.code, state: input.state, ...(input.iss === undefined ? {} : { iss: input.iss }),
            pkceCodeVerifier: input.pkceVerifier, expectedNonce: nonce,
        });
        const { idTokenClaims } = tokens;
        // The exchange has verified the issuer, including the resolved tenant for templated issuers.
        if (!idTokenClaims || typeof idTokenClaims !== 'object' || !('iss' in idTokenClaims) || typeof idTokenClaims.iss !== 'string') {
            throw unavailable();
        }
        const identity = await flow.fetchIdentityClaims(tokens);
        const eligibility = evaluateOidcEligibility(allow, identity);
        return {
            membership: eligibility.status === 'eligible' ? 'allowed' : 'denied',
            identity: {
                issuer: idTokenClaims.iss, subject: identity.subject,
                ...(identity.name ? { displayName: identity.name } : {}),
                ...(identity.login ? { login: identity.login } : {}),
                ...(identity.email ? { email: identity.email } : {}),
                emailVerified: identity.emailVerified,
                groups: identity.groups,
                groupsIncomplete: identity.groupsIncomplete,
            },
        };
    },
};

const clientSecretLifecycle: HostedBrokerCredentialLifecycle = {
    async validateReplacement({ credentialValues }) {
        if (!credentialValues.clientSecret) throw unavailable();
    },
    // The secret is usable only inside a sign-in exchange with an authorization code.
    async materialize() { throw unavailable(); },
    async refresh() { throw unavailable(); },
};

export const hostedBrokerContribution: BundledHostedBrokerContribution = {
    pluginId: OIDC_BROKER_PLUGIN_ID,
    operations: [],
    signIn: [oidcSignIn],
    readCredentialLifecycle(service, authenticationModeId) {
        if (service === OIDC_BROKER_SERVICE_ID && authenticationModeId === OIDC_BROKER_SECRET_MODE) return clientSecretLifecycle;
    },
};
