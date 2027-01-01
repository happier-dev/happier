import type { WorkosBrokerPlatformBindingV1 } from '@happier-dev/protocol/teams';
import { HOME_WORKOS_BROKER_SETTING, readWorkosBrokerHomeConfiguration } from '@/app/integrations/workos/workosPlatform';
import { readPrivateDeploymentBrokerOrigin } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import * as privacyKit from "privacy-kit";
import { IrohError } from "@happier-dev/iroh-native/node";
import { classifyHomeHttpHostname } from "@happier-dev/protocol/auth/homeApplicationOriginV1";
import type { HomeAuthenticationPolicyReadV1, HomeMtlsMappingReviewV1, HomeSettingEntryV1, HomeSettingsInvalidErrorV1, HomeSettingsProjectionV1, HomeSettingsSetInputV1 } from '@happier-dev/protocol/home/governance';
import { HOME_CERTIFICATE_SETTING_KEYS, HOME_STORAGE_POLICY_KEY, isHomeGovernanceSettingKey } from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { validateHomeSettingsWrite } from '@happier-dev/protocol/serverConfig/homeSettingsWrite';
import { type ServerConfigEntry, type ServerConfigRegistry, type ServerConfigValue } from '@happier-dev/protocol/serverConfig/serverConfigEntry';
import { readServerConfigRaw, type ServerConfigEnv, type ServerConfigReadValue } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import type { HomeConnectionDescriptorContinuityStore } from "@/app/features/homeConnectionDescriptorContinuity";
import { readHomeConnectionDescriptor } from "@/app/features/homeConnectionDescriptorPublication";
import { log } from "@/utils/logging/log";
import { resolveFeatureDecisionsFromEnv } from "@/app/features/registry";
import { emitAutomationScheduleWake } from "@/app/automations/automationScheduleWake";
import { API_RATE_LIMIT_GLOBAL_SERVER_CONFIG } from "@/app/api/utils/apiRateLimitDefaults";
import {
    MtlsIdentitySnapshotStaleError, ProviderAlreadyLinkedError, readProviderLinkedAccountIdsInTx, reopenGitHubOrganizationChecksInTx,
} from "@/app/auth/providers/accountIdentityLifecycle";
import { resolveGitHubAuthRestrictionsFromEnv } from "@/app/auth/providers/github/restrictions";
import { isMtlsMappingSetting, planMtlsMappingChangeInTx } from "@/app/auth/providers/mtls/mtlsMappingImpact";
import type { AccountAdmissionIntent } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { FEATURE_ENV_KEYS } from "@/app/features/catalog/featureEnvSchema";
import { FEATURE_READER_DEFAULTS } from "@/app/features/catalog/featureReaderDefaults";
import {
    COLLECTION_DEPLOYMENT_LIMIT_KEYS,
    CollectionDeploymentLimitsError,
    readAuthMtlsFeatureEnv,
    readPluginDataCollectionsDeploymentLimits,
    type AuthMtlsFeatureEnv,
} from "@/app/features/catalog/readFeatureEnv";
import { recordHomeAdministrationEventsBatchInTx, type HomeAdministrationActor } from "@/app/home/audit/homeAdministrationEvents";
import { homeAuthenticationPolicyConfigValues, readHomeAuthenticationLockEnv } from "@/app/home/governance/homeAuthenticationPolicyEnv";
import { findRetentionPolicyEnvProblem, withCloudAdministrationRetentionPolicy } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { SESSION_RETENTION_MODE_KEY } from "@/app/retention/config/retentionDomains";
import { acquireHomeGovernanceAdmissionInTx, publishHomeGovernanceChangedInTx } from "@/app/home/governance/governanceChanges";
import { authorizeHomeGovernanceMutationInTx } from "@/app/home/governance/homeCapabilities";
import { projectHomeGovernancePolicyRow, readHomeGovernancePolicyInTx, type HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { canDeploymentAppCheckOrgs } from "@/app/integrations/github/githubDeploymentApp";
import { peekInferredPublicServerUrl } from "@/app/integrations/publicUrl/publicServerUrlInference";
import {
    HOME_IROH_RELAY_POLICY_ENV_KEY,
    HOME_IROH_RELAY_URLS_ENV_KEY,
    readHomeIrohEndpointConfigFromEnv,
} from "@/app/iroh/homeIrohEndpointConfig";
import { oauthCallbackUrl } from "@/app/oauth/oauthCallbackUrl";
import { normalizeHttpUrl, resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import { SERVER_CONFIG_REGISTRY } from "@/config/serverConfigRegistry";
import { encryptString } from "@/modules/encrypt";
import { SERVER_SAMPLE_MASTER_SECRET_CODE, usesPublishedSampleMasterSecret } from "@/modules/serverMasterSecretSetup";
import { db, isPrismaErrorCode } from "@/storage/db";
import { afterTx, inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { eventRouter } from "@/app/events/eventRouter";
import { readSignInPolicyGeneration, tagEnvSignInPolicyGeneration } from "@/app/auth/signInPolicyGeneration";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";

import { buildHomeConfigEnv, composeHomeConfigEnv, projectHomeSettings, readHomeConfigEnvOrigin, readHomeConfigFlag, type HomeConfigEnvOrigin } from "./homeConfigOverlay";
import { buildStartupHomeEnv, readHomeDeploymentEnv, readRuntimeHomeBaseEnv, readStartupHomeEnv } from "./startupHomeEnv";
import {
    HOME_SETTINGS_ID,
    RETENTION_POLICY_CONTRACT_VERSION_KEY,
    homeSettingsSecretPath,
    isHomeSettingSecretUnreadable,
    openHomeSettingSecrets,
    readHomeAuthenticationPolicyValues,
    readHomeSettingsInTx,
    readHomeSettingsJsonObject,
    readStoredHomeSettingsForStartup,
    toHomeSettingsRecord,
    type HomeSettingsRecord,
    type PersistedPolicyValues,
    type SealedSecrets,
} from "./startupHomeSettingsRead";
export {
    HOME_SETTINGS_ID,
    isHomeSettingSecretUnreadable,
    openHomeSettingSecrets,
    readHomeSettingsInTx,
    readStoredHomeSettingsForStartup,
    type HomeSettingsRecord,
};
import { applyCommittedDiagnosticsFlags } from "./authDiagnosticsFlag";
import { FIXED_HOME_SIGN_IN_ADDRESS_KEY } from "./homeConfigProvenance";

/**
 * The persisted Home settings (plan `2026-09-26-home-owner-console` §3.1 "Persisted Home settings").
 *
 * One row, `id = 'home'`. `values` holds typed values for `editable: 'home'` registry entries keyed
 * by env name. Secrets never enter `values`: each is sealed on its own with the server's at-rest key
 * (`modules/encrypt.ts`, `docs/encryption.md`) and kept in `encryptedSecrets` as a JSON map of env
 * name to ciphertext, so a projection can report which secrets are set without opening any, and an
 * unreadable ciphertext is reported for that key alone. Writes are compare-and-set on `revision`.
 */
const UTF8_ENCODER = new TextEncoder();

const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

function encodeSealedSecrets(sealed: SealedSecrets): Uint8Array<ArrayBuffer> | null {
    if (Object.keys(sealed).length === 0) return null;
    return UTF8_ENCODER.encode(JSON.stringify(sealed)) as Uint8Array<ArrayBuffer>;
}

function sealSecret(key: string, text: string): string {
    return privacyKit.encodeBase64(encryptString(homeSettingsSecretPath(key), text));
}

function liveSecretKeys(record: HomeSettingsRecord, registry: ServerConfigRegistry): string[] {
    return Object.keys(record.sealedSecrets).filter((key) => {
        const entry = hasOwn(registry, key) ? registry[key] : undefined;
        return entry?.editable === "home" && entry.apply === "live";
    });
}

/** Builds the request/job overlay from a stored record: live values and opened live secrets. */
export function buildHomeConfigEnvFromRecord(
    base: ServerConfigEnv,
    record: HomeSettingsRecord,
    registry: ServerConfigRegistry = SERVER_CONFIG_REGISTRY,
    /** The Home authentication policy's env values (§3.4), owned by the governance policy. */
    policyValues: PersistedPolicyValues = {},
): ServerConfigEnv {
    const opened: Record<string, string> = {};
    const broker = readPrivateDeploymentBrokerOrigin(base);
    for (const [key, secret] of Object.entries(openHomeSettingSecrets(record, liveSecretKeys(record, registry).filter(key => !broker || key !== SERVER_CONFIG.WORKOS_API_KEY.key)))) {
        if (typeof secret === "string") opened[key] = secret;
    }
    return composeLiveHomeConfigEnv({
        base: withCloudAdministrationRetentionPolicy(base), settingsValues: record.values, policyValues, openedSecrets: opened,
    }, registry);
}

/**
 * Project the restart values that decide sign-in (the certificate gateway and the storage policy)
 * using the startup overlay, without changing the running view. `undefined` when none is pending.
 */
export function projectHomeSignInEnvAfterRestart(
    env: ServerConfigEnv,
    authenticationPolicy: HomeAuthenticationPolicyReadV1,
    registry: ServerConfigRegistry = SERVER_CONFIG_REGISTRY,
): ServerConfigEnv | undefined {
    const origin = readHomeConfigEnvOrigin(env);
    if (!origin) return undefined;
    const keys = [API_RATE_LIMIT_GLOBAL_SERVER_CONFIG.HAPPIER_SERVER_TRUST_PROXY.key, HOME_STORAGE_POLICY_KEY]
        .filter((key) => hasOwn(registry, key));
    const policyValues = homeAuthenticationPolicyConfigValues(authenticationPolicy);
    const startup = buildStartupHomeEnv({
        env: readHomeAuthenticationLockEnv(env),
        stored: { values: { ...origin.settingsValues, ...policyValues }, secrets: {} },
        registry: Object.fromEntries(keys.map((key) => [key, registry[key]!])),
        now: new Date(),
    }).env;
    const pending = Object.fromEntries(keys.filter((key) => startup[key] !== origin.base[key]).map((key) => [key, startup[key]]));
    if (Object.keys(pending).length === 0) return undefined;
    return composeHomeConfigEnv({
        ...origin, base: { ...origin.base, ...pending }, policyValues,
    }, { registry, snapshot: true });
}

function composeLiveHomeConfigEnv(origin: HomeConfigEnvOrigin, registry: ServerConfigRegistry): ServerConfigEnv {
    // Even an empty Home resolves to a distinct snapshot: downstream Home readers must not
    // mistake process.env for an unresolved source and read the same rows again mid-request.
    const overlay = composeHomeConfigEnv(origin, { registry, snapshot: true });
    // §3.2: the public address falls back to what the hosting computer infers, last and read-only.
    // Peeking never waits; it probes only when neither the deployment nor the owner set an address.
    if (overlay.HAPPIER_PUBLIC_SERVER_URL?.trim()) return overlay;
    const inferred = peekInferredPublicServerUrl(process.env);
    return inferred
        ? composeHomeConfigEnv({ ...origin, inferred: { HAPPIER_PUBLIC_SERVER_URL: inferred.url } }, { registry, snapshot: true })
        : overlay;
}

export type HomeConfigSnapshot = Readonly<{
    base: ServerConfigEnv;
    record: HomeSettingsRecord;
    policyValues: PersistedPolicyValues;
    homeGovernancePolicy: HomeGovernancePolicyRecord;
}>;

/** Read a live boolean whose persisted value is owned by Home Settings. */
export async function readPlainHomeSettingsFlag<E extends ServerConfigEntry & { type: 'boolean'; sensitivity: 'plain'; apply: 'live' }>(
    entry: E,
    tx?: Tx,
): Promise<ServerConfigReadValue<E>> {
    const stored = await (tx ?? db).homeSettings.findUnique({ where: { id: HOME_SETTINGS_ID }, select: { values: true } });
    return readHomeConfigFlag(readRuntimeHomeBaseEnv() ?? process.env, readHomeSettingsJsonObject(stored?.values), entry);
}

/** Capture both rows coherently without opening secrets or constructing their full env overlay. */
export async function readHomeConfigSnapshot(base: ServerConfigEnv = process.env): Promise<HomeConfigSnapshot> {
    // PostgreSQL reads both singletons in one joined statement; other engines read them separately.
    return inReadSnapshot(tx => readHomeConfigSnapshotInTx(tx, base), {
        singleStatementRead: resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres",
    });
}

function resolveHomeDiagnosticsFlags(
    { revision, values }: HomeSettingsRecord,
    base: ServerConfigEnv = readRuntimeHomeBaseEnv() ?? process.env,
) {
    const traceEntry = SERVER_CONFIG.HAPPIER_WEB_LATENCY_TRACE;
    const deploymentTrace = readServerConfigRaw(base, traceEntry);
    return {
        revision,
        authEnabled: readHomeConfigFlag(base, values, SERVER_CONFIG.HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS),
        socketEnabled: readHomeConfigFlag(base, values, SERVER_CONFIG.HAPPIER_SOCKET_MESSAGE_DIAGNOSTIC_LOGS),
        // The deployment switch has always required the literal `1`.
        traceEnabled: deploymentTrace ? deploymentTrace.raw === '1' : readHomeConfigFlag(base, values, traceEntry),
    };
}

export async function readCommittedHomeDiagnosticsFlags() {
    const { record, base } = await readHomeConfigSnapshot();
    return resolveHomeDiagnosticsFlags(record, base);
}

export async function readHomeConfigSnapshotInTx(
    tx: Tx,
    base: ServerConfigEnv = process.env,
    admittedPolicy?: HomeGovernancePolicyRecord,
): Promise<HomeConfigSnapshot> {
    const effectiveBase = base === process.env ? (readRuntimeHomeBaseEnv() ?? base) : base;
    if (!admittedPolicy && resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres") {
        // Neither singleton is required to exist. Seed the join so an empty Home
        // still yields its defaults, with settings and governance from one read.
        // One statement is one snapshot; a composing transaction keeps its own mode and budget.
        const [row] = await tx.$queryRawUnsafe<Array<{
            revision: number | null;
            values: unknown;
            encryptedSecrets: Uint8Array | null;
            policyRevision: number | null;
            teamCreationPolicy: string | null;
            teamsVisibleToMembers: boolean | null;
            authenticationPolicy: unknown;
            teamProviderPolicy: unknown;
            identityNetworkPolicy: unknown;
            sessionDefaults: unknown;
        }>>(`SELECT settings."revision", settings."values", settings."encryptedSecrets",
                policy."revision" AS "policyRevision",
                policy."teamCreationPolicy", policy."teamsVisibleToMembers",
                policy."authenticationPolicy", policy."teamProviderPolicy",
                policy."identityNetworkPolicy", policy."sessionDefaults"
            FROM (SELECT 1) AS singleton
            LEFT JOIN "HomeSettings" AS settings ON settings."id" = $1
            LEFT JOIN "HomeGovernancePolicy" AS policy ON policy."id" = $1`, HOME_SETTINGS_ID);
        const homeGovernancePolicy = projectHomeGovernancePolicyRow(
            row.policyRevision === null ? null : {
                revision: row.policyRevision,
                teamCreationPolicy: row.teamCreationPolicy!,
                teamsVisibleToMembers: row.teamsVisibleToMembers!,
                authenticationPolicy: row.authenticationPolicy,
                teamProviderPolicy: row.teamProviderPolicy,
                identityNetworkPolicy: row.identityNetworkPolicy,
                sessionDefaults: row.sessionDefaults,
            },
        );
        return {
            base: effectiveBase,
            record: toHomeSettingsRecord(row.revision === null ? null : { revision: row.revision, values: row.values, encryptedSecrets: row.encryptedSecrets }),
            policyValues: homeAuthenticationPolicyConfigValues(homeGovernancePolicy.authentication),
            homeGovernancePolicy,
        };
    }
    const record = await readHomeSettingsInTx(tx);
    const homeGovernancePolicy = admittedPolicy ?? projectHomeGovernancePolicyRow(await tx.homeGovernancePolicy.findUnique({
        where: { id: HOME_SETTINGS_ID },
        select: {
            revision: true,
            teamCreationPolicy: true,
            teamsVisibleToMembers: true,
            authenticationPolicy: true,
            teamProviderPolicy: true,
            identityNetworkPolicy: true,
            sessionDefaults: true,
        },
    }));
    return {
        base: effectiveBase,
        record,
        policyValues: homeAuthenticationPolicyConfigValues(homeGovernancePolicy.authentication),
        homeGovernancePolicy,
    };
}

/** Eligibility consumes live policy and settings, plus deployment and startup provider configuration. */
export function buildHomeLoginEligibilityEnv(snapshot: HomeConfigSnapshot, signInPolicyGeneration: number): ServerConfigEnv {
    return tagEnvSignInPolicyGeneration(composeLiveHomeConfigEnv({
        base: snapshot.base, settingsValues: snapshot.record.values, policyValues: snapshot.policyValues, openedSecrets: {},
    }, SERVER_CONFIG_REGISTRY), signInPolicyGeneration);
}

/** Read current eligibility configuration without opening live Home delivery secrets. */
export async function readHomeLoginEligibilityEnv(): Promise<ServerConfigEnv> {
    const signInPolicyGeneration = readSignInPolicyGeneration();
    return buildHomeLoginEligibilityEnv(await readHomeConfigSnapshot(), signInPolicyGeneration);
}

/**
 * The request/job overlay (§3.1 "Request/job-scoped configuration"): settings and policy reads, then the
 * `apply: 'live'` Home values over `base` for every key the deployment leaves unset. Restart keys keep
 * the values this process started with. No process cache: every replica reads the same row.
 */
export async function readHomeConfigEnv(base: ServerConfigEnv = process.env): Promise<ServerConfigEnv> {
    const signInPolicyGeneration = readSignInPolicyGeneration();
    const snapshot = await readHomeConfigSnapshot(base);
    return tagEnvSignInPolicyGeneration(
        buildHomeConfigEnvFromRecord(snapshot.base, snapshot.record, SERVER_CONFIG_REGISTRY, snapshot.policyValues),
        signInPolicyGeneration);
}

/**
 * The same overlay as `readHomeConfigEnv`, read inside an open transaction (SQLite runs one
 * connection, so code already in a transaction must not read through `db`).
 */
export async function readHomeConfigEnvInTx(tx: Tx, base: ServerConfigEnv = process.env): Promise<ServerConfigEnv> {
    return (await readHomeConfigEnvAndPolicyInTx(tx, base)).env;
}

export async function readHomeConfigEnvAndPolicyInTx(
    tx: Tx,
    base: ServerConfigEnv = process.env,
    admittedPolicy?: HomeGovernancePolicyRecord,
): Promise<Readonly<{ env: ServerConfigEnv; homeGovernancePolicy: HomeGovernancePolicyRecord }>> {
    const signInPolicyGeneration = readSignInPolicyGeneration();
    const snapshot = await readHomeConfigSnapshotInTx(tx, base, admittedPolicy);
    const env = tagEnvSignInPolicyGeneration(
        buildHomeConfigEnvFromRecord(snapshot.base, snapshot.record, SERVER_CONFIG_REGISTRY, snapshot.policyValues),
        signInPolicyGeneration);
    return { env, homeGovernancePolicy: snapshot.homeGovernancePolicy };
}

async function projectRecordInTx(
    tx: Tx,
    record: HomeSettingsRecord,
    registry: ServerConfigRegistry,
    canViewConfigurationWarning = false,
): Promise<HomeSettingsProjectionV1> {
    const policyValues = await readHomeAuthenticationPolicyValues(tx);
    const startup = readStartupHomeEnv();
    const runtimeEnv = buildHomeConfigEnvFromRecord(process.env, record, registry, policyValues);
    const workosBroker = readWorkosBrokerHomeConfiguration(runtimeEnv);
    const entries: HomeSettingEntryV1[] = projectHomeSettings({
        registry,
        env: withCloudAdministrationRetentionPolicy(readHomeDeploymentEnv()),
        runtimeEnv,
        persisted: { ...record.values, ...policyValues },
        persistedSecretKeys: Object.keys(record.sealedSecrets),
        persistedRestartSecrets: openHomeSettingSecrets(record, Object.keys(record.sealedSecrets).filter((key) => registry[key]?.apply === "restart")),
        startup,
    }).map((row) => {
        if (workosBroker && row.key === SERVER_CONFIG.WORKOS_API_KEY.key) {
            return { ...row, secretSet: workosBroker.binding !== null, fixed: false, applied: undefined };
        }
        if (workosBroker?.binding && row.key === SERVER_CONFIG.WORKOS_CLIENT_ID.key) {
            return { ...row, value: workosBroker.binding.clientId, fixed: false, applied: undefined };
        }
        return { ...row };
    });
    // The same overlay a request would read, answered by the canonical feature decision engine.
    const featureDecisions = resolveFeatureDecisionsFromEnv(runtimeEnv);
    // What the owner registers on the GitHub OAuth app: the address its callback route answers at.
    const publicServerUrl = resolveConfiguredPublicServerUrl(runtimeEnv);
    const usesSampleSecret = canViewConfigurationWarning
        && usesPublishedSampleMasterSecret(readRuntimeHomeBaseEnv() ?? process.env);
    return {
        revision: record.revision,
        startedAt: startup?.snapshot.appliedAt ?? null,
        entries: entries.filter(entry => !isPlansConfigSettingKey(entry.key) && !COMPUTE_ROUTED_SETTING_KEYS.has(entry.key)),
        featureDecisions,
        ...(workosBroker ? { workosBroker } : {}),
        ...(publicServerUrl ? { githubOAuthCallbackUrl: oauthCallbackUrl(publicServerUrl, "github") } : {}),
        ...(usesSampleSecret ? { configurationWarning: SERVER_SAMPLE_MASTER_SECRET_CODE } : {}),
    };
}

export type HomeSettingsReadResult =
    | Readonly<{ status: "ok"; projection: HomeSettingsProjectionV1 }>
    | Readonly<{ status: "forbidden" }>;

/** `home.settings.get`: Home administrators read (owners and admins, `viewAdministration`). */
export async function readHomeSettingsProjectionInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; registry?: ServerConfigRegistry }>,
): Promise<HomeSettingsReadResult> {
    const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
        actorAccountId: input.actorAccountId,
        request: { operation: "view" },
    });
    if (authorization.status === "rejected") return { status: "forbidden" };
    const projection = await projectRecordInTx(
        tx, await readHomeSettingsInTx(tx), input.registry ?? SERVER_CONFIG_REGISTRY, authorization.authority.manageHomeSettings,
    );
    return { status: "ok", projection };
}

/**
 * §3.4: the Home side of the sign-in and encryption ceiling lives in `HomeGovernancePolicy`, whose
 * owner runs the viable-login check; those registry entries give the console their lock/source
 * state but are never stored here (U4 routes their writes to the governance document).
 */
function isGovernanceRoutedEntry(entry: ServerConfigEntry): boolean {
    return isHomeGovernanceSettingKey(entry.key);
}

/**
 * §3.2: the direct-connection mode is written only by the reachability owner, which runs the Iroh
 * retirement or re-creation together with it; a bare settings write would store a mode nothing
 * applies until the next start.
 */
export const REACHABILITY_ROUTED_SETTING_KEYS: ReadonlySet<string> = new Set(["HAPPIER_HOME_IROH_MODE"]);
export const PLANS_ROUTED_SETTING_KEYS: ReadonlySet<string> = new Set([FEATURE_ENV_KEYS.plansOverrides]);
export const COMPUTE_ROUTED_SETTING_KEYS: ReadonlySet<string> = new Set([SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDERS.key,
    SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDER_KEYS.key, SERVER_CONFIG.HAPPIER_COMPUTE_ACCESS.key, SERVER_CONFIG.HAPPIER_COMPUTE_DAILY_SPEND_USD.key,
    SERVER_CONFIG.HAPPIER_COMPUTE_MONTHLY_SPEND_USD.key]);

/** The overlay still consumes saved catalogs from older Homes. Deployment owns new catalogs. */
function isPlansConfigSettingKey(key: string): boolean {
    return key === FEATURE_ENV_KEYS.plansConfig || PLANS_ROUTED_SETTING_KEYS.has(key);
}

export type HomeSettingsSetResult =
    | Readonly<{ status: "mtls_mapping_review"; review: HomeMtlsMappingReviewV1 }>
    | Readonly<{ status: "refused"; code: "account_would_lose_all_login_routes" }>
    | Readonly<{ status: "applied"; projection: HomeSettingsProjectionV1; publicAddressChanged?: true }>
    | Readonly<{ status: "forbidden" }>
    | Readonly<{ status: "revision_conflict" }>
    | Readonly<{ status: "invalid" } & Omit<HomeSettingsInvalidErrorV1, "error">>
    /** The write asked for a discard together with values or secrets (the route answers `invalid_home_input`). */
    | Readonly<{ status: "invalid_input" }>;

/** A first write that loses the create race rolls back before its caller reports the conflict. */
export class HomeSettingsMutationAbortError extends Error {
    constructor(readonly status: "revision_conflict") {
        super(`home_settings_${status}`);
        this.name = "HomeSettingsMutationAbortError";
    }
}

type SettingChange =
    | Readonly<{ secret: false; key: string; from: ServerConfigValue | null; to: ServerConfigValue | null }>
    | Readonly<{ secret: true; key: string; from: "set" | "unset"; to: "set" | "unset" }>;

type SettingsWrite = Pick<HomeSettingsSetInputV1, "values" | "secrets">;

/**
 * Discard (§3.14 r3): the write that returns every pending `apply: 'restart'` value to what this
 * process started with. "Pending" is the projection's own answer (stored ≠ the startup snapshot's
 * applied value), so the page and the discard agree by construction. A key this process took from
 * the Home gets that value back (a secret is sealed again from the opened value it runs with); a
 * key it ran on env or its default is cleared. Keys another owner writes (the governance policy,
 * the reachability owner) are left to that owner. Without a startup snapshot nothing is pending.
 */
function discardPendingRestartWrite(
    registry: ServerConfigRegistry,
    projection: HomeSettingsProjectionV1,
): SettingsWrite {
    const startup = readStartupHomeEnv();
    const values: Record<string, ServerConfigValue | null> = {};
    const secrets: Record<string, NonNullable<HomeSettingsSetInputV1["secrets"]>[string]> = {};
    if (!startup) return { values, secrets };
    const appliedFromHome = new Set(startup.snapshot.applied);
    for (const row of projection.entries) {
        if (row.applied?.pending !== true || row.editable !== "home" || row.fixed) continue;
        const entry = hasOwn(registry, row.key) ? registry[row.key] : undefined;
        if (!entry || entry.apply !== "restart" || isGovernanceRoutedEntry(entry) || REACHABILITY_ROUTED_SETTING_KEYS.has(entry.key)) continue;
        const running = appliedFromHome.has(entry.key) ? startup.env[entry.key] : undefined;
        if (entry.sensitivity === "secret") {
            secrets[entry.key] = running !== undefined ? { replace: running } : { clear: true };
        } else {
            values[entry.key] = running !== undefined ? (row.applied.value as ServerConfigValue | null) : null;
        }
    }
    return { values, secrets };
}

/**
 * Locks the existing settings row for this write. A Home without a row has nothing to lock: its
 * first writers serialize on their shared administrator admission and settle through the CAS.
 * SQLite's single writer already serializes every write transaction.
 */
async function lockHomeSettingsRowInTx(tx: Tx): Promise<void> {
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    if (dialect === "postgres") {
        await tx.$queryRawUnsafe('SELECT "id" FROM "HomeSettings" WHERE "id" = $1 FOR UPDATE', HOME_SETTINGS_ID);
    } else if (dialect === "mysql") {
        await tx.$queryRawUnsafe("SELECT `id` FROM `HomeSettings` WHERE `id` = ? FOR UPDATE", HOME_SETTINGS_ID);
    }
}

async function writeHomeSettingsRevisionInTx(
    tx: Tx,
    revision: number,
    data: Readonly<{ values: object; encryptedSecrets?: Uint8Array<ArrayBuffer> | null }>,
): Promise<boolean> {
    if (revision === 0) {
        try {
            await tx.homeSettings.create({ data: { id: HOME_SETTINGS_ID, revision: 1, ...data }, select: { id: true } });
        } catch (error) {
            if (isPrismaErrorCode(error, "P2002")) return false;
            throw error;
        }
        return true;
    }
    const updated = await tx.homeSettings.updateMany({
        where: { id: HOME_SETTINGS_ID, revision },
        data: { revision: revision + 1, ...data },
    });
    return updated.count === 1;
}

/** Project the public receipt of a Broker connect or withdrawal into Home settings. */
export async function publishWorkosBrokerPlatformBindingInTx(
    tx: Tx, actorAccountId: string, change:
        | { binding: WorkosBrokerPlatformBindingV1; replaces?: string }
        | { withdrawn: Pick<WorkosBrokerPlatformBindingV1, 'homeId' | 'brokerId' | 'entryDigest'> },
): Promise<'applied' | 'forbidden' | 'revision_conflict'> {
    await lockHomeSettingsRowInTx(tx);
    const current = await readHomeSettingsInTx(tx);
    const env = buildHomeConfigEnvFromRecord(process.env, current);
    const previous = readWorkosBrokerHomeConfiguration(env)?.binding;
    if ('withdrawn' in change) {
        const { homeId, brokerId, entryDigest } = change.withdrawn;
        if (!previous || previous.homeId !== homeId || previous.brokerId !== brokerId || previous.entryDigest !== entryDigest) return 'applied';
    }
    if (!readPrivateDeploymentBrokerOrigin(env)) return 'forbidden';
    await acquireHomeGovernanceAdmissionInTx(tx, { accountIds: [actorAccountId], intent: 'serializing' });
    const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
        actorAccountId, request: { operation: 'manage_home_settings' },
    });
    if (authorization.status === 'rejected') return 'forbidden';
    const values = { ...current.values };
    if ('binding' in change) {
        const { binding } = change;
        if (previous?.entryDigest === binding.entryDigest && previous.permissionDigest === binding.permissionDigest) return 'applied';
        if (change.replaces !== undefined || (previous && previous.entryDigest !== binding.entryDigest)) {
            if (!previous || previous.entryDigest !== change.replaces || previous.permissionId !== binding.permissionId
                || previous.permissionDigest !== binding.permissionDigest) return 'revision_conflict';
        }
        values[HOME_WORKOS_BROKER_SETTING] = binding;
    } else {
        delete values[HOME_WORKOS_BROKER_SETTING];
    }
    if (!await writeHomeSettingsRevisionInTx(tx, current.revision, { values })) return 'revision_conflict';
    await recordHomeAdministrationEventsBatchInTx(tx, [{
        actor: { kind: 'account', accountId: actorAccountId },
        target: { kind: 'setting', id: SERVER_CONFIG.WORKOS_API_KEY.key },
        detail: { action: 'home.settings.set', summary: {
            key: SERVER_CONFIG.WORKOS_API_KEY.key, secret: true, from: previous ? 'set' : 'unset', to: 'binding' in change ? 'set' : 'unset',
        } },
    }]);
    await publishHomeGovernanceChangedInTx(tx, { facet: 'settings' });
    return 'applied';
}

function saveFirstHomeSignInAddress(
    values: Record<string, unknown>, candidate: unknown, deploymentEnv: ServerConfigEnv,
): string | undefined {
    if (hasOwn(values, FIXED_HOME_SIGN_IN_ADDRESS_KEY) || typeof candidate !== "string"
        || readServerConfigRaw(deploymentEnv, SERVER_CONFIG.HAPPIER_CANONICAL_SERVER_URL)
        || readServerConfigRaw(deploymentEnv, SERVER_CONFIG.HAPPIER_PUBLIC_SERVER_URL)) return undefined;

    const address = normalizeHttpUrl(candidate);
    if (!address) return undefined;
    const url = new URL(address);
    const host = url.hostname.replace(/\.$/u, "");
    if (url.protocol !== "https:" || !["tailnet", null].includes(classifyHomeHttpHostname(host))
        || host.endsWith(".internal") || host === "home.arpa" || host.endsWith(".home.arpa")
        || host === "0.0.0.0" || host === "[::]") return undefined;

    values[FIXED_HOME_SIGN_IN_ADDRESS_KEY] = address;
    return address;
}

export async function backfillHomeSignInAddressAtStartup(deploymentEnv: ServerConfigEnv): Promise<void> {
    await inTx(async (tx) => {
        await lockHomeSettingsRowInTx(tx);
        const { revision, values: stored } = await readHomeSettingsInTx(tx);
        const values = { ...stored };
        if (!saveFirstHomeSignInAddress(values, stored[SERVER_CONFIG.HAPPIER_PUBLIC_SERVER_URL.key], deploymentEnv)) return;
        await writeHomeSettingsRevisionInTx(tx, revision, { values });
    });
}

/** Record the already-active configuration with the first certificate link in its Serializable transaction. */
export async function recordFirstMtlsMappingInTx(
    tx: Tx,
    mapping: Pick<AuthMtlsFeatureEnv, "identitySource" | "forwardedFormat">,
): Promise<void> {
    const row = await tx.homeSettings.findUnique({ where: { id: HOME_SETTINGS_ID }, select: { revision: true, values: true } });
    const values = {
        ...readHomeSettingsJsonObject(row?.values),
        [HOME_CERTIFICATE_SETTING_KEYS.identitySource]: mapping.identitySource,
        [HOME_CERTIFICATE_SETTING_KEYS.forwardedFormat]: mapping.forwardedFormat,
    };
    if (!await writeHomeSettingsRevisionInTx(tx, row?.revision ?? 0, { values })) {
        throw new TransactionReplayRequiredError("home-settings-revision-changed");
    }
    await publishHomeGovernanceChangedInTx(tx, { facet: "settings" });
}

function prepareHomeSettingValues(
    registry: ServerConfigRegistry,
    current: HomeSettingsRecord["values"],
    requested: Readonly<Record<string, ServerConfigValue | null>>,
): { values: Record<string, unknown>; changes: SettingChange[] } {
    const values = { ...current };
    const changes: SettingChange[] = [];
    for (const [key, requestedValue] of Object.entries(requested)) {
        const previous = hasOwn(current, key) ? (current[key] as ServerConfigValue) : null;
        // An unset source with linked identities denotes an inherited mapping. Reset a recorded
        // source to the explicit default, leaving deployment-locked writes to the existing check.
        const next = requestedValue === null && key === HOME_CERTIFICATE_SETTING_KEYS.identitySource
            && typeof previous === "string" && !readServerConfigRaw(readRuntimeHomeBaseEnv() ?? process.env, registry[key]!)
            ? FEATURE_READER_DEFAULTS.authMtlsIdentitySource.default
            : requestedValue;
        if (next === null) delete values[key];
        else values[key] = next;
        if (JSON.stringify(previous) !== JSON.stringify(next)) changes.push({ secret: false, key, from: previous, to: next });
    }
    return { values, changes };
}

/**
 * Applies one partial write under compare-and-set on `revision` (owners only, `manageHomeSettings`).
 * Every key is validated against the registry before anything is written; the first failing key is
 * reported. Each changed key is recorded in the audit trail in this transaction (`{key, from, to}`;
 * a secret reads only `unset → set`). With `discardPendingRestart` the write is derived from the
 * startup snapshot instead (`discardPendingRestartWrite`) and each key is recorded as a discard.
 */
export async function setHomeSettingsInTx<Refusal extends Readonly<{ status: "preparation_refused" }> = never>(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        /** Domain-specific preparation runs after the settings owner admits and authorizes the caller. */
        write: HomeSettingsSetInputV1 | (() => HomeSettingsSetInputV1 | Refusal);
        registry?: ServerConfigRegistry;
        /** Set only by a domain owner that applies these routed keys itself. */
        routedKeys?: ReadonlySet<string>;
        /** Settings revision from which a domain owner derived the proposed write. */
        basisRevision?: number;
        /** Resolve additional admission after locking the settings row and before locking Accounts. */
        resolveAdmission?: (
            readCurrent: () => Promise<HomeSettingsRecord>,
            valueChanges: readonly SettingChange[],
        ) => Promise<Readonly<{ accountIds: readonly string[]; intent: AccountAdmissionIntent }> | undefined>;
    }>,
): Promise<HomeSettingsSetResult | Refusal> {
    const registry = input.registry ?? SERVER_CONFIG_REGISTRY;
    // The settings row comes first, keeping the Home-wide
    // HomeSettings → Account order of the Session manager fence. The actor and the administrator
    // audience this write publishes to are then locked together and authority is decided once:
    // a withdrawal committed earlier is refused here; one arriving later waits for this commit.
    await lockHomeSettingsRowInTx(tx);
    let currentRecord: Promise<HomeSettingsRecord> | undefined;
    const readCurrent = () => currentRecord ??= readHomeSettingsInTx(tx);
    // Use the same normalized values for cohort admission and the write. A validation refusal
    // still reaches the caller only after the settings owner authorizes them.
    const directValidation = input.resolveAdmission && typeof input.write !== "function" && !input.write.discardPendingRestart
        ? validateHomeSettingsWrite(registry, input.write) : undefined;
    const directValues = directValidation?.ok
        ? prepareHomeSettingValues(registry, (await readCurrent()).values, directValidation.values) : undefined;
    const admission = await input.resolveAdmission?.(readCurrent, directValues?.changes ?? []);
    await acquireHomeGovernanceAdmissionInTx(tx, {
        accountIds: [...new Set([input.actorAccountId, ...(admission?.accountIds ?? [])])].sort(),
        intent: admission?.intent === "exclusive" ? "exclusive" : "serializing",
    });
    const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
        actorAccountId: input.actorAccountId,
        request: { operation: "manage_home_settings" },
    });
    if (authorization.status === "rejected") return { status: "forbidden" };
    const write = typeof input.write === "function" ? input.write() : input.write;
    if ("status" in write) return write;
    if (input.basisRevision !== undefined && write.expectedRevision !== input.basisRevision) {
        return { status: "revision_conflict" };
    }

    const discard = write.discardPendingRestart === true;
    let requested: SettingsWrite = { values: write.values, secrets: write.secrets };
    if (discard) {
        if (Object.keys(write.values).length > 0 || Object.keys(write.secrets ?? {}).length > 0) {
            return { status: "invalid_input" };
        }
        requested = discardPendingRestartWrite(registry, await projectRecordInTx(tx, await readCurrent(), registry));
    }

    const validation = directValidation ?? validateHomeSettingsWrite(registry, requested);
    if (!validation.ok) return { status: "invalid", key: validation.key, reason: validation.reason };
    for (const key of [...Object.keys(validation.values), ...Object.keys(validation.secrets)]) {
        if (isGovernanceRoutedEntry(registry[key]!) || key === FEATURE_ENV_KEYS.plansConfig) {
            return { status: "invalid", key, reason: "not_home_editable" };
        }
        if ((REACHABILITY_ROUTED_SETTING_KEYS.has(key) || PLANS_ROUTED_SETTING_KEYS.has(key) || COMPUTE_ROUTED_SETTING_KEYS.has(key)) && !input.routedKeys?.has(key)) {
            return { status: "invalid", key, reason: "not_home_editable" };
        }
    }

    const current = await readCurrent();
    if (write.expectedRevision !== current.revision) return { status: "revision_conflict" };
    const workosBroker = readWorkosBrokerHomeConfiguration(buildHomeConfigEnvFromRecord(process.env, current));
    const workosKey = validation.secrets[SERVER_CONFIG.WORKOS_API_KEY.key];
    if (workosBroker && (typeof workosKey === 'string' || (workosKey === null && workosBroker.binding))) {
        return { status: 'invalid', key: SERVER_CONFIG.WORKOS_API_KEY.key, reason: 'not_home_editable' };
    }
    if (workosBroker?.binding && hasOwn(validation.values, SERVER_CONFIG.WORKOS_CLIENT_ID.key)) {
        return { status: 'invalid', key: SERVER_CONFIG.WORKOS_CLIENT_ID.key, reason: 'not_home_editable' };
    }

    const { values, changes } = directValues ?? prepareHomeSettingValues(registry, current.values, validation.values);
    const sealed: Record<string, string> = { ...current.sealedSecrets };
    for (const [key, next] of Object.entries(validation.secrets)) {
        const wasSet = hasOwn(sealed, key);
        if (next === null) {
            delete sealed[key];
            if (wasSet) changes.push({ secret: true, key, from: "set", to: "unset" });
        } else {
            sealed[key] = sealSecret(key, next);
            changes.push({ secret: true, key, from: wasSet ? "set" : "unset", to: "set" });
        }
    }

    const firstSignInAddress = discard ? undefined : saveFirstHomeSignInAddress(
        values, validation.values[SERVER_CONFIG.HAPPIER_PUBLIC_SERVER_URL.key], readHomeDeploymentEnv(),
    );
    if (firstSignInAddress) {
        changes.push({ secret: false, key: SERVER_CONFIG.HAPPIER_CANONICAL_SERVER_URL.key, from: null, to: firstSignInAddress });
    }
    if (changes.length === 0) {
        if (write.mtlsMappingConfirmation !== undefined || write.mtlsMappingCursor !== undefined) {
            return { status: "revision_conflict" };
        }
        afterTx(tx, () => applyCommittedDiagnosticsFlags(resolveHomeDiagnosticsFlags(current)));
        const projection = await projectRecordInTx(tx, current, registry, authorization.authority.manageHomeSettings);
        return { status: "applied", projection };
    }

    let applyMtlsMapping: (() => Promise<void>) | undefined;
    if (changes.some(change => isMtlsMappingSetting(change.key))) {
        const homeGovernancePolicy = await readHomeGovernancePolicyInTx(tx);
        const base = readRuntimeHomeBaseEnv() ?? process.env;
        const policyValues = homeAuthenticationPolicyConfigValues(homeGovernancePolicy.authentication);
        let currentEnv = buildHomeConfigEnvFromRecord(base, current, registry, policyValues);
        const currentAfterRestartEnv = projectHomeSignInEnvAfterRestart(currentEnv, homeGovernancePolicy.authentication, registry);
        const proposedEnv = buildHomeConfigEnvFromRecord(base, {
            revision: current.revision, values, sealedSecrets: sealed,
        }, registry, policyValues);
        const { identitySource, forwardedFormat } = HOME_CERTIFICATE_SETTING_KEYS;
        if (changes.some(change => change.key === identitySource || change.key === forwardedFormat)) {
            const proposedMapping = readAuthMtlsFeatureEnv(proposedEnv);
            if (!proposedMapping.forwardingConfigured) {
                return { status: "invalid", key: identitySource, reason: "invalid_type" };
            }
            const proposedValues = {
                [identitySource]: proposedMapping.identitySource,
                [forwardedFormat]: proposedMapping.forwardedFormat,
            };
            for (const key of [identitySource, forwardedFormat]) {
                const entry = registry[key];
                if (!entry || !readServerConfigRaw(base, entry)) continue;
                if ((hasOwn(values, key) && values[key] !== proposedValues[key])
                    || (!hasOwn(values, key) && hasOwn(current.values, key))) {
                    return { status: "invalid", key, reason: "not_home_editable" };
                }
            }

            // A deployment override can already differ from the recorded mapping. Review
            // against the mapping that admitted the existing links before advancing it.
            if (typeof current.values[identitySource] === "string" || typeof current.values[forwardedFormat] === "string") {
                currentEnv = {
                    ...currentEnv,
                    [identitySource]: typeof current.values[identitySource] === "string" ? current.values[identitySource] : currentEnv[identitySource],
                    [forwardedFormat]: typeof current.values[forwardedFormat] === "string" ? current.values[forwardedFormat] : currentEnv[forwardedFormat],
                };
            }
        }
        const impact = await planMtlsMappingChangeInTx(tx, {
            currentEnv, proposedEnv, homeGovernancePolicy, revision: current.revision,
            currentAfterRestartEnv,
            afterRestartEnv: projectHomeSignInEnvAfterRestart(proposedEnv, homeGovernancePolicy.authentication, registry),
            hasOtherLiveSettingsChanges: changes.some(change => !isMtlsMappingSetting(change.key) && registry[change.key]?.apply === "live"),
            ...(admission === undefined ? {} : { accountIds: admission.accountIds }),
            ...(write.mtlsMappingConfirmation === undefined ? {} : { confirmation: write.mtlsMappingConfirmation }),
            ...(write.mtlsMappingCursor === undefined ? {} : { cursor: write.mtlsMappingCursor }),
        });
        if (impact.status === "refused") return impact;
        if (impact.status === "review") return { status: "mtls_mapping_review", review: impact.review };
        if (impact.status === "conflict" || (impact.status === "unaffected"
            && (write.mtlsMappingConfirmation !== undefined || write.mtlsMappingCursor !== undefined))) {
            return { status: "revision_conflict" };
        }
        if (impact.status === "apply") {
            if (admission?.intent !== "exclusive") {
                throw new TransactionReplayRequiredError("transaction-account-audience-changed");
            }
            applyMtlsMapping = impact.apply;
        }
    } else if (write.mtlsMappingConfirmation !== undefined || write.mtlsMappingCursor !== undefined) {
        return { status: "revision_conflict" };
    }

    const collectionChange = changes.find(change => COLLECTION_DEPLOYMENT_LIMIT_KEYS.has(change.key));
    const relayChange = changes.find(({ key }) => key === HOME_IROH_RELAY_POLICY_ENV_KEY || key === HOME_IROH_RELAY_URLS_ENV_KEY);
    if (collectionChange || relayChange) {
        const restart = buildStartupHomeEnv({
            env: readHomeDeploymentEnv(),
            stored: { values, secrets: {} },
            registry,
            now: new Date(),
        });
        if (collectionChange) {
            try {
                readPluginDataCollectionsDeploymentLimits(restart.env);
            } catch (error) {
                if (!(error instanceof CollectionDeploymentLimitsError)) throw error;
                return { status: "invalid", key: collectionChange.key, reason: "out_of_bounds", message: error.message };
            }
        }
        if (relayChange) {
            try {
                readHomeIrohEndpointConfigFromEnv(restart.env);
            } catch (error) {
                if (!(error instanceof IrohError) || error.code !== "endpoint_config_conflict") throw error;
                return { status: "invalid", key: relayChange.key, reason: "out_of_bounds", message: error.message };
            }
        }
    }

    // The retention reader is strict (a deleting mode needs its days): refuse a write that would
    // leave the Home's retention policy unreadable, rather than break every sweep and `/v1/features`.
    if (changes.some((change) => registry[change.key]?.family?.startsWith("retention") === true)) {
        const startsAtSavedAt = changes.some(change => change.key === "HAPPIER_SERVER_RETENTION__STARTS_AT" && change.to !== null)
            ? new Date() : undefined;
        const problem = findRetentionPolicyEnvProblem(buildHomeConfigEnv(process.env, values, registry), startsAtSavedAt);
        if (problem) return { status: "invalid", key: problem.key, reason: problem.reason === "required" ? "required" : "invalid_type" };
        values[RETENTION_POLICY_CONTRACT_VERSION_KEY] = 1;
    }

    if (!await writeHomeSettingsRevisionInTx(tx, current.revision, { values, encryptedSecrets: encodeSealedSecrets(sealed) })) {
        // A losing insert must leave the transaction before another database read.
        if (current.revision === 0) throw new HomeSettingsMutationAbortError("revision_conflict");
        return { status: "revision_conflict" };
    }

    await applyMtlsMapping?.();
    const organizationsChanged = changes.some(({ key }) => key === SERVER_CONFIG.AUTH_GITHUB_ALLOWED_ORGS.key || key === SERVER_CONFIG.AUTH_GITHUB_ORG_MATCH.key);
    if (organizationsChanged || changes.some(({ key }) => key === SERVER_CONFIG.AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE.key)) {
        // The organizations in force: the deployment's own come before the saved ones.
        const env = buildHomeConfigEnv(readRuntimeHomeBaseEnv() ?? process.env, values, registry);
        const { allowedOrgs, orgMembershipSource } = resolveGitHubAuthRestrictionsFromEnv(env);
        // The App's credentials wait for a restart; asked before it, everybody would be refused, the owner too.
        if (organizationsChanged || orgMembershipSource === "oauth_user_token" || canDeploymentAppCheckOrgs(env, allowedOrgs)) {
            await reopenGitHubOrganizationChecksInTx(tx, allowedOrgs.length > 0);
        }
    }

    // Live sockets were admitted under the previous sign-in policy; each node re-decides them.
    if (changes.some((change) => registry[change.key]?.section === "policies")) {
        afterTx(tx, () => eventRouter.announceSignInPolicyChange());
    }

    const actor: HomeAdministrationActor = { kind: "account", accountId: input.actorAccountId };
    const auditAction = discard ? "home.settings.discard" : "home.settings.set";
    await recordHomeAdministrationEventsBatchInTx(tx, changes.map((change) => ({
        actor,
        target: { kind: "setting", id: change.key },
        detail: { action: auditAction, summary: change },
    })));
    const nextValues: Record<string, unknown> = { ...values };
    if (nextValues[RETENTION_POLICY_CONTRACT_VERSION_KEY] !== 1 && nextValues[SESSION_RETENTION_MODE_KEY] === "delete_inactive") {
        nextValues[SESSION_RETENTION_MODE_KEY] = "remove_cloud_copy";
    }
    const nextRecord: HomeSettingsRecord = {
        revision: current.revision + 1,
        values: nextValues,
        sealedSecrets: sealed,
    };
    const projection = await projectRecordInTx(tx, nextRecord, registry, authorization.authority.manageHomeSettings);
    await publishHomeGovernanceChangedInTx(tx, { facet: "settings" });
    afterTx(tx, () => applyCommittedDiagnosticsFlags(resolveHomeDiagnosticsFlags(nextRecord)));
    if (changes.some(({ key }) => key === FEATURE_ENV_KEYS.workflowsEnabled)
        && projection.featureDecisions?.some(decision => decision.featureId === "workflows" && decision.state === "enabled")) {
        const previousEnv = composeHomeConfigEnv({
            base: process.env, settingsValues: current.values, policyValues: {}, openedSecrets: {},
        }, { registry, snapshot: true });
        const previouslyEnabled = resolveFeatureDecisionsFromEnv(previousEnv)
            .some(decision => decision.featureId === "workflows" && decision.state === "enabled");
        if (!previouslyEnabled) afterTx(tx, emitAutomationScheduleWake);
    }
    if (firstSignInAddress) return { status: "applied", projection, publicAddressChanged: true };
    if (changes.some(({ key }) => key === SERVER_CONFIG.HAPPIER_PUBLIC_SERVER_URL.key)) {
        const origin = { base: readRuntimeHomeBaseEnv() ?? process.env, policyValues: {}, openedSecrets: {} };
        const previousAddress = resolveConfiguredPublicServerUrl(composeLiveHomeConfigEnv({ ...origin, settingsValues: current.values }, registry));
        const nextAddress = resolveConfiguredPublicServerUrl(composeLiveHomeConfigEnv({ ...origin, settingsValues: nextRecord.values }, registry));
        if (previousAddress !== nextAddress) return { status: "applied", projection, publicAddressChanged: true };
    }
    return { status: "applied", projection };
}

/**
 * The transport entry: one admission and revision CAS protect one transaction that writes, audits
 * and wakes every Home administrator. A concurrent first write that loses the create race is
 * settled by rereading the winning revision in a fresh transaction for the normal CAS conflict.
 */
export async function setHomeSettings(
    input: Readonly<{
        actorAccountId: string;
        write: HomeSettingsSetInputV1;
        registry?: ServerConfigRegistry;
        homeConnectionDescriptorContinuityStore?: HomeConnectionDescriptorContinuityStore | null;
    }>,
): Promise<HomeSettingsSetResult> {
    const writesMapping = Object.keys(input.write.values).some(isMtlsMappingSetting);
    const startup = input.write.discardPendingRestart ? readStartupHomeEnv() : null;
    const mayDiscardMapping = startup !== null;
    const attempt = () => inTx(async tx => {
        let changesMapping = false;
        const resolveAdmission = async (readCurrent: () => Promise<HomeSettingsRecord>, valueChanges: readonly SettingChange[]) => {
            changesMapping = valueChanges.some(({ key }) => isMtlsMappingSetting(key));
            if (startup) {
                // Derive the affected restart setting through the same projection used by discard.
                const registry = input.registry ?? SERVER_CONFIG_REGISTRY;
                const mappingRegistry = Object.fromEntries(Object.entries(registry)
                    .filter(([key, entry]) => isMtlsMappingSetting(key) && entry.apply === "restart"));
                const current = await readCurrent();
                const pending = discardPendingRestartWrite(mappingRegistry, await projectRecordInTx(tx, current, mappingRegistry));
                changesMapping ||= Object.keys(pending.values).length > 0;
            }
            // MySQL's Serializable cohort read takes range locks. Enrollment reads Home Settings
            // before inserting a binding, so both flows must acquire those resources in that order.
            if (changesMapping) {
                return { accountIds: await readProviderLinkedAccountIdsInTx(tx, "mtls"), intent: "exclusive" as const };
            }
        };
        try {
            return await setHomeSettingsInTx(tx, {
                ...input,
                ...(writesMapping || mayDiscardMapping ? { resolveAdmission } : {}),
            });
        } catch (error) {
            // The mapping preview is tied to the captured cohort. An expanded or withdrawn audience
            // requires a fresh operator review, so do not feed it into the transaction replay loop.
            if (changesMapping && error instanceof TransactionReplayRequiredError
                && error.reason === "transaction-account-audience-changed") {
                throw new HomeSettingsMappingConflictError(error);
            }
            throw error;
        }
    }, { isolationLevel: writesMapping || mayDiscardMapping ? "Serializable" : "ReadCommitted" });
    const outcome = await attempt().catch(async (error: unknown) => {
        if (error instanceof HomeSettingsMappingConflictError || error instanceof MtlsIdentitySnapshotStaleError
            || error instanceof ProviderAlreadyLinkedError) return { status: "revision_conflict" } as const;
        if (!(error instanceof HomeSettingsMutationAbortError) || error.status !== "revision_conflict") throw error;
        if (writesMapping || mayDiscardMapping) return { status: "revision_conflict" } as const;
        return await attempt();
    });
    if (outcome.status === "applied" && outcome.publicAddressChanged && input.homeConnectionDescriptorContinuityStore) {
        await readHomeConnectionDescriptor({
            resolveEnv: readHomeConfigEnv,
            continuityStore: input.homeConnectionDescriptorContinuityStore,
            visibility: "authenticated",
        }).catch((error: unknown) => {
            log({ module: "iroh", level: "warn" }, "Home connection descriptor publication after saving the public address failed", error);
        });
        await eventRouter.announceHomePublicAddressChange().catch((error: unknown) => {
            log({ module: "iroh", level: "warn", error }, "Home public address cluster wake failed");
        });
    }
    return outcome;
}

class HomeSettingsMappingConflictError extends Error {
    constructor(cause: TransactionReplayRequiredError) {
        super(cause.reason, { cause });
        this.name = "HomeSettingsMappingConflictError";
    }
}
