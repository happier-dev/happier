import { validateLeveledPluginChoicesInTx, type LeveledPluginChoiceError } from '@/app/plugins/availability/validateLeveledPluginChoices';
import { HOME_TEAM_CREATION_POLICY_DEFAULT_V1, HOME_TEAMS_VISIBLE_TO_MEMBERS_DEFAULT_V1, readHomeAuthenticationPolicyV1, readHomeIdentityNetworkPolicyV1, readHomeTeamProviderPolicyV1, readTeamCreationPolicyV1, type HomeAuthenticationPolicyReadV1, type HomeAuthenticationPolicyV1, type HomeGovernancePolicySetInputV1, type HomeIdentityNetworkPolicyReadV1, type HomeTeamProviderPolicyReadV1, type ManagedIdentityProviderKindV1, type TeamCreationPolicyV1 } from '@happier-dev/protocol/home/governance';
import { StoredManagedSessionDefaultsV1Schema, readManagedDefaultsV1, replaceStoredSessionDefaultsV1, type ManagedSessionDefaultsV1 } from '@happier-dev/protocol/teams';
import { type HomeSignInServicePolicyV1 } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { HomeGovernancePolicyFieldV1Schema, type HomeGovernanceErrorCodeV1 } from "@happier-dev/protocol/home/governance";
import { normalizeAuthMethodId } from "@happier-dev/protocol/auth/providers";
import {
    captureTeamAuthenticationPolicyFactsBatchInTx,
    evaluateCapturedTeamAuthenticationPolicy,
    resolveTeamAuthenticationPolicy,
} from "@/app/auth/entry/resolveTeamAuthenticationPolicy";
import { managedPlacementAudienceInTx } from "@/app/teams/managedPlacementAudience";
import { db, isPrismaErrorCode } from "@/storage/db";
import { compareHomeAuthenticationPolicyMethodsInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { checkHomeAuthenticationPolicyRetainsLoginRoutesInTx, isEnabledTeamProofAction } from "@/app/auth/methods/effectiveAccountLoginMethods";
import { isAuthEmailDeliveryReady } from "@/app/auth/email/resolveAuthEmailDelivery";
import { resolveGitHubAuthRestrictionsFromEnv } from "@/app/auth/providers/github/restrictions";
import { validateManagedIdentityNetworkPolicyForSave } from "@/app/auth/providers/managed/managedIdentityNetworkPolicyValidation";
import { isHomeTeamProviderPolicyWithinDeploymentCeiling } from "@/app/auth/providers/teamProviderDeploymentCeiling";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { DIRECTORY_SOURCE_PROVIDER_KINDS } from "@/app/teams/directory/directorySourceBinding";
import { requestEnterpriseIdentitySyncNudge } from "@/app/teams/directory/runtime/directorySyncWake";
import { readTeamsUsingHomeIdentityMethodsInTx } from "@/app/teams/identity/teamIdentityConnectionProjection";

import { authorizeHomeGovernanceMutationInTx } from "./homeCapabilities";
import { recordHomeAdministrationEventInTx } from "@/app/home/audit/homeAdministrationEvents";
import { acquireHomeGovernanceAdmissionInTx, publishHomeGovernanceChangedInTx } from "./governanceChanges";
import {
    HOME_STORAGE_POLICY_KEY,
    readHomeAuthenticationLock,
    readHomeAuthenticationLockEnv,
} from "./homeAuthenticationPolicyEnv";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { readHomeConfigEnvOrigin } from "@/app/home/settings/homeConfigOverlay";
import { resolveMtlsHomeAdmissionForDecisions } from "@/app/auth/methods/mtlsHomeAdmission";
import type { EffectiveAuthMethodDecision } from "@/app/auth/methods/effectiveAuthMethods";
import type { ProviderCatalogContext } from "@/app/auth/providers/providerReference";
import type { TeamAuthenticationReadCapture } from '@/app/auth/entry/teamAuthenticationReadCapture';

/**
 * The Home database holds exactly one governance policy. There is no separate
 * Home row to key it by, so the identity is this constant.
 */
export const HOME_GOVERNANCE_POLICY_ID = "home";

export type HomeGovernancePolicyRecord = Readonly<{
    /** `0` while no row exists; the first persisted revision is `1`. */
    revision: number;
    teamCreationPolicy: TeamCreationPolicyV1;
    /**
     * Whether a member outside every Team is still shown the Teams destination.
     * Members of a Team and Home administrators always are.
     */
    teamsVisibleToMembers: boolean;
    authentication: HomeAuthenticationPolicyReadV1;
    teamProviders: HomeTeamProviderPolicyReadV1;
    identityNetwork: HomeIdentityNetworkPolicyReadV1;
    sessionDefaults?: ManagedSessionDefaultsV1 | null;
}>;

export type HomeGovernancePolicyRow = Readonly<{
    revision: number;
    teamCreationPolicy: string;
    teamsVisibleToMembers: boolean;
    authenticationPolicy: unknown;
    teamProviderPolicy: unknown;
    identityNetworkPolicy: unknown;
    sessionDefaults: unknown;
}>;

const DEPLOYMENT_DEFAULT_POLICY: HomeGovernancePolicyRecord = Object.freeze({
    revision: 0,
    teamCreationPolicy: HOME_TEAM_CREATION_POLICY_DEFAULT_V1,
    teamsVisibleToMembers: HOME_TEAMS_VISIBLE_TO_MEMBERS_DEFAULT_V1,
    authentication: Object.freeze({ status: "inherited" as const }),
    teamProviders: Object.freeze({ status: "inherited" as const }),
    identityNetwork: Object.freeze({ status: "inherited" as const }),
});

export { projectPolicyRow as projectHomeGovernancePolicyRow };
function projectPolicyRow(row: HomeGovernancePolicyRow | null): HomeGovernancePolicyRecord {
    if (!row) return DEPLOYMENT_DEFAULT_POLICY;
    const sessionDefaults = StoredManagedSessionDefaultsV1Schema.safeParse(row.sessionDefaults);
    return Object.freeze({
        revision: row.revision,
        teamCreationPolicy: readTeamCreationPolicyV1(row.teamCreationPolicy),
        teamsVisibleToMembers: row.teamsVisibleToMembers,
        authentication: readHomeAuthenticationPolicyV1(row.authenticationPolicy),
        teamProviders: readHomeTeamProviderPolicyV1(row.teamProviderPolicy),
        identityNetwork: readHomeIdentityNetworkPolicyV1(row.identityNetworkPolicy),
        ...(sessionDefaults.success ? { sessionDefaults: sessionDefaults.data } : {}),
    });
}

async function findPolicyRowInTx(tx: Tx): Promise<HomeGovernancePolicyRow | null> {
    return await tx.homeGovernancePolicy.findUnique({
        where: { id: HOME_GOVERNANCE_POLICY_ID },
        select: {
            revision: true,
            teamCreationPolicy: true,
            teamsVisibleToMembers: true,
            authenticationPolicy: true,
            teamProviderPolicy: true,
            identityNetworkPolicy: true,
            sessionDefaults: true,
        },
    });
}

/**
 * Reads the Home policy. An absent row is the deployment default, so ordinary
 * reads never write; only a mutation or bootstrap creates the row.
 */
export async function readHomeGovernancePolicyInTx(tx: Tx, capture?: TeamAuthenticationReadCapture): Promise<HomeGovernancePolicyRecord> {
    if (capture) return capture.home;
    return projectPolicyRow(await findPolicyRowInTx(tx));
}

export async function readHomeGovernancePolicy(): Promise<HomeGovernancePolicyRecord> {
    const row = await db.homeGovernancePolicy.findUnique({
        where: { id: HOME_GOVERNANCE_POLICY_ID },
        select: {
            revision: true,
            teamCreationPolicy: true,
            teamsVisibleToMembers: true,
            authenticationPolicy: true,
            teamProviderPolicy: true,
            identityNetworkPolicy: true,
            sessionDefaults: true,
        },
    });
    return projectPolicyRow(row);
}

export function resolveTeamProviderKindPolicy(
    policy: HomeGovernancePolicyRecord,
    kind: ManagedIdentityProviderKindV1,
): "allowed" | "prohibited" | "unavailable" {
    if (policy.teamProviders.status === "unreadable") return "unavailable";
    // An absent policy inherits the deployment ceiling (teams-lane-01/02 :230,
    // :234): the Home adds no narrowing of its own. Whether the deployment can
    // run a kind is Lane 03's `resolveTeamProviderKindDeploymentAvailability`,
    // which every setup choice and managed runtime already enforces on top of
    // this answer. Team JIT and approved GHES origins stay off under
    // inheritance because each requires an explicit Home allowance.
    if (policy.teamProviders.status === "inherited") return "allowed";
    return policy.teamProviders.policy.allowedTeamProviderKinds.includes(kind)
        ? "allowed"
        : "prohibited";
}

/** Team-kind narrowing governs Team bindings; Home sign-in uses its authentication policy. */
export function resolveIdentityConnectionProviderKindPolicy(
    policy: HomeGovernancePolicyRecord,
    context: ProviderCatalogContext,
    kind: ManagedIdentityProviderKindV1,
): "allowed" | "prohibited" | "unavailable" {
    return context.kind === "home" ? "allowed" : resolveTeamProviderKindPolicy(policy, kind);
}

type CertificatePolicyRefusal = Extract<HomeGovernanceErrorCodeV1,
    "account_would_lose_all_login_routes" | "home_policy_certificate_required_by_team"
>;

export type HomeGovernancePolicySetResult =
    | Readonly<{ status: "applied"; policy: HomeGovernancePolicyRecord }>
    | Readonly<{ status: "revision_conflict"; policy: HomeGovernancePolicyRecord }>
    | Readonly<{ status: "forbidden" }>
    | Readonly<{ status: "invalid_policy" }>
    | Readonly<{ status: "refused"; code: Extract<HomeGovernanceErrorCodeV1, "managed_default_machine_not_member_usable"> | CertificatePolicyRefusal | LeveledPluginChoiceError }>
    /**
     * The patch lets anyone create an account without `confirmWidening`; nothing was
     * written. The route admits that operand only from a present person (never automation authority).
     */
    | Readonly<{ status: "widening_unconfirmed" }>;

class HomeGovernancePolicyCreateConflictError extends Error {
    constructor() {
        super("Home governance policy was created concurrently");
        this.name = "HomeGovernancePolicyCreateConflictError";
    }
}

/**
 * Lets compositions that include the singleton's first write leave the failed
 * transaction before retrying their complete atomic operation.
 */
export function isHomeGovernancePolicyCreateConflictError(
    error: unknown,
): boolean {
    return error instanceof HomeGovernancePolicyCreateConflictError;
}

/**
 * Applies the singleton policy mutation and its invalidation atomically.
 *
 * A first-writer uniqueness race must leave the failed database transaction
 * before it is translated into the normal CAS conflict. PostgreSQL marks a
 * transaction failed after the unique violation, so querying from the catch
 * block inside that transaction would mask the intended conflict with a
 * transaction-aborted error. The settlement attempt starts a fresh transaction,
 * reauthorizes the actor, and observes the winning revision through the same
 * canonical owner.
 */
export async function setHomeGovernancePolicy(input: Readonly<{
    actorAccountId: string;
    patch: HomeGovernancePolicySetInputV1;
    env: NodeJS.ProcessEnv;
}>): Promise<HomeGovernancePolicySetResult> {
    const emailDeliveryReady = input.patch.authenticationPolicy !== undefined
        && await isAuthEmailDeliveryReady({ env: input.env });
    const attempt = () => inTx(tx => setHomeGovernancePolicyInTx(tx, { ...input, emailDeliveryReady }),
        { isolationLevel: "Serializable" });

    try {
        return await attempt();
    } catch (error) {
        if (!isHomeGovernancePolicyCreateConflictError(error)) throw error;
        return await attempt();
    }
}

const STORAGE_POLICY_RANK = { required_e2ee: 0, optional: 1, plaintext_only: 2 } as const;

function enabledActionKeys(decisions: readonly EffectiveAuthMethodDecision[]): Set<string> {
    return new Set(decisions.flatMap((decision) => decision.actions
        .filter((action) => action.enabled)
        .map((action) => `${decision.id}\u0000${action.id}\u0000${action.mode}`)));
}

function provisionModeKeys(decisions: readonly EffectiveAuthMethodDecision[]): Set<string> {
    return new Set(decisions.flatMap((decision) =>
        decision.allowedProvisionModes.map((mode) => `${decision.id}\u0000${mode}`)));
}

function addsAny(current: ReadonlySet<string>, next: ReadonlySet<string>): boolean {
    for (const key of next) if (!current.has(key)) return true;
    return false;
}

/**
 * Whether the stored storage policy moves toward less protection. The storage policy applies at the
 * next start, so it is compared as stored, not through the running decision; a deployment lock
 * means the document cannot change it at all.
 */
function storagePolicyWidens(
    env: NodeJS.ProcessEnv,
    current: HomeAuthenticationPolicyReadV1,
    next: HomeAuthenticationPolicyV1 | null,
): boolean {
    if (readHomeAuthenticationLock(env, HOME_STORAGE_POLICY_KEY)) return false;
    const deployment = readEncryptionFeatureEnv(readHomeAuthenticationLockEnv(env) as NodeJS.ProcessEnv).storagePolicy;
    const stored = current.status === "narrowed" ? current.policy.storagePolicy ?? deployment : deployment;
    return STORAGE_POLICY_RANK[next?.storagePolicy ?? deployment] > STORAGE_POLICY_RANK[stored];
}

type AuthenticationPolicyAssessment =
    | Readonly<{ valid: false; code?: CertificatePolicyRefusal }>
    | Readonly<{ valid: true; widens: boolean; opensToAnyone: boolean }>;

/** Whether new accounts are limited to invited people, or to nobody. */
function limitsNewAccounts(policy: HomeAuthenticationPolicyV1 | null | undefined): boolean {
    return policy?.admission === "invitation_only" || policy?.admission === "closed";
}

/**
 * Whether somebody nobody vouches for can create an account: with only a key, with any email
 * address, or with any GitHub account.
 */
function anyoneCanSignUp(decisions: readonly EffectiveAuthMethodDecision[], env: NodeJS.ProcessEnv): boolean {
    const github = resolveGitHubAuthRestrictionsFromEnv(env);
    const open = new Set(["key_challenge", "email_password",
        ...(github.allowedUsers.length + github.allowedOrgs.length === 0 ? ["github"] : [])]);
    return decisions.some((decision) => open.has(decision.id)
        && decision.actions.some((action) => action.id === "provision" && action.enabled));
}

/**
 * Whether this Home could still be used under the prospective policy, and whether it widens.
 *
 * Usability is a route question, not an Account-mode question: the deployment's
 * permitted Account modes decide which Accounts may be *constructed*, while an
 * Account that already exists keeps its stored mode and its login. A policy
 * is refused only when it leaves no enabled login or provision action at all,
 * names a method this deployment does not have, removes every provisioning
 * mode, or — through the auth-domain stranding owner — takes away the last
 * current login route of an Account that has one.
 *
 * It opens to anyone (§3.4 bound 5, the owner must confirm) when new accounts stop being
 * limited, or when anyone can sign up who could not before: that lets strangers in. Any other widening is the owner's own Save and is only
 * recorded. It widens when any sign-in action or
 * Account mode is offered that the current decision does not offer, when the
 * sign-in service comes back, or when the stored storage policy protects less.
 * Both answers come from the one effective decision owner, current against
 * prospective, so no second list of "permissive" fields exists.
 */
async function assessAuthenticationPolicyChangeInTx(
    tx: Tx,
    policy: HomeAuthenticationPolicyV1 | null,
    storedPolicy: HomeGovernancePolicyRecord,
    requestEnv: NodeJS.ProcessEnv,
    emailDeliveryReady: boolean,
): Promise<AuthenticationPolicyAssessment> {
    // A Home Settings save can change eligibility without moving the policy revision.
    const origin = readHomeConfigEnvOrigin(requestEnv);
    const settings = origin ? await import("@/app/home/settings/homeSettings") : undefined;
    const env = origin && settings
        ? (await settings.readHomeConfigEnvAndPolicyInTx(tx, origin.base, storedPolicy)).env
        : requestEnv;
    const prospective: HomeAuthenticationPolicyReadV1 = policy === null ? { status: "inherited" } : { status: "narrowed", policy };
    const afterRestartEnv = settings?.projectHomeSignInEnvAfterRestart(env, prospective);
    const { current, prospectiveAvailability, prospectiveLoginDecisions } = await compareHomeAuthenticationPolicyMethodsInTx(tx, {
        env,
        afterRestartEnv,
        homeGovernancePolicy: storedPolicy,
        prospective,
        emailDeliveryReady,
    });
    const effective = prospectiveAvailability.effectiveHome;
    if (effective.status !== "ready" || prospectiveLoginDecisions === null) return { valid: false };

    if (policy?.enabledMethodIds) {
        const knownIds = new Set(effective.decisions.map((decision) => decision.id));
        // A missing method already in the policy can be retained or removed. It offers no actions
        // until its provider returns, just as it did before this edit.
        const storedIds = storedPolicy.authentication.status === "narrowed"
            ? new Set(storedPolicy.authentication.policy.enabledMethodIds)
            : new Set<string>();
        if (policy.enabledMethodIds.some((id) => !knownIds.has(id) && !storedIds.has(id))) return { valid: false };
    }
    const hasProvisionModes = (decisions: readonly EffectiveAuthMethodDecision[]) =>
        decisions.some((decision) => decision.allowedProvisionModes.length > 0);
    // A Home that already has no provisioning modes can still save a policy that preserves sign-in.
    if (!hasProvisionModes(effective.decisions) && (current.status !== "ready" || hasProvisionModes(current.decisions))) {
        return { valid: false };
    }
    if (policy?.recommendedProvisioningMode
        && !effective.decisions.some((decision) =>
            decision.allowedProvisionModes.includes(policy.recommendedProvisioningMode!))) return { valid: false };
    const currentDecisions = current.status === "ready" ? current.decisions : [];
    const currentCertificate = resolveMtlsHomeAdmissionForDecisions(currentDecisions);
    const prospectiveCertificate = resolveMtlsHomeAdmissionForDecisions(effective.decisions);
    const withdrawsCertificateLogin = currentCertificate.keylessLogin && !prospectiveCertificate.keylessLogin;
    const withdrawsCertificateTeamProof = currentCertificate.teamProof.available && !prospectiveCertificate.teamProof.available;
    const retainsEntry = effective.decisions.some(decision => decision.actions.some(action =>
        action.enabled && (action.id === "login" || action.id === "provision")));
    if (withdrawsCertificateTeamProof) {
        const teams = await readTeamsUsingHomeIdentityMethodsInTx(tx, ["mtls"]);
        if (teams.get("mtls")?.length) return { valid: false, code: "home_policy_certificate_required_by_team" };
    }
    const hasTeamProofAction = (decision: EffectiveAuthMethodDecision) =>
        decision.actions.some(isEnabledTeamProofAction);
    const prospectiveTeamProofIds = new Set(effective.decisions.filter(hasTeamProofAction).map(decision => decision.id));
    const withdrawn = new Set(currentDecisions
        .filter(decision => decision.id !== "mtls" && hasTeamProofAction(decision) && !prospectiveTeamProofIds.has(decision.id))
        .map(decision => decision.id));
    if (withdrawn.size > 0) {
        const teams = await tx.team.findMany({
            where: { archivedAt: null },
            select: { id: true, authenticationPolicy: true },
        });
        const candidates = teams.flatMap(({ id, authenticationPolicy }) => {
            const team = resolveTeamAuthenticationPolicy({ policy: authenticationPolicy, homeMethods: [], teamConnections: [] });
            return team.status === "restricted" && team.choices.some(({ reference }) =>
                reference.kind === "home_method" && withdrawn.has(normalizeAuthMethodId(reference.methodId)))
                ? [{ teamId: id, policy: authenticationPolicy }]
                : [];
        });
        if (candidates.length > 0) {
            const afterRestartDecisions = prospectiveLoginDecisions.afterRestart;
            const views = [
                { env, homeAvailability: prospectiveAvailability },
                ...(afterRestartEnv && afterRestartDecisions ? [{
                    env: afterRestartEnv,
                    homeAvailability: {
                        ...prospectiveAvailability,
                        effectiveHome: { ...effective, decisions: afterRestartDecisions },
                    },
                }] : []),
            ];
            for (const view of views) {
                const facts = await captureTeamAuthenticationPolicyFactsBatchInTx(tx, { ...view, teams: candidates });
                if (facts.some(fact => {
                    const { resolution } = evaluateCapturedTeamAuthenticationPolicy(fact);
                    return resolution.status !== "restricted" || !resolution.choices.some(choice => choice.availability === "usable");
                })) return { valid: false, code: "home_policy_certificate_required_by_team" };
            }
        }
    }
    const loginStranding = await checkHomeAuthenticationPolicyRetainsLoginRoutesInTx(tx, {
        env,
        currentDecisions,
        prospectiveDecisions: prospectiveLoginDecisions,
    });
    if (!loginStranding.ok && loginStranding.reason === "account_would_lose_all_login_routes") {
        return { valid: false, code: loginStranding.reason };
    }
    if (!loginStranding.ok || !retainsEntry) return withdrawsCertificateLogin && loginStranding.ok
        ? { valid: false, code: "account_would_lose_all_login_routes" }
        : { valid: false };

    const signInServiceOn = (service: HomeSignInServicePolicyV1 | null | undefined) =>
        service !== null && service !== undefined && service.mode !== "disabled";
    const widens = addsAny(enabledActionKeys(currentDecisions), enabledActionKeys(effective.decisions))
        || addsAny(provisionModeKeys(currentDecisions), provisionModeKeys(effective.decisions))
        || (!signInServiceOn(current.status === "ready" ? current.signInService : null) && signInServiceOn(effective.signInService))
        || storagePolicyWidens(env, storedPolicy.authentication, policy);
    const opensToAnyone = (storedPolicy.authentication.status === "narrowed"
        && limitsNewAccounts(storedPolicy.authentication.policy) && !limitsNewAccounts(policy))
        || (!anyoneCanSignUp(currentDecisions, env) && anyoneCanSignUp(effective.decisions, env));
    return { valid: true, widens, opensToAnyone };
}

/** The audit contract owns which policy fields a change records. */
const POLICY_FIELDS = HomeGovernancePolicyFieldV1Schema.options;

/** Records the fields this patch changed, as stored before and after (§3.9). */
function readPolicyChanges(before: HomeGovernancePolicyRow | null, patch: Readonly<Partial<Record<(typeof POLICY_FIELDS)[number], unknown>>>) {
    return POLICY_FIELDS.flatMap(field => {
        const to = patch[field];
        if (to === undefined) return [];
        const from = before?.[field] ?? null;
        return sameStrictJsonValue(from, to, { omitUndefinedObjectMembers: true }) ? [] : [{ field, from, to }];
    });
}

async function publishPolicyChangeInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    changes: ReturnType<typeof readPolicyChanges>;
    revision: number;
    widening: boolean;
    audience: "all_active_accounts" | "administrators";
}>): Promise<void> {
    if (input.changes.length > 0) {
        await recordHomeAdministrationEventInTx(tx, {
            actor: { kind: "account", accountId: input.actorAccountId },
            target: null,
            detail: {
                action: "home.policy.set",
                summary: { revision: input.revision, changes: input.changes, ...(input.widening ? { widening: true as const } : {}) },
            },
        });
    }
    await publishHomeGovernanceChangedInTx(tx, { facet: "policy", audience: input.audience });
}

/**
 * Applies one partial policy patch under compare-and-set on `revision`.
 *
 * Every changed field is authorized before any field is written, so a patch
 * that mixes an authorized and an unauthorized field changes nothing. A stale
 * expected revision is reported with the current policy so the editor can
 * reload and reapply instead of silently overwriting another administrator.
 */
export async function setHomeGovernancePolicyInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        patch: HomeGovernancePolicySetInputV1;
        env: NodeJS.ProcessEnv;
        emailDeliveryReady: boolean;
    }>,
): Promise<HomeGovernancePolicySetResult> {
    const operations = new Set<"set_team_creation_policy" | "set_authentication_policy" | "set_session_defaults">();
    // Who may create Teams and whether members outside every Team see them are
    // one Teams-policy authority.
    if (input.patch.teamCreationPolicy !== undefined
        || input.patch.teamsVisibleToMembers !== undefined) operations.add("set_team_creation_policy");
    if (input.patch.authenticationPolicy !== undefined
        || input.patch.teamProviderPolicy !== undefined
        || input.patch.identityNetworkPolicy !== undefined) operations.add("set_authentication_policy");
    if (input.patch.sessionDefaults !== undefined) operations.add("set_session_defaults");
    const audience = POLICY_FIELDS.some(field => input.patch[field] !== undefined) ? "all_active_accounts" : "administrators";
    await acquireHomeGovernanceAdmissionInTx(tx, {
        accountIds: [input.actorAccountId],
        intent: operations.has("set_authentication_policy") ? "exclusive" : "content",
        audience,
    });
    for (const operation of operations) {
        const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
            actorAccountId: input.actorAccountId,
            request: { operation },
        });
        if (authorization.status === "rejected") return { status: "forbidden" };
    }

    const current = await findPolicyRowInTx(tx);
    const currentRevision = current?.revision ?? 0;
    if (input.patch.expectedRevision !== currentRevision) {
        return { status: "revision_conflict", policy: projectPolicyRow(current) };
    }

    // The strict codec proves shape; Lane 03's deployment ceiling decides which
    // provider kinds a save may add. A fresh (inherited) or unreadable Home can
    // therefore save its first narrowing, and clearing back to inheritance is
    // always a recoverable write.
    if (input.patch.teamProviderPolicy !== undefined
        && !isHomeTeamProviderPolicyWithinDeploymentCeiling({
            env: input.env,
            current: projectPolicyRow(current).teamProviders,
            next: input.patch.teamProviderPolicy,
        })) {
        return { status: "invalid_policy" };
    }

    let widening = false;
    if (input.patch.authenticationPolicy !== undefined) {
        const assessment = await assessAuthenticationPolicyChangeInTx(
            tx, input.patch.authenticationPolicy, projectPolicyRow(current), input.env, input.emailDeliveryReady,
        );
        if (!assessment.valid) return assessment.code
            ? { status: "refused", code: assessment.code }
            : { status: "invalid_policy" };
        if (assessment.opensToAnyone && input.patch.confirmWidening !== true) return { status: "widening_unconfirmed" };
        widening = assessment.widens;
    }

    if (input.patch.identityNetworkPolicy !== undefined
        && input.patch.identityNetworkPolicy !== null
        && validateManagedIdentityNetworkPolicyForSave({
            env: input.env,
            policy: input.patch.identityNetworkPolicy,
        }).status === "invalid") return { status: "invalid_policy" };

    if (input.patch.sessionDefaults != null && !sameStrictJsonValue(
        projectPolicyRow(current).sessionDefaults?.placement, input.patch.sessionDefaults.placement,
    )) {
        const audience = await managedPlacementAudienceInTx(tx, { kind: "home" }, input.patch.sessionDefaults.placement);
        if (!audience.ok) return { status: "refused", code: audience.error };
    }

    if (input.patch.sessionDefaults?.settings !== undefined) {
        const error = await validateLeveledPluginChoicesInTx(tx, input.actorAccountId, [{
            place: 'home', previous: projectPolicyRow(current).sessionDefaults?.settings, next: input.patch.sessionDefaults.settings,
        }]);
        if (error) return { status: "refused", code: error };
    }

    const sessionDefaults = input.patch.sessionDefaults === undefined ? undefined
        : replaceStoredSessionDefaultsV1(current?.sessionDefaults, input.patch.sessionDefaults);
    const changes = readPolicyChanges(current, { ...input.patch, sessionDefaults });
    if (current && changes.length === 0) return { status: "applied", policy: projectPolicyRow(current) };

    const teamsVisibleToMembersWrite = input.patch.teamsVisibleToMembers === undefined
        ? {}
        : { teamsVisibleToMembers: input.patch.teamsVisibleToMembers };
    const authenticationPolicyWrite = input.patch.authenticationPolicy === undefined
        ? {}
        : {
            authenticationPolicy: input.patch.authenticationPolicy === null
                ? getActivePrismaRuntime().DbNull
                : input.patch.authenticationPolicy,
        };
    const teamProviderPolicyWrite = input.patch.teamProviderPolicy === undefined
        ? {}
        : {
            teamProviderPolicy: input.patch.teamProviderPolicy === null
                ? getActivePrismaRuntime().DbNull
                : input.patch.teamProviderPolicy,
        };
    const identityNetworkPolicyWrite = input.patch.identityNetworkPolicy === undefined
        ? {}
        : {
            identityNetworkPolicy: input.patch.identityNetworkPolicy === null
                ? getActivePrismaRuntime().DbNull
                : input.patch.identityNetworkPolicy,
        };
    const sessionDefaultsWrite = sessionDefaults === undefined ? {} : {
        sessionDefaults: sessionDefaults === null ? getActivePrismaRuntime().DbNull
            : sessionDefaults as import("@prisma/client").Prisma.InputJsonObject,
    };

    if (!current) {
        try {
            await tx.homeGovernancePolicy.create({
                data: {
                    id: HOME_GOVERNANCE_POLICY_ID,
                    revision: 1,
                    ...(input.patch.teamCreationPolicy ? { teamCreationPolicy: input.patch.teamCreationPolicy } : {}),
                    ...teamsVisibleToMembersWrite,
                    ...authenticationPolicyWrite,
                    ...teamProviderPolicyWrite,
                    ...identityNetworkPolicyWrite,
                    ...sessionDefaultsWrite,
                },
                select: { id: true },
            });
        } catch (error) {
            if (isPrismaErrorCode(error, "P2002")) {
                throw new HomeGovernancePolicyCreateConflictError();
            }
            throw error;
        }
        await publishPolicyChangeInTx(tx, { actorAccountId: input.actorAccountId, changes, revision: 1, widening, audience });
        return { status: "applied", policy: projectPolicyRow(await findPolicyRowInTx(tx)) };
    }

    const applied = await tx.homeGovernancePolicy.updateMany({
        where: { id: HOME_GOVERNANCE_POLICY_ID, revision: currentRevision },
        data: {
            revision: currentRevision + 1,
            ...(input.patch.teamCreationPolicy ? { teamCreationPolicy: input.patch.teamCreationPolicy } : {}),
            ...teamsVisibleToMembersWrite,
            ...authenticationPolicyWrite,
            ...teamProviderPolicyWrite,
            ...identityNetworkPolicyWrite,
            ...sessionDefaultsWrite,
        },
    });
    if (applied.count === 0) {
        return { status: "revision_conflict", policy: projectPolicyRow(await findPolicyRowInTx(tx)) };
    }
    await publishPolicyChangeInTx(tx, {
        actorAccountId: input.actorAccountId,
        changes,
        revision: currentRevision + 1,
        widening,
        audience,
    });
    const policy = projectPolicyRow(await findPolicyRowInTx(tx));
    if (input.patch.teamProviderPolicy !== undefined) {
        const previous = projectPolicyRow(current);
        if (Object.values(DIRECTORY_SOURCE_PROVIDER_KINDS).some(kind =>
            resolveTeamProviderKindPolicy(previous, kind) !== "allowed"
            && resolveTeamProviderKindPolicy(policy, kind) === "allowed")) {
            afterTx(tx, requestEnterpriseIdentitySyncNudge);
        }
    }
    return { status: "applied", policy };
}
