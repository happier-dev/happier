import type {
    TeamIdentityConnectionCreateInputV1,
    IdentityEligibleProviderV1,
    TeamIdentityConnectionListResultV1,
    TeamIdentityConnectionRefInputV1,
    TeamIdentityConnectionSettingsUpdateInputV1,
    TeamIdentityConnectionRemoveResultV1,
    TeamIdentityConnectionRemovalBlockerV1,
    TeamIdentityConnectionRemovalPreflightV1,
    TeamIdentityConnectionTestConsumeInputV1,
    TeamIdentityConnectionTestConsumeResultV1,
    TeamIdentityConnectionTestStartInputV1,
    TeamIdentityConnectionTestStartResultV1,
    TeamIdentityErrorCodeV1,
} from "@happier-dev/protocol/teams";
import { resolveWorkosConnectionReturnPath, TeamIdentityConnectionExternalReferenceV1Schema, WORKOS_BROKER_ACTIONS } from "@happier-dev/protocol/teams";
import type { BrokerJobV1 } from "@happier-dev/protocol/broker/brokerJobV1";
import { z } from "zod/mini";
import type { HomeIdentityConnectionListResultV1, HomeIdentityConnectionRemovalPreflightV1, HomeIdentityConnectionTestConsumeResultV1 } from "@happier-dev/protocol/home";
import { isDeepStrictEqual } from "node:util";

import { consumeIdentityConnectionTestResultInTx } from "@/app/api/routes/connect/oauthExternal/identityConnectionTestResult";
import { createExternalAuthorizeAttempt } from "@/app/api/routes/connect/oauthExternal/createExternalAuthorizeUrl";
import {
    resolveOAuthRuntimeById,
    resolveRuntimeInTx,
    listEligibleTeamIdentityProvidersInTx,
    readIdentityConnectionAdministrationSnapshotInTx,
    type IdentityConnectionAdministrationSnapshot,
} from "@/app/auth/providers/identityProviderCatalog";
import { oidcConfigurationFailureCode } from "@/app/auth/providers/oidc/oidcConfigurationFailure";
import { resolveTeamAuthenticationPolicyInTx } from "@/app/auth/entry/resolveTeamAuthenticationPolicy";
import { normalizeAuthMethodId } from '@happier-dev/protocol/auth/providers';
import {
    readIdentityProviderInstanceInTx,
    setIdentityProviderInstanceEnabledInTx,
} from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import { resolveManagedGitHubIdentityProviderConnectionDraftInTx } from "@/app/integrations/github/githubManagedIdentityProvider";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import {
    readWorkosBrokerHomeConfiguration,
    resolveWorkosPlatformConfig,
    resolveWorkosPlatformRequestPolicy,
    type WorkosPlatformConfigResolution,
    type WorkosPlatformRequestPolicy,
} from "@/app/integrations/workos/workosPlatform";
import { resolveWorkosBrokerConnection, submitWorkosBrokerLinkPress } from "@/app/integrations/workos/workosBrokerHome";
import { createWorkosAdministrationAdapter } from "@/app/integrations/workos/workosAdministrationAdapter";
import {
    readHomeGovernancePolicyInTx,
    resolveIdentityConnectionProviderKindPolicy,
} from "@/app/home/governance/governancePolicy";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { readDatabaseErrorCode } from "@/storage/transactionErrors";
import {
    createTeamIdentityConnectionInTx,
    deleteTeamIdentityConnectionInTx,
    listTeamIdentityConnectionsInTx,
    readTeamIdentityConnectionInTx,
    recordTeamIdentityConnectionTestInTx,
    removeTeamWorkosSsoConfigurationInTx,
    setTeamIdentityConnectionEnabledInTx,
    updateTeamIdentityConnectionInTx,
    recordTeamIdentityConnectionWorkosObservationInTx,
} from "./teamIdentityConnectionLifecycle";
import type { TeamIdentityConnectionView as LifecycleConnectionView } from "./teamIdentityConnectionLifecycle";
import { isSameProviderContext } from "@/app/auth/providers/providerReference";
import { publishCommittedHomeProviderMutationInTx } from "@/app/home/governance/homeManagedIdentityProviders";
import type { TeamOperationAuthenticationContext } from "../actorContext";
import {
    acquireTeamIdentityConnectionMutationAdmissionInTx,
    authorizeTeamIdentityAdministrationInTx as authorizeIdentityAdministrationPreflightInTx,
    authorizeTeamIdentityConnectionAdministrationInTx as authorizeTeamIdentityAdministrationInTx,
    identityConnectionOwner,
} from "./teamIdentityAdministrationAuthority";
import {
    projectCurrentTeamIdentityConnectionV1InTx,
    projectIdentityConnectionResult,
    readTeamIdentityCurrentnessInputsInTx,
    readTeamsUsingHomeIdentityMethodsInTx,
    type ScopedIdentityConnectionV1 as IdentityConnectionV1,
} from "./teamIdentityConnectionProjection";
import { resolveTeamIdentityConnectionReturnUrl } from "./teamIdentityConnectionUrls";
import { readBrokerOAuthStartErrorCodeV1 } from "@happier-dev/protocol/broker/brokerOAuthV1";
import { readHomeIdentityMethodWithdrawalBlockerInTx, readIdentityProviderLoginImpactInTx } from "./homeIdentityMethodWithdrawal";

import { resolveTeamAdmissionModeApplicabilityInTx } from "./teamAdmissionModeApplicability";
import {
    listBrokerWorkosConnectionCandidates,
    mapWorkosErrorCode,
    missingWorkosConnectionPresentation,
    type WorkosAdministrationDependencies,
} from "./teamWorkosAdministration";

type TeamIdentityConnectionView = LifecycleConnectionView<string | null>;
type IdentityConnectionRemovalPreflightV1 = HomeIdentityConnectionRemovalPreflightV1 | TeamIdentityConnectionRemovalPreflightV1;
type IdentityConnectionTestConsumeResultV1 = HomeIdentityConnectionTestConsumeResultV1 | TeamIdentityConnectionTestConsumeResultV1;
type ScopedInput<T> = Omit<T, "teamId"> & Readonly<{ teamId: string | null }>;

type Result<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: TeamIdentityErrorCodeV1 }>;

class TeamIdentityConnectionMutationAbort extends Error {
    constructor(readonly code: TeamIdentityErrorCodeV1) {
        super(code);
    }
}

export async function preflightTeamIdentityConnectionRemovalForActor(
    input: ScopedInput<TeamIdentityConnectionRefInputV1> & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        env: NodeJS.ProcessEnv;
    }>,
): Promise<Result<IdentityConnectionRemovalPreflightV1>> {
    return await inReadSnapshot(async (tx) => await resolveTeamIdentityConnectionRemovalPreflightInTx(tx, input));
}

/**
 * Removing a WorkOS connection also deletes its provider and the connection at WorkOS, so nothing else may use either.
 * Any other kind loses only this Team's or Home's own binding.
 */
async function isWorkosConnectionUsedElsewhereInTx(tx: Tx, connection: TeamIdentityConnectionView): Promise<boolean> {
    const reference = connection.externalReference;
    if (reference.kind !== "workos_sso") return false;
    const others = await tx.teamIdentityConnection.findMany({
        where: { id: { not: connection.id }, providerInstance: { kind: "workos_sso" } },
        select: { providerInstanceId: true, externalReference: true },
    });
    return others.some((other) => {
        if (other.providerInstanceId === connection.providerInstanceId) return true;
        const parsed = TeamIdentityConnectionExternalReferenceV1Schema.safeParse(other.externalReference);
        return parsed.success && parsed.data.kind === "workos_sso" && reference.organizationId !== null && reference.connectionId !== null
            && parsed.data.organizationId === reference.organizationId && parsed.data.connectionId === reference.connectionId;
    });
}

async function resolveTeamIdentityConnectionRemovalPreflightInTx(
    tx: Tx,
    input: ScopedInput<TeamIdentityConnectionRefInputV1> & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        env: NodeJS.ProcessEnv;
    }>,
): Promise<Result<IdentityConnectionRemovalPreflightV1>> {
    const authority = await authorizeIdentityAdministrationPreflightInTx(tx, input, input.teamId === null ? "mutate" : "view");
    if (!authority.ok) return authority;
    const resolved = await readTeamIdentityConnectionInTx(tx, {
        id: input.connectionId,
        teamId: input.teamId,
    });
    if (resolved.status === "not_found") {
        return { ok: false, error: "identity_connection_not_found" };
    }
    if (resolved.status !== "ready") {
        return { ok: false, error: "identity_connection_invalid" };
    }
    if (resolved.connection.revision !== input.expectedRevision) {
        return { ok: false, error: "identity_connection_conflict" };
    }

    const team = input.teamId === null ? null : await tx.team.findUnique({ where: { id: input.teamId }, select: { authenticationPolicy: true } });
    const loginImpact = await readIdentityProviderLoginImpactInTx(tx, { env: input.env, providerInstanceId: resolved.connection.providerInstanceId });
    const directorySources = await tx.teamDirectorySource.count({ where: { teamIdentityConnectionId: input.connectionId } });
    const externalGroupBindings = await tx.teamExternalGroupBinding.count({ where: { teamIdentityConnectionId: input.connectionId } });
    const managedMemberships = await tx.teamMembershipIdentityConnectionManagement.count({ where: { teamIdentityConnectionId: input.connectionId } });
    if (input.teamId !== null && !team) return { ok: false, error: "team_not_found" };

    const policy = input.teamId !== null && team ? await resolveTeamAuthenticationPolicyInTx(tx, {
        env: input.env,
        teamId: input.teamId,
        policy: team.authenticationPolicy,
    }) : null;
    const blockers: TeamIdentityConnectionRemovalBlockerV1[] = [];
    if (await isWorkosConnectionUsedElsewhereInTx(tx, resolved.connection)) blockers.push("identity_connection_in_use");
    if (input.teamId === null) {
        const providerId = normalizeAuthMethodId(resolved.connection.providerInstanceId);
        const teams = await readTeamsUsingHomeIdentityMethodsInTx(tx, [providerId]);
        if ((teams.get(providerId)?.length ?? 0) > 0) blockers.push("team_authentication_policy_in_use");
    }
    if (policy?.resolution.status === "unavailable") {
        blockers.push("team_authentication_policy_unavailable");
    } else if (
        policy?.resolution.status === "restricted"
        && policy.resolution.choices.some((choice) =>
            choice.reference.kind === "team_connection"
            && choice.reference.connectionId === input.connectionId)
    ) {
        if (!blockers.includes("team_authentication_policy_in_use")) blockers.push("team_authentication_policy_in_use");
    }

    if (loginImpact.homeAuthenticationUnavailable) blockers.push("home_authentication_policy_unavailable");
    if (loginImpact.accountsRequiringAlternateLogin > 0) blockers.push("account_would_lose_login");
    if (resolved.connection.providerKind !== "workos_sso") {
        if (directorySources > 0) blockers.push("directory_source_in_use");
        if (externalGroupBindings > 0) blockers.push("external_group_binding_in_use");
    }

    return {
        ok: true,
        value: projectIdentityConnectionResult(
            await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: resolved.connection }),
            {
                v: 1 as const,
                canRemove: blockers.length === 0,
                impact: {
                    linkedAccounts: loginImpact.linkedAccounts,
                    accountsRequiringAlternateLogin: loginImpact.accountsRequiringAlternateLogin,
                    directorySources,
                    externalGroupBindings,
                    managedMemberships,
                },
                blockers,
            },
        ),
    };
}

function providerConfigurationError(error: unknown): TeamIdentityErrorCodeV1 {
    const code = oidcConfigurationFailureCode(error);
    return code === "oidc_flow_unsupported" ? "identity_connection_invalid" : code;
}

export async function startTeamIdentityConnectionTestForActor(
    input: ScopedInput<TeamIdentityConnectionTestStartInputV1> & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        env: NodeJS.ProcessEnv;
        desktopCallbackScheme?: string;
    }>,
): Promise<Result<TeamIdentityConnectionTestStartResultV1>> {
    const preflight = await inTx(async (tx) => {
        const authority = await authorizeIdentityAdministrationPreflightInTx(tx, input);
        if (!authority.ok) return authority;
        const result = await readTeamIdentityConnectionInTx(tx, {
            id: input.connectionId,
            teamId: input.teamId,
        });
        if (result.status === "not_found") {
            return { ok: false as const, error: "identity_connection_not_found" as const };
        }
        if (result.status !== "ready") {
            return { ok: false as const, error: "identity_connection_invalid" as const };
        }
        if (result.connection.revision !== input.expectedRevision) {
            return { ok: false as const, error: "identity_connection_conflict" as const };
        }
        if (
            result.connection.externalReference.kind === "workos_sso"
            && result.connection.externalReference.connectionId === null
        ) {
            return { ok: false as const, error: "identity_connection_invalid" as const };
        }
        return { ok: true as const, connection: result.connection };
    });
    if (!preflight.ok) return preflight;

    const runtime = await resolveOAuthRuntimeById(
        input.env,
        preflight.connection.providerInstanceId,
        identityConnectionOwner(input.teamId),
        "identity_connection_test",
    );
    if (!runtime) return { ok: false, error: "identity_provider_unavailable" };
    try {
        if (!runtime.provider.brokerSignIn) await runtime.provider.validateConfiguration?.({ env: input.env });
    } catch (error) {
        return { ok: false, error: providerConfigurationError(error) };
    }
    try {
        const homeServerIdentityId = await getOrCreateServerIdentityId(input.env);
        const returnRoute = { homeServerIdentityId, teamId: input.teamId, connectionId: input.connectionId };
        const returnUrl = resolveTeamIdentityConnectionReturnUrl({ env: input.env, ...returnRoute });
        if (!returnUrl) return { ok: false, error: "identity_connection_invalid" };
        const attempt = await createExternalAuthorizeAttempt({
            flow: "connect",
            providerId: runtime.reference.id,
            provider: runtime.provider,
            reference: runtime.reference,
            env: input.env,
            userId: input.actorAccountId,
            purpose: "identity_connection_test",
            connection: {
                id: input.connectionId,
                revision: input.expectedRevision,
            },
            webAppOAuthReturnUrl: returnUrl,
            desktopCallbackScheme: input.desktopCallbackScheme,
            appReturnPath: resolveWorkosConnectionReturnPath(returnRoute),
        });
        return attempt
            ? { ok: true, value: { authorizeUrl: attempt.url, attemptId: attempt.attemptId } }
            : { ok: false, error: "identity_connection_test_invalid" };
    } catch (error) {
        return { ok: false, error: readBrokerOAuthStartErrorCodeV1(error) ?? "identity_provider_unavailable" };
    }
}

/**
 * The Team Authentication overview minus its member sign-in link.
 *
 * The link is composed from the Home's configured application origin and the
 * portable connection carrier, neither of which this transactional service can
 * see. Its route resolves them through the same owner the invitation link uses
 * and completes the wire result there, so there is one link renderer rather
 * than a second origin decision inside the identity transaction.
 */
export type TeamIdentityConnectionListProjectionV1<TeamId extends string | null = string | null> =
    TeamId extends null ? HomeIdentityConnectionListResultV1 : Omit<TeamIdentityConnectionListResultV1, "memberSignInUrl">;

export function listTeamIdentityConnectionsForActor<TeamId extends string | null>(
    input: Partial<TeamOperationAuthenticationContext> & Readonly<{ teamId: TeamId; actorAccountId: string; env: NodeJS.ProcessEnv }>,
): Promise<Result<TeamIdentityConnectionListProjectionV1<TeamId>>>;
export async function listTeamIdentityConnectionsForActor(
    input: Partial<TeamOperationAuthenticationContext> & Readonly<{ teamId: string | null; actorAccountId: string; env: NodeJS.ProcessEnv }>,
): Promise<Result<TeamIdentityConnectionListProjectionV1>> {
    return await inReadSnapshot(async (tx) => {
        const authority = await authorizeTeamIdentityAdministrationInTx(tx, input, "view");
        if (!authority.ok) return authority;
        if (input.teamId === null) {
            return { ok: true, value: await projectListInTx(tx, { ...input, teamId: null }, authority.canMutate) };
        }
        const admitted = await readIdentityConnectionAdministrationSnapshotInTx(tx, { env: input.env, teamId: input.teamId });
        const projection = await projectListInTx(tx, { ...input, teamId: input.teamId }, authority.canMutate, admitted);
        const admissionModeApplicability = await resolveTeamAdmissionModeApplicabilityInTx({ tx, env: input.env, teamId: input.teamId, admitted });
        return { ok: true, value: { ...projection, admissionModeApplicability } };
    });
}

async function projectListInTx<TeamId extends string | null>(
    tx: Tx,
    input: Readonly<{ teamId: TeamId; env: NodeJS.ProcessEnv }>,
    canMutate: boolean,
    admitted?: IdentityConnectionAdministrationSnapshot<TeamId>,
): Promise<Readonly<{ items: IdentityConnectionV1<TeamId>[]; eligibleProviders: IdentityEligibleProviderV1[] }>> {
    const snapshot = admitted ?? await readIdentityConnectionAdministrationSnapshotInTx(tx, input);
    const connections = snapshot.connections;
    const inputs = await readTeamIdentityCurrentnessInputsInTx(tx, {
        env: input.env, teamId: input.teamId,
        homeProviderInstanceIds: connections.map((connection) => connection.providerInstanceId),
        home: snapshot.home,
        runtimeCurrentness: snapshot.runtimeCurrentness,
    });
    const projectedItems: IdentityConnectionV1<TeamId>[] = [];
    for (const connection of connections) {
        projectedItems.push(await projectCurrentTeamIdentityConnectionV1InTx(tx, {
            env: input.env,
            teamId: input.teamId,
            connection,
            inputs,
        }));
    }
    const items = canMutate ? projectedItems : projectedItems.map((item) => ({ ...item, allowedActions: [] }));
    const eligibleProviders = canMutate ? await listEligibleTeamIdentityProvidersInTx(tx, {
        env: input.env,
        teamId: input.teamId,
        connectedProviderInstanceIds: new Set(connections.map((connection) => connection.providerInstanceId)),
    }) : [];
    return { items, eligibleProviders: [...eligibleProviders] };
}

export async function createTeamIdentityConnectionForActor(
    input: ScopedInput<TeamIdentityConnectionCreateInputV1> & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        env: NodeJS.ProcessEnv;
    }>,
): Promise<Result<IdentityConnectionV1>> {
    try {
        return await inTx(async (tx) => {
            const authority = await authorizeTeamIdentityAdministrationInTx(tx, input);
            if (!authority.ok) return authority;
            const home = await readHomeGovernancePolicyInTx(tx);
            const policy = resolveIdentityConnectionProviderKindPolicy(home, identityConnectionOwner(input.teamId), input.externalReference.kind);
            if (policy !== "allowed") return { ok: false, error: "identity_provider_unavailable" };
            const teamProvider = await readIdentityProviderInstanceInTx(tx, {
                id: input.providerInstanceId,
                owner: identityConnectionOwner(input.teamId),
        });
            const disabledTeamGitHubProvider = teamProvider.status === "ready"
                && teamProvider.instance.kind === "github_app_identity"
                && !teamProvider.instance.enabled
                ? teamProvider.instance
                : null;
            if (disabledTeamGitHubProvider) {
                const draft = await resolveManagedGitHubIdentityProviderConnectionDraftInTx(tx, {
                    env: input.env,
                    context: identityConnectionOwner(input.teamId),
                    provider: disabledTeamGitHubProvider,
                });
                if (!draft) return { ok: false, error: "identity_provider_unavailable" };
                if (
                    !isDeepStrictEqual(input.externalReference, draft.externalReference)
                    || !isDeepStrictEqual(input.settings, draft.settings)
                ) return { ok: false, error: "identity_connection_invalid" };
                const enabled = await setIdentityProviderInstanceEnabledInTx(tx, {
                    id: disabledTeamGitHubProvider.id,
                    owner: disabledTeamGitHubProvider.owner,
                    expectedRevision: disabledTeamGitHubProvider.revision,
                    expectedSecurityRevision: disabledTeamGitHubProvider.securityRevision,
                    enabled: true,
                });
                if (enabled.status !== "applied") {
                    throw new TeamIdentityConnectionMutationAbort("identity_provider_unavailable");
                }
            }
            const result = await createTeamIdentityConnectionInTx(tx, {
                teamId: input.teamId,
                providerInstanceId: input.providerInstanceId,
                externalReference: input.externalReference,
                settings: input.settings,
                createdByAccountId: input.actorAccountId,
            });
            if (result.status === "created") {
                let connection = result.connection;
                if (disabledTeamGitHubProvider) {
                    const current = await readTeamIdentityConnectionInTx(tx, {
                        id: result.connection.id,
                        teamId: input.teamId,
                    });
                    if (current.status !== "ready") {
                        throw new TeamIdentityConnectionMutationAbort("identity_connection_invalid");
                    }
                    connection = current.connection;
                }
                await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), connection.providerInstanceId, true, {
                    actorAccountId: input.actorAccountId, action: "identity_provider.update",
                });
                return { ok: true, value: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection }) };
            }
            if (
                result.status === "already_exists"
                && result.connection
                && isDeepStrictEqual(result.connection.externalReference, input.externalReference)
                && isDeepStrictEqual(result.connection.settings, input.settings)
            ) {
                return { ok: true, value: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: result.connection }) };
            }
            throw new TeamIdentityConnectionMutationAbort(
                result.status === "already_exists"
                    ? "identity_connection_conflict"
                    : result.status === "provider_not_available"
                        ? "identity_provider_unavailable"
                        : "identity_connection_invalid",
            );
        }, { isolationLevel: "ReadCommitted" /* Complete exclusive provider admission precedes policy and namespace reads. */ });
    } catch (error) {
        if (error instanceof TeamIdentityConnectionMutationAbort) return { ok: false, error: error.code };
        throw error;
    }
}

export async function updateTeamIdentityConnectionSettingsForActor(
    input: ScopedInput<TeamIdentityConnectionSettingsUpdateInputV1> & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        env: NodeJS.ProcessEnv;
    }>,
): Promise<Result<IdentityConnectionV1>> {
    return await inTx(async (tx) => {
        const authority = await authorizeTeamIdentityAdministrationInTx(tx, input);
        if (!authority.ok) return authority;
        const result = await updateTeamIdentityConnectionInTx(tx, {
            id: input.connectionId,
            teamId: input.teamId,
            expectedRevision: input.expectedRevision,
            settings: input.settings,
        });
        if (result.status !== "applied") return { ok: false, error: mapLifecycleError(result.status) };
        await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), result.connection.providerInstanceId, true, {
            actorAccountId: input.actorAccountId, action: "identity_provider.update",
        });
        return { ok: true, value: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: result.connection }) };
    }, { isolationLevel: "ReadCommitted" /* Exclusive provider admission covers current policy and the connection revision CAS. */ });
}

type WorkosUpstreamObservation =
    | Readonly<{ kind: "not_applicable" }>
    | Readonly<{
        kind: "observed";
        active: boolean;
        presentation: Readonly<{ displayName: string; strategy: string; status: string; lastCheckedAt: Date }>;
    }>
    | Readonly<{ kind: "failed"; error: TeamIdentityErrorCodeV1 }>;

/**
 * Re-enable revalidates the exact upstream WorkOS connection before a new flow
 * is admitted. The binding is immutable, so a connection that was deactivated
 * or deleted in WorkOS while the row was disabled must land on
 * `needs_attention` for the administrator now, not on a failed callback for
 * every member later.
 */
async function observeWorkosUpstreamConnection(
    connection: TeamIdentityConnectionView,
    env: NodeJS.ProcessEnv,
    brokerBacked: boolean,
    dependencies: WorkosAdministrationDependencies,
): Promise<WorkosUpstreamObservation> {
    if (connection.providerKind !== "workos_sso" || connection.externalReference.kind !== "workos_sso") {
        return { kind: "not_applicable" };
    }
    const { organizationId, connectionId } = connection.externalReference;
    if (organizationId === null || connectionId === null) return { kind: "not_applicable" };
    let candidate;
    if (brokerBacked) {
        const listed = await listBrokerWorkosConnectionCandidates(env, connection.teamId, connection.externalReference);
        if (!listed.ok) return { kind: "failed", error: listed.error };
        candidate = listed.value.find((item) => item.connectionId === connectionId);
    } else {
        const requestPolicy = resolveWorkosPlatformRequestPolicy();
        const platform = dependencies.resolvePlatform
            ? dependencies.resolvePlatform(env, requestPolicy)
            : resolveWorkosPlatformConfig(env, {}, requestPolicy);
        if (!platform.available) return { kind: "failed", error: "workos_platform_unavailable" };
        try {
            candidate = await createWorkosAdministrationAdapter(platform.client).getSsoConnection({ organizationId, connectionId });
        } catch (error) {
            return {
                kind: "failed",
                error: error instanceof Error && error.message === "workos_organization_mismatch"
                    ? "workos_organization_mismatch"
                    : "identity_provider_unavailable",
            };
        }
    }
    const lastCheckedAt = (dependencies.now ?? (() => new Date()))();
    return {
        kind: "observed",
        active: candidate?.status.toLowerCase() === "active",
        presentation: candidate ? {
            displayName: candidate.displayName,
            strategy: candidate.strategy,
            status: candidate.status,
            lastCheckedAt,
        } : missingWorkosConnectionPresentation(connection, connectionId, lastCheckedAt),
    };
}

export async function setTeamIdentityConnectionEnabledForActor(
    input: ScopedInput<TeamIdentityConnectionRefInputV1> & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        enabled: boolean;
        env: NodeJS.ProcessEnv;
    }>,
    dependencies: WorkosAdministrationDependencies = {},
): Promise<Result<IdentityConnectionV1>> {
    if (input.enabled) {
        const preflight = await inTx(async (tx) => {
            const authority = await authorizeIdentityAdministrationPreflightInTx(tx, input);
            if (!authority.ok) return authority;
            const resolved = await readTeamIdentityConnectionInTx(tx, {
                id: input.connectionId,
                teamId: input.teamId,
            });
            if (resolved.status === "not_found") {
                return { ok: false as const, error: "identity_connection_not_found" as const };
            }
            if (resolved.status !== "ready") {
                return { ok: false as const, error: "identity_connection_invalid" as const };
            }
            if (resolved.connection.revision !== input.expectedRevision) {
                return { ok: false as const, error: "identity_connection_conflict" as const };
            }
            return { ok: true as const, connection: resolved.connection };
        });
        if (!preflight.ok) return preflight;

        // Broker administration can observe the exact upstream selection before the browser sign-in runtime is available.
        const brokerBacked = preflight.connection.providerKind === "workos_sso" && readWorkosBrokerHomeConfiguration(input.env) !== undefined;
        const runtime = brokerBacked ? null : await resolveOAuthRuntimeById(
            input.env,
            preflight.connection.providerInstanceId,
            identityConnectionOwner(input.teamId),
            "identity_connection_test",
        );
        if (brokerBacked) {
            const reference = preflight.connection.externalReference;
            if (reference.kind !== "workos_sso" || reference.organizationId === null || reference.connectionId === null) {
                return { ok: false, error: "identity_connection_invalid" };
            }
        } else {
            if (!runtime) return { ok: false, error: "identity_provider_unavailable" };
            try {
                await runtime.provider.validateConfiguration?.({ env: input.env });
            } catch (error) {
                return { ok: false, error: providerConfigurationError(error) };
            }
        }
        const upstream = await observeWorkosUpstreamConnection(preflight.connection, input.env, brokerBacked, dependencies);
        if (upstream.kind === "failed") return { ok: false, error: upstream.error };

        try {
            return await inTx(async (tx) => {
                const authority = await authorizeTeamIdentityAdministrationInTx(tx, input);
                if (!authority.ok) return authority;
                if (brokerBacked && resolveIdentityConnectionProviderKindPolicy(
                    await readHomeGovernancePolicyInTx(tx), identityConnectionOwner(input.teamId), "workos_sso",
                ) !== "allowed") return { ok: false, error: "identity_provider_unavailable" };
                let expectedRevision = input.expectedRevision;
                if (upstream.kind === "observed") {
                    // The observation is retained even when it refuses the enable:
                    // that is what puts the row on `needs_attention` with the
                    // upstream evidence the administrator needs.
                    const observed = await recordTeamIdentityConnectionWorkosObservationInTx(tx, {
                        id: input.connectionId,
                        teamId: input.teamId,
                        expectedRevision,
                        presentation: upstream.presentation,
                    });
                    if (observed.status !== "applied") return { ok: false, error: mapLifecycleError(observed.status) };
                    await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), observed.connection.providerInstanceId, true, null);
                    if (!upstream.active) return { ok: false, error: "workos_connection_mismatch" };
                    expectedRevision = observed.connection.revision;
                }
                if (runtime) {
                    const currentRuntime = await resolveRuntimeInTx(tx, {
                        env: input.env,
                        reference: runtime.reference,
                        purpose: "identity_connection_test",
                    });
                    if (!currentRuntime.ok) return { ok: false, error: "identity_provider_unavailable" };
                }
                // A Team's own provider starts as a draft and has no separate switch in
                // the Team: enabling its connection is what puts both into service.
                const provider = await readIdentityProviderInstanceInTx(tx, {
                    id: preflight.connection.providerInstanceId,
                    owner: identityConnectionOwner(input.teamId),
                });
                const activatesProvider = input.teamId !== null && provider.status === "ready" && !provider.instance.enabled;
                if (activatesProvider) {
                    const activated = await setIdentityProviderInstanceEnabledInTx(tx, {
                        id: provider.instance.id,
                        owner: provider.instance.owner,
                        expectedRevision: provider.instance.revision,
                        expectedSecurityRevision: provider.instance.securityRevision,
                        enabled: true,
                    });
                    if (activated.status !== "applied") return { ok: false, error: "identity_provider_unavailable" };
                }
                const result = await setTeamIdentityConnectionEnabledInTx(tx, {
                    id: input.connectionId,
                    teamId: input.teamId,
                    expectedRevision,
                    enabled: true,
                });
                if (result.status !== "applied") {
                    const error = mapLifecycleError(result.status);
                    // Leaves the provider a draft again; without it, a WorkOS observation above is kept.
                    if (activatesProvider) throw new TeamIdentityConnectionMutationAbort(error);
                    return { ok: false, error };
                }
                await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), result.connection.providerInstanceId, true, {
                    actorAccountId: input.actorAccountId, action: "identity_provider.enable",
                });
                return { ok: true, value: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: result.connection }) };
            }, { isolationLevel: "ReadCommitted" /* Exclusive provider admission precedes current runtime checks and observation writes. */ });
        } catch (error) {
            if (error instanceof TeamIdentityConnectionMutationAbort) return { ok: false, error: error.code };
            throw error;
        }
    }

    return await inTx(async (tx) => {
        const authority = await authorizeTeamIdentityAdministrationInTx(tx, input);
        if (!authority.ok) return authority;
        if (input.teamId === null) {
            // A Home connection is a Home identity method; taking it out of
            // service shares the provider's withdrawal decision.
            const resolved = await readTeamIdentityConnectionInTx(tx, { id: input.connectionId, teamId: null });
            if (resolved.status === "ready" && resolved.connection.enabled) {
                const blocker = await readHomeIdentityMethodWithdrawalBlockerInTx(tx, {
                    env: input.env,
                    providerInstanceId: resolved.connection.providerInstanceId,
                });
                if (blocker === "team_authentication_policy_in_use") return { ok: false, error: "identity_connection_policy_in_use" };
                if (blocker !== null) return { ok: false, error: "identity_provider_in_use" };
            }
        }
        const result = await setTeamIdentityConnectionEnabledInTx(tx, {
            id: input.connectionId,
            teamId: input.teamId,
            expectedRevision: input.expectedRevision,
            enabled: input.enabled,
        });
        if (result.status === "applied") {
            await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), result.connection.providerInstanceId, true, {
                actorAccountId: input.actorAccountId, action: "identity_provider.disable",
            });
            return { ok: true, value: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: result.connection }) };
        }
        return { ok: false, error: mapLifecycleError(result.status) };
    }, { isolationLevel: "ReadCommitted" /* Exclusive provider admission precedes the current policy check and revision CAS. */ });
}

export async function removeTeamIdentityConnectionForActor(
    input: ScopedInput<TeamIdentityConnectionRefInputV1> & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        brokerJob?: BrokerJobV1;
        env: NodeJS.ProcessEnv;
    }>,
    dependencies: Readonly<{
        resolvePlatform?: (
            env: NodeJS.ProcessEnv,
            requestPolicy: WorkosPlatformRequestPolicy,
        ) => WorkosPlatformConfigResolution;
    }> = {},
): Promise<Result<TeamIdentityConnectionRemoveResultV1>> {
    type RemovalPreparation =
        | Readonly<{ ok: false; error: TeamIdentityErrorCodeV1 }>
        | Readonly<{
            ok: true;
            kind: "complete";
            value: TeamIdentityConnectionRemoveResultV1;
        }>
        | Readonly<{
            ok: true;
            kind: "workos";
            connection: IdentityConnectionV1;
        }>;
    const prepared = await inTx<RemovalPreparation>(async (tx) => {
        const authority = await authorizeTeamIdentityAdministrationInTx(tx, input);
        if (!authority.ok) return authority;
        const current = await readTeamIdentityConnectionInTx(tx, {
            id: input.connectionId,
            teamId: input.teamId,
        });
        if (current.status === "not_found") {
            return {
                ok: true,
                kind: "complete",
                value: { outcome: "already_absent" },
            };
        }
        if (
            current.status === "ready"
            && current.connection.externalReference.kind === "workos_sso"
            && current.connection.externalReference.connectionId === null
        ) {
            const retainedDirectorySources = await tx.teamDirectorySource.count({ where: { teamIdentityConnectionId: input.connectionId } });
            const retainedExternalGroupBindings = retainedDirectorySources > 0
                ? 0
                : await tx.teamExternalGroupBinding.count({ where: { teamIdentityConnectionId: input.connectionId } });
            if (retainedDirectorySources > 0 || retainedExternalGroupBindings > 0) {
                return {
                    ok: true,
                    kind: "complete",
                    value: { outcome: "already_absent" },
                };
            }
        }
        const preflight = await resolveTeamIdentityConnectionRemovalPreflightInTx(tx, input);
        if (!preflight.ok) return preflight;
        if (!preflight.value.canRemove) {
            return { ok: false, error: "identity_provider_in_use" };
        }
        const connection = preflight.value.connection;
        if (connection.provider.kind === "workos_sso" && connection.externalReference.kind === "workos_sso") {
            if (!connection.enabled) {
                return {
                    ok: true as const,
                    kind: "workos" as const,
                    connection,
                };
            }
            const disabled = await setTeamIdentityConnectionEnabledInTx(tx, {
                id: input.connectionId,
                teamId: input.teamId,
                expectedRevision: input.expectedRevision,
                enabled: false,
            });
            if (disabled.status !== "applied") {
                return { ok: false as const, error: mapLifecycleError(disabled.status) };
            }
            await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), disabled.connection.providerInstanceId, true, {
                actorAccountId: input.actorAccountId, action: "identity_provider.disable",
            });
            return {
                ok: true as const,
                kind: "workos" as const,
                connection: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: disabled.connection }),
            };
        }
        const result = await deleteTeamIdentityConnectionInTx(tx, {
            id: input.connectionId,
            teamId: input.teamId,
            expectedRevision: input.expectedRevision,
        });
        if (result.status === "deleted") {
            await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), connection.provider.id, true, {
                actorAccountId: input.actorAccountId, action: "identity_provider.remove", displayName: connection.provider.displayName,
            });
            return { ok: true as const, kind: "complete" as const, value: { outcome: "removed" as const } };
        }
        if (result.status === "not_found") {
            return { ok: true as const, kind: "complete" as const, value: { outcome: "already_absent" as const } };
        }
        if (result.status === "blocked") return { ok: false as const, error: "identity_provider_in_use" as const };
        return { ok: false as const, error: mapLifecycleError(result.status) };
    }, { isolationLevel: "Serializable" /* Connection removal checks alternate login routes and directory/binding consumers before mutation. */ });
    if (!prepared.ok) return prepared;
    if (prepared.kind === "complete") return { ok: true, value: prepared.value };

    // The first transaction confirmed disablement; a later refusal cannot
    // describe this as a no-effect failure. Existing Remove resumes this binding.
    const pending = (reason?: TeamIdentityErrorCodeV1): Result<TeamIdentityConnectionRemoveResultV1> => ({
        ok: true, value: { outcome: "disabled_pending_completion", ...(reason ? { reason } : {}) },
    });
    const externalReference = prepared.connection.externalReference;
    if (externalReference.kind !== "workos_sso") {
        return pending("identity_connection_invalid");
    }
    if (externalReference.connectionId !== null) {
        if (externalReference.organizationId === null) {
            return pending("identity_connection_invalid");
        }
        if (readWorkosBrokerHomeConfiguration(input.env)) {
            const binding = resolveWorkosBrokerConnection(input.env, input.teamId, externalReference)?.binding;
            if (!binding) return pending("workos_platform_unavailable");
            const outcome = await submitWorkosBrokerLinkPress(
                input.env, binding, input.actorAccountId, WORKOS_BROKER_ACTIONS.deleteConnection,
                { connectionId: externalReference.connectionId }, input.brokerJob,
            );
            if (!outcome) return pending("identity_connection_invalid");
            if (!outcome.ok) return pending(mapWorkosErrorCode(outcome.errorCode));
            const deleted = z.strictObject({ status: z.enum(["deleted", "already_absent"]) }).safeParse(outcome.result);
            if (!deleted.success) return pending("identity_provider_unavailable");
        } else {
            const requestPolicy = resolveWorkosPlatformRequestPolicy();
            const platform = dependencies.resolvePlatform
                ? dependencies.resolvePlatform(input.env, requestPolicy)
                : resolveWorkosPlatformConfig(input.env, {}, requestPolicy);
            if (!platform.available) return pending("workos_platform_unavailable");
            try {
                await createWorkosAdministrationAdapter(platform.client).deleteSsoConnection({
                    organizationId: externalReference.organizationId,
                    connectionId: externalReference.connectionId,
                });
            } catch (error) {
                return pending(error instanceof Error && error.message === "workos_organization_mismatch"
                    ? "workos_organization_mismatch"
                    : "identity_provider_unavailable");
            }
        }
    }

    const completion = await inTx<Result<TeamIdentityConnectionRemoveResultV1>>(async (tx) => {
        await acquireTeamIdentityConnectionMutationAdmissionInTx(tx, input);
        const preflight = await resolveTeamIdentityConnectionRemovalPreflightInTx(tx, {
            ...input,
            expectedRevision: prepared.connection.revision,
        });
        if (!preflight.ok) return preflight;
        if (!preflight.value.canRemove) return { ok: false, error: "identity_provider_in_use" };
        const removed = await removeTeamWorkosSsoConfigurationInTx(tx, {
            id: input.connectionId,
            teamId: input.teamId,
            expectedRevision: prepared.connection.revision,
            organizationId: externalReference.organizationId,
            connectionId: externalReference.connectionId,
        });
        if (removed.status === "removed") {
            await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), prepared.connection.provider.id, true, {
                actorAccountId: input.actorAccountId, action: "identity_provider.remove", displayName: prepared.connection.provider.displayName,
            });
            return { ok: true, value: { outcome: "removed" } };
        }
        if (removed.status === "not_found") return { ok: true, value: { outcome: "already_absent" } };
        return { ok: false, error: mapLifecycleError(removed.status) };
    }, { isolationLevel: "Serializable" /* WorkOS removal rechecks alternate login routes and retained connection consumers. */ }).catch((error: unknown) => {
        if (readDatabaseErrorCode(error) === null) throw error;
        return pending();
    });
    return completion.ok ? completion : pending(completion.error);
}

export async function consumeTeamIdentityConnectionTestForActor(
    input: ScopedInput<TeamIdentityConnectionTestConsumeInputV1> & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        env: NodeJS.ProcessEnv;
    }>,
): Promise<Result<IdentityConnectionTestConsumeResultV1>> {
    return await inTx(async (tx) => {
        const authority = await authorizeTeamIdentityAdministrationInTx(tx, input);
        if (!authority.ok) return authority;
        const result = await consumeIdentityConnectionTestResultInTx(tx, {
            resultHandle: input.resultHandle,
            initiatorAccountId: input.actorAccountId,
        });
        if (!result) return { ok: false, error: "identity_connection_test_invalid" };
        const binding = result.securityBinding;
        if (
            !isSameProviderContext(binding.provider.context, identityConnectionOwner(input.teamId))
            || binding.connection?.id !== input.connectionId
        ) return { ok: false, error: "identity_connection_test_invalid" };
        const connectionBinding = binding.connection;
        if (!connectionBinding) return { ok: false, error: "identity_connection_test_invalid" };
        const connection = await readTeamIdentityConnectionInTx(tx, {
            id: input.connectionId,
            teamId: input.teamId,
        });
        if (
            connection.status !== "ready"
            || connection.connection.revision !== connectionBinding.revision
            || connection.connection.providerInstanceId !== binding.provider.id
        ) return { ok: false, error: "identity_connection_test_invalid" };
        const runtime = await resolveRuntimeInTx(tx, {
            env: input.env,
            reference: binding.provider,
            purpose: "identity_connection_test",
        });
        if (!runtime.ok) return { ok: false, error: "identity_connection_test_invalid" };
        const recorded = await recordTeamIdentityConnectionTestInTx(tx, {
            id: input.connectionId,
            teamId: input.teamId,
            expectedRevision: connectionBinding.revision,
            runtimeFingerprint: binding.provider.runtimeFingerprint,
            testedAt: result.testedAt,
        });
        if (recorded.status === "applied") {
            await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), recorded.connection.providerInstanceId, true, null);
            return {
                ok: true,
                value: projectIdentityConnectionResult(
                    await projectCurrentTeamIdentityConnectionV1InTx(tx, {
                        env: input.env,
                        teamId: input.teamId,
                        connection: recorded.connection,
                    }),
                    result.diagnostics ? { diagnostics: result.diagnostics } : {},
                ),
            };
        }
        return { ok: false, error: "identity_connection_test_invalid" };
    }, { isolationLevel: "ReadCommitted" /* Exclusive provider admission covers the exact runtime check and observation merge. */ });
}

function mapLifecycleError(status: string): TeamIdentityErrorCodeV1 {
    switch (status) {
        case "not_found": return "identity_connection_not_found";
        case "revision_conflict": return "identity_connection_conflict";
        case "policy_in_use": return "identity_connection_policy_in_use";
        case "authentication_policy_unavailable": return "team_authentication_policy_unavailable";
        case "provider_not_available": return "identity_provider_unavailable";
        default: return "identity_connection_invalid";
    }
}
