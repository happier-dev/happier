import { AUTH_TOKEN_AUTHENTICATION_EVIDENCE_MAX_ITEMS, AuthTokenAuthenticationEvidenceSnapshotV1Schema, StoredAuthTokenAuthenticationEvidenceSnapshotV1Schema, authTokenAuthenticationEvidenceIdentityV1, type AuthTokenAuthenticationEvidenceSnapshotV1, type AuthTokenAuthenticationEvidenceV1 } from '@happier-dev/protocol/auth/authToken';

import {
    readAccountLoginViabilityFactsAfterProviderRemovalInTx,
    resolveAvailableAccountAuthenticationMethodIdsForDecisions,
} from "@/app/auth/methods/effectiveAccountLoginMethods";
import { resolveEffectiveHomeAuthMethodsInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { resolveAuthMethodRegistry } from "@/app/auth/methods/registry";
import {
    listProviderDescriptorsInTx,
    readTeamAuthenticationConnectionDescriptorsInTx,
    resolveRuntimeInTx,
    type ProviderDescriptorResolution,
    type TeamAuthenticationConnectionDescriptorRead,
} from "@/app/auth/providers/identityProviderCatalog";
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { teamIdentityConnectionReferenceKey } from "@/app/teams/identity/teamIdentityConnectionLifecycle";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { TeamAuthenticationReadCapture } from '@/app/auth/entry/teamAuthenticationReadCapture';

function normalized(value: string): string {
    return value.trim().toLowerCase();
}

export class AuthenticationEvidenceLimitError extends Error {
    readonly code = "credential_authentication_evidence_limit" as const;

    constructor() {
        super("The credential authentication-evidence bound would be exceeded");
        this.name = "AuthenticationEvidenceLimitError";
    }
}

export function parseAuthenticationEvidenceSnapshot(value: unknown): AuthTokenAuthenticationEvidenceSnapshotV1 | null {
    const parsed = StoredAuthTokenAuthenticationEvidenceSnapshotV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** Reads current credential evidence once per Account, reusing facts already captured by Team qualification. */
export async function resolveCurrentAuthenticationEvidenceInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        accountId: string;
        evidence: readonly AuthTokenAuthenticationEvidenceV1[] | undefined;
        teamConnectionDescriptors?: ReadonlyMap<string, TeamAuthenticationConnectionDescriptorRead>;
        effectiveHomeMethods?: Awaited<ReturnType<typeof resolveEffectiveHomeAuthMethodsInTx>>;
        homeProviderDescriptors?: readonly ProviderDescriptorResolution[];
    }>,
    readCapture?: TeamAuthenticationReadCapture,
): Promise<readonly AuthTokenAuthenticationEvidenceV1[]> {
    const inputEvidence = input.evidence ?? [];
    if (inputEvidence.length === 0) return [];
    // A sign-in method can be turned on in the running Home; its evidence counts from then on.
    const env = await readHomeEffectiveEnv({ env: input.env, tx });
    const registeredHomeMethods = inputEvidence.some((item) => item.kind === "home_method")
        ? new Set(resolveAuthMethodRegistry(env).map((method) => normalized(method.id)))
        : undefined;
    const seen = new Set<string>();
    const evidence = inputEvidence.filter((item) => {
        if (item.kind === "home_method" && !registeredHomeMethods?.has(normalized(item.methodId))) return false;
        const key = authTokenAuthenticationEvidenceIdentityV1(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    if (evidence.length === 0) return [];

    const homeMethods = evidence.filter((item) => item.kind === "home_method");
    const providers = evidence.filter((item): item is Extract<AuthTokenAuthenticationEvidenceV1, { kind: "provider" }> =>
        item.kind === "provider");
    const providerIdentityIds = [...new Set(providers.map((item) => item.identityId))];
    const providerIdentityIdSet = new Set(providerIdentityIds);
    const teamProviderConnectionIds = [...new Set(providers.flatMap((item) =>
        item.teamConnectionId ? [item.teamConnectionId] : []))];
    const teamProviderConnectionIdSet = new Set(teamProviderConnectionIds);
    const readIdentitiesChunked = async () => {
        const rows: Array<{ id: string; accountId: string; provider: string; eligibilityStatus: string }> = [];
        for (const ids of portableQueryChunks({ values: providerIdentityIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            rows.push(...await tx.accountIdentity.findMany({
                where: { id: { in: [...ids] } },
                select: { id: true, accountId: true, provider: true, eligibilityStatus: true },
            }));
        }
        return rows;
    };
    const readTeamConnectionsChunked = async () => {
        const rows: Array<{ id: string; teamId: string | null }> = [];
        for (const ids of portableQueryChunks({ values: teamProviderConnectionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            rows.push(...await tx.teamIdentityConnection.findMany({
                where: { id: { in: [...ids] } },
                select: { id: true, teamId: true },
            }));
        }
        return rows;
    };
    const [effectiveHome, accountFacts, account, identities, teamConnectionRows, homeDescriptors] = await Promise.all([
        (homeMethods.length > 0 || providers.some((item) => !item.teamConnectionId))
            && input.effectiveHomeMethods === undefined
            ? resolveEffectiveHomeAuthMethodsInTx(tx, { env })
            : null,
        homeMethods.length > 0
            ? readAccountLoginViabilityFactsAfterProviderRemovalInTx(tx, {
                accountId: input.accountId,
                env,
                excludedProviderId: null,
                identityEligibility: "current",
            }, readCapture)
            : null,
        providers.length > 0
            ? readCapture ? readCapture.account : tx.account.findUnique({ where: { id: input.accountId }, select: { status: true } })
            : null,
        providers.length > 0
            ? readCapture ? readCapture.identities.filter(identity => providerIdentityIdSet.has(identity.id)) : readIdentitiesChunked()
            : [],
        teamProviderConnectionIds.length > 0 && input.teamConnectionDescriptors === undefined
            ? readCapture ? readCapture.connections.filter(connection => teamProviderConnectionIdSet.has(connection.id)) : readTeamConnectionsChunked()
            : [],
        providers.some((item) => !item.teamConnectionId) && input.homeProviderDescriptors === undefined
            ? listProviderDescriptorsInTx(tx, env, undefined, undefined, readCapture)
            : [],
    ]);
    const resolvedEffectiveHome = input.effectiveHomeMethods ?? effectiveHome;
    const resolvedHomeDescriptors = input.homeProviderDescriptors ?? homeDescriptors;
    const teamDescriptors = input.teamConnectionDescriptors
        ?? await readTeamAuthenticationConnectionDescriptorsInTx(tx, {
            env,
            references: teamConnectionRows.flatMap((connection) => connection.teamId === null
                ? []
                : [{ id: connection.id, teamId: connection.teamId }]),
        }, readCapture);
    const availableHomeMethods = resolvedEffectiveHome?.status === "ready" && accountFacts !== null
        ? new Set(resolveAvailableAccountAuthenticationMethodIdsForDecisions(
            resolvedEffectiveHome.decisions,
            accountFacts,
        ))
        : new Set<string>();
    const effectiveHomeById = new Map(resolvedEffectiveHome?.status === "ready"
        ? resolvedEffectiveHome.decisions.map((decision) => [normalized(decision.id), decision] as const)
        : []);
    const identityById = new Map(identities.map((identity) => [identity.id, identity] as const));
    const teamConnectionById = new Map([
        ...teamConnectionRows.map((connection) => [connection.id, connection] as const),
        ...[...teamDescriptors.values()].flatMap((read) => read.status === "ready"
            ? [[read.connection.id, { id: read.connection.id, teamId: read.connection.teamId }] as const]
            : []),
    ]);
    const homeDescriptorById = new Map(resolvedHomeDescriptors.map((descriptor) => [
        normalized(descriptor.reference.id),
        descriptor,
    ]));

    const current: AuthTokenAuthenticationEvidenceV1[] = [];
    for (const item of evidence) {
        if (item.kind === "home_method") {
            if (availableHomeMethods.has(normalized(item.methodId))) current.push(item);
            continue;
        }
        const identity = identityById.get(item.identityId);
        if (account?.status !== "active"
            || identity?.accountId !== input.accountId
            || normalized(identity.provider) !== normalized(item.providerId)
            || identity.eligibilityStatus === "ineligible") continue;

        const descriptor = item.teamConnectionId
            ? (() => {
                const connectionId = item.teamConnectionId;
                if (!connectionId) return null;
                const connection = teamConnectionById.get(connectionId);
                if (!connection || connection.teamId === null) return null;
                const read = teamDescriptors.get(teamIdentityConnectionReferenceKey(connection));
                if (read?.status !== "ready"
                    || read.connection.state !== "connected"
                    || normalized(read.connection.providerInstanceId) !== normalized(item.providerId)
                    || read.descriptor?.reference.runtimeFingerprint !== item.runtimeFingerprint) return null;
                return read.descriptor;
            })()
            : (() => {
                const resolved = homeDescriptorById.get(normalized(item.providerId));
                return resolved?.reference.runtimeFingerprint === item.runtimeFingerprint ? resolved : null;
            })();
        if (!descriptor || !(await resolveRuntimeInTx(tx, {
            env,
            reference: descriptor.reference,
            purpose: "oauth_finalize",
        }, readCapture)).ok) continue;
        if (item.teamConnectionId) {
            current.push(item);
            continue;
        }
        const decision = effectiveHomeById.get(normalized(item.providerId));
        if (decision?.actions.some((action) =>
            (action.id === "login" || action.id === "connect") && action.enabled)) current.push(item);
    }
    return current;
}

export async function mergeCurrentAuthenticationEvidenceInTx(
    tx: Tx,
    input: Readonly<{
        env: NodeJS.ProcessEnv;
        accountId: string;
        initiating: readonly AuthTokenAuthenticationEvidenceV1[] | undefined;
        newlyVerified: readonly AuthTokenAuthenticationEvidenceV1[] | undefined;
    }>,
): Promise<readonly AuthTokenAuthenticationEvidenceV1[]> {
    const merged = await resolveCurrentAuthenticationEvidenceInTx(tx, {
        env: input.env,
        accountId: input.accountId,
        evidence: [...(input.initiating ?? []), ...(input.newlyVerified ?? [])],
    });
    if (merged.length > AUTH_TOKEN_AUTHENTICATION_EVIDENCE_MAX_ITEMS) throw new AuthenticationEvidenceLimitError();
    return merged;
}

/**
 * Resolve the exact AccountIdentity row after the provider lifecycle owner has
 * linked it. The OAuth reference is copied opaquely; callers never derive or
 * interpret its fingerprint.
 */
export async function readOAuthAuthenticationEvidenceInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        providerId: string;
        runtimeFingerprint: string;
        teamConnectionId?: string;
    }>,
): Promise<readonly AuthTokenAuthenticationEvidenceV1[] | undefined> {
    const identity = await tx.accountIdentity.findFirst({
        where: { accountId: input.accountId, provider: input.providerId },
        select: { id: true },
    });
    if (!identity) return undefined;
    return createOAuthAuthenticationEvidence({ ...input, identityId: identity.id });
}

export function createOAuthAuthenticationEvidence(input: Readonly<{
    identityId: string;
    providerId: string;
    runtimeFingerprint: string;
    teamConnectionId?: string;
}>): readonly AuthTokenAuthenticationEvidenceV1[] {
    return [{
        kind: "provider",
        providerId: input.providerId,
        identityId: input.identityId,
        runtimeFingerprint: input.runtimeFingerprint,
        ...(input.teamConnectionId ? { teamConnectionId: input.teamConnectionId } : {}),
    }];
}
