import * as oidcClient from "openid-client";

import type { OAuthFlowProvider, OAuthTokenExchangeResult } from "@/app/oauth/providers/types";
import type { OidcAuthProviderInstanceConfig } from "@/app/auth/providers/oidc/oidcProviderConfig";
import {
    createOidcIdentityProfile,
    normalizeOidcIdentityClaims,
    type NormalizedOidcIdentityClaims,
} from "@/app/auth/providers/oidc/normalizeOidcIdentityClaims";
import { discoverOidcConfiguration, validateBrokerOidcMetadata } from "./oidcDiscovery";
import { createOidcExternalAccessTokenVerifier } from "./oidcExternalAccessTokenVerifier";
import type { OutboundIdentityNetworkPolicy } from "@/app/net/outboundIdentityNetworkPolicy";
import { evaluateOidcIdentityEligibility } from "@/app/auth/providers/oidc/oidcEligibility";
import type { BrokerOidcInstance, OidcTeamIdentityConnection } from "@/app/auth/providers/oidc/oidcIdentityProvider";
import type { resolveManagedOidcBrokerSignIn } from "@/app/auth/providers/managed/managedOidcBrokerHome";
import { evaluateOidcBrokerIdentityEligibility, readOidcBrokerIdentity } from "@/app/auth/providers/oidc/oidcBrokerIdentity";
import { hasPrivateDeploymentBrokerSubmission } from "@/app/deployments/privateBroker/submitPrivateBrokerOperation";
import type { OidcEligibilityEvaluation } from "@/app/auth/providers/oidc/oidcEligibility";

type OidcSignInFlowSettings = Pick<OidcAuthProviderInstanceConfig,
    'issuer' | 'clientId' | 'clientSecret' | 'redirectUrl' | 'storeRefreshToken' | 'claims' | 'fetchUserInfo'>;

export function createOidcSignInFlow(
    instance: OidcSignInFlowSettings,
    discover: () => Promise<oidcClient.Configuration>,
): Readonly<{
    resolveAuthorizeUrl(input: Omit<Parameters<OAuthFlowProvider['resolveAuthorizeUrl']>[0], 'env'>): Promise<string>;
    exchangeCodeForAccessToken(input: Omit<Parameters<OAuthFlowProvider['exchangeCodeForAccessToken']>[0], 'env'>): Promise<OAuthTokenExchangeResult>;
    fetchIdentityClaims(input: Pick<OAuthTokenExchangeResult, 'accessToken' | 'idTokenClaims'>): Promise<Readonly<NormalizedOidcIdentityClaims>>;
}> {
    return {
        resolveAuthorizeUrl: async ({ state, scope, codeChallenge, codeChallengeMethod, nonce }) => {
            if (!instance.clientId || !instance.clientSecret || !instance.redirectUrl || !instance.issuer) {
                throw new Error("oauth_not_configured");
            }
            const cfg = await discover();
            const url = oidcClient.buildAuthorizationUrl(cfg, {
                redirect_uri: instance.redirectUrl,
                scope,
                state,
                ...(codeChallenge && codeChallengeMethod
                    ? { code_challenge: codeChallenge, code_challenge_method: codeChallengeMethod }
                    : {}),
                ...(nonce ? { nonce } : {}),
            });
            if (instance.storeRefreshToken && cfg.serverMetadata().issuer === "https://accounts.google.com") {
                url.searchParams.set("access_type", "offline");
                const prompt = url.searchParams.get("prompt")?.trim();
                const prompts = prompt?.split(/\s+/);
                // OIDC requires a silent prompt to be used alone.
                if (!prompts?.includes("none") && !prompts?.includes("consent")) {
                    url.searchParams.set("prompt", prompt ? `${prompt} consent` : "consent");
                }
            }
            return url.toString();
        },
        exchangeCodeForAccessToken: async ({ code, state, iss, pkceCodeVerifier, expectedNonce }): Promise<OAuthTokenExchangeResult> => {
            if (!instance.clientId || !instance.clientSecret || !instance.redirectUrl || !instance.issuer) {
                throw new Error("oauth_not_configured");
            }
            const cfg = await discover();
            const callbackUrl = new URL(instance.redirectUrl);
            callbackUrl.searchParams.set("code", code);
            if (typeof state === "string" && state) {
                callbackUrl.searchParams.set("state", state);
            }
            if (typeof iss === "string") {
                callbackUrl.searchParams.set("iss", iss);
            }

            const tokens = await oidcClient.authorizationCodeGrant(cfg, callbackUrl, {
                ...(typeof expectedNonce === "string" && expectedNonce ? { expectedNonce } : {}),
                ...(typeof state === "string" && state ? { expectedState: state } : {}),
                ...(typeof pkceCodeVerifier === "string" && pkceCodeVerifier ? { pkceCodeVerifier } : {}),
                idTokenExpected: true,
            });

            const accessToken = typeof tokens.access_token === "string" ? tokens.access_token : "";
            if (!accessToken) {
                throw new Error("missing_access_token");
            }
            const idToken = typeof tokens.id_token === "string" ? tokens.id_token : undefined;
            const idTokenClaims = tokens.claims?.() ?? undefined;
            const refreshToken = typeof tokens.refresh_token === "string" ? tokens.refresh_token : undefined;

            return { accessToken, idToken, idTokenClaims, refreshToken };
        },
        fetchIdentityClaims: async ({ accessToken, idTokenClaims }) => {
            const idTokenResult = normalizeOidcIdentityClaims({
                idTokenClaims,
                claims: instance.claims,
            });
            if (!idTokenResult.ok) throw new Error(idTokenResult.error);

            if (!instance.fetchUserInfo) {
                return idTokenResult.value;
            }

            const cfg = await discover();
            try {
                const userInfo = await oidcClient.fetchUserInfo(cfg, accessToken, oidcClient.skipSubjectCheck);
                const result = normalizeOidcIdentityClaims({
                    idTokenClaims,
                    userInfo,
                    claims: instance.claims,
                });
                if (!result.ok) throw new Error(result.error);
                return result.value;
            } catch (err) {
                throw new Error("profile_fetch_failed", { cause: err });
            }
        },
    };
}

function describeOidcIdentity(
    claims: NormalizedOidcIdentityClaims,
    eligibility: OidcEligibilityEvaluation,
): Awaited<ReturnType<NonNullable<OAuthFlowProvider["describeIdentityTest"]>>> {
    return {
        subjectPresent: Boolean(claims.subject),
        loginAvailable: claims.login !== null,
        emailAvailable: claims.email !== null,
        emailVerified: claims.emailVerified,
        groups: claims.groupsIncomplete
            ? { state: "incomplete" }
            : claims.groups === null
                ? { state: "absent" }
                : { state: "complete", values: claims.groups },
        eligibility,
    };
}

export function createBrokerOidcOAuthProvider(
    instance: BrokerOidcInstance,
    broker: NonNullable<ReturnType<typeof resolveManagedOidcBrokerSignIn>>,
    networkPolicy: OutboundIdentityNetworkPolicy,
    teamConnection?: OidcTeamIdentityConnection,
): OAuthFlowProvider {
    const missingBroker = { ok: false, error: "broker_not_configured", errorCode: "broker_not_configured" } as const;
    const localOperationUnavailable = async () => { throw new Error("oauth_not_configured"); };
    return Object.freeze<OAuthFlowProvider>({
        id: instance.id,
        accessTokenCustody: "identity_proof_only",
        brokerSignIn: {
            returnUrl: broker.returnUrl,
            start: async (signal) => hasPrivateDeploymentBrokerSubmission()
                ? await broker.start(signal)
                : { status: 503, body: missingBroker },
            read: async (attempt, signal) => {
                if (!hasPrivateDeploymentBrokerSubmission()) return missingBroker;
                const { body } = await broker.read(attempt, signal);
                if (!body.ok) return body;
                const { identity, membership } = body;
                return { ok: true, membership, profile: { identity, membership } };
            },
        },
        resolveStatus: () => ({ enabled: true, configured: true }),
        isConfigured: () => true,
        resolveRedirectUrl: () => broker.returnUrl,
        resolveScope: () => instance.scopes,
        validateConfiguration: async () => await validateBrokerOidcMetadata(instance, networkPolicy),
        resolveAuthorizeUrl: localOperationUnavailable,
        exchangeCodeForAccessToken: localOperationUnavailable,
        fetchProfile: localOperationUnavailable,
        getLogin: (profile) => readOidcBrokerIdentity(profile).claims.login,
        getProviderUserId: (profile) => readOidcBrokerIdentity(profile).claims.subject,
        describeIdentityTest: async ({ profile }) => {
            const answer = readOidcBrokerIdentity(profile);
            return describeOidcIdentity(answer.claims, evaluateOidcBrokerIdentityEligibility(answer, teamConnection?.allow));
        },
    });
}

export function createOidcOAuthProvider(
    instance: OidcAuthProviderInstanceConfig,
    runtimeFingerprint: string,
    networkPolicy?: OutboundIdentityNetworkPolicy,
    teamConnection?: OidcTeamIdentityConnection,
): OAuthFlowProvider {
    const isConfigured = () => Boolean(instance.clientId && instance.clientSecret && instance.redirectUrl && instance.issuer);
    const configured = isConfigured();
    const discover = () => discoverOidcConfiguration(instance, runtimeFingerprint, networkPolicy);
    const flow = createOidcSignInFlow(instance, discover);

    const provider: OAuthFlowProvider = Object.freeze({
        id: instance.id,
        accessTokenCustody: "identity_proof_only",
        resolveStatus: () => ({ enabled: true, configured }),
        isConfigured: () => configured,
        resolveRedirectUrl: () => instance.redirectUrl,
        resolveScope: () => instance.scopes,
        validateConfiguration: async () => {
            if (!configured) throw new Error("oauth_not_configured");
            await discover();
        },
        resolveAuthorizeUrl: flow.resolveAuthorizeUrl,
        exchangeCodeForAccessToken: flow.exchangeCodeForAccessToken,
        fetchProfile: async (tokens) => createOidcIdentityProfile(await flow.fetchIdentityClaims(tokens), instance.claims),
        getLogin: (profile) => {
            const result = normalizeOidcIdentityClaims({ idTokenClaims: profile, claims: instance.claims });
            return result.ok ? result.value.login : null;
        },
        getProviderUserId: (profile) => {
            const result = normalizeOidcIdentityClaims({ idTokenClaims: profile, claims: instance.claims });
            return result.ok ? result.value.subject : null;
        },
        ...(instance.tokenExchange ? {
            verifyExternalAccessToken: createOidcExternalAccessTokenVerifier(instance, instance.tokenExchange, runtimeFingerprint, networkPolicy),
        } : {}),
        describeIdentityTest: async ({ profile }) => {
            const normalized = normalizeOidcIdentityClaims({ idTokenClaims: profile, claims: instance.claims });
            if (!normalized.ok) throw new Error(normalized.error);
            return describeOidcIdentity(normalized.value, evaluateOidcIdentityEligibility({
                allow: instance.allow,
                ...(teamConnection ? { additionalAllow: teamConnection.allow } : {}),
                claims: normalized.value,
            }));
        },
    });

    return provider;
}
