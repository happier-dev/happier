import { z } from "zod/mini";

import { readBackupVaultB2Config } from "@/app/backupVault/b2";
import { readPolarConfig } from "@/app/billing/polarClient";

export const BACKUP_VAULT_TIER_IDS = ["vault_100gb", "vault_500gb"] as const;
export type BackupVaultTierId = (typeof BACKUP_VAULT_TIER_IDS)[number];

const BackupVaultTierSchema = z.strictObject({
    id: z.enum(BACKUP_VAULT_TIER_IDS),
    storageBytes: z.int().check(z.positive()),
    polarProductId: z.uuid(),
    legacyPolarProductIds: z.optional(z.array(z.uuid())),
    amountMinor: z.int().check(z.positive()),
    currency: z.string().check(z.regex(/^[a-z]{3}$/)),
});

const BackupVaultConfigSchema = z.strictObject({
    v: z.literal(1),
    tiers: z.array(BackupVaultTierSchema),
});

export type BackupVaultTier = z.infer<typeof BackupVaultTierSchema>;
export type BackupVaultConfig = z.infer<typeof BackupVaultConfigSchema>;
export type BackupVaultConfigRead =
    | Readonly<{ ok: true; config: BackupVaultConfig | null }>
    | Readonly<{ ok: false; error: string }>;

export function listBackupVaultPolarProductIds(config: BackupVaultConfig | null): string[] {
    return config?.tiers.flatMap(tier => [tier.polarProductId, ...(tier.legacyPolarProductIds ?? [])]) ?? [];
}

/** One operator catalog owns Backup Vault checkout selection and verified storage-byte grants. */
export function readBackupVaultConfig(env: NodeJS.ProcessEnv): BackupVaultConfigRead {
    const raw = env.HAPPIER_BACKUP_VAULT__CONFIG?.trim();
    if (!raw) return { ok: true, config: null };
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return { ok: false, error: "HAPPIER_BACKUP_VAULT__CONFIG is not valid JSON" };
    }
    const parsed = BackupVaultConfigSchema.safeParse(value);
    if (!parsed.success) return { ok: false, error: "HAPPIER_BACKUP_VAULT__CONFIG is invalid" };
    const { tiers } = parsed.data;
    const productIds = listBackupVaultPolarProductIds(parsed.data);
    if (
        new Set(tiers.map(tier => tier.id)).size !== tiers.length
        || new Set(productIds).size !== productIds.length
    ) {
        return { ok: false, error: "HAPPIER_BACKUP_VAULT__CONFIG has duplicate tier ids or products" };
    }
    return { ok: true, config: parsed.data };
}

export function resolveBackupVaultTierByProductId(
    config: BackupVaultConfig | null | undefined,
    productId: string | undefined,
): BackupVaultTier | null {
    if (!config || !productId) return null;
    return config.tiers.find(tier => tier.polarProductId === productId
        || tier.legacyPolarProductIds?.includes(productId)) ?? null;
}

export function backupVaultCheckoutOfferId(tier: BackupVaultTier): string {
    return `backup_vault:${tier.id}`;
}

export function readBackupVaultCheckoutCatalog(env: NodeJS.ProcessEnv): BackupVaultConfigRead {
    const vault = readBackupVaultConfig(env);
    if (!vault.ok) return vault;
    if (!readPolarConfig(env)?.webhookSecret) return { ok: false, error: "Polar webhook is unavailable" };
    if (vault.config && !readBackupVaultB2Config(env)) return { ok: false, error: "Backup Vault B2 is unavailable" };
    return vault;
}
