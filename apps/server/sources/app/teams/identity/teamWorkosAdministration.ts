import { resolveWorkosBrokerConnection, resolveWorkosBrokerSignInReturnUrl, submitWorkosBrokerStandingRead, submitWorkosBrokerLinkPress } from '@/app/integrations/workos/workosBrokerHome';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { BrokerPermissionRefV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { z } from 'zod/mini';
import {
    BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema, BrokerScopedOwnerV1Schema, sameBrokerOwnerV1, type BrokerJobV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { WORKOS_BROKER_ACTIONS, TeamIdentityWorkosConnectionCandidateV1Schema, WorkosBrokerSignInLinkV1Schema, type WorkosBrokerSignInLinkV1, type TeamIdentityWorkosAdminPortalLinkCreateResultV1, type WorkosBrokerPlatformBindingV1 } from '@happier-dev/protocol/teams';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import type {
    TeamIdentityErrorCodeV1,
    TeamIdentityWorkosConnectionCreateInputV1,
    TeamIdentityWorkosReconcileResultV1,
} from "@happier-dev/protocol/teams";
import type { HomeIdentityWorkosReconcileResultV1 } from "@happier-dev/protocol/home";

import {
    createIdentityProviderInstanceInTx,
    readIdentityProviderInstanceInTx,
    setIdentityProviderInstanceEnabledInTx,
} from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import {
    readHomeGovernancePolicyInTx,
    resolveIdentityConnectionProviderKindPolicy,
} from "@/app/home/governance/governancePolicy";
import { createWorkosAdministrationAdapter } from "@/app/integrations/workos/workosAdministrationAdapter";
import {
    readWorkosBrokerHomeConfiguration,
    resolveWorkosPlatformConfig,
    resolveWorkosPlatformRequestPolicy,
    type WorkosPlatformConfigResolution,
    type WorkosPlatformRequestPolicy,
} from "@/app/integrations/workos/workosPlatform";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import {
    createTeamIdentityConnectionInTx,
    readTeamIdentityConnectionInTx,
    recordTeamIdentityConnectionWorkosObservationInTx,
    updateTeamIdentityConnectionInTx,
    type TeamIdentityConnectionView as LifecycleConnectionView,
} from "./teamIdentityConnectionLifecycle";
import { publishCommittedHomeProviderMutationInTx } from "@/app/home/governance/homeManagedIdentityProviders";
import type { TeamOperationAuthenticationContext } from "../actorContext";
import {
    acquireTeamIdentityConnectionMutationAdmissionInTx,
    authorizeTeamIdentityAdministrationInTx as authorizeIdentityAdministrationPreflightInTx,
    authorizeTeamIdentityConnectionAdministrationInTx as authorizeTeamIdentityAdministrationInTx,
    identityConnectionOwner,
} from "./teamIdentityAdministrationAuthority";
import { projectCurrentTeamIdentityConnectionV1InTx, projectIdentityConnectionResult, readHomeWorkosOrganizationIdsInTx, type ScopedIdentityConnectionV1 as IdentityConnectionV1 } from "./teamIdentityConnectionProjection";
import { resolveTeamIdentityConnectionReturnUrl } from "./teamIdentityConnectionUrls";


type TeamIdentityConnectionView = LifecycleConnectionView<string | null>;
type ScopedInput<T> = Omit<T, "teamId"> & Readonly<{ teamId: string | null }>;
type IdentityWorkosReconcileResultV1 = HomeIdentityWorkosReconcileResultV1 | TeamIdentityWorkosReconcileResultV1;

type Result<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: TeamIdentityErrorCodeV1 }>;

export type WorkosAdministrationDependencies = Readonly<{
    resolvePlatform?: (
        env: NodeJS.ProcessEnv,
        requestPolicy: WorkosPlatformRequestPolicy,
    ) => WorkosPlatformConfigResolution;
    resolveServerIdentityId?: (env: NodeJS.ProcessEnv) => Promise<string>;
    now?: () => Date;
}>;

type WorkosConnectionPreflight = Readonly<{
    teamName: string;
    connection: TeamIdentityConnectionView & Readonly<{
        providerKind: "workos_sso";
        externalReference: Extract<TeamIdentityConnectionView["externalReference"], { kind: "workos_sso" }>;
    }>;
}>;

async function preflightWorkosConnectionInTx(
    tx: Tx,
    input: Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        teamId: string | null;
        connectionId: string;
        directorySourceId?: string;
        expectedRevision?: number;
    }>,
): Promise<Result<WorkosConnectionPreflight>> {
    const authority = await authorizeIdentityAdministrationPreflightInTx(tx, input);
    if (!authority.ok) return authority;

    const home = await readHomeGovernancePolicyInTx(tx);
    const resolved = await readTeamIdentityConnectionInTx(tx, { id: input.connectionId, teamId: input.teamId });
    const team = input.teamId === null ? null : await tx.team.findUnique({ where: { id: input.teamId }, select: { name: true } });
    const directorySource = input.teamId !== null && input.directorySourceId
        ? await tx.teamDirectorySource.findFirst({
            where: { id: input.directorySourceId, teamId: input.teamId },
            select: { kind: true, teamIdentityConnectionId: true },
        })
        : null;
    if (input.teamId !== null && !team) return { ok: false, error: "team_not_found" };
    if (resolveIdentityConnectionProviderKindPolicy(home, identityConnectionOwner(input.teamId), "workos_sso") !== "allowed") {
        return { ok: false, error: "team_identity_not_allowed" };
    }
    if (resolved.status === "not_found") return { ok: false, error: "identity_connection_not_found" };
    if (resolved.status !== "ready") return { ok: false, error: "identity_connection_invalid" };
    if (
        resolved.connection.providerKind !== "workos_sso"
        || resolved.connection.externalReference.kind !== "workos_sso"
    ) return { ok: false, error: "identity_connection_invalid" };
    if (
        input.expectedRevision !== undefined
        && resolved.connection.revision !== input.expectedRevision
    ) return { ok: false, error: "identity_connection_conflict" };
    if (input.directorySourceId && (
        directorySource?.kind !== "workos_directory"
        || directorySource.teamIdentityConnectionId !== input.connectionId
    )) return { ok: false, error: "identity_connection_invalid" };
    return {
        ok: true,
        value: {
            teamName: team?.name ?? resolved.connection.providerDisplayName,
            connection: resolved.connection as WorkosConnectionPreflight["connection"],
        },
    };
}

function resolvePlatform(
    env: NodeJS.ProcessEnv,
    dependencies: WorkosAdministrationDependencies,
): Extract<WorkosPlatformConfigResolution, { available: true }> | null {
    const requestPolicy = resolveWorkosPlatformRequestPolicy();
    const platform = dependencies.resolvePlatform
        ? dependencies.resolvePlatform(env, requestPolicy)
        : resolveWorkosPlatformConfig(env, {}, requestPolicy);
    return platform.available ? platform : null;
}

export async function createTeamWorkosConnection(
    input: ScopedInput<TeamIdentityWorkosConnectionCreateInputV1> & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        env: NodeJS.ProcessEnv;
    }>,
    dependencies: WorkosAdministrationDependencies = {},
): Promise<Result<IdentityConnectionV1>> {
    return await inTx(async (tx) => {
        const unboundProvider = await tx.identityProviderInstance.findFirst({
            where: { ownerTeamId: input.teamId, kind: "workos_sso", connections: { none: {} } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { id: true },
        });
        const recheckAdmission = await acquireTeamIdentityConnectionMutationAdmissionInTx(tx, {
            ...input, providerInstanceId: unboundProvider?.id,
        });
        const authority = await authorizeTeamIdentityAdministrationInTx(tx, input);
        if (!authority.ok) return authority;
        const home = await readHomeGovernancePolicyInTx(tx);
        const team = input.teamId === null ? null : await tx.team.findUnique({ where: { id: input.teamId }, select: { name: true, updatedAt: true } });
        if (input.teamId !== null && !team) return { ok: false, error: "team_not_found" };
        if (resolveIdentityConnectionProviderKindPolicy(home, identityConnectionOwner(input.teamId), "workos_sso") !== "allowed") {
            return { ok: false, error: "team_identity_not_allowed" };
        }
        const broker = readWorkosBrokerHomeConfiguration(input.env);
        if (broker ? !broker.binding : !resolvePlatform(input.env, dependencies)) {
            return { ok: false, error: "workos_platform_unavailable" };
        }

        // Keep the existing authoritative Team row fence after complete Account
        // admission, then read the current draft census below that fence.
        if (team && input.teamId !== null) {
            await tx.team.update({
                where: { id: input.teamId },
                data: { updatedAt: team.updatedAt },
                select: { id: true },
            });
        }
        await recheckAdmission();
        // Home creators hold the complete exclusive Home audience while reading
        // the same draft predicate.
        if (input.teamId === null && !input.displayName?.trim()) {
            return { ok: false, error: "identity_connection_invalid" };
        }
        // A still-draft WorkOS connection is the one setup in progress, so a replay
        // returns it. Once a connection's namespace is activated (enabled or an
        // identity was issued) it is immutable; recovering from a replaced or
        // deleted upstream connection creates a new provider instance and Team
        // connection beside it, and the old one keeps its identities until an
        // administrator removes it (teams-lane-03/03 §6.3(7)). No relink job.
        const existingConnections = await tx.teamIdentityConnection.findMany({
            where: {
                teamId: input.teamId,
                providerInstance: { kind: "workos_sso" },
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { id: true, firstEnabledAt: true, providerInstanceId: true },
        });
        const unenabledProviderIds = [...new Set(
            existingConnections
                .filter((candidate) => candidate.firstEnabledAt === null)
                .map((candidate) => candidate.providerInstanceId),
        )];
        const activatedProviders = new Set<string>();
        for (const chunk of portableQueryChunks({ values: unenabledProviderIds, bindingsPerValue: 1 })) {
            const rows = await tx.accountIdentity.findMany({
                where: { provider: { in: [...chunk] } },
                distinct: ["provider"],
                select: { provider: true },
            });
            for (const row of rows) activatedProviders.add(row.provider);
        }
        for (const candidate of existingConnections) {
            if (candidate.firstEnabledAt !== null || activatedProviders.has(candidate.providerInstanceId)) continue;
            const draft = await readTeamIdentityConnectionInTx(tx, { id: candidate.id, teamId: input.teamId });
            return draft.status === "ready"
                ? { ok: true, value: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: draft.connection }) }
                : { ok: false, error: "identity_connection_invalid" };
        }

        // Each Team connection owns exactly one provider instance (unique per
        // Team). Reuse only a Team-owned WorkOS instance no connection carries.
        // The candidate was selected before admission. Another creator may have
        // bound and activated it while this caller waited; only a still-unbound
        // provider can be reused for the new draft namespace.
        const reusableProvider = unboundProvider ? await tx.identityProviderInstance.findFirst({
            where: { id: unboundProvider.id, connections: { none: {} } }, select: { id: true },
        }) : null;
        const provider = reusableProvider
            ? await readIdentityProviderInstanceInTx(tx, {
                id: reusableProvider.id,
                owner: identityConnectionOwner(input.teamId),
            })
            : await createIdentityProviderInstanceInTx(tx, {
                env: input.env,
                owner: identityConnectionOwner(input.teamId),
                kind: "workos_sso",
                displayName: input.displayName?.trim() || `${team!.name} SSO`,
                config: { v: 1, kind: "workos_sso" },
                secrets: null,
                createdByAccountId: input.actorAccountId,
            });
        if (provider.status !== "ready" && provider.status !== "created") {
            return { ok: false, error: "identity_connection_invalid" };
        }
        let providerInstance = provider.instance;
        if (!providerInstance.enabled) {
            const enabled = await setIdentityProviderInstanceEnabledInTx(tx, {
                id: providerInstance.id,
                owner: identityConnectionOwner(input.teamId),
                expectedRevision: providerInstance.revision,
                expectedSecurityRevision: providerInstance.securityRevision,
                enabled: true,
            });
            if (enabled.status !== "applied") {
                return { ok: false, error: "identity_connection_invalid" };
            }
            providerInstance = enabled.instance;
        }
        const created = await createTeamIdentityConnectionInTx(tx, {
            teamId: input.teamId,
            providerInstanceId: providerInstance.id,
            externalReference: {
                v: 1,
                kind: "workos_sso",
                organizationId: null,
                connectionId: null,
            },
            settings: { v: 1, kind: "workos_sso" },
            createdByAccountId: input.actorAccountId,
        });
        if (created.status === "created") {
            await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), created.connection.providerInstanceId, true, {
                actorAccountId: input.actorAccountId, action: "identity_provider.create",
            });
            return { ok: true, value: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: created.connection }) };
        }
        if (created.status === "already_exists" && created.connection) {
            return { ok: true, value: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: created.connection }) };
        }
        return { ok: false, error: "identity_connection_invalid" };
    }, { isolationLevel: "ReadCommitted" /* Exclusive owner admission, current draft census and candidate recheck serialize creation. */ });
}

function mapConnectionMutationError(status: string): TeamIdentityErrorCodeV1 {
    switch (status) {
        case "not_found": return "identity_connection_not_found";
        case "revision_conflict": return "identity_connection_conflict";
        case "immutable_external_identity": return "workos_connection_mismatch";
        case "provider_not_available": return "identity_provider_unavailable";
        default: return "identity_connection_invalid";
    }
}

function mapWorkosError(error: unknown): TeamIdentityErrorCodeV1 {
    return mapWorkosErrorCode(error instanceof Error ? error.message : "");
}

export function mapWorkosErrorCode(code: string): TeamIdentityErrorCodeV1 {
    if (code === 'workos_organization_mismatch' || code === 'workos_organization_link_required'
        || code === 'workos_platform_unavailable') return code;
    if (code === "workos_connection_mismatch" || code === "workos_connection_link_required") return "workos_connection_mismatch";
    return "identity_provider_unavailable";
}

export async function createTeamWorkosAdminPortalLink(
    input: Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        teamId: string | null;
        connectionId: string;
        directorySourceId?: string;
        intent: "sso" | "dsync";
        brokerJob?: BrokerJobV1;
        env: NodeJS.ProcessEnv;
    }>,
    dependencies: WorkosAdministrationDependencies = {},
): Promise<Result<TeamIdentityWorkosAdminPortalLinkCreateResultV1>> {
    const preflight = await inTx(async (tx) => {
        const result = await preflightWorkosConnectionInTx(tx, input);
        const organizationId = result.ok ? result.value.connection.externalReference.organizationId : null;
        if (input.teamId === null || organizationId === null || !(await readHomeWorkosOrganizationIdsInTx(tx)).has(organizationId)) return result;
        const home = await authorizeIdentityAdministrationPreflightInTx(tx, { ...input, teamId: null });
        return home.ok ? result : home;
    });
    if (!preflight.ok) return preflight;
    if (input.teamId === null && input.intent !== "sso") return { ok: false, error: "identity_connection_invalid" };
    const initialConnectionRevision = preflight.value.connection.revision;
    const broker = readWorkosBrokerHomeConfiguration(input.env);
    if (broker) {
        if (!broker.binding || !input.brokerJob) return { ok: false, error: 'workos_platform_unavailable' };
        return openBrokerWorkosAdminPortal({ ...input, brokerJob: input.brokerJob }, preflight.value, broker.binding);
    }
    const platform = resolvePlatform(input.env, dependencies);
    if (!platform) return { ok: false, error: "workos_platform_unavailable" };

    const homeServerIdentityId = await (
        dependencies.resolveServerIdentityId ?? getOrCreateServerIdentityId
    )(input.env);
    const returnUrl = resolveTeamIdentityConnectionReturnUrl({
        env: input.env,
        homeServerIdentityId,
        teamId: input.teamId,
        connectionId: input.connectionId,
        purpose: 'workos_admin_portal',
        ...(input.intent === 'dsync' ? { directory: { sourceId: input.directorySourceId } } : {}),
    });
    if (!returnUrl) return { ok: false, error: "identity_connection_invalid" };
    const adapter = createWorkosAdministrationAdapter(platform.client);
    const initialOrganizationId = preflight.value.connection.externalReference.organizationId;
    let organizationId = initialOrganizationId;
    if (organizationId === null) {
        let organization: Readonly<{ id: string; name: string }>;
        try {
            organization = await adapter.ensureOrganization({
                homeServerIdentityId,
                teamId: input.teamId,
                teamName: preflight.value.teamName,
            });
        } catch (error) {
            return { ok: false, error: mapWorkosError(error) };
        }
        organizationId = organization.id;
    }

    const portalOrganizationId = organizationId;
    let url: string;
    try {
        url = await adapter.createAdminPortalLink({
            organizationId: portalOrganizationId,
            intent: input.intent,
            returnUrl,
        });
    } catch (error) {
        return { ok: false, error: mapWorkosError(error) };
    }
    // The upstream organization has a stable external id and idempotency key.
    // Publish its local binding only once WorkOS produced the requested link.
    if (initialOrganizationId === null) {
        const persisted = await inTx(async (tx) => {
            await acquireTeamIdentityConnectionMutationAdmissionInTx(tx, input);
            const current = await preflightWorkosConnectionInTx(tx, {
                ...input,
                expectedRevision: initialConnectionRevision,
            });
            if (!current.ok) return current;
            if (current.value.connection.externalReference.organizationId !== null) {
                return current;
            }
            const updated = await updateTeamIdentityConnectionInTx(tx, {
                id: input.connectionId,
                teamId: input.teamId,
                expectedRevision: current.value.connection.revision,
                externalReference: {
                    ...current.value.connection.externalReference,
                    organizationId: portalOrganizationId,
                },
            });
            if (updated.status === "applied") {
                await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), updated.connection.providerInstanceId, true, {
                    actorAccountId: input.actorAccountId, action: "identity_provider.update",
                });
            }
            return updated.status === "applied"
                ? { ok: true as const, value: { ...current.value, connection: updated.connection as WorkosConnectionPreflight["connection"] } }
                : { ok: false as const, error: mapConnectionMutationError(updated.status) };
        }, { isolationLevel: "ReadCommitted" /* Exclusive provider admission precedes the fresh preflight and revision CAS. */ });
        if (!persisted.ok) return persisted;
    }
    return { ok: true, value: { url } };
}

type WorkosPortalInput = Parameters<typeof createTeamWorkosAdminPortalLink>[0];

async function openBrokerWorkosAdminPortal(
    input: WorkosPortalInput & { brokerJob: BrokerJobV1 },
    preflight: WorkosConnectionPreflight,
    binding: WorkosBrokerPlatformBindingV1,
): Promise<Result<TeamIdentityWorkosAdminPortalLinkCreateResultV1>> {
    const { brokerJob: job } = input;
    const { request } = job.press;
    const stored = preflight.connection.externalReference;
    const link = stored.brokerOrganization;
    if (stored.organizationId !== null && (!link || link.operatorEntryDigest !== binding.entryDigest)) {
        return { ok: false, error: 'workos_organization_mismatch' };
    }
    const owner = identityConnectionOwner(input.teamId);
    const continuingOrganization = link && link.setupOperationId !== request.operationId ? link : undefined;
    const expectedAction = continuingOrganization ? WORKOS_BROKER_ACTIONS.createOrganizationPortal
        : input.teamId === null ? WORKOS_BROKER_ACTIONS.setupHome : WORKOS_BROKER_ACTIONS.createTeamOrganization;
    const control = z.object({
        owner: BrokerScopedOwnerV1Schema, intent: z.enum(['sso', 'dsync']),
        setupOperationId: z.optional(z.uuid()), organizationId: z.optional(z.string()),
    }).safeParse(job.input);
    const entryDigest = request.entries[0]?.entryDigest;
    if (!control.success || !sameBrokerOwnerV1(control.data.owner, owner) || control.data.intent !== input.intent
        || request.requester.accountId !== input.actorAccountId || request.schedulePermission
        || request.homeId !== binding.homeId || request.brokerId !== binding.brokerId
        || request.entries.length !== 1 || !entryDigest || request.actionId !== expectedAction
        || (input.teamId === null && entryDigest !== binding.entryDigest)
        || (link && entryDigest !== link.entryDigest)
        || (continuingOrganization && (control.data.setupOperationId !== continuingOrganization.setupOperationId
            || control.data.organizationId !== continuingOrganization.organizationId))) {
        return { ok: false, error: 'identity_connection_invalid' };
    }
    const outcome = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, job, BrokerJobSuccessV1Schema,
        new AbortController().signal, input.env);
    if (!outcome.ok) return { ok: false, error: mapWorkosError(new Error(outcome.errorCode)) };
    const portal = z.object({
        portal: z.string().check(z.minLength(1)),
        organizationId: z.optional(z.string().check(z.minLength(1))),
        operatorEntryDigest: z.optional(z.string()),
        entryDigest: z.optional(z.string()),
        permission: z.optional(BrokerPermissionRefV1Schema),
    }).safeParse(outcome.result);
    if (!portal.success) return { ok: false, error: 'identity_connection_invalid' };
    if (!link) {
        const { organizationId } = portal.data;
        if (!organizationId || portal.data.entryDigest !== entryDigest
            || (input.teamId !== null && (!portal.data.permission || portal.data.operatorEntryDigest !== binding.entryDigest))) {
            return { ok: false, error: 'workos_organization_mismatch' };
        }
        const persisted = await inTx(async tx => {
            await acquireTeamIdentityConnectionMutationAdmissionInTx(tx, input);
            const current = await preflightWorkosConnectionInTx(tx, input);
            if (!current.ok) return current;
            const connected = current.value.connection;
            const installed = connected.externalReference.brokerOrganization;
            if (installed?.setupOperationId === request.operationId && installed.organizationId === organizationId
                && installed.entryDigest === entryDigest) return { ok: true as const };
            if (connected.revision !== preflight.connection.revision || connected.externalReference.organizationId !== null) {
                return { ok: false as const, error: 'identity_connection_conflict' as const };
            }
            const updated = await updateTeamIdentityConnectionInTx(tx, {
                id: input.connectionId, teamId: input.teamId, expectedRevision: connected.revision,
                externalReference: {
                    ...connected.externalReference, organizationId,
                    brokerOrganization: {
                        setupOperationId: request.operationId, organizationId, entryDigest, operatorEntryDigest: binding.entryDigest,
                        ...(portal.data.permission ? { permission: portal.data.permission } : {}),
                    },
                },
            });
            if (updated.status !== 'applied') return { ok: false as const, error: mapConnectionMutationError(updated.status) };
            await publishCommittedHomeProviderMutationInTx(tx, owner, updated.connection.providerInstanceId, true, {
                actorAccountId: input.actorAccountId, action: 'identity_provider.update',
            });
            return { ok: true as const };
        }, { isolationLevel: 'ReadCommitted' });
        if (!persisted.ok) return persisted;
    }
    return { ok: true, value: { sealedAnswer: portal.data.portal } };
}

async function recordWorkosCandidateInTx(
    tx: Tx,
    input: Readonly<{
        preflight: WorkosConnectionPreflight;
        candidate: Readonly<{
            connectionId: string;
            displayName: string;
            strategy: string;
            status: string;
        }>;
        brokerSignIn?: WorkosBrokerSignInLinkV1;
        now: Date;
        env: NodeJS.ProcessEnv;
    }>,
): Promise<Result<IdentityConnectionV1>> {
    let connection = input.preflight.connection;
    if (connection.externalReference.connectionId !== input.candidate.connectionId
        || (input.brokerSignIn && !sameStrictJsonValue(connection.externalReference.brokerSignIn ?? null, input.brokerSignIn))) {
        // Whether the exact connection may still change is the connection
        // lifecycle's decision, not a second rule here: it refuses the write once
        // the binding has been enabled or an AccountIdentity was issued under this
        // provider namespace, and permits an admin to correct a draft choice before
        // then. Reconcile never reaches this branch with a different connection
        // because it narrows its candidates to the existing selection first.
        const updated = await updateTeamIdentityConnectionInTx(tx, {
            id: connection.id,
            teamId: connection.teamId,
            expectedRevision: connection.revision,
            externalReference: {
                ...connection.externalReference,
                connectionId: input.candidate.connectionId,
                ...(input.brokerSignIn ? { brokerSignIn: input.brokerSignIn } : {}),
            },
        });
        if (updated.status !== "applied") {
            return { ok: false, error: mapConnectionMutationError(updated.status) };
        }
        connection = updated.connection as WorkosConnectionPreflight["connection"];
    }
    const observed = await recordTeamIdentityConnectionWorkosObservationInTx(tx, {
        id: connection.id,
        teamId: connection.teamId,
        expectedRevision: connection.revision,
        presentation: {
            displayName: input.candidate.displayName,
            strategy: input.candidate.strategy,
            status: input.candidate.status,
            lastCheckedAt: input.now,
        },
    });
    return observed.status === "applied"
        ? {
            ok: true,
            value: await projectCurrentTeamIdentityConnectionV1InTx(tx, {
                env: input.env,
                teamId: connection.teamId,
                connection: observed.connection,
            }),
        }
        : { ok: false, error: mapConnectionMutationError(observed.status) };
}

export async function listBrokerWorkosConnectionCandidates(
    env: NodeJS.ProcessEnv,
    teamId: string | null,
    reference: TeamIdentityConnectionView["externalReference"],
) {
    const binding = resolveWorkosBrokerConnection(env, teamId, reference)?.binding;
    if (!binding) return { ok: false as const, error: "workos_platform_unavailable" as const };
    const outcome = await submitWorkosBrokerStandingRead(env, binding, WORKOS_BROKER_ACTIONS.listConnections);
    if (!outcome.ok) return { ok: false as const, error: mapWorkosErrorCode(outcome.errorCode) };
    const parsed = z.strictObject({ connections: z.array(TeamIdentityWorkosConnectionCandidateV1Schema) }).safeParse(outcome.result);
    return parsed.success
        ? { ok: true as const, value: parsed.data.connections }
        : { ok: false as const, error: "identity_provider_unavailable" as const };
}

export function missingWorkosConnectionPresentation(connection: TeamIdentityConnectionView, connectionId: string, lastCheckedAt: Date) {
    const previous = connection.lastObservation?.kind === "workos_sso" ? connection.lastObservation.presentation : null;
    return {
        displayName: previous?.displayName ?? connectionId,
        strategy: previous?.strategy ?? "unknown",
        status: "missing",
        lastCheckedAt,
    };
}

export async function reconcileTeamWorkosConnection(
    input: Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        teamId: string | null;
        connectionId: string;
        expectedRevision: number;
        env: NodeJS.ProcessEnv;
    }>,
    dependencies: WorkosAdministrationDependencies = {},
): Promise<Result<IdentityWorkosReconcileResultV1>> {
    const preflight = await inTx((tx) => preflightWorkosConnectionInTx(tx, input));
    if (!preflight.ok) return preflight;
    const organizationId = preflight.value.connection.externalReference.organizationId;
    if (organizationId === null) return { ok: false, error: "identity_connection_invalid" };
    const broker = readWorkosBrokerHomeConfiguration(input.env);
    let listedCandidates;
    if (broker) {
        const listed = await listBrokerWorkosConnectionCandidates(input.env, input.teamId, preflight.value.connection.externalReference);
        if (!listed.ok) return listed;
        listedCandidates = listed.value;
    } else {
        const platform = resolvePlatform(input.env, dependencies);
        if (!platform) return { ok: false, error: "workos_platform_unavailable" };
        try {
            listedCandidates = await createWorkosAdministrationAdapter(platform.client).listSsoConnections(organizationId);
        } catch (error) {
            return { ok: false, error: mapWorkosError(error) };
        }
    }

    // An exact selection belongs to the immutable provider namespace: once chosen it is only
    // re-observed or reported missing. Other connections appearing or the selected one
    // disappearing upstream must never reopen selection or move existing AccountIdentity rows
    // to a different IdP. Narrowing the candidate set to the selection is what enforces that,
    // so every branch below reads one list rather than re-deriving the selection.
    const selectedConnectionId = preflight.value.connection.externalReference.connectionId;
    const selectedCandidate = selectedConnectionId === null
        ? null
        : listedCandidates.find((candidate) => candidate.connectionId === selectedConnectionId) ?? null;
    const candidates = selectedConnectionId === null
        ? listedCandidates.filter((candidate) => candidate.status.toLowerCase() === "active")
        : selectedCandidate === null
            ? []
            : [selectedCandidate];

    const requiresSignedSelection = broker && !preflight.value.connection.externalReference.brokerSignIn;
    if (candidates.length > 0 && (requiresSignedSelection || (selectedConnectionId === null && candidates.length > 1))) {
        return {
            ok: true,
            value: projectIdentityConnectionResult(
                await inReadSnapshot((tx) => projectCurrentTeamIdentityConnectionV1InTx(tx, {
                    env: input.env,
                    teamId: input.teamId,
                    connection: preflight.value.connection,
                })),
                { outcome: "selection_required" as const, candidates },
            ),
        };
    }
    if (candidates.length === 0) {
        const observed = await inTx(async (tx) => {
            await acquireTeamIdentityConnectionMutationAdmissionInTx(tx, input);
            const current = await preflightWorkosConnectionInTx(tx, input);
            if (!current.ok) return current;

            // Once selected, the WorkOS connection is part of the immutable provider
            // namespace. Upstream disappearance is repair state, never permission to
            // reinterpret existing AccountIdentity rows under a different connection.
            const expectedRevision = input.expectedRevision;
            const externalReference = current.value.connection.externalReference;
            const result = await recordTeamIdentityConnectionWorkosObservationInTx(tx, {
                id: input.connectionId,
                teamId: input.teamId,
                expectedRevision,
                presentation: externalReference.connectionId === null
                    ? null
                    : missingWorkosConnectionPresentation(current.value.connection, externalReference.connectionId, (dependencies.now ?? (() => new Date()))()),
            });
            if (result.status === "applied") {
                await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), result.connection.providerInstanceId, true, null);
            }
            return result.status === "applied"
                ? { ok: true as const, value: await projectCurrentTeamIdentityConnectionV1InTx(tx, { env: input.env, teamId: input.teamId, connection: result.connection }) }
                : { ok: false as const, error: mapConnectionMutationError(result.status) };
        }, { isolationLevel: "ReadCommitted" /* Exclusive provider admission serializes observation JSON merges without a revision advance. */ });
        if (!observed.ok) return observed;
        return {
            ok: true,
            value: preflight.value.connection.externalReference.connectionId === null
                ? projectIdentityConnectionResult(observed.value, { outcome: "setting_up" as const })
                : projectIdentityConnectionResult(observed.value, { outcome: "needs_attention" as const }),
        };
    }

    const now = (dependencies.now ?? (() => new Date()))();
    const recorded = await inTx(async (tx) => {
        await acquireTeamIdentityConnectionMutationAdmissionInTx(tx, input);
        const current = await preflightWorkosConnectionInTx(tx, input);
        if (!current.ok) return current;
        const result = await recordWorkosCandidateInTx(tx, {
            preflight: current.value,
            candidate: candidates[0]!,
            now,
            env: input.env,
        });
        if (result.ok) await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), result.value.provider.id, true, {
            actorAccountId: input.actorAccountId, action: "identity_provider.update",
        });
        return result;
    }, { isolationLevel: "ReadCommitted" /* Exclusive provider admission precedes fresh candidate and policy reads. */ });
    if (!recorded.ok) return recorded;
    return {
        ok: true,
        value: candidates[0]!.status.toLowerCase() === "active"
            ? projectIdentityConnectionResult(recorded.value, { outcome: "connected" as const })
            : projectIdentityConnectionResult(recorded.value, { outcome: "needs_attention" as const }),
    };
}

export async function setTeamWorkosConnection(
    input: Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        teamId: string | null;
        connectionId: string;
        expectedRevision: number;
        workosConnectionId: string;
        brokerJob?: BrokerJobV1;
        env: NodeJS.ProcessEnv;
    }>,
    dependencies: WorkosAdministrationDependencies = {},
): Promise<Result<IdentityConnectionV1>> {
    const preflight = await inTx((tx) => preflightWorkosConnectionInTx(tx, input));
    if (!preflight.ok) return preflight;
    const organizationId = preflight.value.connection.externalReference.organizationId;
    if (organizationId === null) return { ok: false, error: "identity_connection_invalid" };
    const broker = readWorkosBrokerHomeConfiguration(input.env);
    let candidate;
    let brokerSignIn: WorkosBrokerSignInLinkV1 | undefined;
    if (broker) {
        const binding = resolveWorkosBrokerConnection(input.env, input.teamId, preflight.value.connection.externalReference)?.binding;
        if (!binding) return { ok: false, error: 'workos_platform_unavailable' };
        const job = input.brokerJob;
        const signIn = job && z.object({ signIn: WorkosBrokerSignInLinkV1Schema }).safeParse(job.input);
        if (!signIn?.success || !resolveWorkosBrokerSignInReturnUrl(input.env, preflight.value.connection.providerInstanceId)) {
            return { ok: false, error: 'identity_connection_invalid' };
        }
        const outcome = await submitWorkosBrokerLinkPress(input.env, binding, input.actorAccountId,
            WORKOS_BROKER_ACTIONS.bindConnection, { connectionId: input.workosConnectionId, signIn: signIn.data.signIn }, job);
        if (!outcome) return { ok: false, error: 'identity_connection_invalid' };
        if (!outcome.ok) return { ok: false, error: mapWorkosError(new Error(outcome.errorCode)) };
        const parsed = z.strictObject({
            kind: z.literal('workos-sso-connection'), entryDigest: z.literal(binding.permit.entryDigest),
            organizationId: z.literal(organizationId), connectionId: z.literal(input.workosConnectionId),
            candidate: TeamIdentityWorkosConnectionCandidateV1Schema, signIn: WorkosBrokerSignInLinkV1Schema,
        }).safeParse(outcome.result);
        if (!parsed.success || parsed.data.candidate.connectionId !== input.workosConnectionId
            || !sameStrictJsonValue(parsed.data.signIn, signIn.data.signIn)) {
            return { ok: false, error: 'workos_connection_mismatch' };
        }
        candidate = parsed.data.candidate;
        brokerSignIn = parsed.data.signIn;
    } else {
        const platform = resolvePlatform(input.env, dependencies);
        if (!platform) return { ok: false, error: "workos_platform_unavailable" };
        try {
            candidate = await createWorkosAdministrationAdapter(platform.client).getSsoConnection({
                organizationId,
                connectionId: input.workosConnectionId,
            });
        } catch (error) {
            return { ok: false, error: mapWorkosError(error) };
        }
    }
    if (candidate.status.toLowerCase() !== "active") {
        return { ok: false, error: "workos_connection_mismatch" };
    }
    const now = (dependencies.now ?? (() => new Date()))();
    return await inTx(async (tx) => {
        await acquireTeamIdentityConnectionMutationAdmissionInTx(tx, input);
        const current = await preflightWorkosConnectionInTx(tx, input);
        if (!current.ok) return current;
        const result = await recordWorkosCandidateInTx(tx, {
            preflight: current.value,
            candidate,
            brokerSignIn,
            now,
            env: input.env,
        });
        if (result.ok) await publishCommittedHomeProviderMutationInTx(tx, identityConnectionOwner(input.teamId), result.value.provider.id, true, {
            actorAccountId: input.actorAccountId, action: "identity_provider.update",
        });
        return result;
    }, { isolationLevel: "ReadCommitted" /* Exclusive provider admission precedes the fresh preflight and namespace revision CAS. */ });
}
