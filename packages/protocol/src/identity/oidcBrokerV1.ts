import { sameStrictJsonValue } from '../json/sameStrictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { z } from '../zodRuntimePolicy.js';
import { ManagedOidcProviderConfigV1Schema, normalizeOidcAllowRules } from './providers.js';

export { OidcBrokerCredentialV1Schema, type OidcBrokerCredentialV1 } from './oidcBrokerCredentialV1.js';

export const OIDC_BROKER_PLUGIN_ID = 'happier.oidc';
export const OIDC_BROKER_SERVICE_ID = 'managed-oidc';
export const OIDC_BROKER_SECRET_MODE = 'client-secret';
export const OIDC_BROKER_ACTIONS = Object.freeze({
    signIn: formatQualifiedPluginActionId({ pluginId: OIDC_BROKER_PLUGIN_ID, localId: 'sign-in' }),
});

export const OidcBrokerSignInBindingV1Schema = lazyZodSchema(() => z.pick(ManagedOidcProviderConfigV1Schema, {
    issuer: true,
    clientId: true,
    clientAuthenticationMethod: true,
    scopes: true,
    httpTimeoutSeconds: true,
    claims: true,
    allow: true,
    fetchUserInfo: true,
}));
export type OidcBrokerSignInBindingV1 = z.output<typeof OidcBrokerSignInBindingV1Schema>;

export function projectOidcBrokerSignInBinding(config: OidcBrokerSignInBindingV1): OidcBrokerSignInBindingV1 {
    const { issuer, clientId, clientAuthenticationMethod, scopes, httpTimeoutSeconds, claims, allow, fetchUserInfo } = config;
    return { issuer, clientId, clientAuthenticationMethod, scopes, httpTimeoutSeconds, claims, allow: normalizeOidcAllowRules(allow), fetchUserInfo };
}

export function sameOidcBrokerSignInBinding(a: OidcBrokerSignInBindingV1, b: OidcBrokerSignInBindingV1): boolean {
    return sameStrictJsonValue(projectOidcBrokerSignInBinding(a), projectOidcBrokerSignInBinding(b));
}
