import type { HomeAuthenticationPolicyReadV1 } from '@happier-dev/protocol/home/governance';
import type { HomeSignInServicePolicyV1 } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { resolveAuthPolicyFromEnv } from "@/app/auth/authPolicy";
import {
    createProviderAuthMethodActionTable,
    isAccountProvisionModePermittedByHomePolicy,
    isAuthMethodActionEnabled,
    applyHomePolicyToAuthMethodDecision,
    projectProviderDecisionPresentation,
    resolveEffectiveAuthMethodDecisions,
    type EffectiveAuthMethodDecision,
} from "@/app/auth/methods/effectiveAuthMethods";
import type { AuthMethodActionId, EffectiveAuthMethodAction } from "@/app/auth/methods/types";
import { resolveAllowedAccountProvisionModes, resolveRecommendedAccountProvisionMode } from "@/app/auth/methods/accountProvisionModes";
import { resolveAuthMethodRegistry } from "@/app/auth/methods/registry";
import { resolveEffectiveHomeSignInServicePolicy } from "@/app/auth/methods/signInServicePolicy";
import { listProviderDescriptorsInTx, listStaticHomeProviderDescriptorsIfComplete, resolveOAuthRuntimeByIdInTx, type ProviderDescriptorResolution } from "@/app/auth/providers/identityProviderCatalog";
import { HOME_PROVIDER_CONTEXT } from "@/app/auth/providers/providerReference";
import { resolveAccountDirectoryFeature } from "@/app/features/accountDirectoryFeature";
import {
    createTrackedEnvProxy,
    matchesTrackedEnvSnapshot,
    type TrackedEnvSnapshot,
} from "@/app/features/catalog/resolveServerFeaturePayload";
import { readHomeGovernancePolicyInTx, resolveTeamProviderKindPolicy, type HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { applyHomeAuthenticationPolicyToEnv, projectHomeSignInEnvAfterRestart } from "@/app/home/governance/homeAuthenticationPolicyEnv";
import { readTeamIdentityConnectionInTx } from "@/app/teams/identity/teamIdentityConnectionLifecycle";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import type { TeamOAuthAdmissionSource } from "@/app/teams/memberships/teamOAuthAdmissionSource";
import type { TeamAuthenticationReadCapture } from '@/app/auth/entry/teamAuthenticationReadCapture';

export type EffectiveHomeAuthMethodsResult =
    | Readonly<{
        status: "ready";
        decisions: readonly EffectiveAuthMethodDecision[];
        signInService: HomeSignInServicePolicyV1 | null;
    }>
    | Readonly<{ status: "unavailable" }>;

export type HomeAuthMethodAdmissionContext =
    | TeamOAuthAdmissionSource
    | Readonly<{ kind: "team_invitation" }>;

/** One operation's policy-composed catalog, reused for before/after comparisons. */
export type HomeAuthenticationAvailabilityCapture = Readonly<{
    effectiveHome: EffectiveHomeAuthMethodsResult;
    providerDescriptors: readonly ProviderDescriptorResolution[];
}>;

export type HomeLoginDecisions = Readonly<{
    running: readonly EffectiveAuthMethodDecision[];
    afterRestart: readonly EffectiveAuthMethodDecision[] | null;
}>;

function resolveHomeLoginDecisions(
    running: EffectiveHomeAuthMethodsResult,
    afterRestart: EffectiveHomeAuthMethodsResult | null,
): HomeLoginDecisions | null {
    if (running.status !== "ready" || afterRestart?.status === "unavailable") return null;
    return { running: running.decisions, afterRestart: afterRestart?.decisions ?? null };
}

function normalizeId(value: string): string {
    return value.trim().toLowerCase();
}

function buildEffectiveHomeAuthMethodsFromDescriptors(input: Readonly<{
    env: NodeJS.ProcessEnv;
    homeAuthenticationPolicy: HomeAuthenticationPolicyReadV1;
    providerDescriptors: readonly ProviderDescriptorResolution[];
    afterRestartEnv?: NodeJS.ProcessEnv;
    emailDeliveryReady?: boolean;
    nativeEmailProvisionProof?: "verified";
    admission?: Readonly<{ kind: "team_invitation" | "team_provisioned_identity" | "team_jit_identity" }>;
}>): HomeAuthenticationAvailabilityCapture {
    const { env, providerDescriptors } = input;
    const policy = resolveAuthPolicyFromEnv(env);
    const baseDecisions = resolveEffectiveAuthMethodDecisions({
        env,
        homeAuthenticationPolicy: input.homeAuthenticationPolicy,
        ...(input.afterRestartEnv === undefined ? {} : { afterRestartEnv: input.afterRestartEnv }),
        ...(input.nativeEmailProvisionProof === undefined ? {} : { nativeEmailProvisionProof: input.nativeEmailProvisionProof }),
        ...(input.emailDeliveryReady === undefined ? {} : { emailDeliveryReady: input.emailDeliveryReady }),
        ...(input.admission === undefined ? {} : { admission: input.admission }),
    });
    const existingIds = new Set(baseDecisions.map((decision) => normalizeId(decision.id)));
    const allowedProvisionModes = resolveAllowedAccountProvisionModes(env);
    const recommendedProvisionMode = resolveRecommendedAccountProvisionMode(env);
    const providerActions = createProviderAuthMethodActionTable(env);
    const managedDecisions = providerDescriptors
        .flatMap(({ descriptor: details, reference, providerKind }) => {
            if (reference.source !== "managed" || existingIds.has(reference.id)) return [];
            const decision = applyHomePolicyToAuthMethodDecision({
                id: reference.id,
                actions: providerActions({
                    id: reference.id,
                    enabled: details.enabled === true,
                    configured: details.configured === true,
                    // Company proof is independent of anonymous key-only signup;
                    // the shared Home policy owner enforces explicit company admission.
                    keyedProvision: {
                        enabled: providerKind === "workos_sso" || policy.anonymousSignupEnabled,
                        reason: "provisioning_not_enabled",
                    },
                }),
                allowedProvisionModes,
                recommendedProvisionMode,
                ...projectProviderDecisionPresentation(details.ui, providerKind),
            }, input.homeAuthenticationPolicy, input.admission);
            return [decision];
        })
        .sort((a, b) => a.id.localeCompare(b.id));
    const signInService = resolveEffectiveHomeSignInServicePolicy({
        envPolicy: policy.signInService ?? null,
        narrowing: input.homeAuthenticationPolicy.status === "narrowed"
            ? input.homeAuthenticationPolicy.policy.signInService
            : undefined,
        accountDirectoryCapable: resolveAccountDirectoryFeature(env)
            .capabilities?.accountDirectory?.homeDirectory === true,
    });
    const coreIds = new Set(resolveAuthMethodRegistry(env).map((method) => normalizeId(method.id)));
    const coreDecisions = baseDecisions.filter((decision) => coreIds.has(normalizeId(decision.id)));
    const providerDecisions = [
        ...baseDecisions.filter((decision) => !coreIds.has(normalizeId(decision.id))),
        ...managedDecisions,
    ].sort((a, b) => a.id.localeCompare(b.id));
    return {
        effectiveHome: {
            status: "ready",
            decisions: Object.freeze([...coreDecisions, ...providerDecisions]),
            signInService,
        },
        providerDescriptors,
    };
}

/**
 * Resolves the complete current Home authentication decision, including managed providers.
 * Request admission and auth-entry publication consume this owner rather than reconstructing
 * managed availability from catalog rows or deployment feature metadata.
 */
async function resolveEffectiveHomeAuthMethodsForPolicyInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        homeAuthenticationPolicy: HomeAuthenticationPolicyReadV1;
        homeGovernancePolicy?: HomeGovernancePolicyRecord;
        emailDeliveryReady?: boolean;
        nativeEmailProvisionProof?: "verified";
        admission?: Readonly<{ kind: "team_invitation" | "team_provisioned_identity" | "team_jit_identity" }>;
    }>,
    readCapture: TeamAuthenticationReadCapture | undefined,
    includePendingRestart: boolean,
): Promise<HomeAuthenticationAvailabilityCapture & { loginDecisions: HomeLoginDecisions | null }> {
    if (input.homeAuthenticationPolicy.status === "unreadable") {
        return { effectiveHome: { status: "unavailable" }, providerDescriptors: [], loginDecisions: null };
    }

    // The Home policy decides in both directions where the deployment left a key unset (§3.4).
    const env = applyHomeAuthenticationPolicyToEnv(input.env, input.homeAuthenticationPolicy);
    const providerDescriptors = await listProviderDescriptorsInTx(tx, env, HOME_PROVIDER_CONTEXT, input.homeGovernancePolicy, readCapture);
    const project = (env: NodeJS.ProcessEnv) => buildEffectiveHomeAuthMethodsFromDescriptors({
        env,
        homeAuthenticationPolicy: input.homeAuthenticationPolicy,
        providerDescriptors,
        ...(input.nativeEmailProvisionProof === undefined ? {} : { nativeEmailProvisionProof: input.nativeEmailProvisionProof }),
        ...(input.emailDeliveryReady === undefined ? {} : { emailDeliveryReady: input.emailDeliveryReady }),
        ...(input.admission === undefined ? {} : { admission: input.admission }),
    });
    const running = project(env);
    if (!includePendingRestart) return { ...running, loginDecisions: null };

    const afterRestartEnv = projectHomeSignInEnvAfterRestart(input.env, input.homeAuthenticationPolicy);
    const afterRestart = afterRestartEnv
        ? project(applyHomeAuthenticationPolicyToEnv(afterRestartEnv, input.homeAuthenticationPolicy)).effectiveHome
        : null;
    return { ...running, loginDecisions: resolveHomeLoginDecisions(running.effectiveHome, afterRestart) };
}

/** Project authentication configurations from the same Home provider inventory. */
export async function compareHomeAuthenticationPolicyMethodsInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        homeGovernancePolicy: HomeGovernancePolicyRecord;
        prospective: HomeAuthenticationPolicyReadV1;
        /** A prospective certificate configuration leaves the Home provider inventory intact. */
        prospectiveEnv?: NodeJS.ProcessEnv;
        afterRestartEnv: NodeJS.ProcessEnv | undefined;
        refreshProviderInventory?: boolean;
        emailDeliveryReady?: boolean;
    }>,
): Promise<Readonly<{
    current: EffectiveHomeAuthMethodsResult;
    prospectiveAvailability: HomeAuthenticationAvailabilityCapture;
    prospectiveLoginDecisions: HomeLoginDecisions | null;
}>> {
    // Other live settings in the same save can change the provider inventory.
    if (input.refreshProviderInventory) {
        const home = { homeGovernancePolicy: input.homeGovernancePolicy };
        const current = await resolveEffectiveHomeAuthMethodsInTx(tx, { ...home, env: input.env });
        const prospectiveAvailability = await captureHomeAuthenticationAvailabilityInTx(tx, { ...home, env: input.prospectiveEnv ?? input.env });
        const afterRestart = input.afterRestartEnv
            ? await resolveEffectiveHomeAuthMethodsInTx(tx, { ...home, env: input.afterRestartEnv })
            : null;
        return {
            current,
            prospectiveAvailability,
            prospectiveLoginDecisions: resolveHomeLoginDecisions(prospectiveAvailability.effectiveHome, afterRestart),
        };
    }
    // Authentication policy changes method decisions. Provider descriptors are
    // resolved against the same deployment, stored provider policy, and inventory.
    const providerDescriptors = await listProviderDescriptorsInTx(tx, input.env, HOME_PROVIDER_CONTEXT, input.homeGovernancePolicy);
    const project = (env: NodeJS.ProcessEnv, homeAuthenticationPolicy: HomeAuthenticationPolicyReadV1): EffectiveHomeAuthMethodsResult =>
        homeAuthenticationPolicy.status === "unreadable"
            ? { status: "unavailable" }
            : buildEffectiveHomeAuthMethodsFromDescriptors({
                env: applyHomeAuthenticationPolicyToEnv(env, homeAuthenticationPolicy),
                homeAuthenticationPolicy,
                providerDescriptors,
                ...(input.emailDeliveryReady === undefined ? {} : { emailDeliveryReady: input.emailDeliveryReady }),
            }).effectiveHome;
    const prospective = project(input.prospectiveEnv ?? input.env, input.prospective);
    const afterRestart = input.afterRestartEnv ? project(input.afterRestartEnv, input.prospective) : null;
    return {
        current: project(input.env, input.homeGovernancePolicy.authentication),
        prospectiveAvailability: { effectiveHome: prospective, providerDescriptors },
        prospectiveLoginDecisions: resolveHomeLoginDecisions(prospective, afterRestart),
    };
}

export async function captureHomeAuthenticationAvailabilityForWithdrawalInTx(
    tx: Tx,
    input: Parameters<typeof resolveEffectiveHomeAuthMethodsInTx>[1],
): Promise<HomeAuthenticationAvailabilityCapture & { loginDecisions: HomeLoginDecisions | null }> {
    return await captureHomeAuthenticationStateInTx(tx, input, undefined, true);
}

export async function captureHomeAuthenticationAvailabilityInTx(
    tx: Tx,
    input: Parameters<typeof resolveEffectiveHomeAuthMethodsInTx>[1],
    readCapture?: TeamAuthenticationReadCapture,
): Promise<HomeAuthenticationAvailabilityCapture> {
    return await captureHomeAuthenticationStateInTx(tx, input, readCapture, false);
}

async function captureHomeAuthenticationStateInTx(
    tx: Tx,
    input: Parameters<typeof resolveEffectiveHomeAuthMethodsInTx>[1],
    readCapture: TeamAuthenticationReadCapture | undefined,
    includePendingRestart: boolean,
) {
    const home = input.homeGovernancePolicy
        ?? (input.homeAuthenticationPolicyOverride === undefined ? await readHomeGovernancePolicyInTx(tx, readCapture) : undefined);
    const authentication = input.homeAuthenticationPolicyOverride ?? home!.authentication;
    return await resolveEffectiveHomeAuthMethodsForPolicyInTx(tx, {
        env: await readHomeEffectiveEnv({ env: input.env, tx }),
        ...(input.nativeEmailProvisionProof === undefined ? {} : { nativeEmailProvisionProof: input.nativeEmailProvisionProof }),
        ...(input.emailDeliveryReady === undefined ? {} : { emailDeliveryReady: input.emailDeliveryReady }),
        ...(input.admission === undefined ? {} : { admission: input.admission }),
        homeAuthenticationPolicy: authentication,
        ...(home === undefined ? {} : { homeGovernancePolicy: home }),
    }, readCapture, includePendingRestart);
}

/** Resolves the persisted Home policy through the same effective owner. */
export async function resolveEffectiveHomeAuthMethodsInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        emailDeliveryReady?: boolean;
        admission?: Readonly<{ kind: "team_invitation" | "team_provisioned_identity" | "team_jit_identity" }>;
        nativeEmailProvisionProof?: "verified";
        /** Server-owned prospective override used by Home policy validation/projection. */
        homeAuthenticationPolicyOverride?: HomeAuthenticationPolicyReadV1;
        /** Already read by the enclosing transaction, never a cross-request snapshot. */
        homeGovernancePolicy?: HomeGovernancePolicyRecord;
    }>,
): Promise<EffectiveHomeAuthMethodsResult> {
    return (await captureHomeAuthenticationAvailabilityInTx(tx, input)).effectiveHome;
}

type CachedStaticHomeAuthMethodsEntry = Readonly<{
    policyKey: string;
    emailReadyKey: -1 | 0 | 1;
    admissionKey: string;
    snapshot: TrackedEnvSnapshot;
    result: EffectiveHomeAuthMethodsResult;
}>;

const STATIC_HOME_AUTH_METHODS_CACHE_MAX_ENTRIES = 16;
const staticHomeAuthMethodsCache: CachedStaticHomeAuthMethodsEntry[] = [];

export async function resolveEffectiveHomeAuthMethods(
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        emailDeliveryReady?: boolean;
        admission?: Readonly<{ kind: "team_invitation" | "team_provisioned_identity" | "team_jit_identity" }>;
        /** Already captured by the request's Home snapshot, avoiding a duplicate DB read. */
        homeGovernancePolicy?: HomeGovernancePolicyRecord;
    }>,
): Promise<EffectiveHomeAuthMethodsResult> {
    if (input.homeGovernancePolicy !== undefined) {
        const authentication = input.homeGovernancePolicy.authentication;
        if (authentication.status === "unreadable") {
            return { status: "unavailable" };
        }
        const env = applyHomeAuthenticationPolicyToEnv(input.env, authentication);
        // Tracked reads describe the running env. A saved restart value can
        // change certificate provision without changing that env.
        const afterRestartEnv = projectHomeSignInEnvAfterRestart(env, authentication);
        const policyKey = authentication.status === "inherited"
            ? "inherited"
            : JSON.stringify(authentication.policy);
        const emailReadyKey: -1 | 0 | 1 = input.emailDeliveryReady === true
            ? 1
            : input.emailDeliveryReady === false
                ? 0
                : -1;
        const admissionKey = input.admission?.kind ?? "";
        for (let i = 0; afterRestartEnv === undefined && i < staticHomeAuthMethodsCache.length; i += 1) {
            const entry = staticHomeAuthMethodsCache[i]!;
            if (
                entry.policyKey !== policyKey
                || entry.emailReadyKey !== emailReadyKey
                || entry.admissionKey !== admissionKey
                || !matchesTrackedEnvSnapshot(env, entry.snapshot, false)
            ) {
                continue;
            }
            if (i > 0) {
                staticHomeAuthMethodsCache.splice(i, 1);
                staticHomeAuthMethodsCache.unshift(entry);
            }
            return entry.result;
        }
        const tracker = afterRestartEnv === undefined ? createTrackedEnvProxy(env) : undefined;
        const methodEnv = tracker?.proxy ?? env;
        const staticDescriptors = listStaticHomeProviderDescriptorsIfComplete(methodEnv);
        if (staticDescriptors !== null) {
            const effectiveHome = Object.freeze(buildEffectiveHomeAuthMethodsFromDescriptors({
                env: methodEnv,
                homeAuthenticationPolicy: authentication,
                providerDescriptors: staticDescriptors,
                ...(afterRestartEnv === undefined ? {} : { afterRestartEnv }),
                ...(input.emailDeliveryReady === undefined ? {} : { emailDeliveryReady: input.emailDeliveryReady }),
                ...(input.admission === undefined ? {} : { admission: input.admission }),
            }).effectiveHome);
            const snapshot = tracker?.snapshot(false);
            if (snapshot) {
                staticHomeAuthMethodsCache.unshift({
                    policyKey,
                    emailReadyKey,
                    admissionKey,
                    snapshot,
                    result: effectiveHome,
                });
                if (staticHomeAuthMethodsCache.length > STATIC_HOME_AUTH_METHODS_CACHE_MAX_ENTRIES) {
                    staticHomeAuthMethodsCache.length = STATIC_HOME_AUTH_METHODS_CACHE_MAX_ENTRIES;
                }
            }
            return effectiveHome;
        }
    }
    return await inReadSnapshot(async (tx) => await resolveEffectiveHomeAuthMethodsInTx(tx, input));
}

function findHomeAuthMethodDecision(result: EffectiveHomeAuthMethodsResult, methodId: string): EffectiveAuthMethodDecision | undefined {
    if (result.status !== "ready") return undefined;
    const id = normalizeId(methodId);
    return result.decisions.find((decision) => decision.id === id);
}

/** Use an already resolved Home policy for ordinary method admission. */
export function isResolvedHomeAuthMethodActionEnabled(
    result: EffectiveHomeAuthMethodsResult,
    input: Readonly<{ methodId: string; actionId: AuthMethodActionId; mode?: EffectiveAuthMethodAction["mode"] }>,
): boolean {
    return isAuthMethodActionEnabled(findHomeAuthMethodDecision(result, input.methodId), input.actionId, input.mode);
}

/** Ordinary admission may ask several action questions of one request's policy. */
export async function captureOrdinaryHomeAuthMethodActions(input: Readonly<{ env: NodeJS.ProcessEnv; methodId: string }>) {
    const decision = await inReadSnapshot(async tx =>
        findHomeAuthMethodDecision(await resolveEffectiveHomeAuthMethodsInTx(tx, { env: input.env }), input.methodId));
    return (actionId: AuthMethodActionId, mode: EffectiveAuthMethodAction["mode"]) =>
        isAuthMethodActionEnabled(decision, actionId, mode);
}

export async function isEffectiveHomeAuthMethodActionEnabledInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        methodId: string;
        actionId: AuthMethodActionId;
        mode?: EffectiveAuthMethodAction["mode"];
        admission?: HomeAuthMethodAdmissionContext;
        /** Already read by the enclosing transaction or request snapshot. */
        homeGovernancePolicy?: HomeGovernancePolicyRecord;
    }>,
): Promise<boolean> {
    const result = await resolveEffectiveHomeAuthMethodsInTx(tx, {
        env: input.env,
        ...(input.admission ? { admission: input.admission } : {}),
        ...(input.homeGovernancePolicy ? { homeGovernancePolicy: input.homeGovernancePolicy } : {}),
    });
    if (result.status !== "ready") return false;
    const ordinaryEnabled = isResolvedHomeAuthMethodActionEnabled(result, input);
    if (ordinaryEnabled && (!input.admission
        || !("connectionId" in input.admission)
        || input.admission.connectionId === null)) return true;
    const admission = input.admission;
    if (!admission
        || !("providerId" in admission)
        || input.actionId !== "provision"
        || admission.connectionId === null) return false;
    if (normalizeId(admission.providerId) !== normalizeId(input.methodId)) return false;
    const requestedAccountMode = input.mode === "keyed" ? "e2ee" : input.mode === "keyless" ? "plain" : null;
    const governance = input.homeGovernancePolicy ?? await readHomeGovernancePolicyInTx(tx);
    const team = await tx.team.findUnique({
        where: { id: admission.teamId },
        select: { admissionMode: true, archivedAt: true },
    });
    // Connection usability is the lifecycle owner's derived `state`, not a
    // pair of raw enabled flags: a `setting_up` or `needs_attention`
    // connection admitted here is refused again by qualification
    // (`qualifyTeamAuthentication`) and by admission finalization
    // (`teamOAuthAdmission`), which both already read it through this owner.
    // The reader keys on `{teamId, id}`, so it also carries the exact-Team
    // check this gate used to spell out.
    const connectionRead = await readTeamIdentityConnectionInTx(tx, {
        id: admission.connectionId,
        teamId: admission.teamId,
    });
    const runtime = await resolveOAuthRuntimeByIdInTx(tx, input.env, admission.providerId, {
        kind: "team",
        teamId: admission.teamId,
    }, "oauth_finalize");
    if (requestedAccountMode
        && !resolveAllowedAccountProvisionModes(applyHomeAuthenticationPolicyToEnv(input.env, governance.authentication))
            .includes(requestedAccountMode)) {
        return false;
    }
    // The Home's own storage narrowing bounds this admission exactly as it
    // bounds the ordinary path (`applyHomePolicyToAuthMethodDecision`): a Team
    // identity connection admits members, it does not widen the Account
    // protections this Home stores.
    if (requestedAccountMode
        && !isAccountProvisionModePermittedByHomePolicy(governance.authentication, requestedAccountMode)) {
        return false;
    }
    if (!team || team.archivedAt !== null || team.admissionMode !== admission.admissionMode) return false;
    const connection = connectionRead.status === "ready" ? connectionRead.connection : null;
    if (!connection
        || connection.state !== "connected"
        || connection.providerInstanceId !== admission.providerId
        || connection.revision !== admission.connectionRevision
        || !runtime
        || runtime.reference.id !== admission.providerId
        || runtime.reference.context.kind !== "team"
        || runtime.reference.context.teamId !== admission.teamId
        || resolveTeamProviderKindPolicy(governance, connection.providerKind) !== "allowed") {
        return false;
    }
    if (admission.kind === "team_invitation" && admission.providerOrigin !== "team") return false;
    if (admission.kind === "team_jit_identity") {
        return governance.teamProviders.status === "narrowed"
            && governance.teamProviders.policy.teamJitAllowed;
    }
    return true;
}

export async function isEffectiveHomeAuthMethodActionEnabled(
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        methodId: string;
        actionId: AuthMethodActionId;
        mode?: EffectiveAuthMethodAction["mode"];
        admission?: HomeAuthMethodAdmissionContext;
        /** Already captured by the request's Home snapshot, avoiding a duplicate DB read. */
        homeGovernancePolicy?: HomeGovernancePolicyRecord;
    }>,
): Promise<boolean> {
    const hasTeamConnectionAdmission = input.admission !== undefined
        && "connectionId" in input.admission
        && input.admission.connectionId !== null;
    if (input.homeGovernancePolicy !== undefined && !hasTeamConnectionAdmission) {
        const result = await resolveEffectiveHomeAuthMethods({
            env: input.env,
            homeGovernancePolicy: input.homeGovernancePolicy,
            ...(input.admission ? { admission: input.admission } : {}),
        });
        if (result.status !== "ready") return false;
        return isAuthMethodActionEnabled(
            findHomeAuthMethodDecision(result, input.methodId),
            input.actionId,
            input.mode,
        );
    }
    return await inReadSnapshot(async (tx) => await isEffectiveHomeAuthMethodActionEnabledInTx(tx, input));
}
