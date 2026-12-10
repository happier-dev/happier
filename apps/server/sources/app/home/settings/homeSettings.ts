import * as privacyKit from "privacy-kit";
import { readHomeAuthenticationPolicyV1, type HomeSettingEntryV1, type HomeSettingsInvalidReasonV1, type HomeSettingsProjectionV1, type HomeSettingsSetInputV1 } from '@happier-dev/protocol/home/governance';
import { isHomeGovernanceSettingKey } from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';
import { validateHomeSettingsWrite } from '@happier-dev/protocol/serverConfig/homeSettingsWrite';
import { type ServerConfigEntry, type ServerConfigRegistry, type ServerConfigValue } from '@happier-dev/protocol/serverConfig/serverConfigEntry';
import { type ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { resolveFeatureDecisionsFromEnv } from "@/app/features/registry";
import { FEATURE_ENV_KEYS } from "@/app/features/catalog/featureEnvSchema";
import { acquireAccountChangePublicationLocksInTx, beforeAccountChangePublication } from "@/app/changes/markAccountChanged";
import { recordHomeAdministrationEventsBatchInTx, type HomeAdministrationActor } from "@/app/home/audit/homeAdministrationEvents";
import { homeAuthenticationPolicyConfigValues } from "@/app/home/governance/homeAuthenticationPolicyEnv";
import { findRetentionPolicyEnvProblem, withCloudAdministrationRetentionPolicy } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { SESSION_RETENTION_MODE_KEY } from "@/app/retention/config/retentionDomains";
import { publishHomeGovernanceChangedInTx } from "@/app/home/governance/governanceChanges";
import { authorizeHomeGovernanceMutationInTx } from "@/app/home/governance/homeCapabilities";
import { projectHomeGovernancePolicyRow, type HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { peekInferredPublicServerUrl } from "@/app/integrations/publicUrl/publicServerUrlInference";
import { oauthCallbackUrl } from "@/app/oauth/oauthCallbackUrl";
import { resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import { SERVER_CONFIG_REGISTRY } from "@/config/serverConfigRegistry";
import { decryptString, encryptString } from "@/modules/encrypt";
import { db, isPrismaErrorCode } from "@/storage/db";
import { afterTx, inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { eventRouter } from "@/app/events/eventRouter";
import { readSignInPolicyGeneration, tagEnvSignInPolicyGeneration } from "@/app/auth/signInPolicyGeneration";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";

import { buildHomeConfigEnv, composeHomeConfigEnv, projectHomeSettings, type HomeConfigEnvOrigin } from "./homeConfigOverlay";
import { readHomeDeploymentEnv, readRuntimeHomeBaseEnv, readStartupHomeEnv, type StoredHomeSettings } from "./startupHomeEnv";
import { refreshAuthDiagnosticsLogsFlag } from "./authDiagnosticsFlag";

/**
 * The persisted Home settings (plan `2026-09-26-home-owner-console` §3.1 "Persisted Home settings").
 *
 * One row, `id = 'home'`. `values` holds typed values for `editable: 'home'` registry entries keyed
 * by env name. Secrets never enter `values`: each is sealed on its own with the server's at-rest key
 * (`modules/encrypt.ts`, `docs/encryption.md`) and kept in `encryptedSecrets` as a JSON map of env
 * name to ciphertext, so a projection can report which secrets are set without opening any, and an
 * unreadable ciphertext is reported for that key alone. Writes are compare-and-set on `revision`.
 */
export const HOME_SETTINGS_ID = "home";
const RETENTION_POLICY_CONTRACT_VERSION_KEY = "__retentionPolicyContractVersion";

type SealedSecrets = Readonly<Record<string, string>>;

export type HomeSettingsRecord = Readonly<{
    /** `0` while no row exists. */
    revision: number;
    values: Readonly<Record<string, unknown>>;
    sealedSecrets: SealedSecrets;
}>;

const EMPTY_RECORD: HomeSettingsRecord = Object.freeze({ revision: 0, values: Object.freeze({}), sealedSecrets: Object.freeze({}) });
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

function secretPath(key: string): string[] {
    return ["storage", "HomeSettings", HOME_SETTINGS_ID, "secrets", key, "v1"];
}

function readJsonObject(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
}

function parseSealedSecrets(bytes: Uint8Array | null): SealedSecrets {
    if (!bytes || bytes.length === 0) return {};
    try {
        const parsed = readJsonObject(JSON.parse(UTF8_DECODER.decode(bytes)));
        const out: Record<string, string> = {};
        for (const [key, value] of Object.entries(parsed)) if (typeof value === "string") out[key] = value;
        return out;
    } catch {
        return {};
    }
}

function encodeSealedSecrets(sealed: SealedSecrets): Uint8Array<ArrayBuffer> | null {
    if (Object.keys(sealed).length === 0) return null;
    return UTF8_ENCODER.encode(JSON.stringify(sealed)) as Uint8Array<ArrayBuffer>;
}

function sealSecret(key: string, text: string): string {
    return privacyKit.encodeBase64(encryptString(secretPath(key), text));
}

/** Opens one sealed secret; `null` when the ciphertext can no longer be opened (e.g. a new master secret). */
function openSecret(key: string, sealed: string): string | null {
    try {
        return decryptString(secretPath(key), privacyKit.decodeBase64(sealed) as Uint8Array<ArrayBuffer>);
    } catch {
        return null;
    }
}

type HomeSettingsRow = Readonly<{ revision: number; values: unknown; encryptedSecrets: Uint8Array | null }>;

function toRecord(row: HomeSettingsRow | null): HomeSettingsRecord {
    if (!row) return EMPTY_RECORD;
    const values = readJsonObject(row.values);
    // Home values written before the delivered-notice contract cannot authorize hard deletion.
    if (values[RETENTION_POLICY_CONTRACT_VERSION_KEY] !== 1 && values[SESSION_RETENTION_MODE_KEY] === "delete_inactive") {
        values[SESSION_RETENTION_MODE_KEY] = "remove_cloud_copy";
    }
    return { revision: row.revision, values, sealedSecrets: parseSealedSecrets(row.encryptedSecrets) };
}

const ROW_SELECT = { revision: true, values: true, encryptedSecrets: true } as const;

export async function readHomeSettingsInTx(tx: Tx): Promise<HomeSettingsRecord> {
    return toRecord(await tx.homeSettings.findUnique({ where: { id: HOME_SETTINGS_ID }, select: ROW_SELECT }));
}

async function readHomeSettings(): Promise<HomeSettingsRecord> {
    return toRecord(await db.homeSettings.findUnique({ where: { id: HOME_SETTINGS_ID }, select: ROW_SELECT }));
}

/** Opens the sealed secrets of the given keys (all when omitted), marking the ones that cannot be opened. */
export function openHomeSettingSecrets(
    record: HomeSettingsRecord,
    keys?: readonly string[],
): Record<string, string | Readonly<{ unreadable: true }>> {
    const out: Record<string, string | Readonly<{ unreadable: true }>> = {};
    for (const key of keys ?? Object.keys(record.sealedSecrets)) {
        if (!hasOwn(record.sealedSecrets, key)) continue;
        out[key] = openSecret(key, record.sealedSecrets[key]!) ?? { unreadable: true };
    }
    return out;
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
    for (const [key, secret] of Object.entries(openHomeSettingSecrets(record, liveSecretKeys(record, registry)))) {
        if (typeof secret === "string") opened[key] = secret;
    }
    return composeLiveHomeConfigEnv({
        base: withCloudAdministrationRetentionPolicy(base), settingsValues: record.values, policyValues, openedSecrets: opened,
    }, registry);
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

/** Capture both rows coherently without opening secrets or constructing their full env overlay. */
export async function readHomeConfigSnapshot(base: ServerConfigEnv = process.env): Promise<HomeConfigSnapshot> {
    // PostgreSQL reads both singletons in one joined statement; other engines read them separately.
    return inReadSnapshot(tx => readHomeConfigSnapshotInTx(tx, base), {
        singleStatementRead: resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres",
    });
}

async function readHomeConfigSnapshotInTx(tx: Tx, base: ServerConfigEnv): Promise<HomeConfigSnapshot> {
    const effectiveBase = base === process.env ? (readRuntimeHomeBaseEnv() ?? base) : base;
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres") {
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
            record: toRecord(row.revision === null ? null : { revision: row.revision, values: row.values, encryptedSecrets: row.encryptedSecrets }),
            policyValues: homeAuthenticationPolicyConfigValues(homeGovernancePolicy.authentication),
            homeGovernancePolicy,
        };
    }
    const [record, policyRow] = await Promise.all([
        readHomeSettingsInTx(tx),
        tx.homeGovernancePolicy.findUnique({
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
        }),
    ]);
    const homeGovernancePolicy = projectHomeGovernancePolicyRow(policyRow);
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
    const signInPolicyGeneration = readSignInPolicyGeneration();
    const snapshot = await readHomeConfigSnapshotInTx(tx, base);
    return tagEnvSignInPolicyGeneration(
        buildHomeConfigEnvFromRecord(snapshot.base, snapshot.record, SERVER_CONFIG_REGISTRY, snapshot.policyValues),
        signInPolicyGeneration);
}

type PersistedPolicyValues = Readonly<Record<string, ServerConfigValue>>;

/**
 * §3.4: the Home side of the sign-in and storage ceiling keys lives in the governance policy
 * document, not in `values`; it joins the same precedence rule here, as persisted Home values.
 */
async function readHomeAuthenticationPolicyValues(client: Pick<Tx, "homeGovernancePolicy">): Promise<PersistedPolicyValues> {
    const row = await client.homeGovernancePolicy.findUnique({
        where: { id: "home" },
        select: { authenticationPolicy: true },
    });
    return homeAuthenticationPolicyConfigValues(readHomeAuthenticationPolicyV1(row?.authenticationPolicy ?? null));
}

/** What startup composition applies (`loadStartupHomeEnv`): stored values and opened restart secrets. */
export async function readStoredHomeSettingsForStartup(
    registry: ServerConfigRegistry = SERVER_CONFIG_REGISTRY,
): Promise<StoredHomeSettings> {
    const record = await readHomeSettings();
    const restartSecretKeys = Object.keys(record.sealedSecrets).filter((key) => {
        const entry = hasOwn(registry, key) ? registry[key] : undefined;
        return entry?.editable === "home" && entry.apply === "restart";
    });
    const policyValues = await readHomeAuthenticationPolicyValues(db);
    return { values: { ...record.values, ...policyValues }, secrets: openHomeSettingSecrets(record, restartSecretKeys) };
}

/** Whether a stored secret exists for `key` but can no longer be opened. */
export function isHomeSettingSecretUnreadable(record: HomeSettingsRecord, key: string): boolean {
    const opened = openHomeSettingSecrets(record, [key])[key];
    return opened !== undefined && typeof opened !== "string";
}

async function projectRecordInTx(
    tx: Tx,
    record: HomeSettingsRecord,
    registry: ServerConfigRegistry,
): Promise<HomeSettingsProjectionV1> {
    const policyValues = await readHomeAuthenticationPolicyValues(tx);
    const startup = readStartupHomeEnv();
    const runtimeEnv = buildHomeConfigEnvFromRecord(process.env, record, registry, policyValues);
    const entries: HomeSettingEntryV1[] = projectHomeSettings({
        registry,
        env: withCloudAdministrationRetentionPolicy(readHomeDeploymentEnv()),
        runtimeEnv,
        persisted: { ...record.values, ...policyValues },
        persistedSecretKeys: Object.keys(record.sealedSecrets),
        persistedRestartSecrets: openHomeSettingSecrets(record, Object.keys(record.sealedSecrets).filter((key) => registry[key]?.apply === "restart")),
        startup,
    }).map((row) => ({ ...row }));
    // The same overlay a request would read, answered by the canonical feature decision engine.
    const featureDecisions = resolveFeatureDecisionsFromEnv(runtimeEnv);
    // What the owner registers on the GitHub OAuth app: the address its callback route answers at.
    const publicServerUrl = resolveConfiguredPublicServerUrl(runtimeEnv);
    return {
        revision: record.revision,
        startedAt: startup?.snapshot.appliedAt ?? null,
        entries: entries.filter(entry => !isPlansConfigSettingKey(entry.key)),
        featureDecisions,
        ...(publicServerUrl ? { githubOAuthCallbackUrl: oauthCallbackUrl(publicServerUrl, "github") } : {}),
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
    return { status: "ok", projection: await projectRecordInTx(tx, await readHomeSettingsInTx(tx), input.registry ?? SERVER_CONFIG_REGISTRY) };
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

/** The overlay still consumes saved catalogs from older Homes. Deployment owns new catalogs. */
function isPlansConfigSettingKey(key: string): boolean {
    return key === FEATURE_ENV_KEYS.plansConfig || PLANS_ROUTED_SETTING_KEYS.has(key);
}

export type HomeSettingsSetResult =
    | Readonly<{ status: "applied"; projection: HomeSettingsProjectionV1 }>
    | Readonly<{ status: "forbidden" }>
    | Readonly<{ status: "revision_conflict" }>
    | Readonly<{ status: "invalid"; key: string; reason: HomeSettingsInvalidReasonV1 }>
    /** The write asked for a discard together with values or secrets (the route answers `invalid_home_input`). */
    | Readonly<{ status: "invalid_input" }>;

/** A settings composition must roll back before translating either refusal into its result. */
export class HomeSettingsMutationAbortError extends Error {
    constructor(readonly status: "forbidden" | "revision_conflict") {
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
 * Applies one partial write under compare-and-set on `revision` (owners only, `manageHomeSettings`).
 * Every key is validated against the registry before anything is written; the first failing key is
 * reported. Each changed key is recorded in the audit trail in this transaction (`{key, from, to}`;
 * a secret reads only `unset → set`). With `discardPendingRestart` the write is derived from the
 * startup snapshot instead (`discardPendingRestartWrite`) and each key is recorded as a discard.
 */
export async function setHomeSettingsInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        write: HomeSettingsSetInputV1;
        registry?: ServerConfigRegistry;
        /** Set only by a domain owner that applies these routed keys itself. */
        routedKeys?: ReadonlySet<string>;
        /** Settings revision from which a domain owner derived the proposed write. */
        basisRevision?: number;
    }>,
): Promise<HomeSettingsSetResult> {
    const registry = input.registry ?? SERVER_CONFIG_REGISTRY;
    const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
        actorAccountId: input.actorAccountId,
        request: { operation: "manage_home_settings" },
    });
    if (authorization.status === "rejected") return { status: "forbidden" };
    if (input.basisRevision !== undefined && input.write.expectedRevision !== input.basisRevision) {
        return { status: "revision_conflict" };
    }

    const discard = input.write.discardPendingRestart === true;
    let requested: SettingsWrite = { values: input.write.values, secrets: input.write.secrets };
    if (discard) {
        if (Object.keys(input.write.values).length > 0 || Object.keys(input.write.secrets ?? {}).length > 0) {
            return { status: "invalid_input" };
        }
        requested = discardPendingRestartWrite(registry, await projectRecordInTx(tx, await readHomeSettingsInTx(tx), registry));
    }

    const validation = validateHomeSettingsWrite(registry, { values: requested.values, secrets: requested.secrets });
    if (!validation.ok) return { status: "invalid", key: validation.key, reason: validation.reason };
    for (const key of [...Object.keys(validation.values), ...Object.keys(validation.secrets)]) {
        if (isGovernanceRoutedEntry(registry[key]!) || key === FEATURE_ENV_KEYS.plansConfig) {
            return { status: "invalid", key, reason: "not_home_editable" };
        }
        if ((REACHABILITY_ROUTED_SETTING_KEYS.has(key) || PLANS_ROUTED_SETTING_KEYS.has(key)) && !input.routedKeys?.has(key)) {
            return { status: "invalid", key, reason: "not_home_editable" };
        }
    }

    const current = await readHomeSettingsInTx(tx);
    if (input.write.expectedRevision !== current.revision) return { status: "revision_conflict" };

    const values: Record<string, unknown> = { ...current.values };
    const sealed: Record<string, string> = { ...current.sealedSecrets };
    const changes: SettingChange[] = [];
    for (const [key, next] of Object.entries(validation.values)) {
        const previous = hasOwn(values, key) ? (values[key] as ServerConfigValue) : null;
        if (next === null) delete values[key];
        else values[key] = next;
        if (JSON.stringify(previous) !== JSON.stringify(next)) changes.push({ secret: false, key, from: previous, to: next });
    }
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

    // Settings CAS owns concurrent merges. Current owner authority is decided again only after
    // the existing ordered Account publication locks; the recheck acquires no resource locks.
    beforeAccountChangePublication(tx, [input.actorAccountId], async transaction => {
        const currentAuthorization = await authorizeHomeGovernanceMutationInTx(transaction, {
            actorAccountId: input.actorAccountId,
            request: { operation: "manage_home_settings" },
        });
        if (currentAuthorization.status === "rejected") throw new HomeSettingsMutationAbortError("forbidden");
    });

    if (changes.length === 0) {
        // The final owner check still needs the actor's publication lock when there is no wake.
        await acquireAccountChangePublicationLocksInTx(tx, [input.actorAccountId], { intent: "serializing" });
        return { status: "applied", projection: await projectRecordInTx(tx, current, registry) };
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

    const data = { values: values as object, encryptedSecrets: encodeSealedSecrets(sealed) };
    if (current.revision === 0) {
        try {
            await tx.homeSettings.create({ data: { id: HOME_SETTINGS_ID, revision: 1, ...data }, select: { id: true } });
        } catch (error) {
            if (isPrismaErrorCode(error, "P2002")) throw new HomeSettingsMutationAbortError("revision_conflict");
            throw error;
        }
    } else {
        const updated = await tx.homeSettings.updateMany({
            where: { id: HOME_SETTINGS_ID, revision: current.revision },
            data: { revision: current.revision + 1, ...data },
        });
        if (updated.count === 0) return { status: "revision_conflict" };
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
    const projection = await projectRecordInTx(tx, nextRecord, registry);
    await publishHomeGovernanceChangedInTx(tx, { facet: "settings" });
    return { status: "applied", projection };
}

/**
 * The transport entry: revision CAS and final owner authorization protect one transaction that
 * writes, audits and wakes every Home administrator. A concurrent first write that loses the create
 * race is settled by rereading the winning revision in a fresh transaction for the normal CAS conflict.
 */
export async function setHomeSettings(
    input: Readonly<{ actorAccountId: string; write: HomeSettingsSetInputV1; registry?: ServerConfigRegistry }>,
): Promise<HomeSettingsSetResult> {
    const attempt = async (): Promise<HomeSettingsSetResult> => {
        try {
            return await inTx((tx) => setHomeSettingsInTx(tx, input), { isolationLevel: "ReadCommitted" });
        } catch (error) {
            if (error instanceof HomeSettingsMutationAbortError && error.status === "forbidden") return { status: "forbidden" };
            throw error;
        }
    };
    const result = await (async () => {
        try {
            return await attempt();
        } catch (error) {
            if (!(error instanceof HomeSettingsMutationAbortError) || error.status !== "revision_conflict") throw error;
            return await attempt();
        }
    })();
    // Refresh the in-process diagnostics flag after a successful settings request.
    if (result.status === "applied") await refreshAuthDiagnosticsLogsFlag();
    return result;
}
