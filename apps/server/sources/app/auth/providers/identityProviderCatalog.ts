import { resolveManagedOidcBrokerSignIn } from "@/app/auth/providers/managed/managedOidcBrokerHome";
import type { AuthProviderId } from '@happier-dev/protocol/auth/providers';
import { normalizeOidcAllowRules } from "@happier-dev/protocol/identity/providers";
import { managedGitHubAppUserAuthorizationCallbackUrl } from "@/app/integrations/github/githubManagedAppManifest";
import { oauthCallbackUrl } from "@/app/oauth/oauthCallbackUrl";
import type {
    TeamIdentityEligibleProviderV1,
    IdentityEligibleProviderV1,
    TeamIdentityProviderKindV1,
} from "@happier-dev/protocol/teams";

import type { IdentityProvider } from "@/app/auth/providers/identityProviders/types";
import type { OAuthFlowProvider } from "@/app/oauth/providers/types";
import type { AuthProviderResolver } from "@/app/auth/providers/types";
import { resolveAuthPolicyFromEnv } from "@/app/auth/authPolicy";
import {
    resolveDeploymentProviderSnapshot,
    type DeploymentProviderSnapshot,
    type ProviderModule,
} from "@/app/auth/providers/providerModules";
import {
    HOME_PROVIDER_CONTEXT,
    isSameProviderReference,
    type ProviderCatalogContext,
    type ProviderReference,
    type ProviderRuntimePurpose,
} from "@/app/auth/providers/providerReference";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import {
    createBrokerOidcProviderModule,
    createOidcProviderModule,
    resolveOidcAuthProviderFeatures,
} from "@/app/auth/providers/oidc/oidcProviderModuleFactory";
import {
    listIdentityProviderInstancesInTx,
    readIdentityProviderInstancePresentationsByIdsInTx,
    resolveIdentityProviderInstanceRuntimeInTx,
    readIdentityProviderRuntimeFactsByIdsInTx,
    resolveIdentityProviderRuntimeForOwner,
    type IdentityProviderRuntimeFacts,
    type IdentityProviderSecretHealth,
    type IdentityProviderInstanceReadResult,
    type IdentityProviderInstanceRuntimeResult,
    type IdentityProviderInstanceView,
} from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import { resolveManagedIdentityNetworkPolicy } from "@/app/auth/providers/managed/managedIdentityNetworkPolicy";
import {
    readHomeGovernancePolicyInTx,
    resolveIdentityConnectionProviderKindPolicy,
} from "@/app/home/governance/governancePolicy";
import {
    computeTeamWorkosConnectionRuntimeFingerprint,
    resolveWorkosBrokerSignInRuntime,
    resolveTeamWorkosConnectionRuntimeInTx,
    resolveTeamWorkosProviderInstanceFromRuntimeResult,
} from "@/app/auth/providers/workos/teamWorkosConnectionRuntime";
import {
    createWorkosProviderModule,
    extractWorkosLinkedProvider,
    resolveWorkosAuthProviderFeatures,
} from "@/app/auth/providers/workos/workosProviderModuleFactory";
import { resolveWorkosPlatformConfig, resolveWorkosPlatformRuntimeMetadata } from "@/app/integrations/workos/workosPlatform";
import { resolveTeamProviderKindDeploymentAvailability } from "./teamProviderDeploymentCeiling";
import {
    listTeamIdentityConnectionsInTx,
    listTeamIdentityConnectionsWithProvidersInTx,
    readTeamIdentityConnectionsByIdInTx,
    readTeamIdentityConnectionsByProviderIdsInTx,
    readTeamIdentityConnectionInTx,
    teamIdentityConnectionReferenceKey,
    type TeamIdentityConnectionView,
    type TeamIdentityConnectionReadResult,
} from "@/app/teams/identity/teamIdentityConnectionLifecycle";
import {
    resolveManagedGitHubAuthProviderFeatures,
    resolveManagedGitHubIdentityProviderModuleInTx,
    resolveManagedGitHubIdentityProviderRuntimeFactsInTx,
    type ResolveManagedGitHubIdentityProviderModuleResult,
    resolveManagedGitHubIdentityProviderRuntimeMetadataBatchInTx,
    resolveManagedGitHubIdentityProviderConnectionDraftsInTx,
    resolveManagedGitHubIdentityProviderPresentationsInTx,
} from "@/app/integrations/github/githubManagedIdentityProvider";
import type { GitHubAppRegistrationSecretHealthFact } from "@/app/integrations/github/githubManagedApp";
import type { TeamAuthenticationReadCapture } from '@/app/auth/entry/teamAuthenticationReadCapture';

/**
 * The one asynchronous identity-provider catalog.
 *
 * Every live provider lookup — OAuth start, identity connect/disconnect, login eligibility, linked
 * provider projection, and profile presentation — resolves here so advertisement and execution can
 * never disagree. `/v1/features` keeps its own synchronous deployment-only projection because
 * request gates and startup viability checks are synchronous; that adapter owns no instance and
 * delegates its only interpretation to the same deployment parser.
 *
 * The operations are asynchronous because the catalog is the seam a database-managed provider
 * source enters. No source registry, loader, descriptor cache, or invalidation bus exists: sources
 * are composed by direct calls, once per operation.
 */

export type ProviderRuntimeResolution<TLeaf> = Readonly<{
    provider: TLeaf;
    reference: ProviderReference;
}>;

export type ProviderRuntimeUnavailableCode =
    /** The bound instance no longer exists in the requested context. */
    | "auth_provider_unavailable"
    /** The instance exists, but the runtime that would execute now is not the bound runtime. */
    | "auth_provider_configuration_changed";

export type ProviderRuntimeResult =
    | Readonly<{ ok: true; module: ProviderModule; reference: ProviderReference }>
    | Readonly<{ ok: false; code: ProviderRuntimeUnavailableCode }>;

export type ProviderDescriptorResolution = Readonly<{
    descriptor: ReturnType<AuthProviderResolver["resolveFeatures"]>;
    reference: ProviderReference;
    /** The catalog identity-provider kind; absent for a built-in OAuth provider. */
    providerKind?: TeamIdentityProviderKindV1;
}>;

export type IdentityProviderRuntimeCurrentness = Readonly<{
    runtimeFingerprint: string | null;
    oauthRuntimeAvailable: boolean;
    workosProviderAvailable: boolean;
    secretHealth: IdentityProviderSecretHealth;
    githubRegistrationSecretHealth?: GitHubAppRegistrationSecretHealthFact;
}>;

type IdentityProviderCatalogRuntimeCapture<TeamId extends string | null = string | null> = Readonly<{
    home: Awaited<ReturnType<typeof readHomeGovernancePolicyInTx>>;
    snapshot: ReturnType<typeof resolveDeploymentProviderSnapshot>;
    providers: ReadonlyMap<string, IdentityProviderRuntimeFacts>;
    connectionRows: readonly Readonly<{ id: string; providerInstanceId: string }>[];
    connectionRowsByProvider: ReadonlyMap<string, readonly Readonly<{ id: string; providerInstanceId: string }>[]>;
    connectionReads: ReadonlyMap<string, TeamIdentityConnectionReadResult<TeamId>>;
    connections: readonly TeamIdentityConnectionView<TeamId>[];
    connectionsByProvider: ReadonlyMap<string, TeamIdentityConnectionView<TeamId>>;
    platform: ReturnType<typeof resolveWorkosPlatformConfig>;
    githubModules: ReadonlyMap<string, ResolveManagedGitHubIdentityProviderModuleResult>;
    githubRegistrationSecretHealth: ReadonlyMap<string, GitHubAppRegistrationSecretHealthFact>;
}>;

function capturedProviderInContext(
    capture: IdentityProviderCatalogRuntimeCapture,
    id: string,
    context: ProviderCatalogContext,
    includeDisabled: boolean,
): IdentityProviderInstanceRuntimeResult {
    const scoped = resolveIdentityProviderRuntimeForOwner(capture.providers.get(id), context, includeDisabled);
    return context.kind === "team" && scoped.status === "not_found"
        && capture.connectionRowsByProvider.has(id)
        ? resolveIdentityProviderRuntimeForOwner(capture.providers.get(id), HOME_PROVIDER_CONTEXT, includeDisabled)
        : scoped;
}

/** Admit one operation's exact provider and connection facts. Maps remain local
 * to this transaction; runtime decisions below are the scalar catalog's guards. */
async function captureIdentityProviderRuntimeFactsInTx<TeamId extends string | null>(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        teamId: TeamId;
        providerIds?: readonly string[];
        home?: Awaited<ReturnType<typeof readHomeGovernancePolicyInTx>>;
        readCapture?: TeamAuthenticationReadCapture;
    }>,
): Promise<IdentityProviderCatalogRuntimeCapture<TeamId>> {
    const ids = input.providerIds && [...new Set(input.providerIds.map(normalizeProviderId))];
    const connectionRows = input.readCapture ? input.readCapture.connections.filter(row => row.teamId === input.teamId
        && (ids === undefined || ids.includes(row.providerInstanceId))) : ids === undefined ? await tx.teamIdentityConnection.findMany({
        where: { teamId: input.teamId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, providerInstanceId: true },
    }) : (await Promise.all(portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 }).map(ids => tx.teamIdentityConnection.findMany({
        where: { teamId: input.teamId, providerInstanceId: { in: [...ids] } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, providerInstanceId: true },
    })))).flat();
    const [providers, home] = await Promise.all([
        readIdentityProviderRuntimeFactsByIdsInTx(tx, { ids: ids ?? connectionRows.map(row => row.providerInstanceId) }, input.readCapture),
        input.home ?? readHomeGovernancePolicyInTx(tx, input.readCapture),
    ]);
    const presentations = new Map<string, IdentityProviderInstanceReadResult>([...providers].map(([id, facts]) => [id,
        facts.instance ? { status: "ready", instance: facts.instance } : { status: "unreadable" },
    ]));
    const connectionReads = await readTeamIdentityConnectionsByIdInTx(tx, {
        references: connectionRows.map(row => ({ id: row.id, teamId: input.teamId })),
        providers: presentations,
    }, input.readCapture);
    const connections = connectionRows.flatMap(row => {
        const read = connectionReads.get(teamIdentityConnectionReferenceKey({ id: row.id, teamId: input.teamId }));
        return read?.status === "ready" ? [read.connection] : [];
    });
    const connectionRowsByProvider = new Map<string, Array<{ id: string; providerInstanceId: string }>>();
    for (const row of connectionRows) {
        const rows = connectionRowsByProvider.get(row.providerInstanceId) ?? [];
        rows.push(row);
        connectionRowsByProvider.set(row.providerInstanceId, rows);
    }
    const context: ProviderCatalogContext = input.teamId === null ? HOME_PROVIDER_CONTEXT : { kind: "team", teamId: input.teamId };
    const base = {
        home, providers, connectionRows, connectionRowsByProvider, connectionReads, connections,
        connectionsByProvider: new Map(connections.map(connection => [connection.providerInstanceId, connection])),
        snapshot: resolveDeploymentProviderSnapshot(input.env),
        platform: resolveWorkosPlatformConfig(input.env),
        githubModules: new Map<string, ResolveManagedGitHubIdentityProviderModuleResult>(),
        githubRegistrationSecretHealth: new Map<string, GitHubAppRegistrationSecretHealthFact>(),
    };
    const publicServerUrl = resolveConfiguredPublicServerUrl(input.env);
    const github = publicServerUrl ? await resolveManagedGitHubIdentityProviderRuntimeFactsInTx(tx, {
        home,
        inputs: [...providers.keys()].flatMap(id => {
            const resolved = capturedProviderInContext(base, id, context, true);
            if (resolved.status !== "ready" || resolved.instance.kind !== "github_app_identity"
                || resolveIdentityConnectionProviderKindPolicy(home, context, resolved.instance.kind) !== "allowed"
                || base.snapshot.references.has(id)) return [];
            const connection = context.kind === "team" ? base.connectionsByProvider.get(id) : null;
            return [{ key: id, env: input.env, context, provider: resolved.instance,
                connectionId: connection?.id ?? null, connectionRevision: connection?.revision ?? null, publicServerUrl }];
        }),
    }, input.readCapture) : { modules: base.githubModules, registrationSecretHealthByKey: base.githubRegistrationSecretHealth };
    return { ...base, githubModules: github.modules, githubRegistrationSecretHealth: github.registrationSecretHealthByKey };
}

async function projectCapturedIdentityProviderCurrentnessInTx(
    tx: Tx,
    env: NodeJS.ProcessEnv,
    context: ProviderCatalogContext,
    ids: readonly string[],
    capture: IdentityProviderCatalogRuntimeCapture,
): Promise<ReadonlyMap<string, IdentityProviderRuntimeCurrentness>> {
    return new Map(await Promise.all(ids.map(async id => {
        const [test, oauth] = await Promise.all([
            resolveModuleWithReferenceInTx(tx, env, id, context, "identity_connection_test", capture),
            resolveModuleWithReferenceInTx(tx, env, id, context, "oauth_start", capture),
        ]);
        const scoped = capturedProviderInContext(capture, id, context, true);
        return [id, {
            runtimeFingerprint: test?.module.oauth ? test.reference.runtimeFingerprint : null,
            oauthRuntimeAvailable: oauth?.module.oauth !== undefined,
            workosProviderAvailable: resolveTeamWorkosProviderInstanceFromRuntimeResult(
                capturedProviderInContext(capture, id, context, false),
            ).status === "ready",
            secretHealth: scoped.status === "not_found" ? "unreadable" : capture.providers.get(id)?.secretHealth ?? "unreadable",
            ...(capture.githubRegistrationSecretHealth.has(id)
                ? { githubRegistrationSecretHealth: capture.githubRegistrationSecretHealth.get(id)! } : {}),
        }] as const;
    })));
}

/** One catalog-owned currentness/health read for an admitted provider list. */
export async function readIdentityProviderRuntimeCurrentnessByIdsInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        context: ProviderCatalogContext;
        providerIds: readonly string[];
        home?: Awaited<ReturnType<typeof readHomeGovernancePolicyInTx>>;
    }>,
): Promise<ReadonlyMap<string, IdentityProviderRuntimeCurrentness>> {
    const ids = [...new Set(input.providerIds.map(normalizeProviderId))];
    if (ids.length === 0) return new Map();
    const capture = await captureIdentityProviderRuntimeFactsInTx(tx, {
        ...input, teamId: input.context.kind === "team" ? input.context.teamId : null, providerIds: ids,
    });
    return projectCapturedIdentityProviderCurrentnessInTx(tx, input.env, input.context, ids, capture);
}

/** Connection administration consumes the same admitted rows as its currentness
 * projection rather than loading and parsing each provider/connection again. */
export type IdentityConnectionAdministrationSnapshot<TeamId extends string | null = string | null> = Readonly<{
    home: Awaited<ReturnType<typeof readHomeGovernancePolicyInTx>>;
    connections: readonly TeamIdentityConnectionView<TeamId>[];
    rawConnectionCount: number;
    runtimeCurrentness: ReadonlyMap<string, IdentityProviderRuntimeCurrentness>;
}>;

export async function readIdentityConnectionAdministrationSnapshotInTx<TeamId extends string | null>(
    tx: Tx,
    input: Readonly<{ env: NodeJS.ProcessEnv; teamId: TeamId }>,
): Promise<IdentityConnectionAdministrationSnapshot<TeamId>> {
    const capture = await captureIdentityProviderRuntimeFactsInTx(tx, input);
    const context: ProviderCatalogContext = input.teamId === null ? HOME_PROVIDER_CONTEXT : { kind: "team", teamId: input.teamId };
    return {
        home: capture.home, connections: capture.connections, rawConnectionCount: capture.connectionRows.length,
        runtimeCurrentness: await projectCapturedIdentityProviderCurrentnessInTx(tx, input.env, context,
            [...new Set(capture.connectionRows.map(row => row.providerInstanceId))], capture),
    };
}

function unavailableEligibleProvider(
    provider: Omit<IdentityEligibleProviderV1, "availability">,
    code: Extract<IdentityEligibleProviderV1["availability"], { status: "unavailable" }>["code"],
): IdentityEligibleProviderV1 {
    return { ...provider, availability: { status: "unavailable", code } };
}

/**
 * Projects the safe provider choices for Team connection administration.
 * This is catalog-owned so list UI and live provider resolution share owner,
 * collision, policy, and platform decisions without reading provider secrets.
 */
type EligibleIdentityProvidersInput<TeamId extends string | null> = Readonly<{
    env: NodeJS.ProcessEnv;
    teamId: TeamId;
    connectedProviderInstanceIds: ReadonlySet<string>;
}>;

export function listEligibleTeamIdentityProvidersInTx(tx: Tx, input: EligibleIdentityProvidersInput<string>): Promise<readonly TeamIdentityEligibleProviderV1[]>;
export function listEligibleTeamIdentityProvidersInTx(tx: Tx, input: EligibleIdentityProvidersInput<string | null>): Promise<readonly IdentityEligibleProviderV1[]>;
export async function listEligibleTeamIdentityProvidersInTx(
    tx: Tx,
    input: EligibleIdentityProvidersInput<string | null>,
): Promise<readonly IdentityEligibleProviderV1[]> {
    const context: ProviderCatalogContext = input.teamId === null
        ? HOME_PROVIDER_CONTEXT
        : { kind: "team", teamId: input.teamId };
    const [home, homeRows, teamRows] = await Promise.all([
        readHomeGovernancePolicyInTx(tx),
        listIdentityProviderInstancesInTx(tx, { owner: HOME_PROVIDER_CONTEXT }),
        input.teamId === null ? Promise.resolve([]) : listIdentityProviderInstancesInTx(tx, { owner: context }),
    ]);
    const snapshot = resolveDeploymentProviderSnapshot(input.env);
    const platform = resolveWorkosPlatformRuntimeMetadata(input.env);
    const githubDrafts = await resolveManagedGitHubIdentityProviderConnectionDraftsInTx(tx, {
        home,
        inputs: context.kind === "home" ? [] : [...homeRows, ...teamRows].flatMap(resolved => {
            if (resolved.status !== "ready" || resolved.instance.kind !== "github_app_identity") return [];
            const provider = resolved.instance;
            if (input.connectedProviderInstanceIds.has(provider.id)
                || snapshot.references.has(normalizeProviderId(provider.id))
                || (!provider.enabled && !(provider.owner.kind === "team" && provider.owner.teamId === input.teamId))
                || resolveIdentityConnectionProviderKindPolicy(home, context, provider.kind) !== "allowed") return [];
            return [{ key: provider.id, env: input.env, context, provider }];
        }),
    });

    const projectExisting = (
        resolved: (typeof homeRows)[number],
    ): IdentityEligibleProviderV1 | null => {
        if (resolved.status !== "ready") return null;
        const provider = resolved.instance;
        if (context.kind === "home" && provider.kind !== "workos_sso") return null;
        if (
            input.connectedProviderInstanceIds.has(provider.id)
            || snapshot.references.has(normalizeProviderId(provider.id))
        ) return null;
        const base = {
            v: 1 as const,
            providerId: provider.id,
            providerKind: provider.kind,
            owner: provider.owner.kind,
            displayName: provider.displayName,
        };
        const explicitlyBindableTeamGitHubCandidate = provider.kind === "github_app_identity"
            && provider.owner.kind === "team"
            && provider.owner.teamId === input.teamId;
        if (!provider.enabled && !explicitlyBindableTeamGitHubCandidate) {
            return unavailableEligibleProvider(base, "provider_disabled");
        }
        const policy = resolveIdentityConnectionProviderKindPolicy(home, context, provider.kind);
        if (policy === "unavailable") return unavailableEligibleProvider(base, "home_policy_unavailable");
        if (policy === "prohibited") return unavailableEligibleProvider(base, "home_policy_prohibited");
        if (provider.kind === "workos_sso" && !platform.available) {
            return unavailableEligibleProvider(base, "workos_platform_unavailable");
        }
        const githubDraft = provider.kind === "github_app_identity"
            ? githubDrafts.get(provider.id) ?? null
            : null;
        if (provider.kind === "github_app_identity" && !githubDraft) {
            // Keep the provider ID and registration owner for installation recovery.
            // Deployment-wide setup refusals from the ceiling have no provider ID.
            return unavailableEligibleProvider(base, "provider_setup_unavailable");
        }
        const connectionDraft = provider.kind === "oidc"
            ? {
                externalReference: { v: 1 as const, kind: "oidc" as const },
                settings: {
                    v: 1 as const,
                    kind: "oidc" as const,
                    allowedUsers: [],
                    allowedEmailDomains: [],
                    groupsAny: [],
                    groupsAll: [],
                },
            }
            : provider.kind === "workos_sso"
                ? {
                    externalReference: {
                        v: 1 as const,
                        kind: "workos_sso" as const,
                        organizationId: null,
                        connectionId: null,
                    },
                    settings: { v: 1 as const, kind: "workos_sso" as const },
                }
                // The GitHub draft comes from its provider owner rather than
                // being rebuilt here, so the offered binding is byte-identical
                // to the one the create path will accept.
                : githubDraft!;
        return {
            ...base,
            availability: {
                status: "available",
                setupChoice: {
                    kind: "use_existing",
                    providerInstanceId: provider.id,
                    connectionDraft,
                },
            },
        };
    };

    const projectedRows = [
        ...homeRows.map(projectExisting),
        ...teamRows.map(projectExisting),
    ];
    const existingAvailable = projectedRows.filter((row): row is IdentityEligibleProviderV1 =>
        row !== null && row.availability.status === "available");
    const existingUnavailable = projectedRows.filter((row): row is IdentityEligibleProviderV1 =>
        row !== null && row.availability.status === "unavailable");
    const genericKinds: readonly TeamIdentityProviderKindV1[] = context.kind === "home" ? ["workos_sso"] : [
        "oidc",
        "workos_sso",
        "github_app_identity",
    ];
    const generic = genericKinds.map((providerKind): IdentityEligibleProviderV1 => {
        const base = {
            v: 1 as const,
            providerId: null,
            providerKind,
            owner: context.kind,
            displayName: null,
        };
        const policy = resolveIdentityConnectionProviderKindPolicy(home, context, providerKind);
        if (policy === "unavailable") return unavailableEligibleProvider(base, "home_policy_unavailable");
        if (policy === "prohibited") return unavailableEligibleProvider(base, "home_policy_prohibited");
        const deployment = resolveTeamProviderKindDeploymentAvailability(input.env, providerKind);
        if (deployment !== "available") return unavailableEligibleProvider(base, deployment);
        const actionId = providerKind === "oidc"
            ? "identity.providers.create" as const
            : providerKind === "workos_sso"
                ? context.kind === "home"
                    ? "home.identity.workos.connection.create" as const
                    : "teams.identity.workos.connection.create" as const
                : "identity.githubApps.manifestSetup.start" as const;
        return {
            ...base,
            availability: { status: "available", setupChoice: { kind: "create_managed", actionId } },
        };
    });
    return Object.freeze([...existingAvailable, ...existingUnavailable, ...generic]);
}

/**
 * Lists non-secret provider descriptors. Managed rows are parsed from their safe
 * configuration projection; this path never reads or decrypts secret ciphertext
 * and never constructs a managed OAuth runtime.
 */
export async function listProviderDescriptors(
    env: NodeJS.ProcessEnv,
    context: ProviderCatalogContext = HOME_PROVIDER_CONTEXT,
): Promise<readonly ProviderDescriptorResolution[]> {
    // The deployment config may come from a file. Capture it before opening a transaction.
    const snapshot = resolveDeploymentProviderSnapshot(env);
    return await inReadSnapshot(tx => listProviderDescriptorsInTx(tx, env, context, undefined, undefined, snapshot));
}

/**
 * Returns the complete Home provider descriptors without database access when
 * neither deployment-managed collision checks nor managed Home providers apply.
 */
export function listStaticHomeProviderDescriptorsIfComplete(
    env: NodeJS.ProcessEnv,
    snapshot: DeploymentProviderSnapshot = resolveDeploymentProviderSnapshot(env),
): readonly ProviderDescriptorResolution[] | null {
    if (resolveConfiguredPublicServerUrl(env)) return null;
    for (const module of snapshot.modules) {
        const id = normalizeProviderId(module.id);
        if (snapshot.references.get(id)?.source === "deployment") return null;
    }
    const policy = resolveAuthPolicyFromEnv(env);
    return Object.freeze(snapshot.modules.flatMap((module) => {
        const id = normalizeProviderId(module.id);
        const runtime = snapshot.references.get(id);
        if (!id || !runtime || !module.auth) return [];
        return [{
            descriptor: module.auth.resolveFeatures({ env, policy }),
            reference: {
                id,
                source: runtime.source,
                runtimeFingerprint: runtime.runtimeFingerprint,
                context: HOME_PROVIDER_CONTEXT,
            },
            ...(module.auth.providerKind ? { providerKind: module.auth.providerKind } : {}),
        }];
    }));
}

export async function listProviderDescriptorsInTx(
    tx: Tx,
    env: NodeJS.ProcessEnv,
    context: ProviderCatalogContext = HOME_PROVIDER_CONTEXT,
    admittedHome?: Awaited<ReturnType<typeof readHomeGovernancePolicyInTx>>,
    readCapture?: TeamAuthenticationReadCapture,
    snapshot: DeploymentProviderSnapshot = resolveDeploymentProviderSnapshot(env),
    preloadedTeamConnections?: Readonly<{
        connections: readonly TeamIdentityConnectionView[];
        providers: ReadonlyMap<string, IdentityProviderInstanceReadResult>;
    }>,
): Promise<readonly ProviderDescriptorResolution[]> {
    const policy = resolveAuthPolicyFromEnv(env);
    const deploymentIds = snapshot.modules.flatMap((module) => {
        const id = normalizeProviderId(module.id);
        return snapshot.references.get(id)?.source === "deployment" ? [id] : [];
    });
    const managedDeploymentCollisions = new Set((readCapture ? readCapture.providers.filter(row => deploymentIds.includes(row.id)) : deploymentIds.length === 0
        ? []
        : await tx.identityProviderInstance.findMany({
            where: { id: { in: deploymentIds } },
            select: { id: true },
        })).map(({ id }) => normalizeProviderId(id)));
    const deployment = snapshot.modules.flatMap((module) => {
        const id = normalizeProviderId(module.id);
        const runtime = snapshot.references.get(id);
        if (!id || !runtime || !module.auth) return [];
        if (runtime.source === "deployment" && managedDeploymentCollisions.has(id)) return [];
        return [{
            descriptor: module.auth.resolveFeatures({ env, policy }),
            reference: {
                id,
                source: runtime.source,
                runtimeFingerprint: runtime.runtimeFingerprint,
                context,
            },
            ...(module.auth.providerKind ? { providerKind: module.auth.providerKind } : {}),
        }];
    });

    if (!resolveConfiguredPublicServerUrl(env)) return Object.freeze(deployment);
    const home = admittedHome ?? await readHomeGovernancePolicyInTx(tx, readCapture);
    const homeInstances = context.kind === "home"
        ? await listIdentityProviderInstancesInTx(tx, { owner: context, enabled: true }, readCapture) : [];
    const githubMetadata = await resolveManagedGitHubIdentityProviderRuntimeMetadataBatchInTx(tx, {
        home,
        inputs: homeInstances.flatMap((resolved) => resolved.status === "ready"
            && resolved.instance.kind === "github_app_identity"
            && !snapshot.references.has(normalizeProviderId(resolved.instance.id))
            ? [{ key: resolved.instance.id, env, context, provider: resolved.instance,
                connectionId: null, connectionRevision: null }] : []),
    }, readCapture);
    const homeWorkosIds = homeInstances.flatMap(resolved => resolved.status === "ready" && resolved.instance.kind === "workos_sso"
        ? [resolved.instance.id] : []);
    const { rows: workosRows, reads: homeWorkosReads } = await readTeamIdentityConnectionsByProviderIdsInTx(tx, {
        teamId: null,
        providerInstanceIds: homeWorkosIds,
        providers: new Map(homeInstances.flatMap(resolved => resolved.status === "ready" ? [[resolved.instance.id, resolved] as const] : [])),
    }, readCapture);
    const workosRowsByProvider = new Map<string, (typeof workosRows)[number][]>();
    for (const row of workosRows) {
        const rows = workosRowsByProvider.get(row.providerInstanceId) ?? [];
        rows.push(row);
        workosRowsByProvider.set(row.providerInstanceId, rows);
    }
    const managed = context.kind === "home"
        ? (await Promise.all(homeInstances
            .map(async (resolved): Promise<ProviderDescriptorResolution | null> => {
                if (resolved.status !== "ready") return null;
                const instance = resolved.instance;
                const id = normalizeProviderId(instance.id);
                // Built-ins own reserved ids. A deployment/database collision has no
                // winner: both are omitted so source order can never redefine an
                // immutable AccountIdentity provider namespace.
                if (snapshot.references.has(id)) return null;
                if (instance.kind === "oidc" && instance.config.kind === "oidc") {
                    const network = resolveManagedIdentityNetworkPolicy({
                        env,
                        timeoutSeconds: instance.config.httpTimeoutSeconds,
                        home,
                    });
                    return {
                        descriptor: resolveOidcAuthProviderFeatures({
                            displayName: instance.displayName,
                            allow: instance.config.allow,
                            storeRefreshToken: instance.config.storeRefreshToken,
                            ui: instance.config.ui,
                        }, policy),
                        reference: {
                            id,
                            source: "managed" as const,
                            runtimeFingerprint: computeManagedOidcRuntimeFingerprint({
                                securityRevision: instance.securityRevision,
                                connection: null,
                                networkFingerprint: network.fingerprint,
                            }),
                            context,
                        },
                        providerKind: instance.kind,
                    };
                }
                if (instance.kind === "github_app_identity") {
                    const metadata = githubMetadata.get(instance.id);
                    if (!metadata) return null;
                    return {
                        descriptor: resolveManagedGitHubAuthProviderFeatures({
                            displayName: instance.displayName,
                            enabled: true,
                            configured: true,
                        }, policy),
                        reference: {
                            id,
                            source: "managed" as const,
                            runtimeFingerprint: metadata.runtimeFingerprint,
                            context,
                        },
                        providerKind: instance.kind,
                    };
                }
                if (instance.kind === "workos_sso") {
                    const rows = workosRowsByProvider.get(instance.id) ?? [];
                    if (rows.length !== 1) return null;
                    const row = rows[0];
                    const read = homeWorkosReads.get(teamIdentityConnectionReferenceKey({ id: row.id, teamId: null }));
                    if (read?.status !== "ready") return null;
                    return projectTeamManagedProviderDescriptor({
                        env, context, connection: read.connection, provider: instance, snapshot, policy, home,
                        platform: resolveWorkosPlatformRuntimeMetadata(env), githubRuntimeFingerprint: null,
                    });
                }
                return null;
            }))).filter((item): item is ProviderDescriptorResolution => item !== null)
        : await listTeamManagedProviderDescriptorsInTx(tx, env, context, snapshot, policy, home, preloadedTeamConnections);
    return Object.freeze([...deployment, ...managed]);
}

function projectTeamManagedProviderDescriptor(input: Readonly<{
    env: NodeJS.ProcessEnv;
    context: ProviderCatalogContext;
    connection: TeamIdentityConnectionView<string | null>;
    provider: IdentityProviderInstanceView;
    snapshot: ReturnType<typeof resolveDeploymentProviderSnapshot>;
    policy: ReturnType<typeof resolveAuthPolicyFromEnv>;
    home: Awaited<ReturnType<typeof readHomeGovernancePolicyInTx>>;
    platform: ReturnType<typeof resolveWorkosPlatformRuntimeMetadata>;
    githubRuntimeFingerprint: string | null;
}>): ProviderDescriptorResolution | null {
    const { connection, provider } = input;
    if (
        connection.state !== "connected"
        || !provider.enabled
        || input.snapshot.references.has(normalizeProviderId(provider.id))
        || resolveIdentityConnectionProviderKindPolicy(input.home, input.context, provider.kind) !== "allowed"
    ) return null;
    const id = normalizeProviderId(provider.id);
    if (
        provider.kind === "oidc"
        && provider.config.kind === "oidc"
        && connection.externalReference.kind === "oidc"
    ) {
        const network = resolveManagedIdentityNetworkPolicy({
            env: input.env,
            timeoutSeconds: provider.config.httpTimeoutSeconds,
            home: input.home,
        });
        return {
            providerKind: provider.kind,
            descriptor: resolveOidcAuthProviderFeatures({
                displayName: provider.displayName,
                allow: provider.config.allow,
                storeRefreshToken: provider.config.storeRefreshToken,
                ui: provider.config.ui,
            }, input.policy),
            reference: {
                id,
                source: "managed",
                runtimeFingerprint: computeManagedOidcRuntimeFingerprint({
                    securityRevision: provider.securityRevision,
                    connection: { id: connection.id, revision: connection.revision },
                    networkFingerprint: network.fingerprint,
                }),
                context: input.context,
            },
        };
    }
    if (
        provider.kind === "workos_sso"
        && provider.config.kind === "workos_sso"
        && connection.externalReference.kind === "workos_sso"
        && connection.externalReference.organizationId !== null
        && connection.externalReference.connectionId !== null
        && input.platform.available
        && (!("mode" in input.platform) || resolveWorkosBrokerSignInRuntime({
            env: input.env,
            providerId: id,
            teamId: input.context.kind === "team" ? input.context.teamId : null,
            externalReference: connection.externalReference,
            platform: input.platform,
        }))
    ) {
        return {
            providerKind: provider.kind,
            descriptor: resolveWorkosAuthProviderFeatures({
                displayName: provider.displayName,
                enabled: true,
                configured: true,
                scope: input.context.kind,
            }, input.policy),
            reference: {
                id,
                source: "managed",
                runtimeFingerprint: computeTeamWorkosConnectionRuntimeFingerprint({
                    teamId: input.context.kind === "team" ? input.context.teamId : null,
                    connectionId: connection.id,
                    providerInstanceId: provider.id,
                    providerSecurityRevision: provider.securityRevision,
                    connectionRevision: connection.revision,
                    platformRuntimeFingerprint: input.platform.runtimeFingerprint,
                    externalReference: {
                        organizationId: connection.externalReference.organizationId,
                        connectionId: connection.externalReference.connectionId,
                    },
                }),
                context: input.context,
            },
        };
    }
    if (
        provider.kind === "github_app_identity"
        && connection.externalReference.kind === "github_app_identity"
        && input.githubRuntimeFingerprint !== null
    ) {
        return {
            providerKind: provider.kind,
            descriptor: resolveManagedGitHubAuthProviderFeatures({
                displayName: provider.displayName,
                enabled: true,
                configured: true,
            }, input.policy),
            reference: {
                id,
                source: "managed",
                runtimeFingerprint: input.githubRuntimeFingerprint,
                context: input.context,
            },
        };
    }
    return null;
}

async function listTeamManagedProviderDescriptorsInTx(
    tx: Tx,
    env: NodeJS.ProcessEnv,
    context: Extract<ProviderCatalogContext, { kind: "team" }>,
    snapshot: ReturnType<typeof resolveDeploymentProviderSnapshot>,
    policy: ReturnType<typeof resolveAuthPolicyFromEnv>,
    home: Awaited<ReturnType<typeof readHomeGovernancePolicyInTx>>,
    preloaded?: Readonly<{
        connections: readonly TeamIdentityConnectionView[];
        providers: ReadonlyMap<string, IdentityProviderInstanceReadResult>;
    }>,
): Promise<readonly ProviderDescriptorResolution[]> {
    const { connections, providers } = preloaded ?? await listTeamIdentityConnectionsWithProvidersInTx(tx, { teamId: context.teamId });
    const platform = resolveWorkosPlatformRuntimeMetadata(env);
    const githubMetadata = await resolveManagedGitHubIdentityProviderRuntimeMetadataBatchInTx(tx, {
        home,
        inputs: connections.flatMap(connection => {
            const resolved = providers.get(connection.providerInstanceId);
            return resolved?.status === "ready" && resolved.instance.kind === "github_app_identity"
                ? [{ key: connection.id, env, context, provider: resolved.instance, connectionId: connection.id, connectionRevision: connection.revision }]
                : [];
        }),
    });
    const projected = connections.map(connection => {
        const resolved = providers.get(connection.providerInstanceId);
        if (resolved?.status !== "ready") return null;
        const provider = resolved.instance;
        if (provider.owner.kind !== "home" && provider.owner.teamId !== context.teamId) return null;
        return projectTeamManagedProviderDescriptor({
            env,
            context,
            connection,
            provider,
            snapshot,
            policy,
            home,
            platform,
            githubRuntimeFingerprint: githubMetadata.get(connection.id)?.runtimeFingerprint ?? null,
        });
    });
    return projected.filter((item) => item !== null);
}

export type TeamAuthenticationConnectionDescriptorRead =
    | Readonly<{
        status: "ready";
        connection: TeamIdentityConnectionView;
        descriptor: ProviderDescriptorResolution | null;
    }>
    | Readonly<{ status: "not_found" | "unreadable" }>;

/**
 * Resolves the exact configured connection/provider descriptors used by Team
 * authentication for a bounded set of Teams. Connection rows, provider
 * instances, Home policy, and GitHub installation readiness are each loaded
 * set-wise; results stay keyed by the exact Team and connection identities.
 */
export async function readTeamAuthenticationConnectionDescriptorsInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        references: readonly Readonly<{ teamId: string; id: string }>[];
    }>,
    readCapture?: TeamAuthenticationReadCapture,
): Promise<ReadonlyMap<string, TeamAuthenticationConnectionDescriptorRead>> {
    const references = [...new Map(input.references.map((reference) => [
        teamIdentityConnectionReferenceKey(reference),
        reference,
    ])).values()];
    if (references.length === 0) return new Map();
    const connectionReads = await readTeamIdentityConnectionsByIdInTx(tx, { references }, readCapture);
    const connections = [...connectionReads.values()].flatMap((read) =>
        read.status === "ready" ? [read.connection] : []);
    const [home, providerReads] = await Promise.all([
        readHomeGovernancePolicyInTx(tx, readCapture),
        readIdentityProviderInstancePresentationsByIdsInTx(tx, {
            ids: connections.map((connection) => connection.providerInstanceId),
        }, readCapture),
    ]);
    const snapshot = resolveDeploymentProviderSnapshot(input.env);
    const policy = resolveAuthPolicyFromEnv(input.env);
    const platform = resolveWorkosPlatformRuntimeMetadata(input.env);
    const githubMetadata = await resolveManagedGitHubIdentityProviderRuntimeMetadataBatchInTx(tx, {
        inputs: connections.flatMap((connection) => {
            const providerRead = providerReads.get(normalizeProviderId(connection.providerInstanceId));
            if (providerRead?.status !== "ready" || providerRead.instance.kind !== "github_app_identity") return [];
            return [{
                key: teamIdentityConnectionReferenceKey(connection),
                env: input.env,
                context: { kind: "team" as const, teamId: connection.teamId },
                provider: providerRead.instance,
                connectionId: connection.id,
                connectionRevision: connection.revision,
            }];
        }),
    }, readCapture);
    const results = new Map<string, TeamAuthenticationConnectionDescriptorRead>();
    for (const connection of connections) {
        const key = teamIdentityConnectionReferenceKey(connection);
        const providerRead = providerReads.get(normalizeProviderId(connection.providerInstanceId));
        const provider = providerRead?.status === "ready" ? providerRead.instance : null;
        const descriptor = provider === null ? null : projectTeamManagedProviderDescriptor({
            env: input.env,
            context: { kind: "team", teamId: connection.teamId },
            connection,
            provider,
            snapshot,
            policy,
            home,
            platform,
            githubRuntimeFingerprint: githubMetadata.get(key)?.runtimeFingerprint ?? null,
        });
        results.set(key, { status: "ready", connection, descriptor });
    }
    for (const reference of references) {
        const key = teamIdentityConnectionReferenceKey(reference);
        if (results.has(key)) continue;
        const read = connectionReads.get(key);
        results.set(key, { status: read?.status === "unreadable" ? "unreadable" : "not_found" });
    }
    return results;
}

/**
 * Non-secret presentation leaves used to project already-linked identities. Loaded once per request
 * so row mapping stays synchronous and cannot fan out into per-identity lookups.
 */
export type ProviderPresentation = Readonly<{
    id: AuthProviderId;
    extractLinkedProvider: IdentityProvider["extractLinkedProvider"];
    extractProfileBadge: IdentityProvider["extractProfileBadge"];
    extractSocialProfile: IdentityProvider["extractSocialProfile"];
}>;

const MANAGED_WORKOS_PRESENTATION: Omit<ProviderPresentation, "id"> = Object.freeze({
    // Call-time read: the WorkOS module imports this catalog back through account identity lifecycle.
    extractLinkedProvider: (profile) => extractWorkosLinkedProvider(profile),
    extractProfileBadge: undefined,
    extractSocialProfile: undefined,
});

function normalizeProviderId(id: string): AuthProviderId {
    return id.toString().trim().toLowerCase();
}

/** Canonical managed-OIDC runtime identity, shared by safe projection and live construction. */
export function computeManagedOidcRuntimeFingerprint(input: Readonly<{
    securityRevision: number;
    connection: Readonly<{ id: string; revision: number }> | null;
    networkFingerprint: string;
}>): string {
    const connection = input.connection === null
        ? "home"
        : `team:${input.connection.id}:${input.connection.revision}`;
    return `managed-oidc:v1:${input.securityRevision}:${connection}:${input.networkFingerprint}`;
}

function managedIdentityProviderCallbackUrl(
    publicServerUrl: string,
    provider: Readonly<{ id: string; kind: TeamIdentityProviderKindV1 }>,
): string {
    return provider.kind === "github_app_identity"
        ? managedGitHubAppUserAuthorizationCallbackUrl(publicServerUrl)
        : oauthCallbackUrl(publicServerUrl, provider.id);
}

/**
 * The redirect URI an administrator registers at the identity provider. It is
 * the same value the runtime below presents as `redirect_uri`, derived from
 * the Home's public server URL and never persisted; `null` when the Home has no
 * public URL, so a projection omits the field instead of showing a guess.
 */
export function identityProviderCallbackUrl(
    publicServerUrl: string | undefined,
    provider: Readonly<{ id: string; kind: TeamIdentityProviderKindV1 }>,
): string | null {
    return publicServerUrl ? managedIdentityProviderCallbackUrl(publicServerUrl, provider) : null;
}

function projectManagedOidcRuntime(input: Readonly<{
    env: NodeJS.ProcessEnv;
    context: ProviderCatalogContext;
    publicServerUrl: string;
    home: Awaited<ReturnType<typeof readHomeGovernancePolicyInTx>>;
    resolved: IdentityProviderInstanceRuntimeResult;
    connection: Pick<TeamIdentityConnectionView, "id" | "revision" | "settings"> | null;
}>): Readonly<{ module: ProviderModule; reference: ProviderReference }> | null {
    const { resolved } = input;
    if (
        resolved.status !== "ready"
        || resolved.instance.kind !== "oidc"
        || resolved.instance.config.kind !== "oidc"
    ) return null;
    const config = resolved.instance.config;
    const connectionSettings = input.connection?.settings.kind === "oidc"
        ? input.connection.settings
        : null;
    const connectionAllow = connectionSettings
        ? normalizeOidcAllowRules({
            usersAllowlist: connectionSettings.allowedUsers,
            emailDomains: connectionSettings.allowedEmailDomains,
            groupsAny: connectionSettings.groupsAny,
            groupsAll: connectionSettings.groupsAll,
        })
        : null;
    const network = resolveManagedIdentityNetworkPolicy({
        env: input.env,
        timeoutSeconds: config.httpTimeoutSeconds,
        home: input.home,
    });
    const runtimeFingerprint = computeManagedOidcRuntimeFingerprint({
        securityRevision: resolved.instance.securityRevision,
        connection: input.connection,
        networkFingerprint: network.fingerprint,
    });
    const broker = resolveManagedOidcBrokerSignIn(resolved.instance, input.publicServerUrl);
    const instance = {
        id: resolved.instance.id,
        type: "oidc" as const,
        displayName: resolved.instance.displayName,
        issuer: config.issuer,
        clientId: config.clientId,
        clientAuthenticationMethod: config.clientAuthenticationMethod,
        redirectUrl: managedIdentityProviderCallbackUrl(input.publicServerUrl, resolved.instance),
        scopes: config.scopes,
        httpTimeoutSeconds: config.httpTimeoutSeconds,
        claims: config.claims,
        allow: config.allow,
        fetchUserInfo: config.fetchUserInfo,
        ui: config.ui,
    };
    const teamConnection = input.context.kind === "team" && input.connection && connectionAllow
        ? { teamId: input.context.teamId, connectionId: input.connection.id, allow: connectionAllow }
        : undefined;
    let module: ProviderModule;
    if (config.brokerCredential) {
        if (!broker) return null;
        module = createBrokerOidcProviderModule({ ...instance, storeRefreshToken: false }, broker, runtimeFingerprint, network.policy, teamConnection);
    } else {
        if (resolved.secrets?.kind !== "oidc") return null;
        const localConnection = input.context.kind === "team" && input.connection
            ? { teamId: input.context.teamId, connectionId: input.connection.id, allow: connectionAllow ?? config.allow }
            : undefined;
        module = createOidcProviderModule({
            ...instance,
            clientSecret: resolved.secrets.clientSecret,
            storeRefreshToken: config.storeRefreshToken,
        }, runtimeFingerprint, network.policy, localConnection);
    }
    return {
        module,
        reference: {
            id: resolved.instance.id,
            source: "managed",
            runtimeFingerprint,
            context: input.context,
        },
    };
}

async function resolveManagedModuleWithReferenceInTx(
    tx: Tx,
    env: NodeJS.ProcessEnv,
    id: string,
    context: ProviderCatalogContext,
    purpose: ProviderRuntimePurpose,
    capture?: IdentityProviderCatalogRuntimeCapture,
): Promise<Readonly<{ module: ProviderModule; reference: ProviderReference }> | null> {
    const publicServerUrl = resolveConfiguredPublicServerUrl(env);
    if (!publicServerUrl) return null;
    const includeDisabled = purpose === "identity_connection_test";
    const connectionRow = context.kind === "team"
        ? capture ? capture.connectionRowsByProvider.get(id)?.[0] ?? null : await tx.teamIdentityConnection.findUnique({
            where: { teamId_providerInstanceId: { teamId: context.teamId, providerInstanceId: id } },
            select: { id: true },
        })
        : null;
    const connectionResult = context.kind === "team" && connectionRow
        ? capture ? capture.connectionReads.get(teamIdentityConnectionReferenceKey({ id: connectionRow.id, teamId: context.teamId }))
            : await readTeamIdentityConnectionInTx(tx, { id: connectionRow.id, teamId: context.teamId })
        : null;
    const connection = connectionResult?.status === "ready" ? connectionResult.connection : null;
    if (context.kind === "team" && !connection && !includeDisabled) return null;
    if (context.kind === "team" && connection && !connection.enabled && !includeDisabled) return null;
    let resolved = capture ? resolveIdentityProviderRuntimeForOwner(capture.providers.get(id), context, includeDisabled)
        : await resolveIdentityProviderInstanceRuntimeInTx(tx, {
        id,
        owner: context,
        ...(includeDisabled ? { includeDisabled: true } : {}),
    });
    if (context.kind === "team" && resolved.status === "not_found") {
        // A Team-owned provider draft can be validated before its connection is
        // created. A Home-owned provider is reachable in Team context only
        // through an existing Team connection.
        if (!connection) return null;
        resolved = capture ? resolveIdentityProviderRuntimeForOwner(capture.providers.get(id), HOME_PROVIDER_CONTEXT, includeDisabled)
            : await resolveIdentityProviderInstanceRuntimeInTx(tx, {
            id,
            owner: HOME_PROVIDER_CONTEXT,
            ...(includeDisabled ? { includeDisabled: true } : {}),
        });
    }
    if (resolved.status !== "ready") return null;
    const home = capture ? capture.home : await readHomeGovernancePolicyInTx(tx);
    // Publication and execution share the scoped policy owner: Team-kind
    // narrowing never governs a Home sign-in binding.
    if (resolveIdentityConnectionProviderKindPolicy(home, context, resolved.instance.kind) !== "allowed") {
        return null;
    }
    if (resolved.instance.kind === "oidc") {
        return projectManagedOidcRuntime({
            env,
            context,
            publicServerUrl,
            home,
            resolved,
            connection: connection ? {
                id: connection.id,
                revision: connection.revision,
                settings: connection.settings,
            } : null,
        });
    }
    if (resolved.instance.kind === "github_app_identity") {
        const github = capture ? capture.githubModules.get(id) : await resolveManagedGitHubIdentityProviderModuleInTx(tx, {
            env,
            context,
            provider: resolved.instance,
            connectionId: connection?.id ?? null,
            connectionRevision: connection?.revision ?? null,
            publicServerUrl,
        });
        return github
            ? {
                module: github.module,
                reference: {
                    id: resolved.instance.id,
                    source: "managed",
                    runtimeFingerprint: github.runtimeFingerprint,
                    context,
                },
            }
            : null;
    }
    return null;
}

async function resolveTeamWorkosModuleWithReferenceInTx(
    tx: Tx,
    env: NodeJS.ProcessEnv,
    id: string,
    context: ProviderCatalogContext,
    purpose: ProviderRuntimePurpose,
    capture?: IdentityProviderCatalogRuntimeCapture,
): Promise<Readonly<{ module: ProviderModule; reference: ProviderReference }> | null> {
    const teamId = context.kind === "team" ? context.teamId : null;
    const connections = capture ? capture.connectionRowsByProvider.get(id) ?? [] : await tx.teamIdentityConnection.findMany({
        where: { teamId, providerInstanceId: id },
        select: { id: true },
    });
    if (connections.length !== 1) return null;
    const connection = connections[0];
    const runtime = await resolveTeamWorkosConnectionRuntimeInTx(tx, {
        env,
        teamId,
        connectionId: connection.id,
        ...(purpose === "identity_connection_test" ? { includeDisabled: true } : {}),
        ...(capture ? { admitted: {
            connection: capture.connectionReads.get(teamIdentityConnectionReferenceKey({ id: connection.id, teamId })) ?? { status: "not_found" as const },
            provider: resolveTeamWorkosProviderInstanceFromRuntimeResult(capturedProviderInContext(capture, id, context, purpose === "identity_connection_test")),
            platform: capture.platform,
        } } : {}),
    });
    if (runtime.status !== "ready") return null;
    if (resolveIdentityConnectionProviderKindPolicy(capture ? capture.home : await readHomeGovernancePolicyInTx(tx), context, "workos_sso") !== "allowed") return null;
    const publicServerUrl = resolveConfiguredPublicServerUrl(env);
    if (!publicServerUrl) return null;
    return {
        module: createWorkosProviderModule({
            providerInstanceId: runtime.provider.id,
            displayName: runtime.provider.displayName,
            enabled: runtime.provider.enabled && runtime.connection.enabled,
            redirectUrl: runtime.brokerSignIn?.returnUrl
                ?? managedIdentityProviderCallbackUrl(publicServerUrl, { id: runtime.provider.id, kind: "workos_sso" }),
            externalReference: runtime.connection.externalReference,
            ...(runtime.brokerSignIn ? { brokerSignIn: runtime.brokerSignIn } : { platform: runtime.platform }),
            connectionBinding: { id: runtime.connection.id, revision: runtime.connection.revision },
            ...(context.kind === "team" ? { teamConnection: { teamId: context.teamId, connectionId: connection.id } } : {}),
        }),
        reference: {
            id: runtime.provider.id,
            source: "managed",
            runtimeFingerprint: runtime.runtimeFingerprint,
            context,
        },
    };
}

async function resolveModuleWithReferenceInTx(
    tx: Tx,
    env: NodeJS.ProcessEnv,
    id: string,
    context: ProviderCatalogContext,
    purpose: ProviderRuntimePurpose = "oauth_start",
    capture?: IdentityProviderCatalogRuntimeCapture,
): Promise<Readonly<{ module: ProviderModule; reference: ProviderReference }> | null> {
    const normalized = normalizeProviderId(id);
    if (!normalized) return null;

    const snapshot = capture ? capture.snapshot : resolveDeploymentProviderSnapshot(env);
    const module = snapshot.modules.find((candidate) => normalizeProviderId(candidate.id) === normalized);
    if (!module) {
        const workos = await resolveTeamWorkosModuleWithReferenceInTx(tx, env, normalized, context, purpose, capture);
        return workos ?? await resolveManagedModuleWithReferenceInTx(tx, env, normalized, context, purpose, capture);
    }

    const runtime = snapshot.references.get(normalized);
    // Fail closed: a composed module without a settled runtime reference cannot be bound or compared.
    if (!runtime) return null;
    if (runtime.source === "deployment" && (capture ? capture.providers.has(normalized) : await tx.identityProviderInstance.findUnique({
        where: { id: normalized },
        select: { id: true },
    }))) return null;

    return {
        module,
        reference: {
            id: normalized,
            source: runtime.source,
            runtimeFingerprint: runtime.runtimeFingerprint,
            context,
        },
    };
}

async function resolveModuleWithReference(
    env: NodeJS.ProcessEnv,
    id: string,
    context: ProviderCatalogContext,
    purpose: ProviderRuntimePurpose = "oauth_start",
): Promise<Readonly<{ module: ProviderModule; reference: ProviderReference }> | null> {
    return await inReadSnapshot(async (tx) => await resolveModuleWithReferenceInTx(tx, env, id, context, purpose));
}

/** Resolves the OAuth leaf of one provider instance plus the reference callers must bind. */
export async function resolveOAuthRuntimeById(
    env: NodeJS.ProcessEnv,
    id: string,
    context: ProviderCatalogContext = HOME_PROVIDER_CONTEXT,
    purpose: ProviderRuntimePurpose = "oauth_start",
): Promise<ProviderRuntimeResolution<OAuthFlowProvider> | null> {
    const resolved = await resolveModuleWithReference(env, id, context, purpose);
    if (!resolved?.module.oauth) return null;
    return { provider: resolved.module.oauth, reference: resolved.reference };
}

export async function resolveOAuthRuntimeByIdInTx(
    tx: Tx,
    env: NodeJS.ProcessEnv,
    id: string,
    context: ProviderCatalogContext = HOME_PROVIDER_CONTEXT,
    purpose: ProviderRuntimePurpose = "oauth_start",
): Promise<ProviderRuntimeResolution<OAuthFlowProvider> | null> {
    const resolved = await resolveModuleWithReferenceInTx(tx, env, id, context, purpose);
    if (!resolved?.module.oauth) return null;
    return { provider: resolved.module.oauth, reference: resolved.reference };
}

/** Resolves the identity leaf of one provider instance plus its current reference. */
export async function resolveIdentityRuntimeById(
    env: NodeJS.ProcessEnv,
    id: string,
    context: ProviderCatalogContext = HOME_PROVIDER_CONTEXT,
): Promise<ProviderRuntimeResolution<IdentityProvider> | null> {
    const resolved = await resolveModuleWithReference(env, id, context);
    if (!resolved?.module.identity) return null;
    return { provider: resolved.module.identity, reference: resolved.reference };
}

/**
 * Re-resolves a previously bound reference and proves the runtime that would execute now is the
 * runtime that was bound.
 *
 * `purpose` is a closed internal guard describing which provider operation the runtime serves; it is
 * distinct from the persisted OAuth-attempt purpose. Built-in and deployment instances have no
 * enabled state or context restriction, so every purpose is eligible for them today. Purposes exist
 * on this boundary so callback and finalization comparisons state which operation they authorize.
 */
export async function resolveRuntime(input: {
    env: NodeJS.ProcessEnv;
    reference: ProviderReference;
    purpose: ProviderRuntimePurpose;
}): Promise<ProviderRuntimeResult> {
    return await inReadSnapshot(async (tx) => await resolveRuntimeInTx(tx, input));
}

export async function resolveRuntimeInTx(tx: Tx, input: {
    env: NodeJS.ProcessEnv;
    reference: ProviderReference;
    purpose: ProviderRuntimePurpose;
}, readCapture?: TeamAuthenticationReadCapture): Promise<ProviderRuntimeResult> {
    const capture = readCapture ? await captureIdentityProviderRuntimeFactsInTx(tx, {
        env: input.env, teamId: input.reference.context.kind === 'team' ? input.reference.context.teamId : null,
        providerIds: [input.reference.id], readCapture,
    }) : undefined;
    const resolved = await resolveModuleWithReferenceInTx(
        tx,
        input.env,
        input.reference.id,
        input.reference.context,
        input.purpose,
        capture,
    );
    if (!resolved) return { ok: false, code: "auth_provider_unavailable" };
    if (!isSameProviderReference(resolved.reference, input.reference)) {
        return { ok: false, code: "auth_provider_configuration_changed" };
    }
    return { ok: true, module: resolved.module, reference: resolved.reference };
}

/**
 * Batches the presentation leaves for a set of already-linked provider ids.
 *
 * Ids with no current provider instance are omitted: a linked identity for a removed provider still
 * projects through its stored row, it simply has no provider-specific presentation left.
 */
export async function describeLinkedIds(input: {
    env: NodeJS.ProcessEnv;
    providerIds: readonly string[];
}): Promise<ReadonlyMap<AuthProviderId, ProviderPresentation>> {
    if (input.providerIds.length === 0) return new Map();
    const snapshot = resolveDeploymentProviderSnapshot(input.env);
    return await inReadSnapshot(tx => describeLinkedIdsInTx(tx, input, snapshot));
}

export async function describeLinkedIdsInTx(tx: Tx, input: {
    env: NodeJS.ProcessEnv;
    providerIds: readonly string[];
}, deploymentSnapshot?: DeploymentProviderSnapshot): Promise<ReadonlyMap<AuthProviderId, ProviderPresentation>> {
    const wanted = new Set(input.providerIds.map(normalizeProviderId).filter(Boolean));
    const presentation = new Map<AuthProviderId, ProviderPresentation>();
    if (wanted.size === 0) return presentation;

    const snapshot = deploymentSnapshot ?? resolveDeploymentProviderSnapshot(input.env);
    const managed = await readIdentityProviderInstancePresentationsByIdsInTx(tx, { ids: [...wanted] });
    for (const module of snapshot.modules) {
        const id = normalizeProviderId(module.id);
        const reference = snapshot.references.get(id);
        if (!wanted.has(id) || !reference || !module.auth) continue;
        // A deployment provider whose id is also stored in this Home has no winner; see listProviderDescriptorsInTx.
        if (reference.source === "deployment" && (managed.get(id)?.status ?? "not_found") !== "not_found") continue;
        presentation.set(id, {
            id,
            extractLinkedProvider: module.identity?.extractLinkedProvider,
            extractProfileBadge: module.identity?.extractProfileBadge,
            extractSocialProfile: module.identity?.extractSocialProfile,
        });
    }

    const managedGitHubProviders: IdentityProviderInstanceView[] = [];
    for (const [id, resolved] of managed) {
        if (resolved.status !== "ready" || snapshot.references.has(id)) continue;
        if (resolved.instance.kind !== "workos_sso") {
            managedGitHubProviders.push(resolved.instance);
        }
    }
    const managedGitHubPresentations = managedGitHubProviders.length > 0
        ? await resolveManagedGitHubIdentityProviderPresentationsInTx(tx, managedGitHubProviders)
        : null;

    for (const [id, resolved] of managed) {
        if (resolved.status !== "ready" || snapshot.references.has(id)) continue;
        const leaves = resolved.instance.kind === "workos_sso"
            ? MANAGED_WORKOS_PRESENTATION
            : managedGitHubPresentations?.get(resolved.instance.id) ?? null;
        presentation.set(id, {
            id,
            extractLinkedProvider: leaves?.extractLinkedProvider,
            extractProfileBadge: leaves?.extractProfileBadge,
            extractSocialProfile: leaves?.extractSocialProfile,
        });
    }

    return presentation;
}
