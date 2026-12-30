import { computeCanonicalDomainSeparatedDigest } from "@happier-dev/protocol/crypto/canonicalDigest";

import {
    resolveIdentityProviderInstanceRuntimeInTx,
    type IdentityProviderInstanceRuntimeResult,
    type IdentityProviderInstanceView,
} from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import type { TeamIdentityConnectionDocuments } from "@/app/auth/providers/managed/identityProviderDocuments";
import { readHomeWorkosOrganizationReferencesInTx, readTeamIdentityConnectionInTx, type TeamIdentityConnectionReadResult } from "@/app/teams/identity/teamIdentityConnectionLifecycle";
import type {
    WorkosPlatformConfigResolution,
    WorkosBrokerPlatform,
    WorkosPlatformRequestPolicy,
} from "@/app/integrations/workos/workosPlatform";
import { resolveWorkosPlatformConfig, resolveWorkosPlatformRuntimeMetadata } from "@/app/integrations/workos/workosPlatform";
import type { Tx } from "@/storage/inTx";
import { WORKOS_BROKER_ACTIONS } from "@happier-dev/protocol/teams";
import type { BrokerSignInStartV1 } from "@happier-dev/protocol/broker/brokerOAuthV1";
import { resolveWorkosBrokerConnection, resolveWorkosBrokerSignInReturnUrl, type WorkosReadBinding } from "@/app/integrations/workos/workosBrokerHome";

type WorkosExternalReference = Extract<TeamIdentityConnectionDocuments["externalReference"], { kind: "workos_sso" }>;

export type WorkosBrokerSignInRuntime = Readonly<{
    start: BrokerSignInStartV1;
    returnUrl: string;
}>;

/** The shared WorkOS sign-in selection for discovery and the exact callback runtime. */
export function resolveWorkosBrokerSignInRuntime(input: Readonly<{
    env: NodeJS.ProcessEnv;
    providerId: string;
    teamId: string | null;
    externalReference: WorkosExternalReference;
    platform: WorkosBrokerPlatform;
}>): WorkosBrokerSignInRuntime | undefined {
    const { brokerOrganization, brokerSignIn, organizationId, connectionId } = input.externalReference;
    const platform = input.platform.binding;
    if (!brokerOrganization || !brokerSignIn || !organizationId || !connectionId
        || brokerOrganization.operatorEntryDigest !== platform.entryDigest
        || brokerOrganization.organizationId !== organizationId
        || brokerSignIn.binding.operatorEntryDigest !== brokerOrganization.operatorEntryDigest
        || brokerSignIn.binding.setupOperationId !== brokerOrganization.setupOperationId
        || brokerSignIn.binding.organizationId !== organizationId
        || brokerSignIn.binding.connectionId !== connectionId) return;
    const returnUrl = resolveWorkosBrokerSignInReturnUrl(input.env, input.providerId);
    if (!returnUrl) return;
    return {
        returnUrl,
        start: {
            kind: "signIn.start",
            v: 1,
            homeId: platform.homeId,
            brokerId: platform.brokerId,
            owner: input.teamId === null ? { kind: "home" } : { kind: "team", teamId: input.teamId },
            entryDigest: brokerSignIn.entryDigest,
            actionId: WORKOS_BROKER_ACTIONS.signIn,
            permission: { permissionId: brokerSignIn.permissionId, permissionDigest: brokerSignIn.permissionDigest },
            binding: brokerSignIn.binding,
        },
    };
}

type HomeWorkosOrganizationReferences = Awaited<ReturnType<typeof readHomeWorkosOrganizationReferencesInTx>>;

/** A Team carrier takes its scope from the existing Home organization, when there is one. */
export async function resolveWorkosDirectoryOrganizationBrokerInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        teamId: string;
        reference: WorkosOrganizationExternalReference;
        homeOrganizations?: HomeWorkosOrganizationReferences;
    }>,
) {
    const homeOrganizations = input.homeOrganizations ?? await readHomeWorkosOrganizationReferencesInTx(tx);
    const homeReferences = homeOrganizations.filter(reference => reference.organizationId === input.reference.organizationId);
    const candidates = homeReferences.length ? homeReferences : [input.reference];
    const ownerTeamId = homeReferences.length ? null : input.teamId;
    for (const reference of candidates) {
        const broker = resolveWorkosBrokerConnection(input.env, ownerTeamId, reference);
        if (broker?.binding) return { projection: broker.projection, binding: broker.binding };
    }
}

type WorkosDirectoryOrganizationBroker = Readonly<{
    projection: NonNullable<ReturnType<typeof resolveWorkosBrokerConnection>>["projection"];
    binding: WorkosReadBinding;
}>;

type ConfiguredWorkosExternalReference = Omit<
    Extract<TeamIdentityConnectionDocuments["externalReference"], { kind: "workos_sso" }>,
    "organizationId" | "connectionId"
> & Readonly<{ organizationId: string; connectionId: string }>;

type WorkosOrganizationExternalReference = Omit<
    Extract<TeamIdentityConnectionDocuments["externalReference"], { kind: "workos_sso" }>,
    "organizationId"
> & Readonly<{ organizationId: string }>;

type TeamWorkosRuntimeUnavailableResult =
    Readonly<{
        status: "connection_not_found" | "connection_disabled" | "connection_unavailable" | "provider_unavailable" | "unreadable" | "not_configured" | "platform_unavailable";
    }>;

type TeamWorkosRuntimeReadyResult<
    TPurpose extends "sso" | "directory",
    TExternalReference extends WorkosOrganizationExternalReference,
    TeamId extends string | null = string,
> =
    | Readonly<{
        status: "ready";
        purpose: TPurpose;
        provider: IdentityProviderInstanceView;
        connection: Readonly<{
            id: string;
            teamId: TeamId;
            providerInstanceId: string;
            enabled: boolean;
            revision: number;
            externalReference: TExternalReference;
            settings: Extract<TeamIdentityConnectionDocuments["settings"], { kind: "workos_sso" }>;
        }>;
        runtimeFingerprint: string;
    }> & (TPurpose extends "directory"
        ? Readonly<{ platform: Extract<WorkosPlatformConfigResolution, { available: true }> | WorkosBrokerPlatform }>
        : (
            | Readonly<{ platform: Extract<WorkosPlatformConfigResolution, { available: true }>; brokerSignIn?: never }>
            | Readonly<{ platform: WorkosBrokerPlatform; brokerSignIn: WorkosBrokerSignInRuntime }>
        ));

export type TeamWorkosConnectionRuntimeResult<TeamId extends string | null = string> =
    | TeamWorkosRuntimeReadyResult<"sso", ConfiguredWorkosExternalReference, TeamId>
    | TeamWorkosRuntimeUnavailableResult;

export type TeamWorkosDirectoryRuntimeResult =
    | (TeamWorkosRuntimeReadyResult<"directory", WorkosOrganizationExternalReference>
        & Readonly<{ directoryBroker?: WorkosDirectoryOrganizationBroker }>)
    | TeamWorkosRuntimeUnavailableResult;

type TeamWorkosRuntimeInput = Readonly<{
    env: NodeJS.ProcessEnv;
    teamId: string | null;
    connectionId: string;
    includeDisabled?: boolean;
    purpose?: "sso" | "directory";
    requestPolicy?: WorkosPlatformRequestPolicy;
    homeWorkosOrganizations?: HomeWorkosOrganizationReferences;
    /** Current facts captured by the catalog in this same transaction. */
    admitted?: Readonly<{
        connection: TeamIdentityConnectionReadResult<string | null>;
        provider: ReturnType<typeof resolveTeamWorkosProviderInstanceFromRuntimeResult>;
        platform: WorkosPlatformConfigResolution;
    }>;
}>;

type TeamWorkosRuntimeDependencies = Readonly<{
    resolvePlatform?: (
        env: NodeJS.ProcessEnv,
        requestPolicy?: WorkosPlatformRequestPolicy,
    ) => WorkosPlatformConfigResolution;
}>;

export function computeTeamWorkosConnectionRuntimeFingerprint(input: Readonly<{
    teamId: string | null;
    connectionId: string;
    providerInstanceId: string;
    providerSecurityRevision: number;
    connectionRevision: number;
    platformRuntimeFingerprint: string;
    externalReference: Readonly<{ organizationId: string; connectionId: string | null }>;
}>): string {
    const digest = computeCanonicalDomainSeparatedDigest(
        "happier.team-workos-connection.runtime.v1",
        [
            input.teamId === null ? "home" : "team",
            input.teamId ?? "",
            input.connectionId,
            input.providerInstanceId,
            input.platformRuntimeFingerprint,
            input.externalReference.organizationId,
            input.externalReference.connectionId ?? "",
        ],
    );
    return `team-workos:v1:${input.providerSecurityRevision}:${input.connectionRevision}:${digest}`;
}

/** Current provider authority shared by network reads and directory effect commits. */
export async function resolveTeamWorkosProviderInstanceInTx(
    tx: Tx,
    input: Readonly<{ teamId: string | null; providerInstanceId: string; includeDisabled?: boolean }>,
): Promise<
    | Readonly<{ status: "ready"; instance: IdentityProviderInstanceView }>
    | Readonly<{ status: "unreadable" | "provider_unavailable" }>
> {
    const teamProvider = input.teamId === null ? { status: "not_found" as const } : await resolveIdentityProviderInstanceRuntimeInTx(tx, {
        id: input.providerInstanceId,
        owner: { kind: "team", teamId: input.teamId },
        includeDisabled: input.includeDisabled,
    });
    const resolvedProvider = teamProvider.status === "not_found"
        ? await resolveIdentityProviderInstanceRuntimeInTx(tx, {
            id: input.providerInstanceId,
            owner: { kind: "home" },
            includeDisabled: input.includeDisabled,
        })
        : teamProvider;
    return resolveTeamWorkosProviderInstanceFromRuntimeResult(resolvedProvider);
}

/** The same WorkOS provider admission for singular and set runtime reads. */
export function resolveTeamWorkosProviderInstanceFromRuntimeResult(
    resolvedProvider: IdentityProviderInstanceRuntimeResult,
): Readonly<{ status: "ready"; instance: IdentityProviderInstanceView }>
    | Readonly<{ status: "unreadable" | "provider_unavailable" }> {
    if (resolvedProvider.status === "unreadable") return { status: "unreadable" };
    if (
        resolvedProvider.status !== "ready"
        || resolvedProvider.instance.kind !== "workos_sso"
        || resolvedProvider.instance.config.kind !== "workos_sso"
        || resolvedProvider.secrets !== null
    ) return { status: "provider_unavailable" };
    return { status: "ready", instance: resolvedProvider.instance };
}

export function resolveTeamWorkosConnectionRuntimeInTx(
    tx: Tx,
    input: TeamWorkosRuntimeInput & Readonly<{ purpose: "directory"; teamId: string }>,
    dependencies?: TeamWorkosRuntimeDependencies,
): Promise<TeamWorkosDirectoryRuntimeResult>;
export function resolveTeamWorkosConnectionRuntimeInTx<TeamId extends string | null>(
    tx: Tx,
    input: TeamWorkosRuntimeInput & Readonly<{ purpose?: "sso"; teamId: TeamId }>,
    dependencies?: TeamWorkosRuntimeDependencies,
): Promise<TeamWorkosConnectionRuntimeResult<TeamId>>;
export async function resolveTeamWorkosConnectionRuntimeInTx(
    tx: Tx,
    input: TeamWorkosRuntimeInput,
    dependencies: TeamWorkosRuntimeDependencies = {},
): Promise<TeamWorkosConnectionRuntimeResult<string | null> | TeamWorkosDirectoryRuntimeResult> {
    const purpose = input.purpose ?? "sso";
    const current = input.admitted?.connection ?? await readTeamIdentityConnectionInTx(tx, {
        id: input.connectionId, teamId: input.teamId,
    });
    if (current.status === "not_found") return { status: "connection_not_found" };
    if (current.status !== "ready") return { status: "unreadable" };
    const row = current.connection;
    if (!row.enabled && purpose === "sso" && input.includeDisabled !== true) {
        return { status: "connection_disabled" };
    }

    const resolvedProvider = input.admitted?.provider ?? await resolveTeamWorkosProviderInstanceInTx(tx, {
        providerInstanceId: row.providerInstanceId,
        teamId: input.teamId,
        includeDisabled: input.includeDisabled,
    });
    if (resolvedProvider.status !== "ready") return resolvedProvider;

    if (row.externalReference.kind !== "workos_sso" || row.settings.kind !== "workos_sso") {
        return { status: "unreadable" };
    }
    const organizationId = row.externalReference.organizationId;
    const connectionId = row.externalReference.connectionId;
    if (organizationId === null || (purpose === "sso" && connectionId === null)) {
        return { status: "not_configured" };
    }

    // Ordinary sign-in consumes lifecycle usability. Repair Test deliberately
    // includes disabled/draft bindings and must also reach an inactive selection.
    // Directory runtime needs only its organization, independently of SSO state.
    if (purpose === "sso" && input.includeDisabled !== true && row.state !== "connected") {
        return { status: "connection_unavailable" };
    }

    const metadata = resolveWorkosPlatformRuntimeMetadata(input.env);
    const broker = metadata.available && 'mode' in metadata ? metadata : undefined;
    const platform = broker ?? input.admitted?.platform ?? (dependencies.resolvePlatform
        ? dependencies.resolvePlatform(input.env, input.requestPolicy)
        : resolveWorkosPlatformConfig(input.env, {}, input.requestPolicy));
    if (!platform.available) return { status: "platform_unavailable" };
    const runtimeFingerprint = computeTeamWorkosConnectionRuntimeFingerprint({
        teamId: input.teamId,
        connectionId: row.id,
        providerInstanceId: row.providerInstanceId,
        providerSecurityRevision: resolvedProvider.instance.securityRevision,
        connectionRevision: row.revision,
        platformRuntimeFingerprint: platform.runtimeFingerprint,
        externalReference: { organizationId, connectionId },
    });
    const connection = {
        id: row.id,
        teamId: row.teamId,
        providerInstanceId: row.providerInstanceId,
        enabled: row.enabled,
        revision: row.revision,
        settings: row.settings,
    };
    if (purpose === "directory") {
        if (input.teamId === null) return { status: "connection_not_found" };
        const externalReference = { ...row.externalReference, organizationId };
        const directoryBroker = platform.mode === "broker" ? await resolveWorkosDirectoryOrganizationBrokerInTx(tx, {
            env: input.env, teamId: input.teamId, reference: externalReference, homeOrganizations: input.homeWorkosOrganizations,
        }) : undefined;
        if (platform.mode === "broker" && !directoryBroker) return { status: "platform_unavailable" };
        return {
            status: "ready",
            purpose,
            provider: resolvedProvider.instance,
            connection: {
                ...connection,
                teamId: input.teamId,
                externalReference,
            },
            platform,
            directoryBroker,
            runtimeFingerprint,
        };
    }
    const signIn = {
        status: "ready",
        purpose,
        provider: resolvedProvider.instance,
        connection: {
            ...connection,
            externalReference: {
                ...row.externalReference,
                organizationId,
                connectionId: connectionId!,
            },
        },
        runtimeFingerprint,
    } as const;
    if (platform.mode !== "broker") return { ...signIn, platform };
    const brokerSignIn = resolveWorkosBrokerSignInRuntime({
        env: input.env,
        providerId: row.providerInstanceId,
        teamId: row.teamId,
        externalReference: signIn.connection.externalReference,
        platform,
    });
    return brokerSignIn ? { ...signIn, platform, brokerSignIn } : { status: "platform_unavailable" };
}
