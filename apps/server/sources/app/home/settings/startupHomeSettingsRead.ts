import * as privacyKit from "privacy-kit";
import { readHomeAuthenticationPolicyV1, type HomeAuthenticationPolicyReadV1 } from "@happier-dev/protocol/home/governance";
import { HOME_AUTH_METHOD_ENABLE_KEYS, HOME_ANONYMOUS_SIGNUP_KEY, HOME_STORAGE_POLICY_KEY, HOME_KEYLESS_ACCOUNTS_KEY } from "@happier-dev/protocol/serverConfig/homeSettingsOwnership";
import type { ServerConfigRegistry, ServerConfigValue } from "@happier-dev/protocol/serverConfig/serverConfigEntry";

import { SESSION_RETENTION_MODE_KEY } from "@/app/retention/config/retentionDomains";
import { SERVER_CONFIG_REGISTRY } from "@/config/serverConfigRegistry";
import { decryptString } from "@/modules/encrypt";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import type { StoredHomeSettings } from "./startupHomeEnv";

/**
 * Pure read-only Home settings reader used during startup composition.
 *
 * Kept separate from the Home settings mutation/projection owner (`homeSettings.ts`)
 * so server startup and worker roles can read stored restart settings without pulling
 * API feature registries, event routers, or transaction publication machinery.
 */
export const HOME_SETTINGS_ID = "home";
export const RETENTION_POLICY_CONTRACT_VERSION_KEY = "__retentionPolicyContractVersion";

export type SealedSecrets = Readonly<Record<string, string>>;

export type HomeSettingsRecord = Readonly<{
    /** `0` while no row exists. */
    revision: number;
    values: Readonly<Record<string, unknown>>;
    sealedSecrets: SealedSecrets;
}>;

export type PersistedPolicyValues = Readonly<Record<string, ServerConfigValue>>;

const EMPTY_RECORD: HomeSettingsRecord = Object.freeze({ revision: 0, values: Object.freeze({}), sealedSecrets: Object.freeze({}) });
const UTF8_DECODER = new TextDecoder();

const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

export function homeSettingsSecretPath(key: string): string[] {
    return ["storage", "HomeSettings", HOME_SETTINGS_ID, "secrets", key, "v1"];
}

export function readHomeSettingsJsonObject(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? { ...(value as Record<string, unknown>) }
        : {};
}

function parseSealedSecrets(bytes: Uint8Array | null): SealedSecrets {
    if (!bytes || bytes.length === 0) return {};
    try {
        const parsed = readHomeSettingsJsonObject(JSON.parse(UTF8_DECODER.decode(bytes)));
        const out: Record<string, string> = {};
        for (const [key, value] of Object.entries(parsed)) if (typeof value === "string") out[key] = value;
        return out;
    } catch {
        return {};
    }
}

/** Opens one sealed secret; `null` when the ciphertext can no longer be opened (e.g. a new master secret). */
function openSecret(key: string, sealed: string): string | null {
    try {
        return decryptString(homeSettingsSecretPath(key), privacyKit.decodeBase64(sealed) as Uint8Array<ArrayBuffer>);
    } catch {
        return null;
    }
}

export type HomeSettingsRow = Readonly<{ revision: number; values: unknown; encryptedSecrets: Uint8Array | null }>;

export function toHomeSettingsRecord(row: HomeSettingsRow | null): HomeSettingsRecord {
    if (!row) return EMPTY_RECORD;
    const values = readHomeSettingsJsonObject(row.values);
    // Home values written before the delivered-notice contract cannot authorize hard deletion.
    if (values[RETENTION_POLICY_CONTRACT_VERSION_KEY] !== 1 && values[SESSION_RETENTION_MODE_KEY] === "delete_inactive") {
        values[SESSION_RETENTION_MODE_KEY] = "remove_cloud_copy";
    }
    return { revision: row.revision, values, sealedSecrets: parseSealedSecrets(row.encryptedSecrets) };
}

export const HOME_SETTINGS_ROW_SELECT = { revision: true, values: true, encryptedSecrets: true } as const;

export async function readHomeSettingsInTx(tx: Tx): Promise<HomeSettingsRecord> {
    return toHomeSettingsRecord(await tx.homeSettings.findUnique({ where: { id: HOME_SETTINGS_ID }, select: HOME_SETTINGS_ROW_SELECT }));
}

export async function readHomeSettings(): Promise<HomeSettingsRecord> {
    return toHomeSettingsRecord(await db.homeSettings.findUnique({ where: { id: HOME_SETTINGS_ID }, select: HOME_SETTINGS_ROW_SELECT }));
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

/**
 * The Home side of the sign-in and storage ceiling keys lives in the governance policy
 * document, not in `values`; it joins the same precedence rule here, as persisted Home values.
 */
/** The env values a stored Home authentication policy document stands for, keyed by registry name. */
export function homeAuthenticationPolicyConfigValues(
    read: HomeAuthenticationPolicyReadV1 | undefined,
): Readonly<Record<string, ServerConfigValue>> {
    if (read?.status !== "narrowed") return {};
    const policy = read.policy;
    const values: Record<string, ServerConfigValue> = {};
    for (const methodId of policy.enabledMethodIds ?? []) {
        if (hasOwn(HOME_AUTH_METHOD_ENABLE_KEYS, methodId)) values[HOME_AUTH_METHOD_ENABLE_KEYS[methodId]!] = true;
    }
    // Plain Accounts need keyless Accounts; permitting them is the owner's statement that they may exist.
    if (policy.permittedAccountModes?.includes("plain")) values[HOME_KEYLESS_ACCOUNTS_KEY] = true;
    if (policy.anonymousSignup !== undefined) values[HOME_ANONYMOUS_SIGNUP_KEY] = policy.anonymousSignup;
    if (policy.storagePolicy !== undefined) values[HOME_STORAGE_POLICY_KEY] = policy.storagePolicy;
    return values;
}

export async function readHomeAuthenticationPolicyValues(
    client: Pick<Tx, "homeGovernancePolicy">,
): Promise<PersistedPolicyValues> {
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
