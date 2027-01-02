import { createHash } from "node:crypto";
import { ResponseBodyError } from "openid-client";
import * as privacyKit from "privacy-kit";
import { z } from "zod/mini";
import { brokerDigestSchemaV1 } from "@happier-dev/protocol/broker/brokerEntryV1";
import { createRequestAbortSignal } from "@/app/api/utils/createRequestAbortSignal";

import { type Fastify } from "../../../types";
import { auth } from "@/app/auth/auth";
import { encryptString } from "@/modules/encrypt";
import { resolveProviderSignInTokenStorage } from "@/app/auth/providers/providerSignInTokenStorage";
import { db } from "@/storage/db";
import { readUsernameAvailabilityInTx } from "@/app/social/usernameUpdate";
import { consumeValidOAuthStateAttempt } from "../connectRoutes.oauthStateAttempt";
import { createOAuthPendingKey } from "../connectRoutes.oauthPending";
import { log } from "@/utils/logging/log";
import { OAUTH_CALLBACK_ROUTE } from "@/app/oauth/oauthCallbackUrl";
import { readAuthOauthKeylessFeatureEnv, readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { resolveKeylessAccountsAvailability } from "@/app/features/e2ee/resolveKeylessAccountsEnabled";
import { isEffectiveHomeAuthMethodActionEnabled, resolveEffectiveHomeAuthMethods } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { shouldDenyPublicSignupProvisioningAction } from "@/app/integrations/publicUrl/publicSignupProvisioningPolicy";
import {
    buildRedirectUrl,
    resolveConfiguredWebAppOAuthReturnUrlFromEnv,
    resolveOAuthPendingTtlMsFromEnv,
    resolveWebAppOAuthReturnUrlFromEnv,
} from "./oauthExternalConfig";
import { isCurrentAccountDirectoryOAuthTarget } from "./accountDirectoryOAuthTarget";
import { OAUTH_NOT_CONFIGURED_ERROR } from "./oauthExternalErrors";
import { oauthExternalRateLimitCallbackPerIp } from "./oauthExternalRateLimits";
import { hasInvalidOAuthSecurityBinding, oauthStateAttemptSchema, type OAuthSecurityBinding } from "./oauthExternalSchemas";
import { resolveOAuthSecurityBinding } from "./oauthSecurityBinding";
import { exchangeOAuthCodeForProfile } from "@/app/oauth/exchangeOAuthCodeForProfile";
import { createIdentityConnectionTestResult } from "./identityConnectionTestResult";
import { describeIdentityConnectionTestDiagnostics } from "./identityConnectionTestDiagnostics";
import {
    resolveGitHubAppInstallationVerificationOAuth,
    verifyGitHubAppInstallationWithAdministratorProfile,
} from "@/app/integrations/github/githubManagedAppLifecycle";
import { MANAGED_GITHUB_APP_CALLBACK_PROVIDER_ID, parseManagedGitHubUserProfile } from "@/app/integrations/github/githubManagedUserOAuth";
import {
    completeGitHubAppManifestSetup,
    isGitHubAppManifestSetupContinuationValue,
    persistGitHubAppManifestSetupContinuation,
} from "@/app/integrations/github/githubManagedAppManifest";
import { readDirectoryProvisionedIdentityCandidatesInTx } from "@/app/teams/directory/provisionedIdentityBinding";
import { inReadSnapshot } from "@/storage/inTx";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { completeSupporterGitHubLink } from "@/app/supporter/supporterLinks";
import {
    claimBrokerOAuthBrowserLaunch,
    clearBrokerOAuthBrowserState,
    preservesBrokerOAuthBrowserAttempt,
    readBrokerOAuthBrowserState,
} from "./brokerSignInBrowserAttempt";

async function createConnectPending(params: Readonly<{
    providerId: string;
    userId: string;
    securityBinding: OAuthSecurityBinding;
    profile: unknown;
    accessToken?: string;
    refreshToken?: string;
    suggestedUsername?: string;
}>): Promise<string> {
    const pendingKey = createOAuthPendingKey("externalIdentity");
    let profileJson: string;
    try {
        const encoded = JSON.stringify(params.profile);
        if (typeof encoded !== "string") throw new Error("invalid_profile");
        profileJson = encoded;
    } catch {
        throw new Error("invalid_profile");
    }
    const tokenEnc = params.accessToken
        ? privacyKit.encodeBase64(
            encryptString(["user", params.userId, "connect", params.providerId, "pending", pendingKey], params.accessToken),
        )
        : undefined;
    const profileEnc = privacyKit.encodeBase64(
        encryptString(["user", params.userId, "connect", params.providerId, "pending", pendingKey, "profile"], profileJson),
    );
    const refreshTokenEnc = typeof params.refreshToken === "string" && params.refreshToken.trim()
        ? privacyKit.encodeBase64(encryptString(
            ["user", params.userId, "connect", params.providerId, "pending", pendingKey, "refresh"],
            params.refreshToken,
        ))
        : undefined;
    await db.repeatKey.create({
        data: {
            key: pendingKey,
            value: JSON.stringify({
                flow: "connect",
                provider: params.providerId,
                securityBinding: params.securityBinding,
                userId: params.userId,
                profileEnc,
                ...(params.suggestedUsername ? { suggestedUsername: params.suggestedUsername } : {}),
                ...(tokenEnc ? { accessTokenEnc: tokenEnc } : {}),
                ...(refreshTokenEnc ? { refreshTokenEnc } : {}),
            }),
            expiresAt: new Date(Date.now() + resolveOAuthPendingTtlMsFromEnv(process.env)),
        },
    });
    return pendingKey;
}

export function registerOAuthCallbackRoute(app: Fastify) {
    app.get(OAUTH_CALLBACK_ROUTE, {
        config: { rateLimit: oauthExternalRateLimitCallbackPerIp() },
        schema: {
            params: z.object({ provider: z.string() }),
            querystring: z.union([
                z.strictObject({
                    sid: z.string().check(z.regex(/^[A-Za-z0-9]+$/)),
                    browserStart: brokerDigestSchemaV1,
                }),
                z.strictObject({ attemptDigest: brokerDigestSchemaV1 }),
                z.object({
                    state: z.string(),
                    code: z.optional(z.string()),
                    iss: z.optional(z.string()),
                    error: z.optional(z.string()),
                    error_description: z.optional(z.string()),
                }).check(z.refine((q) => Boolean(q.code) || Boolean(q.error), {
                    message: "Expected OAuth code or error",
                })),
            ]),
        },
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const callbackProviderId = request.params.provider.toString().trim().toLowerCase();
        const fallbackWebAppUrl = resolveWebAppOAuthReturnUrlFromEnv(requestHomeEnv, callbackProviderId);
        function sendGitHubAppBrowserResult(result: Record<string, string>, selectedReturnUrl?: string) {
            const returnUrl = selectedReturnUrl ?? resolveConfiguredWebAppOAuthReturnUrlFromEnv(requestHomeEnv, callbackProviderId);
            reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
            return returnUrl
                ? reply.redirect(buildRedirectUrl(returnUrl, result))
                : reply.code(result.error ? 400 : 200).send(result);
        }

        const query = request.query;
        if ("browserStart" in query) {
            reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
            const launch = await claimBrokerOAuthBrowserLaunch({
                sid: query.sid, challenge: query.browserStart, callbackProvider: callbackProviderId,
            });
            return launch
                ? reply.header("Set-Cookie", launch.cookie).redirect(launch.authorizationUrl, 303)
                : reply.redirect(buildRedirectUrl(fallbackWebAppUrl, { error: "invalid_state" }));
        }
        const attemptDigest = "attemptDigest" in query ? query.attemptDigest : undefined;
        const code = "code" in query ? query.code : undefined;
        const iss = "iss" in query ? query.iss : undefined;
        const oauthError = "error" in query ? query.error?.trim() ?? "" : "";
        const state = "state" in query ? query.state : readBrokerOAuthBrowserState(request.headers.cookie) ?? "";
        if (attemptDigest) reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
        if (!state && attemptDigest) {
            return reply.redirect(buildRedirectUrl(fallbackWebAppUrl, { error: "invalid_state" }));
        }

        const oauthState = await auth.verifyOauthStateToken(state);
        if (!oauthState || oauthState.provider !== callbackProviderId || oauthState.purpose === "supporter_discord") {
            const stateHash = createHash("sha256").update(state, "utf8").digest("hex").slice(0, 12);
            log({ module: "oauth" }, `Invalid state token (sha256:${stateHash})`);
            if (callbackProviderId === MANAGED_GITHUB_APP_CALLBACK_PROVIDER_ID) {
                return sendGitHubAppBrowserResult({ error: "invalid_state" });
            }
            return reply.redirect(buildRedirectUrl(fallbackWebAppUrl, { error: "invalid_state" }));
        }
        const gitHubAppPurpose = oauthState.purpose === "github_app_manifest_setup"
            || oauthState.purpose === "github_app_installation_verification"
            ? oauthState.purpose : null;
        // A managed App belongs to this Home even when it serves no web UI.
        // Its administration result has no implicit cloud web destination.
        const callbackFlow = oauthState.flow;
        function finishGitHubApp(result: Record<string, string>, selectedReturnUrl?: string) {
            return sendGitHubAppBrowserResult({ flow: callbackFlow, ...(gitHubAppPurpose ? { purpose: gitHubAppPurpose } : {}), ...result }, selectedReturnUrl);
        }
        const refuseInvalidState = (error = "invalid_state") => gitHubAppPurpose
            ? finishGitHubApp({ error })
            : reply.redirect(buildRedirectUrl(fallbackWebAppUrl, { flow: callbackFlow, error }));

        const sid = oauthState.sid?.toString().trim() || "";
        if (!sid) {
            return refuseInvalidState();
        }
        const attempt = await consumeValidOAuthStateAttempt(sid, (value) =>
            isGitHubAppManifestSetupContinuationValue(value) || preservesBrokerOAuthBrowserAttempt(value, attemptDigest));
        if (attempt && attemptDigest) reply.header("Set-Cookie", clearBrokerOAuthBrowserState());
        if (!attempt) {
            return refuseInvalidState();
        }
        let attemptJson: unknown;
        try {
            attemptJson = JSON.parse(attempt.value);
        } catch {
            return refuseInvalidState();
        }
        const attemptParsed = oauthStateAttemptSchema.safeParse(attemptJson);
        if (!attemptParsed.success) {
            return refuseInvalidState(hasInvalidOAuthSecurityBinding(attemptJson) ? "auth_provider_configuration_changed" : "invalid_state");
        }
        const providerId = attemptParsed.data.provider.toString().trim().toLowerCase();
        const expectedCallbackProviderId = attemptParsed.data.callbackProvider?.toString().trim().toLowerCase()
            ?? providerId;
        if (!providerId || expectedCallbackProviderId !== callbackProviderId) {
            return refuseInvalidState();
        }
        const attemptAdmission = attemptParsed.data.securityBinding?.admission;
        if (attemptAdmission?.kind === "team_jit_identity" && attemptAdmission.authAttemptId !== sid) {
            // JIT authority is minted by the state-attempt owner. Preserve that
            // exact attempt identity when the callback turns the consumed state
            // into a pending finalization; do not accept a merely same-Team source.
            return refuseInvalidState();
        }
        const attemptPurpose = attemptParsed.data.securityBinding?.purpose
            ?? attemptParsed.data.purpose
            ?? null;
        if (
            attemptParsed.data.securityBinding
            && attemptParsed.data.securityBinding.purpose !== (attemptParsed.data.purpose ?? null)
            && attemptParsed.data.purpose !== undefined
        ) {
            return refuseInvalidState();
        }
        const statePurpose = oauthState.purpose ?? null;
        const flowFromState = oauthState.flow;
        if (attemptPurpose === "supporter_github" || statePurpose === "supporter_github") {
            const supporterAttempt = attemptParsed.data.supporterGitHub;
            if (attemptPurpose !== statePurpose || flowFromState !== "connect" || !supporterAttempt) {
                return refuseInvalidState();
            }
            return completeSupporterGitHubLink({
                reply, attempt: supporterAttempt, env: requestHomeEnv, code: oauthError ? undefined : code,
                pkceCodeVerifier: attemptParsed.data.pkceCodeVerifier,
            });
        }
        const isAccountSecurityAttempt = attemptPurpose === "account_encryption_first_key"
            || attemptPurpose === "account_password_enrollment";
        const isAccountSecurityState = statePurpose === "account_encryption_first_key"
            || statePurpose === "account_password_enrollment";
        if (
            (isAccountSecurityAttempt || isAccountSecurityState)
            && (
                !isAccountSecurityAttempt
                || !isAccountSecurityState
                || statePurpose !== attemptPurpose
                || oauthState.userId !== attemptParsed.data.userId
                || oauthState.proofHash !== attemptParsed.data.proofHash
                || oauthState.requestDigest !== attemptParsed.data.requestDigest
            )
        ) {
            return refuseInvalidState();
        }
        const isIdentityConnectionTest = attemptPurpose === "identity_connection_test";
        const isTeamAdmission = attemptPurpose === "team_admission";
        // A Team-admission state and its server-written attempt must name the same
        // journey. `createOauthStateToken` models the purpose only for the
        // provisioning (`auth`) shape, where no Account exists yet; the
        // authenticated connect start proves the same journey through that token's
        // required `userId` and the `sid` this callback used to reach the attempt.
        // A state that does name the purpose must still match in either flow.
        if (statePurpose === "team_admission"
            ? !isTeamAdmission
            : isTeamAdmission && flowFromState === "auth") {
            return refuseInvalidState();
        }
        const isGitHubAppInstallationVerification =
            attemptPurpose === "github_app_installation_verification";
        const isGitHubAppManifestSetup = attemptPurpose === "github_app_manifest_setup";

        const isFirstKeyStepUp = oauthState.purpose === "account_encryption_first_key"
            || oauthState.purpose === "account_password_enrollment";
        const isAccountDirectory =
            oauthState.purpose === "account_directory";
        const accountDirectoryTarget = isAccountDirectory
            && attemptParsed.data.purpose === "account_directory"
            && typeof attemptParsed.data.endpointUrl === "string"
            && attemptParsed.data.endpointUrl === oauthState.endpointUrl
            && typeof attemptParsed.data.endpointServerIdentityId === "string"
            && attemptParsed.data.endpointServerIdentityId
                === oauthState.endpointServerIdentityId
            && typeof attemptParsed.data.canonicalServerUrl === "string"
            && attemptParsed.data.canonicalServerUrl
                === oauthState.canonicalServerUrl
                ? {
                    endpointUrl: attemptParsed.data.endpointUrl,
                    endpointServerIdentityId:
                        attemptParsed.data.endpointServerIdentityId,
                    canonicalServerUrl:
                        attemptParsed.data.canonicalServerUrl,
                }
                : null;
        const accountDirectoryTargetIsCurrent = accountDirectoryTarget
            ? await isCurrentAccountDirectoryOAuthTarget(
                accountDirectoryTarget,
                requestHomeEnv,
            )
            : false;
        if (
            isAccountDirectory !==
                (attemptParsed.data.purpose === "account_directory")
            || (isAccountDirectory && !accountDirectoryTarget)
            || (accountDirectoryTarget && !accountDirectoryTargetIsCurrent)
        ) {
            return refuseInvalidState();
        }

        const selectedReturnUrl =
            typeof attemptParsed.data.webAppOAuthReturnUrl === "string" && attemptParsed.data.webAppOAuthReturnUrl.trim()
                ? attemptParsed.data.webAppOAuthReturnUrl.trim()
                : undefined;
        // Providers can share one callback address (a Home's GitHub Apps do), so the return names the
        // provider this sign-in started with: that is how the App finds the sign-in again.
        const webAppUrl = selectedReturnUrl ?? resolveWebAppOAuthReturnUrlFromEnv(requestHomeEnv, providerId);

        const flow = oauthState.flow;
        const authMode = flow === "auth" && oauthState.publicKey ? "keyed" : flow === "auth" ? "keyless" : null;
        const redirectBaseParams: Record<string, string> =
            isFirstKeyStepUp
                ? {
                    flow,
                    mode: "keyless",
                    purpose: oauthState.purpose!,
                }
                : accountDirectoryTarget
                    ? {
                        flow,
                        mode: authMode!,
                        purpose: "account_directory",
                        credentialTarget: "account_directory",
                        endpointUrl: accountDirectoryTarget.endpointUrl,
                        endpointServerIdentityId:
                            accountDirectoryTarget.endpointServerIdentityId,
                        canonicalServerUrl:
                            accountDirectoryTarget.canonicalServerUrl,
                    }
                : isIdentityConnectionTest
                    ? { flow, purpose: "identity_connection_test" }
                : isTeamAdmission
                    ? { flow, purpose: "team_admission", admissionReference: sid }
                : isGitHubAppInstallationVerification
                    ? { flow, purpose: "github_app_installation_verification" }
                : isGitHubAppManifestSetup
                    ? { flow, purpose: "github_app_manifest_setup" }
                : flow === "auth" && authMode === "keyless"
                    ? { flow, mode: "keyless" }
                    : { flow };

        // Every current authenticated identity link completes through its pending
        // finalizer. An in-flight attempt from an older writer cannot silently
        // regain the retired callback-side mutation path.
        if (
            flow === "connect"
            && (attemptPurpose === null || isTeamAdmission)
            && attemptParsed.data.connectFinalization !== "credential_adoption_v1"
        ) {
            return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: "invalid_state" }));
        }

        if (isGitHubAppManifestSetup) {
            const binding = attemptParsed.data.githubAppManifestSetup;
            const userId = oauthState.userId;
            if (
                flow !== "connect"
                || oauthState.purpose !== "github_app_manifest_setup"
                || !userId
                || !binding
                || attemptParsed.data.securityBinding !== undefined
            ) {
                return finishGitHubApp({
                    error: "invalid_state",
                }, selectedReturnUrl);
            }
            if (oauthError) {
                return finishGitHubApp({
                    error: oauthError,
                }, selectedReturnUrl);
            }
            if (!code) {
                return finishGitHubApp({
                    error: "missing_code",
                }, selectedReturnUrl);
            }
            const completed = await completeGitHubAppManifestSetup({
                // The server stamped these facts on the request that started
                // the setup; the redirect itself carries no Happier credential.
                ...binding.authentication,
                actorAccountId: userId,
                owner: binding.owner,
                registrationId: binding.registrationId,
                code,
                env: requestHomeEnv,
            });
            if (completed.status !== "created") {
                return finishGitHubApp({
                    error: completed.status === "forbidden"
                        ? "github_app_forbidden"
                        : completed.status,
                }, selectedReturnUrl);
            }
            const continuationPersisted = await persistGitHubAppManifestSetupContinuation({
                sid,
                expiresAt: attempt.expiresAt,
                actorAccountId: userId,
                owner: binding.owner,
                ...(binding.authentication ? { authentication: binding.authentication } : {}),
                registration: completed.registration,
            });
            if (!continuationPersisted && !binding.registrationId) {
                return finishGitHubApp({
                    error: "github_app_not_configured",
                }, selectedReturnUrl);
            }
            return finishGitHubApp({
                created: "1",
                registrationId: completed.registration.id,
            }, selectedReturnUrl);
        }

        if (isGitHubAppInstallationVerification) {
            const binding = attemptParsed.data.githubAppInstallationVerification;
            const userId = oauthState.userId;
            if (
                flow !== "connect"
                || oauthState.purpose !== "github_app_installation_verification"
                || !userId
                || !binding
                || attemptParsed.data.securityBinding !== undefined
            ) {
                return finishGitHubApp({
                    error: "invalid_state",
                }, selectedReturnUrl);
            }
            const finishVerification = (result: Record<string, string>) =>
                finishGitHubApp({ ...result, registrationId: binding.registrationId }, selectedReturnUrl);
            if (oauthError) {
                return finishVerification({
                    error: oauthError,
                });
            }
            const verificationBrokerAttempt = attemptParsed.data.brokerSignIn;
            if (!code && !verificationBrokerAttempt) {
                return finishVerification({
                    error: "missing_code",
                });
            }
            const resolved = await resolveGitHubAppInstallationVerificationOAuth({
                ...binding.authentication,
                actorAccountId: userId,
                binding,
                env: requestHomeEnv,
            });
            if (resolved.status !== "ready") {
                return finishVerification({
                    error: resolved.status === "forbidden" || resolved.status === "not_found"
                        ? "github_app_forbidden"
                        : resolved.status === "registration_revision_conflict" || resolved.status === "github_app_not_configured"
                            ? "auth_provider_configuration_changed"
                            : resolved.status,
                });
            }
            const { brokerSignIn } = resolved.provider;
            if (Boolean(brokerSignIn) !== Boolean(verificationBrokerAttempt)) {
                return finishVerification({ error: "auth_provider_configuration_changed" });
            }
            try {
                const exchanged = brokerSignIn && verificationBrokerAttempt
                    ? await brokerSignIn.read({
                        attemptDigest: verificationBrokerAttempt.attemptDigest, returnValue: verificationBrokerAttempt.returnValue,
                    }, createRequestAbortSignal(reply))
                    : await exchangeOAuthCodeForProfile({
                        provider: resolved.provider,
                        env: requestHomeEnv,
                        code: code!,
                        state,
                        iss,
                        pkceCodeVerifier: attemptParsed.data.pkceCodeVerifier,
                        expectedNonce: attemptParsed.data.nonce,
                    });
                if ("ok" in exchanged && !exchanged.ok) {
                    return finishVerification({ error: exchanged.errorCode ?? exchanged.error });
                }
                const profile = parseManagedGitHubUserProfile(exchanged.profile);
                const administrator = { githubUserId: BigInt(profile.id), githubUserLogin: profile.login };
                const verified = await verifyGitHubAppInstallationWithAdministratorProfile({
                    ...binding.authentication,
                    actorAccountId: userId,
                    owner: binding.owner,
                    registrationId: binding.registrationId,
                    expectedRegistrationRevision: binding.registrationRevision,
                    expectedRegistrationSecurityRevision: binding.registrationSecurityRevision,
                    expectedInstallationRevision: binding.installationRevision,
                    expectedNetworkPolicyFingerprint: binding.networkPolicyFingerprint,
                    githubInstallationId: BigInt(binding.githubInstallationId),
                    githubOrganizationId: BigInt(binding.githubOrganizationId),
                    administrator,
                });
                if (verified.status !== "verified") {
                    return finishVerification({
                        error: verified.status === "registration_revision_conflict"
                            ? "auth_provider_configuration_changed"
                            : verified.status,
                    });
                }
                return finishVerification({
                    verified: "1",
                    installationId: verified.installation.id,
                });
            } catch {
                return finishVerification({
                    error: "github_administrator_evidence_unavailable",
                });
            }
        }

        const boundRuntime = await resolveOAuthSecurityBinding({
            env: requestHomeEnv,
            providerId,
            binding: attemptParsed.data.securityBinding,
            purpose: attemptPurpose,
            stage: "oauth_callback",
        });
        if (!boundRuntime) {
            return reply.redirect(buildRedirectUrl(webAppUrl, {
                ...redirectBaseParams,
                error: "auth_provider_configuration_changed",
            }));
        }
        const { provider, securityBinding } = boundRuntime;
        const brokerAttempt = attemptParsed.data.brokerSignIn;
        if (Boolean(provider.brokerSignIn) !== Boolean(brokerAttempt)) {
            return refuseInvalidState();
        }
        if (isAccountDirectory && securityBinding.provider.source === "managed") {
            return reply.redirect(buildRedirectUrl(webAppUrl, {
                ...redirectBaseParams,
                error: "auth_provider_configuration_changed",
            }));
        }
        const effectiveHomeMethods = securityBinding.provider.context.kind === "home"
            ? await resolveEffectiveHomeAuthMethods({ env: requestHomeEnv })
            : null;
        const isHomeActionEnabled = (
            actionId: "login" | "provision",
            mode: "keyed" | "keyless",
        ): boolean => effectiveHomeMethods?.status === "ready"
            && effectiveHomeMethods.decisions.some((decision) =>
                decision.id === providerId
                && decision.actions.some((action) =>
                    action.id === actionId
                    && action.enabled
                    && (action.mode === mode || action.mode === "either")));
        if (
            flow === "auth"
            && authMode === "keyless"
            && !isTeamAdmission
            && !isFirstKeyStepUp
            && !isAccountDirectory
        ) {
            const keyedAllowed = isHomeActionEnabled("provision", "keyed");
            const keylessAllowed = isHomeActionEnabled("login", "keyless");
            const availability = resolveKeylessAccountsAvailability(requestHomeEnv);
            const keylessConfig = readAuthOauthKeylessFeatureEnv(requestHomeEnv);
            const keylessConfigured = keylessConfig.enabled
                && keylessConfig.providers.includes(providerId);
            if (!availability.ok && keylessConfigured && !keyedAllowed) {
                return reply.redirect(buildRedirectUrl(webAppUrl, {
                    ...redirectBaseParams,
                    error: availability.reason === "e2ee-required" ? "e2ee_required" : "keyless_disabled",
                }));
            }
            if (!keylessAllowed && !keyedAllowed) {
                return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: "keyless_disabled" }));
            }
        }

        if (oauthError) {
            return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: oauthError }));
        }

        const userId =
            flow === "connect" || isFirstKeyStepUp
                ? oauthState.userId
                : null;
        const publicKeyHex = flow === "auth" ? oauthState.publicKey : null;
        const proofHash = flow === "auth" ? oauthState.proofHash : null;
        if (flow === "connect" && !userId) {
            return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: "invalid_state" }));
        }
        if (
            isFirstKeyStepUp
            && (
                !userId
                || !oauthState.requestDigest
                || !proofHash
            )
        ) {
            return reply.redirect(buildRedirectUrl(webAppUrl, {
                ...redirectBaseParams,
                error: "invalid_state",
            }));
        }
        if (flow === "auth" && authMode === "keyed" && !publicKeyHex) {
            return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: "invalid_state" }));
        }
        if (flow === "auth" && authMode === "keyless" && !proofHash) {
            return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: "invalid_state" }));
        }

        try {
            let exchange: { profile: unknown; accessToken?: string; refreshToken?: string };
            if (brokerAttempt && provider.brokerSignIn) {
                const result = await provider.brokerSignIn.read({
                    attemptDigest: brokerAttempt.attemptDigest, returnValue: brokerAttempt.returnValue,
                }, createRequestAbortSignal(reply));
                if (!result.ok) {
                    return reply.redirect(buildRedirectUrl(webAppUrl, {
                        ...redirectBaseParams, error: result.errorCode ?? result.error,
                    }));
                }
                if (result.membership === "denied" && !(isIdentityConnectionTest && provider.describeIdentityTest)) {
                    return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: "not-eligible" }));
                }
                exchange = { profile: result.profile };
            } else {
                if (!code) {
                    return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: "missing_code" }));
                }
                exchange = await exchangeOAuthCodeForProfile({
                    provider,
                    env: requestHomeEnv,
                    code,
                    state,
                    iss,
                    pkceCodeVerifier: attemptParsed.data.pkceCodeVerifier,
                    expectedNonce: attemptParsed.data.nonce,
                });
            }
            const { profile } = exchange;
            // The upstream exchange is outside the transaction that resolved the
            // attempt. No purpose may retain success from a replaced runtime.
            if (!await resolveOAuthSecurityBinding({
                env: requestHomeEnv, providerId, binding: securityBinding,
                purpose: securityBinding.purpose, stage: "oauth_callback",
            })) {
                return reply.redirect(buildRedirectUrl(webAppUrl, {
                    ...redirectBaseParams, error: "auth_provider_configuration_changed",
                }));
            }
            const login = provider.getLogin(profile) ?? "";
            const retainTokens = resolveProviderSignInTokenStorage() === "home";
            const accessToken = retainTokens && provider.accessTokenCustody !== "identity_proof_only"
                ? exchange.accessToken : undefined;
            const refreshToken = retainTokens ? exchange.refreshToken : undefined;

            if (isIdentityConnectionTest) {
                if (flow !== "connect" || !userId || securityBinding.purpose !== "identity_connection_test") {
                    return reply.redirect(buildRedirectUrl(webAppUrl, {
                        ...redirectBaseParams,
                        error: "invalid_state",
                    }));
                }
                const providerUserId = provider.getProviderUserId(profile);
                if (!providerUserId) {
                    return reply.redirect(buildRedirectUrl(webAppUrl, {
                        ...redirectBaseParams,
                        error: "invalid_profile",
                    }));
                }
                const expiresAt = new Date(Math.min(
                    attempt.expiresAt.getTime(),
                    Date.now() + resolveOAuthPendingTtlMsFromEnv(requestHomeEnv),
                ));
                const result = await createIdentityConnectionTestResult({
                    initiatorAccountId: userId,
                    securityBinding,
                    providerUserId,
                    diagnostics: await describeIdentityConnectionTestDiagnostics({
                        provider,
                        env: requestHomeEnv,
                        profile,
                        securityBinding,
                        recipientAccountId: userId,
                    }),
                    testedAt: new Date(),
                    expiresAt,
                });
                return reply.redirect(buildRedirectUrl(webAppUrl, {
                    ...redirectBaseParams,
                    resultHandle: result.resultHandle,
                }));
            }

            if (isFirstKeyStepUp) {
                const providerUserId =
                    provider.getProviderUserId(profile);
                if (!providerUserId) {
                    return reply.redirect(buildRedirectUrl(webAppUrl, {
                        ...redirectBaseParams,
                        error: "invalid_profile",
                    }));
                }
                const linkedIdentity =
                    await db.accountIdentity.findFirst({
                        where: {
                            accountId: userId!,
                            provider: providerId,
                            providerUserId,
                        },
                        select: { id: true },
                    });
                if (!linkedIdentity) {
                    return reply.redirect(buildRedirectUrl(webAppUrl, {
                        ...redirectBaseParams,
                        error: "wrong_identity",
                    }));
                }
                const pendingKey =
                    createOAuthPendingKey("externalIdentity");
                const ttlMs =
                    resolveOAuthPendingTtlMsFromEnv(requestHomeEnv);
                await db.repeatKey.create({
                    data: {
                        key: pendingKey,
                        value: JSON.stringify({
                            v: 3,
                            flow: "auth",
                            purpose: oauthState.purpose!,
                            provider: providerId,
                            securityBinding,
                            userId: userId!,
                            providerUserId,
                            proofHash: proofHash!,
                            requestDigest:
                                oauthState.requestDigest!,
                        }),
                        expiresAt:
                            new Date(Date.now() + ttlMs),
                    },
                });
                return reply.redirect(buildRedirectUrl(webAppUrl, {
                    ...redirectBaseParams,
                    pending: pendingKey,
                }));
            }

            const providerUserId = flow === "auth" || isTeamAdmission ? provider.getProviderUserId(profile) : null;
            let pendingSecurityBinding = securityBinding;
            if (isTeamAdmission
                && providerUserId
                && securityBinding.provider.context.kind === "team"
                && securityBinding.connection) {
                const teamId = securityBinding.provider.context.teamId;
                const team = await db.team.findUnique({
                    where: { id: teamId },
                    select: { admissionMode: true },
                });
                if (team?.admissionMode === "provisioned") {
                    const exactSourceIdentity = provider.getDirectoryIdentityMatch?.(profile) ?? null;
                    const matches = exactSourceIdentity
                        ? await inReadSnapshot((tx) => readDirectoryProvisionedIdentityCandidatesInTx(tx, {
                            teamId,
                            match: exactSourceIdentity,
                        }))
                        : [];
                    pendingSecurityBinding = {
                        ...securityBinding,
                        admission: matches.length === 1 ? {
                            kind: "team_provisioned_identity",
                            teamId,
                            providerId,
                            connectionId: securityBinding.connection.id,
                            connectionRevision: securityBinding.connection.revision,
                            admissionMode: "provisioned",
                            provisionedIdentityId: matches[0]!.id,
                        } : null,
                    };
                }
            }

            if (flow === "auth") {
                const alreadyLinked = providerUserId
                    ? await db.accountIdentity.findFirst({
                          where: {
                              provider: providerId,
                              providerUserId,
                          },
                          select: { id: true, accountId: true },
                      })
                    : null;
                const isAlreadyLinked = Boolean(alreadyLinked);

                const loginUsername = login ? login.toLowerCase() : null;
                let suggestedUsername: string | null = null;
                let usernameRequired = false;
                let usernameReason: "invalid_login" | "login_taken" | null = null;

                if (loginUsername) {
                    const availability = await inReadSnapshot(tx => readUsernameAvailabilityInTx(tx, alreadyLinked?.accountId ?? '', loginUsername, requestHomeEnv));
                    if (availability.availability === 'invalid' || availability.availability === 'reserved') {
                        if (!isAlreadyLinked) {
                            usernameRequired = true;
                            usernameReason = "invalid_login";
                        }
                    } else {
                        suggestedUsername = availability.username;
                        if (!isAlreadyLinked && availability.availability === 'unavailable') {
                            usernameRequired = true;
                            usernameReason = "login_taken";
                        }
                    }
                } else {
                    if (!isAlreadyLinked) {
                        usernameRequired = true;
                        usernameReason = "invalid_login";
                    }
                }

                const pendingKey = createOAuthPendingKey("externalIdentity");
                let profileJson = "";
                try {
                    profileJson = JSON.stringify(profile);
                } catch {
                    return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: "invalid_profile" }));
                }

                const isSameServiceDirectorySignup = Boolean(accountDirectoryTarget && !isAlreadyLinked
                    && effectiveHomeMethods?.status === "ready"
                    && effectiveHomeMethods.signInService?.mode === "self");
                const usesHomeProvisioning = isSameServiceDirectorySignup || (!accountDirectoryTarget && authMode === "keyless");
                const encryptionEnv = readEncryptionFeatureEnv(requestHomeEnv);
                const provisioningModes = !usesHomeProvisioning || isAlreadyLinked ? "" : await (async () => {
                    const admission = isTeamAdmission ? pendingSecurityBinding.admission ?? undefined : undefined;
                    // Finalization decides a Team admission with this same owner, so the choice offered here is one it accepts.
                    const canProvision = async (mode: "keyed" | "keyless") => (isTeamAdmission
                        ? await isEffectiveHomeAuthMethodActionEnabled({
                            env: requestHomeEnv,
                            methodId: providerId,
                            actionId: "provision",
                            mode,
                            ...(admission ? { admission } : {}),
                        })
                        : isHomeActionEnabled("provision", mode))
                        && (admission !== undefined || !shouldDenyPublicSignupProvisioningAction({
                            env: requestHomeEnv,
                            requestIp: request.ip,
                            methodId: providerId,
                            mode,
                        }));
                    const modes: string[] = [];
                    if (authMode === "keyless" && resolveKeylessAccountsAvailability(requestHomeEnv).ok
                        && encryptionEnv.storagePolicy !== "required_e2ee"
                        && await canProvision("keyless")) modes.push("plain");
                    if (encryptionEnv.storagePolicy !== "plaintext_only" && await canProvision("keyed")) modes.push("e2ee");
                    return modes.join(",");
                })();
                const provisioningParams = {
                    storagePolicy: encryptionEnv.storagePolicy,
                    ...(isAlreadyLinked ? {} : { provisioning: "required", provisioningModes }),
                };

                if (authMode === "keyless") {
                    if (isTeamAdmission && !isAlreadyLinked && !provisioningModes) {
                        return reply.redirect(buildRedirectUrl(webAppUrl, {
                            ...redirectBaseParams,
                            error: "team_authentication_required",
                        }));
                    }
                    const tokenEnc = !accessToken
                        ? undefined
                        : privacyKit.encodeBase64(
                            encryptString(["auth", "external", providerId, "pending_v2", pendingKey, "token"], accessToken),
                        );
                    const profileEnc = privacyKit.encodeBase64(
                        encryptString(["auth", "external", providerId, "pending_v2", pendingKey, "profile"], profileJson),
                    );
                    const refreshTokenEnc =
                        typeof refreshToken === "string" && refreshToken.trim()
                            ? privacyKit.encodeBase64(
                                  encryptString(
                                      ["auth", "external", providerId, "pending_v2", pendingKey, "refresh"],
                                      refreshToken,
                                  ),
                              )
                            : undefined;
                    const ttlMs = resolveOAuthPendingTtlMsFromEnv(requestHomeEnv);
                    await db.repeatKey.create({
                        data: {
                            key: pendingKey,
                            value: JSON.stringify({
                                v: 2,
                                ...(accountDirectoryTarget
                                    ? {
                                        authMode: "keyless",
                                        purpose: "account_directory",
                                        ...accountDirectoryTarget,
                                    }
                                    : {}),
                                flow: "auth",
                                provider: providerId,
                                securityBinding: pendingSecurityBinding,
                                proofHash: proofHash!,
                                profileEnc,
                                ...(tokenEnc ? { accessTokenEnc: tokenEnc } : {}),
                                ...(refreshTokenEnc ? { refreshTokenEnc } : {}),
                                suggestedUsername,
                                usernameRequired,
                                usernameReason,
                            }),
                            expiresAt: new Date(Date.now() + ttlMs),
                        },
                    });

                    if (!usesHomeProvisioning) {
                        return reply.redirect(buildRedirectUrl(webAppUrl, {
                            ...redirectBaseParams,
                            pending: pendingKey,
                        }));
                    }

                    const redirectParams: Record<string, string> = {
                        ...redirectBaseParams,
                        ...provisioningParams,
                    };
                    if (isAlreadyLinked && alreadyLinked?.accountId) {
                        const account = await db.account.findUnique({
                            where: { id: alreadyLinked.accountId },
                            select: {
                                publicKey: true,
                                encryptionMode: true,
                                contentPublicKey: true,
                                contentPublicKeySig: true,
                            },
                        });
                        if (account) {
                            const currentness =
                                deriveAccountEncryptionCurrentnessFromRow(
                                    account,
                                );
                            redirectParams.accountMode =
                                currentness.status === "ready"
                                    ? currentness.currentness
                                        .encryptionMode
                                    : "e2ee";
                        }
                    }

                    if (usernameRequired) {
                        return reply.redirect(buildRedirectUrl(webAppUrl, {
                            ...redirectParams,
                            status: "username_required",
                            reason: usernameReason ?? "invalid_login",
                            login,
                            pending: pendingKey,
                        }));
                    }
                    return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectParams, pending: pendingKey }));
                }

                const tokenEnc = !accessToken
                    ? undefined
                    : privacyKit.encodeBase64(
                        encryptString(["auth", "external", providerId, "pending", pendingKey, publicKeyHex!], accessToken),
                    );
                const profileEnc = privacyKit.encodeBase64(
                    encryptString(["auth", "external", providerId, "pending", pendingKey, publicKeyHex!, "profile"], profileJson),
                );
                const refreshTokenEnc =
                    typeof refreshToken === "string" && refreshToken.trim()
                        ? privacyKit.encodeBase64(
                              encryptString(
                                  ["auth", "external", providerId, "pending", pendingKey, publicKeyHex!, "refresh"],
                                  refreshToken,
                              ),
                          )
                        : undefined;
                const ttlMs = resolveOAuthPendingTtlMsFromEnv(requestHomeEnv);
                await db.repeatKey.create({
                    data: {
                        key: pendingKey,
                        value: JSON.stringify({
                            ...(accountDirectoryTarget
                                ? {
                                    v: 2,
                                    authMode: "keyed",
                                    purpose: "account_directory",
                                    ...accountDirectoryTarget,
                                }
                                : {}),
                            flow: "auth",
                            provider: providerId,
                            securityBinding: pendingSecurityBinding,
                            publicKeyHex: publicKeyHex!,
                            profileEnc,
                            ...(tokenEnc ? { accessTokenEnc: tokenEnc } : {}),
                            ...(refreshTokenEnc ? { refreshTokenEnc } : {}),
                            suggestedUsername,
                            usernameRequired,
                            usernameReason,
                        }),
                        expiresAt: new Date(Date.now() + ttlMs),
                    },
                });

                // The App asks about a key already saved on the device before an Account is created.
                // A keyed start already generated its key, so an encrypted Account is all it can create.
                const keyedRedirectParams = isSameServiceDirectorySignup
                    ? { ...redirectBaseParams, ...provisioningParams }
                    : accountDirectoryTarget || isAlreadyLinked
                        ? redirectBaseParams
                        : { ...redirectBaseParams, provisioning: "required", provisioningModes: "e2ee" };
                if (usernameRequired) {
                    return reply.redirect(buildRedirectUrl(webAppUrl, {
                        ...keyedRedirectParams,
                        status: "username_required",
                        reason: usernameReason ?? "invalid_login",
                        login,
                        pending: pendingKey,
                    }));
                }
                return reply.redirect(buildRedirectUrl(webAppUrl, { ...keyedRedirectParams, pending: pendingKey }));
            }

            const account = await db.account.findUnique({
                where: { id: userId! },
                select: { username: true },
            });
            const existingUsername = account?.username?.toString().trim() || null;

            const loginUsername = login ? login.toLowerCase() : null;
            if (!existingUsername) {
                let requireUsername = false;
                let usernameReason: "invalid_login" | "login_taken" | null = null;

                if (!loginUsername) {
                    requireUsername = true;
                    usernameReason = "invalid_login";
                } else {
                    const availability = await inReadSnapshot(tx => readUsernameAvailabilityInTx(tx, userId!, loginUsername, requestHomeEnv));
                    if (availability.availability === 'invalid' || availability.availability === 'reserved') {
                        requireUsername = true;
                        usernameReason = "invalid_login";
                    } else if (availability.availability === 'unavailable') {
                        requireUsername = true;
                        usernameReason = "login_taken";
                    }
                }

                if (requireUsername) {
                    const pendingKey = await createConnectPending({
                        providerId,
                        userId: userId!,
                        securityBinding: pendingSecurityBinding,
                        profile,
                        accessToken,
                        ...(refreshToken ? { refreshToken } : {}),
                    });

                    return reply.redirect(buildRedirectUrl(webAppUrl, {
                        ...redirectBaseParams,
                        status: "username_required",
                        reason: usernameReason ?? "invalid_login",
                        login,
                        pending: pendingKey,
                    }));
                }
            }

            if (!await resolveOAuthSecurityBinding({
                env: requestHomeEnv, providerId, binding: securityBinding,
                purpose: securityBinding.purpose, stage: "oauth_finalize",
            })) {
                return reply.redirect(buildRedirectUrl(webAppUrl, {
                    ...redirectBaseParams, error: "auth_provider_configuration_changed",
                }));
            }
            const username = existingUsername ?? loginUsername;
            if (!username) {
                return reply.redirect(buildRedirectUrl(webAppUrl, {
                    ...redirectBaseParams,
                    error: "invalid_profile",
                }));
            }
            const pendingKey = await createConnectPending({
                providerId,
                userId: userId!,
                securityBinding: pendingSecurityBinding,
                profile,
                accessToken,
                suggestedUsername: username,
                ...(refreshToken ? { refreshToken } : {}),
            });
            return reply.redirect(buildRedirectUrl(webAppUrl, {
                ...redirectBaseParams,
                status: "connected",
                login,
                username,
                pending: pendingKey,
            }));
        } catch (error: unknown) {
            if (isIdentityConnectionTest && error instanceof ResponseBodyError && error.error === "invalid_client") {
                return reply.redirect(buildRedirectUrl(webAppUrl, {
                    ...redirectBaseParams,
                    error: "oidc_client_authentication_failed",
                }));
            }
            const rawCode = error instanceof Error ? error.message : "server_error";
            const code = rawCode === "auth_provider_unavailable" ? "auth_provider_configuration_changed" : rawCode;
            const safe =
                code === "missing_access_token" ||
                code === "invalid_profile" ||
                code === "profile_fetch_failed" ||
                code === "not-eligible" ||
                code === "auth_provider_configuration_changed" ||
                code === "workos_organization_mismatch" ||
                code === "workos_connection_mismatch" ||
                code === "workos_platform_unavailable" ||
                code === "team_identity_not_configured" ||
                code === OAUTH_NOT_CONFIGURED_ERROR
                    ? code
                    : "server_error";
            return reply.redirect(buildRedirectUrl(webAppUrl, { ...redirectBaseParams, error: safe }));
        }
    });
}
