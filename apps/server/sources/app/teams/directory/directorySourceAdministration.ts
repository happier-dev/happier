import { z } from 'zod/mini';
import { WORKOS_BROKER_ACTIONS, type WorkosBrokerConnectionV1 } from '@happier-dev/protocol/teams';
import { resolveWorkosBrokerConnection, submitWorkosBrokerLinkPress, submitWorkosBrokerStandingRead } from '@/app/integrations/workos/workosBrokerHome';
import { readHomeConfigEnvInTx } from '@/app/home/settings/homeSettings';
import type { WorkosDirectoryBrokerBinding } from '@/app/integrations/workos/workosDirectoryAdapter';
import type {
    TeamDirectoryGroupPageV1,
    TeamDirectoryGroupsListInputV1,
    TeamDirectoryPeopleListInputV1,
    TeamDirectoryPeoplePageV1,
    TeamDirectorySafeErrorCodeV1,
    TeamDirectorySourceCreateInputV1,
    TeamDirectorySourcePageV1,
    TeamDirectorySourceRemovalPreflightV1,
    TeamDirectorySourceRemoveResultV1,
    TeamDirectorySourceSetupListInputV1,
    TeamDirectorySourceSetupOptionsV1,
    TeamDirectorySourceSummaryV1,
    TeamDirectorySourceSyncResultV1,
    TeamDirectorySourcesListInputV1,
    TeamErrorCodeV1,
    TeamIdentityErrorCodeV1,
} from "@happier-dev/protocol/teams";
import { resolveStoredGitHubDirectoryReadinessBatch } from "@/app/integrations/github/githubManagedDirectory";
import { readHomeGovernancePolicyInTx } from "@/app/home/governance/governancePolicy";
import {
    TEAM_DIRECTORY_GROUP_CURSOR_MAX_LENGTH_V1,
    decodeTeamKeysetCursorV1,
    encodeTeamKeysetCursorV1,
    readTeamKeysetIdV1,
    readTeamKeysetTextV1,
    readTeamKeysetTimeV1,
} from "@happier-dev/protocol/teams";

import { readTeamArtifactCustodyLossInTx } from "@/app/artifacts/artifactTeamCustody";
import { readPrivateDeploymentBrokerOrigin } from "@/app/deployments/privateBroker/submitPrivateBrokerOperation";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";
import { resolveTeamWorkosConnectionRuntimeInTx } from "@/app/auth/providers/workos/teamWorkosConnectionRuntime";
import {
    readWorkosBrokerHomeConfiguration,
    resolveWorkosPlatformRequestPolicy,
    type WorkosPlatformConfigResolution,
    type WorkosPlatformRequestPolicy,
} from "@/app/integrations/workos/workosPlatform";
import { acquireTeamMutationLockInTx, type TeamOperationAuthenticationContext } from "../actorContext";
import { acquireTeamMutationAccountAdmissionInTx } from "../memberships/sessionAccessEffects";
import { authorizeTeamIdentityAdministrationInTx } from "../identity/teamIdentityAdministrationAuthority";
import { readHomeWorkosOrganizationReferencesInTx } from "../identity/teamIdentityConnectionLifecycle";
import { readHomeWorkosOrganizationIdsInTx, readWorkosOrganizationId } from "../identity/teamIdentityConnectionProjection";
import { publishTeamChangedInTx } from "../teamChanges";
import { acquireExternalSourceAccountAdmissionInTx } from "../memberships/externalFacts";
import { projectTeamDirectorySourceSummary } from "./directorySourceProjection";
import {
    createDirectorySourceInTx,
    readDirectorySourceRepairRefusalInTx,
    removeDirectorySourceInTx,
    requestDirectorySourceSyncInTx,
} from "./directorySourceService";
import { deriveWorkosDirectoryExternalSourceKey } from "./directorySourceBinding";
import { requestEnterpriseIdentitySyncNudge } from "./runtime/directorySyncWake";
import {
    isDirectorySourceKindAllowedInTx,
    isDirectorySourceProjectionComplete,
    readAllowedDirectorySourceKindsWithPolicyInTx,
} from "./directorySourcePolicy";
import { projectTeamGroupNameForRecipient } from "../groups/privateLabels";

type WorkosSetupDirectory = Readonly<{
    id: string;
    name: string;
    organizationId?: string;
    state: string;
}>;

type WorkosSetupDirectoryPage = Readonly<{
    data: readonly WorkosSetupDirectory[];
    listMetadata: Readonly<{ after?: string | null }>;
}>;

type DirectorySourceSetupCursor =
    | Readonly<{ phase: "workos"; connectionId: string; after: string | null }>
    | Readonly<{ phase: "github"; organizationLogin: string | null; installationId: string | null }>;

type WorkosSetupConnectionRuntime = Readonly<{
    connectionId: string;
    organizationId: string;
    workosBroker?: WorkosBrokerConnectionV1;
    listDirectories: (input: Readonly<{
        organizationId: string;
        limit: number;
        after?: string;
    }>) => Promise<unknown>;
}>;

function isWorkosSetupDirectoryPage(value: unknown): value is WorkosSetupDirectoryPage {
    if (typeof value !== "object" || value === null || !("data" in value) || !("listMetadata" in value)) return false;
    if (!Array.isArray(value.data) || typeof value.listMetadata !== "object" || value.listMetadata === null) return false;
    if (
        "after" in value.listMetadata
        && value.listMetadata.after !== undefined
        && value.listMetadata.after !== null
        && typeof value.listMetadata.after !== "string"
    ) return false;
    return value.data.every((entry) => (
        typeof entry === "object"
        && entry !== null
        && "id" in entry && typeof entry.id === "string" && entry.id.length > 0
        && "name" in entry && typeof entry.name === "string" && entry.name.trim().length > 0
        && "state" in entry && typeof entry.state === "string"
        && (!("organizationId" in entry) || entry.organizationId === undefined || typeof entry.organizationId === "string")
    ));
}

function decodeDirectorySourceSetupCursor(
    value: string,
    queryKey: string,
): DirectorySourceSetupCursor | null {
    const decoded = decodeTeamKeysetCursorV1(value, queryKey);
    if (decoded.status !== "ok") return null;
    const phase = readTeamKeysetTextV1(decoded.parts[0]);
    if (phase === "workos" && decoded.parts.length === 3) {
        const connectionId = readTeamKeysetIdV1(decoded.parts[1]);
        const after = readTeamKeysetTextV1(decoded.parts[2]);
        return connectionId !== null && after !== null
            ? { phase, connectionId, after: after.length > 0 ? after : null }
            : null;
    }
    if (phase === "github") {
        if (decoded.parts.length === 1) {
            return { phase, organizationLogin: null, installationId: null };
        }
        if (decoded.parts.length === 3) {
            const organizationLogin = readTeamKeysetTextV1(decoded.parts[1]);
            const installationId = readTeamKeysetIdV1(decoded.parts[2]);
            return organizationLogin !== null && installationId !== null
                ? { phase, organizationLogin, installationId }
                : null;
        }
    }
    return null;
}

function encodeWorkosSetupCursor(input: Readonly<{
    queryKey: string;
    connectionId: string;
    after: string | null;
}>): string {
    return encodeTeamKeysetCursorV1({
        queryKey: input.queryKey,
        parts: ["workos", input.connectionId, input.after ?? ""],
    });
}

function encodeGitHubSetupCursor(input: Readonly<{
    queryKey: string;
    organizationLogin?: string;
    installationId?: string;
}>): string {
    return encodeTeamKeysetCursorV1({
        queryKey: input.queryKey,
        parts: input.organizationLogin !== undefined && input.installationId !== undefined
            ? ["github", input.organizationLogin, input.installationId]
            : ["github"],
    });
}

/**
 * Lists server-verified source choices for setup without exposing organization
 * ids or accepting client-entered provider ids. Eligibility remains owned by
 * the existing Home policy, Team authority, WorkOS runtime, and GitHub owner
 * predicates that the create path also consumes.
 */
export async function listDirectorySourceSetupOptionsForActor(
    input: TeamDirectorySourceSetupListInputV1 & Partial<TeamOperationAuthenticationContext> & Readonly<{
        actorAccountId: string;
        env: NodeJS.ProcessEnv;
    }>,
    dependencies: Readonly<{
        resolveWorkosPlatform?: (
            env: NodeJS.ProcessEnv,
            requestPolicy?: WorkosPlatformRequestPolicy,
        ) => WorkosPlatformConfigResolution;
    }> = {},
): Promise<DirectoryAdministrationResult<TeamDirectorySourceSetupOptionsV1>> {
    const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
    const query = input.query?.trim().toLowerCase() ?? "";
    const queryKey = `directory-source-setup:${input.teamId}:${query}`;
    const preflight = await inReadSnapshot(async (tx) => {
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input, "view");
        if (!authorized.ok) return authorized;
        const { allowedKinds, policy: home } = await readAllowedDirectorySourceKindsWithPolicyInTx(tx, [
            "workos_directory",
            "github_organization",
        ]);
        const workosAllowed = allowedKinds.includes("workos_directory");
        const githubAllowed = allowedKinds.includes("github_organization");
        // The connection's own `enabled` flag governs SSO sign-in only. The
        // directory purpose needs the same-Team WorkOS organization carrier
        // and an enabled provider instance; `resolveTeamWorkosConnectionRuntimeInTx`
        // remains the owner of that decision and rejects anything else.
        const connections = workosAllowed ? await tx.teamIdentityConnection.findMany({
            where: {
                teamId: input.teamId,
                providerInstance: { kind: "workos_sso", enabled: true },
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { id: true },
        }) : [];
        const isBrokerSetup = connections.length > 0 && readWorkosBrokerHomeConfiguration(input.env)?.binding;
        const homeWorkosOrganizations = isBrokerSetup ? await readHomeWorkosOrganizationReferencesInTx(tx) : undefined;
        const homeAuthority = homeWorkosOrganizations?.length
            ? await authorizeTeamIdentityAdministrationInTx(tx, { ...input, teamId: null }, "view") : undefined;
        return {
            ok: true as const,
            value: { workosAllowed, githubAllowed, connections, home, homeWorkosOrganizations,
                canBindHome: homeAuthority?.ok === true && homeAuthority.canMutate },
        };
    });
    if (!preflight.ok) return preflight;
    const cursor = input.cursor
        ? decodeDirectorySourceSetupCursor(input.cursor, queryKey)
        : null;
    if (input.cursor && cursor === null) {
        return { ok: false, error: "invalid_team_cursor" };
    }
    if (cursor?.phase === "workos" && !preflight.value.workosAllowed) {
        return { ok: false, error: "invalid_team_cursor" };
    }
    if (cursor?.phase === "github" && !preflight.value.githubAllowed) {
        return { ok: false, error: "invalid_team_cursor" };
    }

    if (cursor?.phase !== "github" && preflight.value.workosAllowed) {
        // One organization is represented by its first stable Team connection.
        // This keeps the provider's directory identity canonical even when two
        // connection rows refer to the same WorkOS organization.
        const runtimesByOrganization = new Map<string, WorkosSetupConnectionRuntime>();
        for (const connection of preflight.value.connections) {
            const runtime = await inReadSnapshot(async (tx) => await resolveTeamWorkosConnectionRuntimeInTx(tx, {
                env: input.env,
                teamId: input.teamId,
                connectionId: connection.id,
                purpose: "directory",
                homeWorkosOrganizations: preflight.value.homeWorkosOrganizations,
                requestPolicy: resolveWorkosPlatformRequestPolicy(),
            }, dependencies.resolveWorkosPlatform
                ? { resolvePlatform: dependencies.resolveWorkosPlatform }
                : undefined));
            if (runtime.status === "not_configured") continue;
            if (runtime.status !== "ready") return { ok: false, error: "directory_sync_unavailable" };
            const organizationId = runtime.connection.externalReference.organizationId;
            if (!runtimesByOrganization.has(organizationId)) {
                const platform = runtime.platform;
                if (platform.mode === "broker") {
                    const broker = runtime.directoryBroker;
                    if (!broker) return { ok: false, error: "directory_sync_unavailable" };
                    const binding = broker.binding;
                    if (binding.permit.owner.kind === "home" && !preflight.value.canBindHome) continue;
                    runtimesByOrganization.set(organizationId, {
                        connectionId: connection.id, organizationId, workosBroker: broker.projection,
                        listDirectories: async ({ limit, after }) => {
                            const result = await submitWorkosBrokerStandingRead(input.env ?? process.env, binding,
                                WORKOS_BROKER_ACTIONS.listDirectories, { limit, ...(after ? { after } : {}) });
                            if (!result.ok) throw new Error(result.errorCode);
                            return result.result;
                        },
                    });
                } else {
                    runtimesByOrganization.set(organizationId, {
                        connectionId: connection.id, organizationId,
                        listDirectories: request => platform.client.directorySync.listDirectories(request),
                    });
                }
            }
        }
        const workosRuntimes = [...runtimesByOrganization.values()];
        const runtimeIndex = cursor?.phase === "workos"
            ? workosRuntimes.findIndex((runtime) => runtime.connectionId === cursor.connectionId)
            : 0;
        if (cursor?.phase === "workos" && runtimeIndex < 0) {
            return { ok: false, error: "invalid_team_cursor" };
        }
        const runtime = workosRuntimes[runtimeIndex];
        if (runtime) {
            const after = cursor?.phase === "workos" ? cursor.after : null;
            let page: unknown;
            try {
                page = await runtime.listDirectories({
                    organizationId: runtime.organizationId,
                    limit,
                    ...(after ? { after } : {}),
                });
            } catch {
                return { ok: false, error: "directory_sync_unavailable" };
            }
            if (!isWorkosSetupDirectoryPage(page) || page.data.length > limit) {
                return { ok: false, error: "directory_sync_unavailable" };
            }
            const nextAfter = page.listMetadata.after ?? null;
            if (nextAfter !== null && nextAfter === after) {
                return { ok: false, error: "directory_sync_unavailable" };
            }
            const candidatesByExternalSourceKey = new Map<
                string,
                TeamDirectorySourceSetupOptionsV1["items"][number]
            >();
            for (const directory of page.data) {
                if (
                    directory.state !== "active"
                    || directory.organizationId !== runtime.organizationId
                    || (query.length > 0 && !directory.name.toLowerCase().includes(query))
                ) continue;
                const externalSourceKey = deriveWorkosDirectoryExternalSourceKey({
                    organizationId: runtime.organizationId,
                    directoryId: directory.id,
                });
                if (!candidatesByExternalSourceKey.has(externalSourceKey)) {
                    candidatesByExternalSourceKey.set(externalSourceKey, {
                        kind: "workos_directory",
                        displayName: directory.name.trim(),
                        teamIdentityConnectionId: runtime.connectionId,
                        workosDirectoryId: directory.id,
                        ...(runtime.workosBroker ? { workosBroker: runtime.workosBroker } : {}),
                    });
                }
            }
            const candidateKeys = [...candidatesByExternalSourceKey.keys()];
            const existingKeys = candidateKeys.length > 0
                ? new Set((await inReadSnapshot(async (tx) => await tx.teamDirectorySource.findMany({
                    where: {
                        teamId: input.teamId,
                        kind: "workos_directory",
                        externalSourceKey: { in: candidateKeys },
                    },
                    select: { externalSourceKey: true },
                }))).map((source) => source.externalSourceKey))
                : new Set<string>();
            const items = [...candidatesByExternalSourceKey.entries()]
                .filter(([externalSourceKey]) => !existingKeys.has(externalSourceKey))
                .map(([, option]) => option);
            const nextRuntime = workosRuntimes[runtimeIndex + 1];
            const nextCursor = nextAfter !== null
                ? encodeWorkosSetupCursor({ queryKey, connectionId: runtime.connectionId, after: nextAfter })
                : nextRuntime
                    ? encodeWorkosSetupCursor({ queryKey, connectionId: nextRuntime.connectionId, after: null })
                    : preflight.value.githubAllowed
                        ? encodeGitHubSetupCursor({ queryKey })
                        : null;
            return {
                ok: true,
                value: { v: 1, items, nextCursor, complete: nextCursor === null },
            };
        }
    }

    if (!preflight.value.githubAllowed) {
        return { ok: true, value: { v: 1, items: [], nextCursor: null, complete: true } };
    }
    const githubCursor = cursor?.phase === "github" ? cursor : null;
    const githubRows = await inReadSnapshot(async (tx) => await tx.gitHubAppInstallation.findMany({
        where: {
            state: "verified",
            suspendedAt: null,
            registration: {
                state: "verified",
                OR: [{ ownerTeamId: null }, { ownerTeamId: input.teamId }],
            },
            directorySources: { none: {} },
            ...(githubCursor?.organizationLogin && githubCursor.installationId ? {
                OR: [
                    { githubOrganizationLogin: { gt: githubCursor.organizationLogin } },
                    {
                        githubOrganizationLogin: githubCursor.organizationLogin,
                        id: { gt: githubCursor.installationId },
                    },
                ],
            } : {}),
        },
        orderBy: [{ githubOrganizationLogin: "asc" }, { id: "asc" }],
        take: limit + 1,
        select: {
            id: true,
            state: true,
            suspendedAt: true,
            verifiedPermissions: true,
            githubOrganizationLogin: true,
            registration: { select: {
                id: true,
                ownerTeamId: true,
                state: true,
                githubHost: true,
                config: true,
                encryptedSecrets: true,
                securityRevision: true,
            } },
        },
    }));
    const scannedRows = githubRows.slice(0, limit);
    const readiness = resolveStoredGitHubDirectoryReadinessBatch(scannedRows.map(installation => ({
        key: installation.id,
        teamId: input.teamId,
        home: preflight.value.home,
        installation: {
            ...installation,
            registration: {
                ...installation.registration,
                encryptedSecrets: Uint8Array.from(installation.registration.encryptedSecrets),
            },
        },
    })));
    const items = scannedRows.flatMap((installation) => {
        if (!readiness.get(installation.id)?.ok || (query.length > 0 && !installation.githubOrganizationLogin.toLowerCase().includes(query))) {
            return [];
        }
        return [{
            kind: "github_organization" as const,
            displayName: installation.githubOrganizationLogin,
            githubAppInstallationId: installation.id,
        }];
    });
    const lastScanned = scannedRows.at(-1);
    const nextCursor = githubRows.length > limit && lastScanned
        ? encodeGitHubSetupCursor({
            queryKey,
            organizationLogin: lastScanned.githubOrganizationLogin,
            installationId: lastScanned.id,
        })
        : null;
    return {
        ok: true,
        value: { v: 1, items, nextCursor, complete: nextCursor === null },
    };
}

const DEFAULT_PAGE_LIMIT = 50;

type DirectoryAdministrationError =
    | TeamErrorCodeV1
    | TeamDirectorySafeErrorCodeV1
    | Extract<TeamIdentityErrorCodeV1, "team_identity_not_allowed" | "home_forbidden">;
type DirectoryAdministrationResult<T> =
    | Readonly<{ ok: true; value: T }>
    | Readonly<{ ok: false; error: DirectoryAdministrationError }>;

const sourceProjectionSelect = {
    id: true,
    teamId: true,
    kind: true,
    state: true,
    displayName: true,
    teamIdentityConnectionId: true,
    identityConnection: { select: { externalReference: true } },
    activeReconcileRunId: true,
    activeReconcileStartedAt: true,
    lastAttemptAt: true,
    lastSuccessAt: true,
    lastFullReconcileAt: true,
    lastErrorCode: true,
    consecutiveFailureCount: true,
    retryNotBefore: true,
} as const;

async function authorizeDirectoryAdministrationInTx(
    tx: Tx,
    input: Partial<TeamOperationAuthenticationContext> & Readonly<{ teamId: string; actorAccountId: string }>,
    operation: "view" | "mutate" = "mutate",
): Promise<DirectoryAdministrationResult<null>> {
    const authority = await authorizeTeamIdentityAdministrationInTx(tx, input, operation);
    return authority.ok ? { ok: true, value: null } : authority;
}

type ProjectedSourceRow = Parameters<typeof projectTeamDirectorySourceSummary>[0]["source"]
    & Readonly<{ identityConnection: Readonly<{ externalReference: unknown }> | null }>;

/** The WorkOS setup connection is left out where the Home signs in with that organization: its page isn't the Team's to open. */
async function projectSourcesInTx(tx: Tx, sources: readonly ProjectedSourceRow[], now?: Date): Promise<TeamDirectorySourceSummaryV1[]> {
    const hasWorkosSources = sources.some((source) => source.kind === "workos_directory");
    const homeOrganizationIds = hasWorkosSources ? await readHomeWorkosOrganizationIdsInTx(tx) : new Set<string>();
    const env = hasWorkosSources && readPrivateDeploymentBrokerOrigin(process.env)
        ? await readHomeConfigEnvInTx(tx) : undefined;
    return sources.map((source) => {
        const organizationId = readWorkosOrganizationId(source.identityConnection?.externalReference);
        const usesHomeOrganization = organizationId !== null && homeOrganizationIds.has(organizationId);
        const summary = projectTeamDirectorySourceSummary({ source: usesHomeOrganization ? { ...source, teamIdentityConnectionId: null } : source, now });
        const workosBroker = env && source.kind === "workos_directory" && !usesHomeOrganization
            ? resolveWorkosBrokerConnection(env, source.teamId, source.identityConnection?.externalReference)?.projection : undefined;
        return workosBroker ? { ...summary, workosBroker } : summary;
    });
}

async function projectSourceInTx(tx: Tx, source: ProjectedSourceRow, now?: Date): Promise<TeamDirectorySourceSummaryV1> {
    return (await projectSourcesInTx(tx, [source], now))[0];
}

async function readDirectorySourceRemovalImpactInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; sourceId: string }>,
): Promise<TeamDirectorySourceRemoveResultV1["impact"]> {
    const sourceOwnedMembership = { provisionedIdentity: { is: { directorySourceId: input.sourceId } } };
    const sourceContribution = { binding: { directorySourceId: input.sourceId } };
    // Count at the relation owner: a source can manage an entire Team, so its
    // membership ids and contribution rosters must not become query parameters
    // or be transferred merely to calculate the confirmation's six numbers.
    const teamMembershipsRemoved = await tx.teamProvisionedIdentity.count({
        where: { directorySourceId: input.sourceId, teamMembershipId: { not: null } },
    });
    const directoryCreatedGroupsRetained = await tx.teamExternalGroupBinding.count({
        where: { directorySourceId: input.sourceId, bindingMode: "directory_created" },
    });
    const nativeMembershipsPreserved = await tx.teamProvisionedIdentity.count({
        where: {
            directorySourceId: input.sourceId,
            boundAccountId: { not: null },
            teamMembershipId: null,
            boundAccount: { teamMemberships: { some: { teamId: input.teamId } } },
        },
    });
    const groupContributionsRemoved = await tx.teamGroupMembershipExternalContribution.count({
        where: { OR: [sourceContribution, { membership: { teamMembership: sourceOwnedMembership } }] },
    });
    const ownedParentGroupMembershipsRemoved = await tx.teamGroupMembership.count({
        where: { teamMembership: sourceOwnedMembership },
    });
    const sourceOnlyEffectiveMembershipsRemoved = await tx.teamGroupMembership.count({
        where: {
            NOT: { teamMembership: sourceOwnedMembership },
            nativeContribution: false,
            externalContributions: {
                some: sourceContribution,
                // A connection-owned binding has NULL directorySourceId.
                // Explicitly exclude it: SQL NOT equality in `every`
                // otherwise misses NULL and overstates removal impact.
                none: { binding: { OR: [
                    { directorySourceId: null },
                    { directorySourceId: { not: input.sourceId } },
                ] } },
            },
        },
    });
    const nativeGroupContributionsPreserved = await tx.teamGroupMembership.count({
        where: {
            NOT: { teamMembership: sourceOwnedMembership },
            nativeContribution: true,
            externalContributions: { some: sourceContribution },
        },
    });
    return {
        teamMembershipsRemoved,
        groupMembershipsRemoved: ownedParentGroupMembershipsRemoved + sourceOnlyEffectiveMembershipsRemoved,
        groupContributionsRemoved,
        directoryCreatedGroupsRetained,
        nativeMembershipsPreserved,
        nativeGroupContributionsPreserved,
    };
}

export async function listDirectorySourcesForActor(
    input: TeamDirectorySourcesListInputV1 & Partial<TeamOperationAuthenticationContext> & Readonly<{ actorAccountId: string; now?: Date }>,
): Promise<DirectoryAdministrationResult<TeamDirectorySourcePageV1>> {
    return await inReadSnapshot(async (tx) => {
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input, "view");
        if (!authorized.ok) return authorized;
        const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
        const queryKey = `directory-sources:${input.teamId}`;
        let cursor: Readonly<{ createdAt: Date; id: string }> | null = null;
        if (input.cursor) {
            const decoded = decodeTeamKeysetCursorV1(input.cursor, queryKey);
            const time = decoded.status === "ok" ? readTeamKeysetTimeV1(decoded.parts[0]) : null;
            const id = decoded.status === "ok" ? readTeamKeysetIdV1(decoded.parts[1]) : null;
            if (time === null || id === null) return { ok: false, error: "invalid_team_cursor" };
            cursor = { createdAt: new Date(time), id };
        }
        const rows = await tx.teamDirectorySource.findMany({
            where: {
                teamId: input.teamId,
                ...(cursor ? {
                    OR: [
                        { createdAt: { gt: cursor.createdAt } },
                        { createdAt: cursor.createdAt, id: { gt: cursor.id } },
                    ],
                } : {}),
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: limit + 1,
            select: { ...sourceProjectionSelect, createdAt: true },
        });
        const pageRows = rows.slice(0, limit);
        const last = pageRows.at(-1);
        return {
            ok: true,
            value: {
                items: await projectSourcesInTx(tx, pageRows, input.now),
                nextCursor: rows.length > limit && last
                    ? encodeTeamKeysetCursorV1({ queryKey, parts: [last.createdAt.getTime(), last.id] })
                    : null,
            },
        };
    });
}

export async function getDirectorySourceForActor(input: Partial<TeamOperationAuthenticationContext> & Readonly<{
    teamId: string;
    sourceId: string;
    actorAccountId: string;
    now?: Date;
}>): Promise<DirectoryAdministrationResult<TeamDirectorySourceSummaryV1>> {
    return await inReadSnapshot(async (tx) => {
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input, "view");
        if (!authorized.ok) return authorized;
        const source = await tx.teamDirectorySource.findFirst({
            where: { id: input.sourceId, teamId: input.teamId },
            select: sourceProjectionSelect,
        });
        return source
            ? { ok: true, value: await projectSourceInTx(tx, source, input.now) }
            : { ok: false, error: "directory_source_not_found" };
    });
}

export async function listDirectoryPeopleForActor(
    input: TeamDirectoryPeopleListInputV1 & Partial<TeamOperationAuthenticationContext> & Readonly<{ actorAccountId: string }>,
): Promise<DirectoryAdministrationResult<TeamDirectoryPeoplePageV1>> {
    return await inReadSnapshot(async (tx) => {
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input, "view");
        if (!authorized.ok) return authorized;
        const source = await tx.teamDirectorySource.findFirst({
            where: { id: input.sourceId, teamId: input.teamId },
            select: { id: true, displayName: true },
        });
        if (!source) return { ok: false, error: "directory_source_not_found" } as const;
        const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
        const queryKey = `directory-people:${input.teamId}:${input.sourceId}`;
        let cursor: Readonly<{ createdAt: Date; id: string }> | null = null;
        if (input.cursor) {
            const decoded = decodeTeamKeysetCursorV1(input.cursor, queryKey);
            const time = decoded.status === "ok" ? readTeamKeysetTimeV1(decoded.parts[0]) : null;
            const id = decoded.status === "ok" ? readTeamKeysetIdV1(decoded.parts[1]) : null;
            if (time === null || id === null) return { ok: false, error: "invalid_team_cursor" };
            cursor = { createdAt: new Date(time), id };
        }
        const rows = await tx.teamProvisionedIdentity.findMany({
            where: {
                directorySourceId: source.id,
                ...(cursor ? {
                    OR: [
                        { createdAt: { gt: cursor.createdAt } },
                        { createdAt: cursor.createdAt, id: { gt: cursor.id } },
                    ],
                } : {}),
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: limit + 1,
            select: {
                id: true,
                externalUserId: true,
                displayName: true,
                normalizedEmail: true,
                externalLogin: true,
                state: true,
                boundAccountId: true,
                createdAt: true,
            },
        });
        const pageRows = rows.slice(0, limit);
        const boundAccountIds = [...new Set(pageRows.flatMap((row) => row.boundAccountId ?? []))];
        const memberships = boundAccountIds.length === 0 ? [] : await tx.teamMembership.findMany({
            where: { teamId: input.teamId, accountId: { in: boundAccountIds } },
            select: { id: true, accountId: true },
        });
        const membershipByAccountId = new Map(memberships.map((membership) => [membership.accountId, membership.id]));
        const last = pageRows.at(-1);
        return {
            ok: true,
            value: {
                items: pageRows.map((row) => ({
                    v: 1,
                    id: row.id,
                    sourceId: source.id,
                    externalUserId: row.externalUserId,
                    displayName: row.displayName,
                    email: row.normalizedEmail,
                    externalLogin: row.externalLogin,
                    state: row.state,
                    accountBinding: row.boundAccountId === null
                        ? { state: "unbound" as const }
                        : {
                            state: "bound" as const,
                            accountId: row.boundAccountId,
                            teamMembershipId: membershipByAccountId.get(row.boundAccountId) ?? null,
                        },
                    sourceLabel: source.displayName,
                })),
                nextCursor: rows.length > limit && last
                    ? encodeTeamKeysetCursorV1({ queryKey, parts: [last.createdAt.getTime(), last.id] })
                    : null,
            },
        };
    });
}

export async function listDirectoryGroupsForActor(
    input: TeamDirectoryGroupsListInputV1 & Partial<TeamOperationAuthenticationContext> & Readonly<{ actorAccountId: string }>,
): Promise<DirectoryAdministrationResult<TeamDirectoryGroupPageV1>> {
    return await inReadSnapshot(async (tx) => {
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input, "view");
        if (!authorized.ok) return authorized;
        const source = await tx.teamDirectorySource.findFirst({
            where: { id: input.sourceId, teamId: input.teamId },
            select: {
                id: true,
                displayName: true,
                state: true,
                activeReconcileRunId: true,
                lastFullReconcileAt: true,
            },
        });
        if (!source) return { ok: false, error: "directory_source_not_found" } as const;
        const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
        const query = input.query?.trim() ?? "";
        const queryKey = `directory-groups:${input.teamId}:${input.sourceId}:${query}`;
        let cursor: Readonly<{ displayName: string; id: string }> | null = null;
        if (input.cursor) {
            const decoded = decodeTeamKeysetCursorV1(input.cursor, queryKey, TEAM_DIRECTORY_GROUP_CURSOR_MAX_LENGTH_V1);
            const displayName = decoded.status === "ok" ? readTeamKeysetTextV1(decoded.parts[0]) : null;
            const id = decoded.status === "ok" ? readTeamKeysetIdV1(decoded.parts[1]) : null;
            if (displayName === null || id === null) return { ok: false, error: "invalid_team_cursor" };
            cursor = { displayName, id };
        }
        const rows = await tx.teamDirectoryGroup.findMany({
            where: {
                directorySourceId: source.id,
                ...(query.length > 0 ? { externalDisplayName: { contains: query } } : {}),
                ...(cursor ? {
                    OR: [
                        { externalDisplayName: { gt: cursor.displayName } },
                        { externalDisplayName: cursor.displayName, id: { gt: cursor.id } },
                    ],
                } : {}),
            },
            orderBy: [{ externalDisplayName: "asc" }, { id: "asc" }],
            take: limit + 1,
            select: {
                id: true,
                externalGroupId: true,
                externalDisplayName: true,
                state: true,
            },
        });
        const pageRows = rows.slice(0, limit);
        const externalGroupIds = pageRows.map((row) => row.externalGroupId);
        const bindings = pageRows.length === 0 ? [] : await tx.teamExternalGroupBinding.findMany({
            where: {
                directorySourceId: source.id,
                externalGroupId: { in: externalGroupIds },
            },
            select: {
                id: true,
                externalGroupId: true,
                bindingMode: true,
                teamGroupId: true,
                group: { select: { teamId: true, name: true } },
            },
        });
        const bindingByExternalGroupId = new Map(bindings.map((binding) => [binding.externalGroupId, binding]));
        const complete = source.lastFullReconcileAt !== null && isDirectorySourceProjectionComplete(source);
        // Count in the database across this bounded Group page: several people
        // can bind the same Account, and loading their full rosters is unbounded.
        const quote = getDbProviderFromEnv(process.env, "postgres") === "mysql" ? "`" : '"';
        const identifier = (name: string) => prismaRuntime.raw(`${quote}${name}${quote}`);
        const counts = complete && pageRows.length > 0 ? await tx.$queryRaw<Array<{
            externalGroupId: string;
            memberCount: bigint | number;
            boundAccountCount: bigint | number;
            unboundPeopleCount: bigint | number;
        }>>(prismaRuntime.sql`
            SELECT directory_member.${identifier("externalGroupId")} AS ${identifier("externalGroupId")},
                COUNT(*) AS ${identifier("memberCount")},
                COUNT(DISTINCT person.${identifier("boundAccountId")}) AS ${identifier("boundAccountCount")},
                COUNT(CASE WHEN person.${identifier("boundAccountId")} IS NULL THEN 1 END) AS ${identifier("unboundPeopleCount")}
            FROM ${identifier("TeamDirectoryGroupMember")} directory_member
            JOIN ${identifier("TeamProvisionedIdentity")} person
                ON person.${identifier("directorySourceId")} = directory_member.${identifier("directorySourceId")}
                AND person.${identifier("externalUserId")} = directory_member.${identifier("externalUserId")}
            WHERE directory_member.${identifier("directorySourceId")} = ${source.id}
                AND directory_member.${identifier("externalGroupId")} IN (${prismaRuntime.join(externalGroupIds)})
            GROUP BY directory_member.${identifier("externalGroupId")}
        `) : [];
        const countsByExternalGroupId = new Map(counts.map((row) => [row.externalGroupId, row]));
        const last = pageRows.at(-1);
        return {
            ok: true,
            value: {
                items: pageRows.map((row) => {
                    const binding = bindingByExternalGroupId.get(row.externalGroupId);
                    const count = countsByExternalGroupId.get(row.externalGroupId);
                    return {
                        v: 1,
                        id: row.id,
                        sourceId: source.id,
                        externalGroupId: row.externalGroupId,
                        displayName: row.externalDisplayName,
                        state: row.state,
                        memberCount: complete ? Number(count?.memberCount ?? 0) : null,
                        boundAccountCount: complete ? Number(count?.boundAccountCount ?? 0) : null,
                        unboundPeopleCount: complete ? Number(count?.unboundPeopleCount ?? 0) : null,
                        mapping: binding
                            ? {
                                state: "bound" as const,
                                bindingId: binding.id,
                                mode: binding.bindingMode,
                                teamGroupId: binding.teamGroupId,
                                teamGroupName: binding.group.teamId === input.teamId
                                    ? projectTeamGroupNameForRecipient({ serialized: binding.group.name, recipientAccountId: input.actorAccountId })
                                    : null,
                            }
                            : { state: "unbound" as const },
                        lastCompleteObservationAt: source.lastFullReconcileAt?.toISOString() ?? null,
                        sourceLabel: source.displayName,
                    };
                }),
                nextCursor: rows.length > limit && last
                    ? encodeTeamKeysetCursorV1({ queryKey, parts: [last.externalDisplayName, last.id] })
                    : null,
            },
        };
    });
}

export async function createDirectorySourceForActor(
    input: TeamDirectorySourceCreateInputV1 & Partial<TeamOperationAuthenticationContext> & Readonly<{ actorAccountId: string; now?: Date }>,
): Promise<DirectoryAdministrationResult<TeamDirectorySourceSummaryV1>> {
    const env = input.env ?? process.env;
    let brokerBinding: WorkosDirectoryBrokerBinding | undefined;
    if (input.kind === "workos_directory" && readWorkosBrokerHomeConfiguration(env)) {
        const admitted = await inTx(async tx => {
            const authority = await authorizeDirectoryAdministrationInTx(tx, input);
            if (!authority.ok) return authority;
            if (!await isDirectorySourceKindAllowedInTx(tx, input.kind)) {
                return { ok: false, error: "directory_source_identity_mismatch" } as const;
            }
            const runtime = await resolveTeamWorkosConnectionRuntimeInTx(tx, {
                env, teamId: input.teamId, connectionId: input.teamIdentityConnectionId, purpose: "directory",
            });
            if (runtime.status !== "ready" || runtime.platform.mode !== "broker") {
                return { ok: false, error: "directory_sync_unavailable" } as const;
            }
            const binding = runtime.directoryBroker?.binding;
            if (!binding) return { ok: false, error: "directory_sync_unavailable" } as const;
            if (binding.permit.owner.kind === "home") {
                const home = await authorizeTeamIdentityAdministrationInTx(tx, { ...input, teamId: null });
                if (!home.ok) return home;
            }
            return { ok: true, value: binding } as const;
        }, { isolationLevel: "ReadCommitted" });
        if (!admitted.ok) return admitted;
        const { permit, organization } = admitted.value;
        const outcome = await submitWorkosBrokerLinkPress(env, admitted.value, input.actorAccountId,
            WORKOS_BROKER_ACTIONS.bindDirectory, { directoryId: input.workosDirectoryId }, input.brokerJob);
        if (!outcome || !input.brokerJob) return { ok: false, error: "directory_source_identity_mismatch" };
        if (!outcome.ok) return { ok: false, error: outcome.errorCode === "workos_organization_link_required"
            ? "directory_source_identity_mismatch" : "directory_sync_unavailable" };
        const proof = z.strictObject({
            kind: z.literal("workos-directory"), entryDigest: z.literal(permit.entryDigest),
            organizationId: z.literal(organization.organizationId), directoryId: z.literal(input.workosDirectoryId),
        }).safeParse(outcome.result);
        if (!proof.success) return { ok: false, error: "directory_source_identity_mismatch" };
        const { v: _version, ...permission } = permit;
        brokerBinding = {
            permission,
            link: { bindOperationId: input.brokerJob.press.request.operationId, organizationId: organization.organizationId, directoryId: input.workosDirectoryId },
        };
    }
    const result = await inTx(async (tx) => {
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input);
        if (!authorized.ok) return authorized;
        const created = await createDirectorySourceInTx(tx, input.kind === "workos_directory"
            ? { ...input, now: input.now, broker: brokerBinding ? { binding: brokerBinding, env } : undefined }
            : input);
        if (!created.ok) {
            return { ok: false, error: "directory_source_identity_mismatch" } as const;
        }
        const source = await tx.teamDirectorySource.findUniqueOrThrow({
            where: { id: created.sourceId },
            select: sourceProjectionSelect,
        });
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
        return { ok: true, value: await projectSourceInTx(tx, source, input.now) } as const;
    }, { isolationLevel: "ReadCommitted" /* Existing Team admission covers authority and provider reads; unique keys and FKs own source identity. */ });
    // Initial creation enters `initializing` with a durable run token. Wake the
    // local worker only after that transaction commits; other worker processes
    // discover the same source through the durable due predicate.
    if (result.ok) requestEnterpriseIdentitySyncNudge();
    return result;
}

export async function syncDirectorySourceForActor(input: Partial<TeamOperationAuthenticationContext> & Readonly<{
    teamId: string;
    sourceId: string;
    actorAccountId: string;
    now?: Date;
}>): Promise<DirectoryAdministrationResult<TeamDirectorySourceSyncResultV1>> {
    const result = await inTx(async (tx) => {
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input);
        if (!authorized.ok) return authorized;
        const source = await tx.teamDirectorySource.findFirst({
            where: { id: input.sourceId, teamId: input.teamId },
            select: sourceProjectionSelect,
        });
        if (!source) return { ok: false, error: "directory_source_not_found" } as const;
        const requested = await requestDirectorySourceSyncInTx(tx, {
            sourceId: source.id,
            now: input.now,
        });
        if (!requested.ok) return { ok: false, error: requested.code } as const;
        return {
            ok: true,
            value: { v: 1, status: requested.status, source: await projectSourceInTx(tx, source, input.now) },
        } as const;
    }, { isolationLevel: "ReadCommitted" /* Existing actor admission plus the source request CAS replays stale marker decisions. */ });
    if (result.ok) requestEnterpriseIdentitySyncNudge();
    return result;
}

export async function setDirectorySourcePausedForActor(input: Partial<TeamOperationAuthenticationContext> & Readonly<{
    teamId: string;
    sourceId: string;
    actorAccountId: string;
    paused: boolean;
    now?: Date;
}>): Promise<DirectoryAdministrationResult<TeamDirectorySourceSummaryV1>> {
    const result = await inTx(async (tx) => {
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input);
        if (!authorized.ok) return authorized;
        const source = await tx.teamDirectorySource.findFirst({
            where: { id: input.sourceId, teamId: input.teamId },
            select: sourceProjectionSelect,
        });
        if (!source) return { ok: false, error: "directory_source_not_found" } as const;
        if (input.paused) {
            await tx.teamDirectorySource.update({
                where: { id: source.id },
                data: {
                    state: "paused",
                    activeReconcileRunId: null,
                    activeReconcileStartedAt: null,
                    manualSyncRequestedAt: null,
                },
            });
        } else {
            // child 05 §10.1/:498: Resume clears the pause and ATOMICALLY
            // records the full-scan request. A source the request owner would
            // refuse is refused here, before anything is written, with the
            // same typed reason — never an `ok` that advertises a repair the
            // worker can never start.
            const refusal = await readDirectorySourceRepairRefusalInTx(
                tx,
                await tx.teamDirectorySource.findUniqueOrThrow({
                    where: { id: source.id },
                    select: { kind: true, bindingConfig: true },
                }),
            );
            if (refusal !== null) return { ok: false, error: refusal } as const;
            // Resume owns the lifecycle reset — the parked failure, its backoff
            // and any abandoned run token are what pausing suspended.
            await tx.teamDirectorySource.update({
                where: { id: source.id },
                data: {
                    state: "initializing",
                    activeReconcileRunId: null,
                    activeReconcileStartedAt: null,
                    lastErrorCode: null,
                    consecutiveFailureCount: 0,
                    retryNotBefore: null,
                },
            });
            const requested = await requestDirectorySourceSyncInTx(tx, {
                sourceId: source.id,
                now: input.now,
            });
            // The refusal check above ran in this transaction on the same row.
            if (!requested.ok) {
                throw new Error(`directory Resume lost its full-scan request: ${requested.code}`);
            }
        }
        const committed = await tx.teamDirectorySource.findUniqueOrThrow({
            where: { id: source.id },
            select: sourceProjectionSelect,
        });
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
        return { ok: true, value: await projectSourceInTx(tx, committed, input.now) } as const;
    }, { isolationLevel: "ReadCommitted" /* The source update owns pause/reset; Resume reads request state after that row is held. */ });
    // Resume records a durable repair request in the transaction above. Wake
    // the local worker after commit so an in-process worker observes it
    // immediately; another process still discovers the same request through
    // the durable source row on its normal poll.
    if (result.ok && !input.paused) requestEnterpriseIdentitySyncNudge();
    return result;
}

/**
 * Reads the current source-owned removal consequences for human confirmation.
 * Removal repeats this owner-local read in its deciding transaction, so this
 * projection explains the current impact without becoming removal authority.
 */
export async function preflightDirectorySourceRemovalForActor(input: Partial<TeamOperationAuthenticationContext> & Readonly<{
    teamId: string;
    sourceId: string;
    actorAccountId: string;
}>): Promise<DirectoryAdministrationResult<TeamDirectorySourceRemovalPreflightV1>> {
    return await inReadSnapshot(async (tx) => {
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input, "view");
        if (!authorized.ok) return authorized;
        const source = await tx.teamDirectorySource.findFirst({
            where: { id: input.sourceId, teamId: input.teamId },
            select: { id: true, displayName: true },
        });
        if (!source) return { ok: false, error: "directory_source_not_found" };
        return {
            ok: true,
            value: {
                v: 1,
                status: "allowed",
                sourceId: source.id,
                sourceLabel: source.displayName,
                impact: await readDirectorySourceRemovalImpactInTx(tx, {
                    teamId: input.teamId,
                    sourceId: source.id,
                }),
                teamArtifactCustodyLoss: await readTeamArtifactCustodyLossInTx(tx, {
                    teamId: input.teamId, directorySourceId: source.id,
                }),
            },
        };
    });
}

export async function removeDirectorySourceForActor(input: Partial<TeamOperationAuthenticationContext> & Readonly<{
    teamId: string;
    sourceId: string;
    actorAccountId: string;
}>): Promise<DirectoryAdministrationResult<TeamDirectorySourceRemoveResultV1>> {
    return await inTx(async (tx) => {
        const admission = await acquireExternalSourceAccountAdmissionInTx(tx, {
            owner: { kind: "directory_source", directorySourceId: input.sourceId }, actorAccountIds: [input.actorAccountId],
        });
        const recheckAdmission = admission?.teamId === input.teamId ? admission.recheck : await acquireTeamMutationAccountAdmissionInTx(tx, {
            teamId: input.teamId, accountIds: [input.actorAccountId],
            membershipChange: { kind: "teamMembership", teamId: input.teamId },
        });
        await acquireTeamMutationLockInTx(tx, input.teamId);
        await recheckAdmission();
        const authorized = await authorizeDirectoryAdministrationInTx(tx, input);
        if (!authorized.ok) return authorized;
        const source = await tx.teamDirectorySource.findFirst({
            where: { id: input.sourceId, teamId: input.teamId },
            select: { id: true },
        });
        const emptyImpact = {
            teamMembershipsRemoved: 0,
            groupMembershipsRemoved: 0,
            groupContributionsRemoved: 0,
            directoryCreatedGroupsRetained: 0,
            nativeMembershipsPreserved: 0,
            nativeGroupContributionsPreserved: 0,
        };
        if (!source) {
            return { ok: true, value: { v: 1, status: "already_absent", impact: emptyImpact } };
        }

        const impactBeforeRemoval = await readDirectorySourceRemovalImpactInTx(tx, {
            teamId: input.teamId,
            sourceId: source.id,
        });
        const revoked = await removeDirectorySourceInTx(tx, {
            teamId: input.teamId,
            sourceId: source.id,
        });
        return {
            ok: true,
            value: {
                v: 1,
                status: "removed",
                impact: {
                    teamMembershipsRemoved: revoked.membershipsRemoved,
                    groupMembershipsRemoved: impactBeforeRemoval.groupMembershipsRemoved,
                    groupContributionsRemoved: impactBeforeRemoval.groupContributionsRemoved,
                    directoryCreatedGroupsRetained: impactBeforeRemoval.directoryCreatedGroupsRetained,
                    nativeMembershipsPreserved: impactBeforeRemoval.nativeMembershipsPreserved,
                    nativeGroupContributionsPreserved: impactBeforeRemoval.nativeGroupContributionsPreserved,
                },
            },
        };
    });
}
