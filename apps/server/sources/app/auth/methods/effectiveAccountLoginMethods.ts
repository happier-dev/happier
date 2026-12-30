import {
    isAccountIdentityEligibleForGenericPresentation,
    resolveAuthMethodIdForAccountIdentityProvider,
} from "@/app/auth/methods/registry";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks, portableQueryMaxChunkSize } from "@/storage/portableQueryChunks";
import type { TeamAuthenticationReadCapture } from '@/app/auth/entry/teamAuthenticationReadCapture';

import { resolveMtlsHomeAdmissionForDecisions } from "@/app/auth/methods/mtlsHomeAdmission";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { isMtlsLinkBindingRefused, isMtlsLinkRefusedAtSignIn } from "@/app/auth/providers/mtls/mtlsIdentity";
import type { HomeAuthenticationAvailabilityCapture, HomeLoginDecisions } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { isAuthMethodActionEnabled, type EffectiveAuthMethodDecision } from "@/app/auth/methods/effectiveAuthMethods";

/**
 * A concrete way this Account can still get back in.
 *
 * The existing recovery key authenticates through Key Challenge. It preserves
 * the Account's cryptographic identity, but cannot bypass Home method policy.
 */
export type AccountLoginRoute =
    | Readonly<{ kind: "email_password" }>
    | Readonly<{ kind: "key_challenge" }>
    | Readonly<{ kind: "mtls" }>
    | Readonly<{ kind: "external_provider"; providerId: string }>
    | Readonly<{ kind: "recovery_key" }>;

export type AccountProviderIdentityFact = Readonly<{
    providerId: string;
    /** Lane 03 `AccountIdentityLifecycle` blocker, e.g. offboarded or disabled upstream. */
    blocked: boolean;
    /** The method works, but sign-in refuses this link's own evidence. Team proof keeps its own rules. */
    refusedAtSignIn?: boolean;
}>;

function accountLoginRouteMethodId(route: AccountLoginRoute): string {
    if (route.kind === "email_password") return "email_password";
    if (route.kind === "key_challenge" || route.kind === "recovery_key") return "key_challenge";
    if (route.kind === "mtls") return "mtls";
    return route.providerId;
}

/**
 * Account-scoped facts the caller already holds inside its mutation transaction.
 *
 * This resolver reads no database of its own so it can be called from within the
 * exact transaction that is about to change a credential or Home policy.
 */
export type AccountLoginViabilityFacts = Readonly<{
    encryptionMode: "plain" | "e2ee";
    /** Terminal/disabled Accounts have no viable login until lifecycle restores them. */
    accountActive: boolean;
    hasPasswordCredential: boolean;
    hasNativeEmailIdentity: boolean;
    providerIdentities: readonly AccountProviderIdentityFact[];
    /** The Account holds key-challenge-capable material (seed or recovery secret). */
    hasKeyChallengeCapableCredential: boolean;
    /**
     * Lane 01 Home role fact. `undefined` means the Home governance owner did not
     * supply it; callers that guard last-administrator safety must treat unknown
     * as unproven rather than as `false`.
     */
    isLastHomeAdministrator?: boolean;
}>;

export type AccountLoginViabilityIdentityEligibility = "current" | "identity_presence";

export type AccountLoginViabilitySourceFacts = Readonly<{
    status: string;
    publicKey: string | null;
    encryptionMode: string;
    hasPasswordCredential: boolean;
    identities: readonly Readonly<{
        provider: string;
        eligibilityStatus: "unknown" | "eligible" | "ineligible";
        /** Given together by every reader that decides whether a way in remains. */
        providerUserId?: string;
        profile?: unknown;
    }>[];
}>;

/** Canonical Account-row to authentication-facts translation used by identity removal owners. */
export function buildAccountLoginViabilityFactsAfterProviderRemoval(
    source: AccountLoginViabilitySourceFacts,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        excludedProviderId: string | null;
        identityEligibility: AccountLoginViabilityIdentityEligibility;
    }>,
): AccountLoginViabilityFacts {
    const excluded = input.excludedProviderId?.trim().toLowerCase() ?? null;
    const identities = source.identities
        .map((identity) => ({ ...identity, provider: identity.provider.trim().toLowerCase() }))
        .filter((identity) => identity.provider.length > 0 && identity.provider !== excluded);
    const methodIdByProvider = new Map(identities.map(({ provider }) => [
        provider,
        resolveAuthMethodIdForAccountIdentityProvider(input.env, provider) ?? provider,
    ]));
    return Object.freeze({
        encryptionMode: source.encryptionMode === "plain" ? "plain" : "e2ee",
        accountActive: source.status === "active",
        hasPasswordCredential: source.hasPasswordCredential,
        hasNativeEmailIdentity: identities.some(({ provider }) => methodIdByProvider.get(provider) === "email_password"),
        providerIdentities: Object.freeze(identities
            .filter(({ provider }) => methodIdByProvider.get(provider) !== "email_password")
            .map(({ provider, eligibilityStatus, providerUserId, profile }) => Object.freeze({
                providerId: methodIdByProvider.get(provider) ?? provider,
                blocked: input.identityEligibility === "current"
                    ? eligibilityStatus === "ineligible"
                    // Team proof can recover upstream eligibility, but cannot satisfy a refused certificate binding.
                    : provider === "mtls" && providerUserId !== undefined
                        && isMtlsLinkBindingRefused(input.env, { providerUserId, profile, eligibilityStatus }, readAuthMtlsFeatureEnv(input.env)),
                ...(provider === "mtls" && input.identityEligibility === "current" && providerUserId !== undefined
                    ? { refusedAtSignIn: isMtlsLinkRefusedAtSignIn(input.env, { providerUserId, profile, eligibilityStatus }) }
                    : {}),
            }))),
        hasKeyChallengeCapableCredential: source.publicKey !== null,
    });
}

export async function readAccountLoginViabilityFactsAfterProviderRemovalInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        env: NodeJS.ProcessEnv;
        excludedProviderId: string | null;
        identityEligibility: AccountLoginViabilityIdentityEligibility;
    }>,
    readCapture?: TeamAuthenticationReadCapture,
): Promise<AccountLoginViabilityFacts | null> {
    if (readCapture) return readCapture.account?.id === input.accountId
        ? buildAccountLoginViabilityFactsAfterProviderRemoval({ ...readCapture.account,
            hasPasswordCredential: readCapture.hasPasswordCredential, identities: readCapture.identities }, input)
        : null;
    const facts = await readAccountLoginViabilityFactsByAccountIdAfterProviderRemovalInTx(tx, {
        accountIds: [input.accountId],
        env: input.env,
        excludedProviderId: input.excludedProviderId,
        identityEligibility: input.identityEligibility,
    });
    return facts.get(input.accountId) ?? null;
}

export async function readAccountLoginViabilityFactsByAccountIdAfterProviderRemovalInTx(
    tx: Tx,
    input: Readonly<{
        accountIds: readonly string[];
        env: NodeJS.ProcessEnv;
        excludedProviderId: string | null;
        identityEligibility: AccountLoginViabilityIdentityEligibility;
        /** The caller already holds each certificate link's evidence and judges the link itself. */
        judgesCertificateLinks?: true;
    }>,
): Promise<ReadonlyMap<string, AccountLoginViabilityFacts>> {
    const accountIds = [...new Set(input.accountIds.map((id) => id.trim()).filter(Boolean))];
    if (accountIds.length === 0) return new Map();
    const result = new Map<string, AccountLoginViabilityFacts>();
    const evidence = input.judgesCertificateLinks !== true;
    for (const chunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const accounts = await tx.account.findMany({
            where: { id: { in: [...chunk] } },
            select: {
                id: true,
                status: true,
                publicKey: true,
                encryptionMode: true,
                AccountPasswordCredential: { select: { accountId: true } },
                AccountIdentity: {
                    select: { provider: true, eligibilityStatus: true, providerUserId: evidence, profile: evidence },
                },
            },
        });
        for (const account of accounts) {
            result.set(
                account.id,
                buildAccountLoginViabilityFactsAfterProviderRemoval({
                    status: account.status,
                    publicKey: account.publicKey,
                    encryptionMode: account.encryptionMode,
                    hasPasswordCredential: account.AccountPasswordCredential !== null,
                    identities: account.AccountIdentity,
                }, input),
            );
        }
    }
    return result;
}

export type AccountLoginViability = Readonly<{
    routes: readonly AccountLoginRoute[];
    viable: boolean;
    /** True when a last-administrator guard was requested but Lane 01 supplied no role fact. */
    lastHomeAdministratorUnknown: boolean;
}>;

export type AccountAdministrationAuthenticationProjection = Readonly<{
    signInEmail: string | null;
    usableMethodIds: readonly string[];
    /**
     * Provider ids of the Account's linked identities (GitHub, an OIDC provider), never the
     * provider's user id or login. Native email locators are Account Security's, not providers.
     */
    linkedProviderIds: readonly string[];
}>;

/**
 * Projects the privacy-safe authentication facts consumed by Home People.
 *
 * This stays in the authentication domain because provider aliases, current
 * eligibility, credential shape and effective Home policy all participate in
 * the answer. Governance receives only the resulting email and method ids and
 * therefore cannot grow a competing login-viability evaluator.
 */
export async function readAccountAdministrationAuthenticationByIdInTx(
    tx: Tx,
    input: Readonly<{
        accountIds: readonly string[];
        env: NodeJS.ProcessEnv;
        decisions: readonly EffectiveAuthMethodDecision[];
    }>,
): Promise<ReadonlyMap<string, AccountAdministrationAuthenticationProjection>> {
    const accountIds = [...new Set(input.accountIds.map((id) => id.trim()).filter(Boolean))];
    if (accountIds.length === 0) return new Map();
    const accounts = [];
    for (const chunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        accounts.push(...await tx.account.findMany({
            where: { id: { in: [...chunk] } },
            select: {
                id: true,
                status: true,
                publicKey: true,
                encryptionMode: true,
                AccountPasswordCredential: { select: { accountId: true } },
                AccountIdentity: {
                    select: { provider: true, eligibilityStatus: true, providerUserId: true, profile: true },
                },
            },
        }));
    }

    return new Map(accounts.map((account) => {
        const facts = buildAccountLoginViabilityFactsAfterProviderRemoval({
            status: account.status,
            publicKey: account.publicKey,
            encryptionMode: account.encryptionMode,
            hasPasswordCredential: account.AccountPasswordCredential !== null,
            identities: account.AccountIdentity,
        }, {
            env: input.env,
            excludedProviderId: null,
            identityEligibility: "current",
        });
        const usableMethodIds = [...new Set(resolveEffectiveAccountLoginMethodsForDecisions(
            input.decisions,
            facts,
        ).routes.map(accountLoginRouteMethodId))];
        const signInEmail = account.AccountIdentity.find((identity) =>
            resolveAuthMethodIdForAccountIdentityProvider(input.env, identity.provider) === "email_password")
            ?.providerUserId ?? null;
        const linkedProviderIds = [...new Set(account.AccountIdentity
            .map((identity) => identity.provider)
            .filter((provider) => isAccountIdentityEligibleForGenericPresentation(input.env, provider)))]
            .sort();
        return [account.id, Object.freeze({ signInEmail, usableMethodIds, linkedProviderIds })] as const;
    }));
}

export function resolveEffectiveAccountLoginMethodsForDecisions(
    decisions: readonly EffectiveAuthMethodDecision[],
    facts: AccountLoginViabilityFacts,
): AccountLoginViability {
    return resolveAccountAuthenticationRoutesForDecisions(decisions, facts, "login");
}

/** A linked sign-in the person would lose, when no effective plain login route remains. */
export function resolveEncryptionOffSignInWarningForDecisions(
    decisions: readonly EffectiveAuthMethodDecision[],
    facts: AccountLoginViabilityFacts,
    providerDescriptors: HomeAuthenticationAvailabilityCapture["providerDescriptors"],
): string | undefined {
    if (!facts.accountActive || facts.encryptionMode !== "e2ee"
        || resolveEffectiveAccountLoginMethodsForDecisions(decisions, { ...facts, encryptionMode: "plain" }).viable) return;

    // A returning encrypted OAuth sign-in starts through the same keyed action as signup.
    const provider = decisions.find(decision => decision.ui?.displayName
        && providerDescriptors.some(({ reference }) => reference.id === decision.id)
        && isAuthMethodActionEnabled(decision, "provision", "keyed")
        && facts.providerIdentities.some(identity => !identity.blocked && identity.providerId === decision.id));
    return provider?.ui?.displayName;
}

function matchesAccountLoginActionMode(
    action: EffectiveAuthMethodDecision["actions"][number],
    methodId: string,
    encryptionMode: AccountLoginViabilityFacts["encryptionMode"],
): boolean {
    // Key Challenge requests keyed login for existing Accounts in either storage mode.
    const loginMode = methodId === "key_challenge" || encryptionMode === "e2ee" ? "keyed" : "keyless";
    return action.mode === "either" || action.mode === loginMode;
}

export function isEnabledTeamProofAction(action: EffectiveAuthMethodDecision["actions"][number]): boolean {
    return action.enabled && (action.id === "login" || action.id === "connect");
}

function resolveAccountAuthenticationRoutesForDecisions(
    decisions: readonly EffectiveAuthMethodDecision[],
    facts: AccountLoginViabilityFacts,
    intent: "login" | "team_proof",
): AccountLoginViability {
    const routes: AccountLoginRoute[] = [];
    const lastHomeAdministratorUnknown = facts.isLastHomeAdministrator === undefined;
    const methodAvailable = (methodId: string): boolean => decisions.some((decision) =>
        decision.id === methodId.trim().toLowerCase()
        && decision.actions.some((action) =>
            (intent === "team_proof" ? isEnabledTeamProofAction(action) : action.enabled && action.id === "login")
            && matchesAccountLoginActionMode(action, decision.id, facts.encryptionMode)));

    if (!facts.accountActive) {
        return Object.freeze({
            routes: Object.freeze([]),
            viable: false,
            lastHomeAdministratorUnknown,
        });
    }

    if (
        facts.hasPasswordCredential
        && facts.hasNativeEmailIdentity
        && methodAvailable("email_password")
    ) {
        routes.push({ kind: "email_password" });
    }

    const hasKeyChallengeLogin = facts.hasKeyChallengeCapableCredential && methodAvailable("key_challenge");
    if (hasKeyChallengeLogin) {
        routes.push({ kind: "key_challenge" });
    }

    for (const identity of facts.providerIdentities) {
        if (identity.blocked) continue;
        const providerId = identity.providerId.trim().toLowerCase();
        if (!providerId) continue;
        if (providerId === "mtls") {
            const admission = resolveMtlsHomeAdmissionForDecisions(decisions);
            const available = intent === "team_proof" ? admission.teamProof[facts.encryptionMode]
                : facts.encryptionMode === "plain" && admission.keylessLogin && identity.refusedAtSignIn !== true;
            if (available) routes.push({ kind: "mtls" });
            continue;
        }
        if (methodAvailable(providerId)) {
            routes.push({ kind: "external_provider", providerId });
        }
    }

    if (facts.encryptionMode === "e2ee" && hasKeyChallengeLogin) {
        routes.push({ kind: "recovery_key" });
    }

    return Object.freeze({
        routes: Object.freeze(routes),
        viable: routes.length > 0,
        lastHomeAdministratorUnknown,
    });
}

/**
 * Current Home methods through which this Account could establish authentication evidence.
 * Unlike login-stranding checks, an authenticated connect action is sufficient for Team
 * qualification. Callers supply Account facts after their proposed mutation.
 */
export function resolveAvailableAccountAuthenticationMethodIdsForDecisions(
    decisions: readonly EffectiveAuthMethodDecision[],
    factsAfterMutation: AccountLoginViabilityFacts,
): readonly string[] {
    const routes = resolveAccountAuthenticationRoutesForDecisions(decisions, factsAfterMutation, "team_proof").routes;
    return Object.freeze([...new Set(routes.map(accountLoginRouteMethodId))]);
}

export type LoginStrandingVerdict =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; reason: "account_would_lose_all_login_routes" | "last_home_administrator_unproven" }>;

/**
 * Auth-domain verdict for a prospective Home authentication policy.
 *
 * Lane 01 owns policy persistence and CAS, but it must not duplicate the rules
 * that decide whether an Account's installed credentials and identities still
 * have a usable login route. An active Account is affected only when it has a
 * current route that the prospective policy would remove. For Certificate
 * withdrawal, a binding that can still sign in also counts as a current route. Already-inactive or
 * already-stranded rows cannot block a policy repair, while the last current
 * administrative route is still protected. Authentication internals do not
 * escape to the policy writer.
 */
export async function checkHomeAuthenticationPolicyRetainsLoginRoutesInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        currentDecisions: readonly EffectiveAuthMethodDecision[];
        prospectiveDecisions: HomeLoginDecisions;
    }>,
): Promise<LoginStrandingVerdict> {
    const { running, afterRestart } = input.prospectiveDecisions;
    const prospectiveViews = afterRestart === null ? [running] : [running, afterRestart];
    const currentCertificateLogin = resolveMtlsHomeAdmissionForDecisions(input.currentDecisions).keylessLogin;
    const views = prospectiveViews.map(decisions => ({
        decisions,
        withdrawsCertificate: currentCertificateLogin && !resolveMtlsHomeAdmissionForDecisions(decisions).keylessLogin,
    }));

    const candidates = (["plain", "e2ee"] as const).flatMap(mode => {
        const loginMethods = (decisions: readonly EffectiveAuthMethodDecision[]) => decisions
            .filter(decision => decision.actions.some(action => action.id === "login"
                && action.enabled && matchesAccountLoginActionMode(action, decision.id, mode)))
            .map(decision => decision.id);
        const prospective = prospectiveViews
            .map(decisions => new Set(loginMethods(decisions)));
        const removed = loginMethods(input.currentDecisions).filter(methodId => prospective.some(methods => !methods.has(methodId)));
        if (removed.length === 0) return [];

        return [{
            ...(mode === "plain" ? { encryptionMode: "plain" } : {}),
            OR: [
                ...(removed.includes("email_password") ? [{ AccountPasswordCredential: { isNot: null } }] : []),
                ...(removed.includes("key_challenge") ? [{ publicKey: { not: null } }] : []),
                // Providers can have retained aliases. Read possible identity
                // holders and leave provider normalization to the route owner.
                ...(removed.some(methodId => methodId !== "email_password" && methodId !== "key_challenge" && methodId !== "mtls")
                    ? [{ AccountIdentity: { some: { eligibilityStatus: { not: "ineligible" as const } } } }]
                    : removed.includes("mtls")
                        ? [{ AccountIdentity: { some: { provider: "mtls", eligibilityStatus: { not: "ineligible" as const } } } }]
                        : []),
            ],
        }];
    });
    if (candidates.length === 0) return Object.freeze({ ok: true });

    const certificateSettings = views.some(view => view.withdrawsCertificate) ? readAuthMtlsFeatureEnv(input.env) : null;

    // Relation hydration binds Account IDs. Page by the existing portable bind
    // budget so broad route removals can stop at the first stranded Account.
    const batchSize = portableQueryMaxChunkSize({ bindingsPerValue: 1 });
    let afterId: string | undefined;
    for (;;) {
        const accounts = await tx.account.findMany({
            where: { status: "active", OR: candidates, ...(afterId === undefined ? {} : { id: { gt: afterId } }) },
            orderBy: { id: "asc" },
            take: batchSize,
            select: {
                id: true,
                publicKey: true,
                encryptionMode: true,
                AccountPasswordCredential: { select: { accountId: true } },
                AccountIdentity: { select: { provider: true, eligibilityStatus: true, providerUserId: true, profile: true } },
            },
        });
        for (const account of accounts) {
            const facts = buildAccountLoginViabilityFactsAfterProviderRemoval({
                status: "active",
                publicKey: account.publicKey,
                encryptionMode: account.encryptionMode,
                hasPasswordCredential: account.AccountPasswordCredential !== null,
                identities: account.AccountIdentity,
            }, { env: input.env, excludedProviderId: null, identityEligibility: "current" });
            const current = resolveEffectiveAccountLoginMethodsForDecisions(input.currentDecisions, facts);
            // An old presentation can fail even though a fresh certificate can still satisfy the binding.
            const viableBeforeCertificateWithdrawal = certificateSettings && facts.encryptionMode === "plain"
                ? current.routes.some(route => route.kind !== "mtls")
                    || account.AccountIdentity.some(link => link.provider === "mtls"
                        && !isMtlsLinkBindingRefused(input.env, link, certificateSettings))
                : current.viable;
            if (views.some(({ decisions, withdrawsCertificate }) =>
                (withdrawsCertificate ? viableBeforeCertificateWithdrawal : current.viable)
                && !resolveEffectiveAccountLoginMethodsForDecisions(decisions, facts).viable)) {
                return { ok: false, reason: "account_would_lose_all_login_routes" };
            }
        }
        if (accounts.length < batchSize) return Object.freeze({ ok: true });
        afterId = accounts[accounts.length - 1]!.id;
    }
}

/**
 * Guard for a mutation that is about to remove a login route. The caller supplies
 * the facts as they would be *after* the mutation commits.
 *
 * When the mutation affects a Home administrator and Lane 01 supplied no role
 * fact, this fails closed rather than assuming the Account is an ordinary member.
 */
export function checkAccountRetainsLoginRouteForDecisions(
    decisions: HomeLoginDecisions,
    factsAfterMutation: AccountLoginViabilityFacts,
    options: Readonly<{ requireLastAdministratorProof?: boolean }> = {},
): LoginStrandingVerdict {
    const viability = resolveEffectiveAccountLoginMethodsForDecisions(decisions.running, factsAfterMutation);
    if (!viability.viable || (decisions.afterRestart !== null
        && !resolveEffectiveAccountLoginMethodsForDecisions(decisions.afterRestart, factsAfterMutation).viable)) {
        return Object.freeze({ ok: false, reason: "account_would_lose_all_login_routes" as const });
    }
    if (options.requireLastAdministratorProof === true && viability.lastHomeAdministratorUnknown) {
        return Object.freeze({ ok: false, reason: "last_home_administrator_unproven" as const });
    }
    return Object.freeze({ ok: true });
}
