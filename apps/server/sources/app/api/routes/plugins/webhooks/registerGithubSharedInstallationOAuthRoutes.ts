import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, GITHUB_HOME_APP_INSTALL_PATH_V1 } from "@happier-dev/protocol/plugins/contributions/webhooks";
import { GithubHomeAppInstallInputV1Schema, type GithubHomeAppInstallationV1Schema, type GithubHomeAppInstallResultV1Schema } from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import { z } from "zod/mini";

import { resolveManagedIdentityNetworkPolicyInTx } from "@/app/auth/providers/managed/managedIdentityNetworkPolicy";
import { readHomeGovernancePolicyInTx } from "@/app/home/governance/governancePolicy";
import {
    readGitHubAppAccess, readGitHubAppUserSignIn, readGitHubRepositoryInstallation, verifyGitHubOrganizationAdministrator,
} from "@/app/integrations/github/githubAppHomeClient";
import { isManagedGitHubHostApprovedByHome } from "@/app/integrations/github/githubAppInstallationEligibility";
import { readGitHubAppRegistrationRuntime } from "@/app/integrations/github/githubManagedAppLifecycle";
import { createManagedGitHubUserOAuthProvider, parseManagedGitHubUserProfile } from "@/app/integrations/github/githubManagedUserOAuth";
import { exchangeOAuthCodeForProfile } from "@/app/oauth/exchangeOAuthCodeForProfile";
import { generatePkceVerifier, pkceChallengeS256 } from "@/app/oauth/pkce";
import { findBoundProviderInstallationV1, findConnectedProviderInstallationV1 } from "@/app/plugins/webhooks/endpointStore";
import { readHomeGithubAppConfiguration, readSharedGitHubWebhookVerifierReferenceV1 } from "@/app/plugins/webhooks/homeGithubApp";
import { resolveSignedSharedWebhookRouteInTxV1 } from "@/app/plugins/webhooks/routeStore";
import { issueSharedInstallationAuthorizationV1 } from "@/app/plugins/webhooks/sharedInstallationAuthorization";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";

import type { Fastify } from "../../../types";
import { registerHomeAppInstallationRoutes, type HomeAppBrokerAttempt } from "./homeAppInstallationRoutes";

const githubSharedWebhook = { ...GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, routingKind: "providerInstallation", verifierKind: "github_hmac_sha256_v1" } as const;

/** The first visit proves who the person is; one that then has to install the app returns as the person already proved. */
const carrySchema = z.union([
    z.strictObject({ broker: z.literal(true) }),
    z.strictObject({ codeVerifier: z.string() }),
    z.strictObject({ person: z.strictObject({ id: z.number(), login: z.string() }) }),
]);
type Carry = z.infer<typeof carrySchema>;

async function readGithubInstallationConfig(env: NodeJS.ProcessEnv, starting: boolean) {
    const configuration = readHomeGithubAppConfiguration(env);
    if (!configuration) return null;
    const { publicUrl, registrationId, opaqueRouteId } = configuration;
    const app = await readGitHubAppRegistrationRuntime(registrationId);
    if (app.status !== "resolved") return null;
    const { registration, secrets } = app.runtime;
    const { webhookSecret } = secrets;
    const access = readGitHubAppAccess(secrets);
    const canSignIn = secrets.broker ? secrets.broker.secretHealth.clientSecretConfigured : !!secrets.clientSecret;
    const { githubHost, githubAppId, githubClientId, githubAppSlug } = registration;
    if (registration.owner.kind !== "home" || !githubAppSlug || !canSignIn || !access) return null;
    const sharedGithub = readSharedGitHubWebhookVerifierReferenceV1(secrets);
    if (secrets.broker && !sharedGithub) return null;
    const resolve = async (tx: Tx) => {
        if (!isManagedGitHubHostApprovedByHome(await readHomeGovernancePolicyInTx(tx), githubHost)) return null;
        const route = await resolveSignedSharedWebhookRouteInTxV1(tx, {
            opaqueRouteId, verifierKind: githubSharedWebhook.verifierKind, contribution: githubSharedWebhook,
            ...(sharedGithub ? { sharedGithub, ...(!starting ? { readOnly: true } : {}) }
                : starting && webhookSecret ? { initialSecret: webhookSecret } : {}),
        });
        const network = await resolveManagedIdentityNetworkPolicyInTx(tx, { env, timeoutSeconds: 30 });
        return route && { routeId: route.id, networkPolicy: network.policy };
    };
    const resolved = starting ? await inTx(resolve) : await inReadSnapshot(resolve);
    return resolved && { ...resolved, publicUrl, env, registrationId, githubHost, githubAppId, githubClientId, githubAppSlug, secrets, access };
}
type GithubInstallationConfig = NonNullable<Awaited<ReturnType<typeof readGithubInstallationConfig>>>;

/** What asks GitHub about this App's installations. */
const appRequest = ({ githubHost, githubAppId, networkPolicy, access }: GithubInstallationConfig) =>
    ({ githubHost, githubAppId, networkPolicy, ...access });

function userProvider(config: GithubInstallationConfig, redirectUri: string) {
    return createManagedGitHubUserOAuthProvider({
        providerId: "github", githubHost: config.githubHost, clientId: config.githubClientId,
        ...readGitHubAppUserSignIn(config.secrets, { purpose: "shared-installation", githubHost: config.githubHost, returnUrl: redirectUri })!,
        redirectUrl: redirectUri, networkPolicy: config.networkPolicy,
    });
}

/** Who approved: GitHub's answer to the code, or the person it already named before they installed the app. */
async function readPerson(config: GithubInstallationConfig, redirectUri: string, carry: Carry, code: string | undefined,
    brokerAttempt: HomeAppBrokerAttempt | undefined, signal: AbortSignal) {
    if ("person" in carry) return carry.person;
    const provider = userProvider(config, redirectUri);
    let profile: unknown;
    if ("broker" in carry) {
        if (!brokerAttempt || !provider.brokerSignIn) return null;
        const { attemptDigest, returnValue } = brokerAttempt;
        const answer = await provider.brokerSignIn.read({ attemptDigest, returnValue }, signal);
        if (!answer.ok) {
            switch (answer.errorCode) {
                case "connected_account_oauth_denied": return "access_denied" as const;
                case "oauth_state_unavailable": return null;
                default: return "github_administrator_evidence_unavailable" as const;
            }
        }
        profile = answer.profile;
    } else {
        if (!code || provider.brokerSignIn) return null;
        ({ profile } = await exchangeOAuthCodeForProfile({
            provider, env: config.env, code, pkceCodeVerifier: carry.codeVerifier,
        }));
    }
    const { id, login } = parseManagedGitHubUserProfile(profile);
    return { id, login };
}

export function registerGithubSharedInstallationOAuthRoutes(app: Fastify, options: Readonly<{ env?: NodeJS.ProcessEnv }> = {}): void {
    registerHomeAppInstallationRoutes(app, options, {
        provider: "github",
        installPath: GITHUB_HOME_APP_INSTALL_PATH_V1,
        ask: GithubHomeAppInstallInputV1Schema,
        readConfig: readGithubInstallationConfig,
        identity: ({ registrationId, githubClientId, routeId }) => ({ registrationId, githubClientId, routeId }),
        async alreadyConnected({ config, accountId, ask }) {
            const found = await readGitHubRepositoryInstallation({ ...appRequest(config), repository: ask.repository });
            const installationId = found.status === "installed" ? String(found.githubInstallationId) : null;
            const connected = installationId && await findConnectedProviderInstallationV1(db, githubSharedWebhook, installationId, accountId);
            if (connected && installationId) {
                const { id: webhookEndpointId, sourceInstanceId, targetMachineId, targetMaterializationId } = connected;
                const base = { webhookEndpointId, sourceInstanceId };
                if (ask.targetMaterialization) return { body: { connected: base } satisfies z.infer<typeof GithubHomeAppInstallResultV1Schema> };
                if (targetMachineId && targetMaterializationId) {
                    return { body: { connected: {
                        ...base, installationId,
                        targetMaterialization: {
                            pluginId: githubSharedWebhook.pluginId, machineId: targetMachineId, materializationId: targetMaterializationId,
                        },
                    } } satisfies z.infer<typeof GithubHomeAppInstallResultV1Schema> };
                }
            }
            if (ask.targetMaterialization) return null;
            return found.status === "unavailable"
                ? { status: 503, body: { error: "github_administrator_evidence_unavailable" } }
                : { status: 409, body: { error: "github_app_not_installed" } };
        },
        async visit({ config, redirectUri, state }) {
            const provider = userProvider(config, redirectUri);
            if (provider.brokerSignIn) return { brokerSignIn: provider.brokerSignIn, carry: { broker: true } satisfies Carry };
            const codeVerifier = generatePkceVerifier(64);
            return {
                url: await provider.resolveAuthorizeUrl({
                    env: config.env, state, scope: provider.resolveScope({ env: config.env, flow: "connect" }),
                    codeChallenge: pkceChallengeS256(codeVerifier), codeChallengeMethod: "S256",
                }),
                carry: { codeVerifier } satisfies Carry,
            };
        },
        async finish({ config, redirectUri, accountId, ask, carry: carried, code, brokerAttempt, signal, expiresAt, log }) {
            if (!ask.targetMaterialization) return { error: "installation_conflict" };
            const carry = carrySchema.safeParse(carried);
            const person = carry.success ? await readPerson(config, redirectUri, carry.data, code, brokerAttempt, signal).catch((error: unknown) => {
                // Only what kind of failure: the exchange handles the person's code and token.
                log.warn({ errorName: error instanceof Error ? error.name : typeof error }, "GitHub app approval: the person could not be read");
                return "github_administrator_evidence_unavailable" as const;
            }) : null;
            if (typeof person === "string") return { error: person };
            if (!carry.success || !person) return { error: "installation_conflict" };
            // The address the person returns with names an installation too, but anyone could type that number.
            const found = await readGitHubRepositoryInstallation({ ...appRequest(config), repository: ask.repository });
            if (found.status === "unavailable") return { error: "github_administrator_evidence_unavailable" };
            if (found.status === "not_installed") {
                if ("person" in carry.data) return { error: "github_app_not_installed" };
                return { visit: state => {
                    const url = new URL(`${config.githubHost}/apps/${encodeURIComponent(config.githubAppSlug)}/installations/new`);
                    url.searchParams.set("state", state);
                    return { url: url.href, carry: { person } satisfies Carry };
                } };
            }
            const { githubInstallationId, account } = found;
            const administrator = account.type === "Organization"
                ? await verifyGitHubOrganizationAdministrator({
                    ...appRequest(config), githubInstallationId, githubOrganizationLogin: account.login,
                    githubUserId: BigInt(person.id), githubUserLogin: person.login,
                })
                : account.id === BigInt(person.id) ? { ok: true } as const : { ok: false, code: "github_administrator_mismatch" } as const;
            if (!administrator.ok) return { error: administrator.code };
            const providerInstallationId = String(githubInstallationId);
            const bound = await findBoundProviderInstallationV1(db, githubSharedWebhook, providerInstallationId);
            if (bound && bound.accountId !== accountId) return { error: "installation_conflict" };
            const installationAuthorizationRef = await issueSharedInstallationAuthorizationV1({
                accountId, routeId: config.routeId, providerInstallationId,
            }, expiresAt);
            return { installation: JSON.stringify({
                installationId: providerInstallationId, installationAuthorizationRef, targetMaterialization: ask.targetMaterialization,
            } satisfies z.infer<typeof GithubHomeAppInstallationV1Schema>) };
        },
    });
}
