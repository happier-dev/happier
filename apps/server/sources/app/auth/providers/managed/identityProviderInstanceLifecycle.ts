import { isHappierCloudCredentialDeployment, resolveConfiguredPublicServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import { isPrivateDeploymentBrokerConfigured } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { sameBrokerOwnerV1 } from '@happier-dev/protocol/broker/brokerEntryV1';
import { sameOidcBrokerSignInBinding, type OidcBrokerCredentialV1 } from '@happier-dev/protocol/identity/oidcBrokerV1';
import { oauthCallbackUrl } from '@/app/oauth/oauthCallbackUrl';
import { randomUUID } from "node:crypto";
import { normalizeTeamAuthenticationPolicyV1, TeamAuthenticationPolicyV1Schema } from '@happier-dev/protocol/auth/entry';

import type { ProviderCatalogContext } from "@/app/auth/providers/providerReference";
import { resolveDeploymentProviderSnapshot } from "@/app/auth/providers/providerModules";
import { resolveAuthMethodRegistry } from "@/app/auth/methods/registry";
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { TeamAuthenticationReadCapture } from '@/app/auth/entry/teamAuthenticationReadCapture';
import { acquireAccountSessionOwnerMetadataFencesInTx, type AccountAdmissionIntent } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { readHomeGovernanceChangeAccountIdsInTx } from "@/app/home/governance/governanceChanges";
import { readIdentityProviderTeamIdsInTx, readTeamChangePublicationAudienceInTx } from "@/app/teams/teamChanges";

import {
    parseIdentityProviderConfig,
    parseIdentityProviderSecrets,
    type IdentityProviderConfig,
    type IdentityProviderSecrets,
    type ManagedIdentityProviderKind,
} from "./identityProviderDocuments";
import { decryptIdentityProviderSecrets, encryptIdentityProviderSecrets } from "./identityProviderSecretCipher";
import { isGitHubAppInstallationEligibleForOwnerInTx } from "@/app/integrations/github/githubAppInstallationEligibility";
import { publishProviderLinkedIdentityChangesInTx, readProviderLinkedAccountIdsInTx } from "@/app/auth/providers/accountIdentityLifecycle";
import { applyTeamSessionAuthenticationContextEffectsInTx, readTeamSessionAuthenticationContextChangeAudienceInTx } from "@/app/teams/memberships/sessionAccessEffects";

export type IdentityProviderInstanceView = Readonly<{
    id: string;
    owner: ProviderCatalogContext;
    kind: ManagedIdentityProviderKind;
    displayName: string;
    enabled: boolean;
    firstEnabledAt: Date | null;
    securityRevision: number;
    revision: number;
    lastSuccessfulTest: Readonly<{
        testedAt: Date;
        runtimeFingerprint: string;
        securityRevision: number;
    }> | null;
    config: IdentityProviderConfig;
    githubAppInstallationId: string | null;
    createdByAccountId: string | null;
    createdAt: Date;
    updatedAt: Date;
}>;

export type IdentityProviderInstanceRow = Readonly<{
    id: string;
    ownerTeamId: string | null;
    kind: string;
    displayName: string;
    enabled: boolean;
    firstEnabledAt: Date | null;
    securityRevision: number;
    revision: number;
    lastSuccessfulTestAt: Date | null;
    lastSuccessfulTestRuntimeFingerprint: string | null;
    lastSuccessfulTestSecurityRevision: number | null;
    config: unknown;
    githubAppInstallationId: string | null;
    encryptedSecrets: Uint8Array<ArrayBufferLike> | null;
    createdByAccountId: string | null;
    createdAt: Date;
    updatedAt: Date;
}>;

type IdentityProviderInstanceSafeRow = Omit<IdentityProviderInstanceRow, "encryptedSecrets">;

const instanceSafeSelect = {
    id: true,
    ownerTeamId: true,
    kind: true,
    displayName: true,
    enabled: true,
    firstEnabledAt: true,
    securityRevision: true,
    revision: true,
    lastSuccessfulTestAt: true,
    lastSuccessfulTestRuntimeFingerprint: true,
    lastSuccessfulTestSecurityRevision: true,
    config: true,
    githubAppInstallationId: true,
    createdByAccountId: true,
    createdAt: true,
    updatedAt: true,
} as const;

const instanceRuntimeSelect = {
    ...instanceSafeSelect,
    encryptedSecrets: true,
} as const;

function ownerTeamId(owner: ProviderCatalogContext): string | null {
    return owner.kind === "home" ? null : owner.teamId;
}

function instanceOwner(row: Pick<IdentityProviderInstanceRow, "ownerTeamId">): ProviderCatalogContext {
    return row.ownerTeamId === null ? { kind: "home" } : { kind: "team", teamId: row.ownerTeamId };
}

function sameOwner(row: Pick<IdentityProviderInstanceRow, "ownerTeamId">, owner: ProviderCatalogContext): boolean {
    return row.ownerTeamId === ownerTeamId(owner);
}

/** Canonical full provider admission; recheck after the provider row fence before effects. */
export async function acquireIdentityProviderMutationAdmissionInTx(
    tx: Tx,
    input: Readonly<{ owner: ProviderCatalogContext; id?: string; additionalAccountIds?: readonly string[]; additionalTeamIds?: readonly string[]; intent?: AccountAdmissionIntent }>,
): Promise<() => Promise<void>> {
    const readAudience = async () => {
        const referenced = input.id ? await readIdentityProviderTeamIdsInTx(tx, input.id) : [];
        const authenticationTeamIds = input.id && input.intent !== "content"
            ? await readProviderAuthenticationContextTeamIdsInTx(tx, input.id) : [];
        const teamIds = [...new Set([...(input.additionalTeamIds ?? []), ...(input.owner.kind === "team" ? [input.owner.teamId] : []),
            ...referenced, ...authenticationTeamIds])].sort();
        const home = input.owner.kind === "home" ? await readHomeGovernanceChangeAccountIdsInTx(tx) : [];
        const teams = await readTeamChangePublicationAudienceInTx(tx, { teamIds });
        const linked = input.id ? await readProviderLinkedAccountIdsInTx(tx, input.id) : [];
        const authenticationContext = await readTeamSessionAuthenticationContextChangeAudienceInTx(tx, { teamIds: authenticationTeamIds });
        return [...new Set([...(input.additionalAccountIds ?? []), ...home, ...teams, ...linked, ...authenticationContext])];
    };
    const accountIds = await readAudience();
    await acquireAccountSessionOwnerMetadataFencesInTx(tx, accountIds, input.intent ?? "exclusive");
    const captured = new Set(accountIds);
    const recheck = async () => {
        if ((await readAudience()).some(accountId => !captured.has(accountId))) {
            throw new TransactionReplayRequiredError("transaction-account-audience-changed");
        }
    };
    await recheck();
    return recheck;
}

async function readProviderAuthenticationContextTeamIdsInTx(
    tx: Tx,
    providerInstanceId: string,
): Promise<readonly string[]> {
    const connections = await tx.teamIdentityConnection.findMany({
        where: { providerInstanceId },
        select: { id: true, teamId: true },
    });
    const teams = await tx.team.findMany({
        where: { authenticationPolicy: { not: getActivePrismaRuntime().DbNull } },
        select: { id: true, authenticationPolicy: true },
    });
    const connectionIdsByTeam = new Map<string, Set<string>>();
    for (const connection of connections) {
        if (connection.teamId === null) continue;
        const ids = connectionIdsByTeam.get(connection.teamId) ?? new Set<string>();
        ids.add(connection.id);
        connectionIdsByTeam.set(connection.teamId, ids);
    }
    const normalizedProviderId = providerInstanceId.trim().toLowerCase();
    const affectedTeamIds = teams.flatMap((team) => {
        const parsed = TeamAuthenticationPolicyV1Schema.safeParse(team.authenticationPolicy);
        const policy = parsed.success ? normalizeTeamAuthenticationPolicyV1(parsed.data) : null;
        if (policy?.mode !== "restricted") return [];
        const connectionIds = connectionIdsByTeam.get(team.id);
        return policy.accepted.some((reference) => reference.kind === "home_method"
            ? reference.methodId.trim().toLowerCase() === normalizedProviderId
            : connectionIds?.has(reference.connectionId) === true)
            ? [team.id]
            : [];
    });
    return affectedTeamIds;
}

async function applyProviderAuthenticationContextEffectsInTx(
    tx: Tx,
    providerInstanceId: string,
): Promise<void> {
    await applyTeamSessionAuthenticationContextEffectsInTx(tx,
        { teamIds: await readProviderAuthenticationContextTeamIdsInTx(tx, providerInstanceId) });
}

function projectInstance(row: IdentityProviderInstanceSafeRow): IdentityProviderInstanceView | null {
    const parsed = parseIdentityProviderConfig(row.kind, row.config);
    if (!parsed.ok) return null;
    if (parsed.value.kind === "oidc" && parsed.value.brokerCredential
        && !sameBrokerOwnerV1(parsed.value.brokerCredential.owner, instanceOwner(row))) return null;
    const testFields = [
        row.lastSuccessfulTestAt,
        row.lastSuccessfulTestRuntimeFingerprint,
        row.lastSuccessfulTestSecurityRevision,
    ];
    if (testFields.some((value) => value === null) && testFields.some((value) => value !== null)) {
        return null;
    }
    return Object.freeze({
        id: row.id,
        owner: Object.freeze(instanceOwner(row)),
        kind: parsed.value.kind,
        displayName: row.displayName,
        enabled: row.enabled,
        firstEnabledAt: row.firstEnabledAt,
        securityRevision: row.securityRevision,
        revision: row.revision,
        lastSuccessfulTest: row.lastSuccessfulTestAt === null
            ? null
            : Object.freeze({
                testedAt: row.lastSuccessfulTestAt,
                runtimeFingerprint: row.lastSuccessfulTestRuntimeFingerprint!,
                securityRevision: row.lastSuccessfulTestSecurityRevision!,
            }),
        config: parsed.value,
        githubAppInstallationId: row.githubAppInstallationId,
        createdByAccountId: row.createdByAccountId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    });
}

function readSecrets(
    row: Pick<IdentityProviderInstanceRow, "id" | "kind" | "config" | "encryptedSecrets">,
    admittedConfig?: IdentityProviderConfig,
): IdentityProviderSecrets | null | undefined {
    const config = admittedConfig ? { ok: true as const, value: admittedConfig } : parseIdentityProviderConfig(row.kind, row.config);
    if (!config.ok || (row.encryptedSecrets !== null && isHappierCloudCredentialDeployment())) return undefined;
    if (config.value.kind === "oidc" && config.value.brokerCredential) {
        return row.encryptedSecrets === null ? null : undefined;
    }
    const parsed = decryptIdentityProviderSecrets({
        id: row.id,
        kind: config.value.kind,
        encryptedSecrets: row.encryptedSecrets === null
            ? null
            : Uint8Array.from(row.encryptedSecrets),
    });
    return parsed.ok ? parsed.value : undefined;
}

function securityEffectiveConfig(config: IdentityProviderConfig): unknown {
    if (config.kind !== "oidc") return config;
    const { ui: _presentation, ...securityConfig } = config;
    return securityConfig;
}

export type IdentityProviderInstanceReadResult =
    | Readonly<{ status: "ready"; instance: IdentityProviderInstanceView }>
    | Readonly<{ status: "not_found" | "unreadable" }>;

export async function readIdentityProviderInstanceInTx(
    tx: Tx,
    input: Readonly<{ id: string; owner: ProviderCatalogContext }>,
): Promise<IdentityProviderInstanceReadResult> {
    const row = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceSafeSelect });
    if (!row || !sameOwner(row, input.owner)) return { status: "not_found" };
    const instance = projectInstance(row);
    return instance ? { status: "ready", instance } : { status: "unreadable" };
}

/**
 * Reads one exact provider instance through the non-secret presentation projection.
 *
 * Account identity presentation starts from an already-linked immutable provider ID. It must not
 * enumerate owner scopes or enter the runtime path, because runtime resolution decrypts credentials.
 */
export async function readIdentityProviderInstancePresentationByIdInTx(
    tx: Tx,
    input: Readonly<{ id: string }>,
): Promise<IdentityProviderInstanceReadResult> {
    const row = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceSafeSelect });
    if (!row) return { status: "not_found" };
    const instance = projectInstance(row);
    return instance ? { status: "ready", instance } : { status: "unreadable" };
}

export async function readIdentityProviderInstancePresentationsByIdsInTx(
    tx: Tx,
    input: Readonly<{ ids: readonly string[] }>,
    capture?: TeamAuthenticationReadCapture,
): Promise<ReadonlyMap<string, IdentityProviderInstanceReadResult>> {
    const ids = [...new Set(input.ids.map((id) => id.trim().toLowerCase()).filter(Boolean))];
    if (ids.length === 0) return new Map();
    let rows: IdentityProviderInstanceSafeRow[];
    if (capture) {
        rows = capture.providers.filter(row => ids.includes(row.id));
    } else {
        rows = [];
        for (const chunkIds of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
            rows.push(...await tx.identityProviderInstance.findMany({
                where: { id: { in: [...chunkIds] } },
                select: instanceSafeSelect,
            }));
        }
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    const entries: Array<readonly [string, IdentityProviderInstanceReadResult]> = ids.map((id) => {
        const row = byId.get(id);
        if (!row) return [id, { status: "not_found" as const }];
        const instance = projectInstance(row);
        return [id, instance
            ? { status: "ready" as const, instance }
            : { status: "unreadable" as const }];
    });
    return new Map(entries);
}

export async function listIdentityProviderInstancesInTx(
    tx: Tx,
    input: Readonly<{ owner: ProviderCatalogContext; enabled?: boolean }>,
    capture?: TeamAuthenticationReadCapture,
): Promise<readonly IdentityProviderInstanceReadResult[]> {
    const rows = capture ? capture.providers.filter(row => sameOwner(row, input.owner)
        && (input.enabled === undefined || row.enabled === input.enabled)) : await tx.identityProviderInstance.findMany({
        where: {
            ownerTeamId: ownerTeamId(input.owner),
            ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: instanceSafeSelect,
    });
    return rows.map((row) => {
        const instance = projectInstance(row);
        return instance ? { status: "ready" as const, instance } : { status: "unreadable" as const };
    });
}

export type IdentityProviderSecretHealth = "configured" | "not_configured" | "unreadable";

export type IdentityProviderInstanceRuntimeResult =
    | Readonly<{ status: "ready"; instance: IdentityProviderInstanceView; secrets: IdentityProviderSecrets | null }>
    | Readonly<{ status: "not_found" | "disabled" | "unreadable" }>;

export type IdentityProviderRuntimeFacts = Readonly<{
    owner: ProviderCatalogContext;
    enabled: boolean;
    instance: IdentityProviderInstanceView | null;
    runtime: IdentityProviderInstanceRuntimeResult;
    secretHealth: IdentityProviderSecretHealth;
}>;

export function projectIdentityProviderRuntimeFacts(row: IdentityProviderInstanceRow): IdentityProviderRuntimeFacts {
    const instance = projectInstance(row);
    const secrets = instance ? readSecrets(row, instance.config) : undefined;
    return {
        owner: instanceOwner(row),
        enabled: row.enabled,
        instance,
        runtime: instance && secrets !== undefined
            ? { status: "ready", instance, secrets }
            : { status: "unreadable" },
        secretHealth: instance?.config.kind === "oidc" && instance.config.brokerCredential
            ? (secrets === null ? "configured" : "unreadable")
            : row.encryptedSecrets === null ? "not_configured"
                : secrets === undefined ? "unreadable" : "configured",
    };
}

/** One transaction's current provider rows, admitted and decrypted once for
 * both runtime currentness and redacted administration health. */
export async function readIdentityProviderRuntimeFactsByIdsInTx(
    tx: Tx,
    input: Readonly<{ ids: readonly string[] }>,
    capture?: TeamAuthenticationReadCapture,
): Promise<ReadonlyMap<string, IdentityProviderRuntimeFacts>> {
    const ids = [...new Set(input.ids)];
    let rows: IdentityProviderInstanceRow[];
    if (capture) {
        rows = capture.providers.filter(row => ids.includes(row.id));
    } else {
        rows = [];
        for (const chunkIds of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
            rows.push(...await tx.identityProviderInstance.findMany({
                where: { id: { in: [...chunkIds] } },
                select: instanceRuntimeSelect,
            }));
        }
    }
    return new Map(rows.map(row => [row.id, projectIdentityProviderRuntimeFacts(row)]));
}

function identityProviderRuntimeRefusal(
    facts: Pick<IdentityProviderRuntimeFacts, "owner" | "enabled"> | undefined,
    owner: ProviderCatalogContext,
    includeDisabled: boolean,
): Readonly<{ status: "not_found" | "disabled" }> | null {
    if (!facts || facts.owner.kind !== owner.kind
        || (facts.owner.kind === "team" && owner.kind === "team" && facts.owner.teamId !== owner.teamId)) {
        return { status: "not_found" };
    }
    if (!facts.enabled && !includeDisabled) return { status: "disabled" };
    return null;
}

/** Preserve exact owner and disabled-state admission when consuming a row
 * already loaded by the catalog in this same transaction. */
export function resolveIdentityProviderRuntimeForOwner(
    facts: IdentityProviderRuntimeFacts | undefined,
    owner: ProviderCatalogContext,
    includeDisabled = false,
): IdentityProviderInstanceRuntimeResult {
    return identityProviderRuntimeRefusal(facts, owner, includeDisabled) ?? facts!.runtime;
}

export async function resolveIdentityProviderInstanceRuntimeInTx(
    tx: Tx,
    input: Readonly<{ id: string; owner: ProviderCatalogContext; includeDisabled?: boolean }>,
): Promise<IdentityProviderInstanceRuntimeResult> {
    const row = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceRuntimeSelect });
    const refusal = identityProviderRuntimeRefusal(row ? { owner: instanceOwner(row), enabled: row.enabled } : undefined,
        input.owner, input.includeDisabled === true);
    // Preserve scalar short-circuiting before decrypting wrong-scope or disabled rows.
    return refusal ?? projectIdentityProviderRuntimeFacts(row!).runtime;
}

export type RecordIdentityProviderInstanceSuccessfulTestResult =
    | Readonly<{ status: "applied"; instance: IdentityProviderInstanceView }>
    | Readonly<{ status: "configuration_changed" | "not_found" }>;

export async function recordIdentityProviderInstanceSuccessfulTestInTx(
    tx: Tx,
    input: Readonly<{
        id: string;
        owner: ProviderCatalogContext;
        securityRevision: number;
        runtimeFingerprint: string;
        testedAt: Date;
    }>,
): Promise<RecordIdentityProviderInstanceSuccessfulTestResult> {
    const recheckAdmission = await acquireIdentityProviderMutationAdmissionInTx(tx, input);
    const row = await tx.identityProviderInstance.findUnique({
        where: { id: input.id },
        select: instanceSafeSelect,
    });
    if (!row || !sameOwner(row, input.owner)) return { status: "not_found" };
    if (row.securityRevision !== input.securityRevision) return { status: "configuration_changed" };
    const updated = await tx.identityProviderInstance.updateMany({
        where: {
            id: input.id,
            ownerTeamId: ownerTeamId(input.owner),
            securityRevision: input.securityRevision,
        },
        data: {
            lastSuccessfulTestAt: input.testedAt,
            lastSuccessfulTestRuntimeFingerprint: input.runtimeFingerprint,
            lastSuccessfulTestSecurityRevision: input.securityRevision,
        },
    });
    if (updated.count === 0) return { status: "configuration_changed" };
    await recheckAdmission();
    const latest = await tx.identityProviderInstance.findUnique({
        where: { id: input.id },
        select: instanceSafeSelect,
    });
    const instance = latest ? projectInstance(latest) : null;
    return instance
        ? { status: "applied", instance }
        : { status: "configuration_changed" };
}

export type CreateIdentityProviderInstanceResult =
    | Readonly<{ status: "created"; instance: IdentityProviderInstanceView }>
    | Readonly<{ status: "invalid_document" | "broker_operation_unavailable" | "oidc_refresh_token_storage_unavailable" }>;

export async function createIdentityProviderInstanceInTx(tx: Tx, input: Readonly<{
    env?: NodeJS.ProcessEnv;
    owner: ProviderCatalogContext;
    kind: ManagedIdentityProviderKind;
    displayName: string;
    config: unknown;
    secrets: unknown;
    brokerProviderId?: string;
    githubAppInstallationId?: string;
    createdByAccountId: string | null;
}>): Promise<CreateIdentityProviderInstanceResult> {
    const recheckAdmission = await acquireIdentityProviderMutationAdmissionInTx(tx,
        { owner: input.owner, additionalAccountIds: input.createdByAccountId ? [input.createdByAccountId] : [] });
    const config = parseIdentityProviderConfig(input.kind, input.config);
    const brokerCredential = config.ok && config.value.kind === "oidc" ? config.value.brokerCredential : undefined;
    const secrets = brokerCredential && input.secrets === null
        ? { ok: true as const, value: null }
        : parseIdentityProviderSecrets(input.kind, input.secrets);
    const displayName = input.displayName.trim();
    if (!config.ok || !secrets.ok || !displayName || displayName.length > 256) {
        return { status: "invalid_document" };
    }

    if (isHappierCloudCredentialDeployment()) {
        if (config.value.kind === "oidc" && config.value.storeRefreshToken) {
            return { status: "oidc_refresh_token_storage_unavailable" };
        }
        if (secrets.value !== null) return { status: "broker_operation_unavailable" };
    }

    const githubAppInstallationId = input.githubAppInstallationId?.trim();
    if ((input.kind === "github_app_identity") !== Boolean(githubAppInstallationId)) {
        return { status: "invalid_document" };
    }
    if (githubAppInstallationId && !await isGitHubAppInstallationEligibleForOwnerInTx(tx, {
        installationId: githubAppInstallationId,
        owner: input.owner,
    })) return { status: "invalid_document" };

    const env = input.env ?? process.env;
    const publicServerUrl = brokerCredential ? resolveConfiguredPublicServerUrl(env) : undefined;
    if (brokerCredential ? (!input.brokerProviderId || !publicServerUrl
        || !sameBrokerOwnerV1(brokerCredential.owner, input.owner)
        || brokerCredential.returnUrl !== oauthCallbackUrl(publicServerUrl, input.brokerProviderId)
        || input.secrets !== null || !isPrivateDeploymentBrokerConfigured(env))
        : input.brokerProviderId !== undefined) return { status: "invalid_document" };
    const reservedIds = new Set([
        ...resolveDeploymentProviderSnapshot(env).modules.map((module) => module.id.trim().toLowerCase()),
        ...resolveAuthMethodRegistry(env).map((method) => method.id.trim().toLowerCase()),
        "anonymous",
    ]);
    let id = input.brokerProviderId ?? randomUUID();
    while (reservedIds.has(id) || await tx.identityProviderInstance.findUnique({ where: { id }, select: { id: true } })) {
        if (input.brokerProviderId !== undefined) return { status: "invalid_document" };
        id = randomUUID();
    }
    const row = await tx.identityProviderInstance.create({
        data: {
            id,
            ownerTeamId: ownerTeamId(input.owner),
            kind: input.kind,
            displayName,
            config: config.value,
            encryptedSecrets: secrets.value === null
                ? null
                : encryptIdentityProviderSecrets({ id, kind: input.kind, secrets: secrets.value }),
            ...(githubAppInstallationId ? { githubAppInstallationId } : {}),
            createdByAccountId: input.createdByAccountId,
        },
        select: instanceRuntimeSelect,
    });
    await recheckAdmission();
    return { status: "created", instance: projectInstance(row)! };
}

function isFreshOidcBrokerCredential(previous: OidcBrokerCredentialV1 | undefined, replacement: OidcBrokerCredentialV1): boolean {
    return previous !== undefined && sameBrokerOwnerV1(replacement.owner, previous.owner)
        && replacement.homeId === previous.homeId && replacement.brokerId === previous.brokerId
        && replacement.returnUrl === previous.returnUrl && replacement.entryDigest !== previous.entryDigest;
}

type InstanceMutationResult =
    | Readonly<{ status: "applied"; instance: IdentityProviderInstanceView; previousBrokerCredential?: OidcBrokerCredentialV1 }>
    | Readonly<{ status: "not_found" | "invalid_document" | "immutable_issuer" }>
    | Readonly<{ status: "revision_conflict"; instance: IdentityProviderInstanceView | null }>;

export async function updateIdentityProviderInstanceInTx(tx: Tx, input: Readonly<{
    id: string;
    owner: ProviderCatalogContext;
    expectedRevision: number;
    displayName?: string;
    config?: unknown;
    brokerCredential?: OidcBrokerCredentialV1;
}>): Promise<InstanceMutationResult | Readonly<{ status: "credential_required" | "oidc_refresh_token_storage_unavailable" }>> {
    const recheckAdmission = await acquireIdentityProviderMutationAdmissionInTx(tx,
        { ...input, intent: input.config === undefined ? "content" : "exclusive" });
    const current = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceRuntimeSelect });
    if (!current || !sameOwner(current, input.owner)) return { status: "not_found" };
    const currentView = projectInstance(current);
    if (current.revision !== input.expectedRevision) return { status: "revision_conflict", instance: currentView };
    if (!currentView) return { status: "invalid_document" };

    const previous = currentView.config.kind === "oidc" ? currentView.config.brokerCredential : undefined;
    const replacement = input.brokerCredential;
    let config: IdentityProviderConfig = currentView.config;
    if (input.config !== undefined) {
        const parsed = parseIdentityProviderConfig(currentView.kind, input.config);
        if (!parsed.ok) return { status: "invalid_document" };
        config = parsed.value;
        if (config.kind === "oidc" && config.storeRefreshToken && isHappierCloudCredentialDeployment()) {
            return { status: "oidc_refresh_token_storage_unavailable" };
        }
        if (config.kind === "oidc" && config.brokerCredential) return { status: "invalid_document" };
        if (currentView.config.kind === "oidc" && config.kind === "oidc" && previous && !replacement) {
            if (!sameOidcBrokerSignInBinding(config, currentView.config)) {
                return { status: "credential_required" };
            }
            config = { ...config, brokerCredential: previous };
        }
    }
    if (
        currentView.config.kind === "oidc"
        && config.kind === "oidc"
        && config.issuer !== currentView.config.issuer
        && (current.firstEnabledAt !== null || await tx.accountIdentity.count({ where: { provider: current.id } }) > 0)
    ) return { status: "immutable_issuer" };

    if (replacement) {
        if (input.config === undefined || config.kind !== "oidc" || !isFreshOidcBrokerCredential(previous, replacement)) {
            return { status: "invalid_document" };
        }
        config = { ...config, brokerCredential: replacement };
    }

    const displayName = input.displayName === undefined ? current.displayName : input.displayName.trim();
    if (!displayName || displayName.length > 256) return { status: "invalid_document" };
    const securityEffective = input.config !== undefined
        && JSON.stringify(securityEffectiveConfig(config))
            !== JSON.stringify(securityEffectiveConfig(currentView.config));
    const updated = await tx.identityProviderInstance.updateMany({
        where: { id: input.id, ownerTeamId: ownerTeamId(input.owner), revision: input.expectedRevision },
        data: {
            revision: { increment: 1 },
            ...(securityEffective ? { securityRevision: { increment: 1 } } : {}),
            displayName,
            config,
        },
    });
    const latest = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceSafeSelect });
    const projected = latest ? projectInstance(latest) : null;
    if (updated.count > 0) {
        await recheckAdmission();
        // A rename changes what an already-linked member sees, so the linked-provider projection
        // is republished. It is not security-effective, so it must not invalidate authentication.
        await publishProviderLinkedIdentityChangesInTx(tx, input.id);
        if (securityEffective) await applyProviderAuthenticationContextEffectsInTx(tx, input.id);
    }
    return updated.count === 0
        ? { status: "revision_conflict", instance: projected }
        : projected ? {
            status: "applied",
            instance: projected,
            ...(replacement && previous ? { previousBrokerCredential: previous } : {}),
        } : { status: "invalid_document" };
}

export async function replaceIdentityProviderSecretsInTx(tx: Tx, input: Readonly<{
    id: string;
    owner: ProviderCatalogContext;
    expectedRevision: number;
    secrets: unknown;
    brokerCredential?: OidcBrokerCredentialV1;
}>): Promise<InstanceMutationResult | Readonly<{ status: "broker_operation_unavailable" }>> {
    const recheckAdmission = await acquireIdentityProviderMutationAdmissionInTx(tx, input);
    const current = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceRuntimeSelect });
    if (!current || !sameOwner(current, input.owner)) return { status: "not_found" };
    const currentView = projectInstance(current);
    if (current.revision !== input.expectedRevision) return { status: "revision_conflict", instance: currentView };
    if (!currentView) return { status: "invalid_document" };
    const previous = currentView.config.kind === "oidc" ? currentView.config.brokerCredential : undefined;
    const replacement = input.brokerCredential;
    if (replacement && (input.secrets !== null || !isFreshOidcBrokerCredential(previous, replacement))) {
        return { status: "invalid_document" };
    }
    const secrets = replacement ? { ok: true as const, value: null } : parseIdentityProviderSecrets(currentView.kind, input.secrets);
    if (!secrets.ok) return { status: "invalid_document" };
    if (secrets.value !== null && (previous || isHappierCloudCredentialDeployment())) return { status: "broker_operation_unavailable" };
    const updated = await tx.identityProviderInstance.updateMany({
        where: { id: input.id, ownerTeamId: ownerTeamId(input.owner), revision: input.expectedRevision },
        data: {
            revision: { increment: 1 },
            securityRevision: { increment: 1 },
            ...(replacement ? { config: { ...currentView.config, brokerCredential: replacement } } : {}),
            encryptedSecrets: secrets.value === null
                ? null
                : encryptIdentityProviderSecrets({ id: input.id, kind: currentView.kind, secrets: secrets.value }),
        },
    });
    const latest = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceSafeSelect });
    const projected = latest ? projectInstance(latest) : null;
    if (updated.count > 0) {
        await recheckAdmission();
        await publishProviderLinkedIdentityChangesInTx(tx, input.id);
        await applyProviderAuthenticationContextEffectsInTx(tx, input.id);
    }
    return updated.count === 0
        ? { status: "revision_conflict", instance: projected }
        : projected ? {
            status: "applied", instance: projected,
            ...(replacement && previous ? { previousBrokerCredential: previous } : {}),
        } : { status: "invalid_document" };
}

export async function setIdentityProviderInstanceEnabledInTx(tx: Tx, input: Readonly<{
    id: string;
    owner: ProviderCatalogContext;
    expectedRevision: number;
    expectedSecurityRevision: number;
    enabled: boolean;
    now?: Date;
}>): Promise<InstanceMutationResult> {
    const recheckAdmission = await acquireIdentityProviderMutationAdmissionInTx(tx, input);
    const current = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceRuntimeSelect });
    if (!current || !sameOwner(current, input.owner)) return { status: "not_found" };
    const currentView = projectInstance(current);
    if (current.revision !== input.expectedRevision || current.securityRevision !== input.expectedSecurityRevision) {
        return { status: "revision_conflict", instance: currentView };
    }
    if (!currentView || readSecrets(current) === undefined) return { status: "invalid_document" };
    const updated = await tx.identityProviderInstance.updateMany({
        where: {
            id: input.id,
            ownerTeamId: ownerTeamId(input.owner),
            revision: input.expectedRevision,
            securityRevision: input.expectedSecurityRevision,
        },
        data: {
            revision: { increment: 1 },
            securityRevision: { increment: 1 },
            enabled: input.enabled,
            ...(input.enabled && current.firstEnabledAt === null ? { firstEnabledAt: input.now ?? new Date() } : {}),
        },
    });
    const latest = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceSafeSelect });
    const projected = latest ? projectInstance(latest) : null;
    if (updated.count > 0) {
        await recheckAdmission();
        await publishProviderLinkedIdentityChangesInTx(tx, input.id);
        await applyProviderAuthenticationContextEffectsInTx(tx, input.id);
    }
    return updated.count === 0
        ? { status: "revision_conflict", instance: projected }
        : projected ? { status: "applied", instance: projected } : { status: "invalid_document" };
}

export type DeleteIdentityProviderInstanceResult =
    | Readonly<{ status: "deleted" }>
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "revision_conflict"; instance: IdentityProviderInstanceView | null }>
    | Readonly<{ status: "blocked"; identityCount: number; connectionCount: number }>;

export type IdentityProviderInstanceRemovalPreflightResult =
    | Readonly<{
        status: "ready";
        instance: IdentityProviderInstanceView;
        identityCount: number;
        connectionCount: number;
        affectedAccountIds: readonly string[];
    }>
    | Readonly<{ status: "not_found" | "unreadable" }>
    | Readonly<{ status: "revision_conflict"; instance: IdentityProviderInstanceView | null }>;

async function readIdentityProviderInstanceRemovalBlockersInTx(
    tx: Tx,
    providerInstanceId: string,
): Promise<Readonly<{
    identityCount: number;
    connectionCount: number;
    affectedAccountIds: readonly string[];
}>> {
    const identities = await tx.accountIdentity.findMany({
        where: { provider: providerInstanceId },
        select: { accountId: true },
        orderBy: { accountId: "asc" },
    });
    const connectionCount = await tx.teamIdentityConnection.count({ where: { providerInstanceId } });
    const affectedAccountIds = [...new Set(identities.map(({ accountId }) => accountId))];
    return {
        identityCount: identities.length,
        connectionCount,
        affectedAccountIds,
    };
}

/**
 * Reads the exact current removal impact without mutating the provider. Delete
 * repeats this owner-local query in its deciding transaction, so a preflight is
 * useful administrator context rather than stale authority to remove.
 */
export async function preflightDeleteIdentityProviderInstanceInTx(tx: Tx, input: Readonly<{
    id: string;
    owner: ProviderCatalogContext;
    expectedRevision: number;
}>): Promise<IdentityProviderInstanceRemovalPreflightResult> {
    const current = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceSafeSelect });
    if (!current || !sameOwner(current, input.owner)) return { status: "not_found" };
    const instance = projectInstance(current);
    if (current.revision !== input.expectedRevision) return { status: "revision_conflict", instance };
    if (!instance) return { status: "unreadable" };
    return {
        status: "ready",
        instance,
        ...await readIdentityProviderInstanceRemovalBlockersInTx(tx, current.id),
    };
}

export async function deleteIdentityProviderInstanceInTx(tx: Tx, input: Readonly<{
    id: string;
    owner: ProviderCatalogContext;
    expectedRevision: number;
}>): Promise<DeleteIdentityProviderInstanceResult> {
    const recheckAdmission = await acquireIdentityProviderMutationAdmissionInTx(tx, input);
    const current = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceSafeSelect });
    if (!current || !sameOwner(current, input.owner)) return { status: "not_found" };
    if (current.revision !== input.expectedRevision) {
        return { status: "revision_conflict", instance: projectInstance(current) };
    }
    const { identityCount, connectionCount } = await readIdentityProviderInstanceRemovalBlockersInTx(tx, current.id);
    if (identityCount > 0 || connectionCount > 0) return { status: "blocked", identityCount, connectionCount };
    const deleted = await tx.identityProviderInstance.deleteMany({
        where: { id: input.id, ownerTeamId: ownerTeamId(input.owner), revision: input.expectedRevision },
    });
    if (deleted.count === 1) {
        await recheckAdmission();
        return { status: "deleted" };
    }
    const latest = await tx.identityProviderInstance.findUnique({ where: { id: input.id }, select: instanceSafeSelect });
    return latest ? { status: "revision_conflict", instance: projectInstance(latest) } : { status: "not_found" };
}
