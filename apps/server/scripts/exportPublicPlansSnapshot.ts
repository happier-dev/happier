import { pathToFileURL } from 'node:url';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { BACKUP_VAULT_TIER_IDS } from '../sources/app/plans/backupVaultConfig';
import { resolveLimitTable } from '../sources/app/plans/accountLimits';
import { projectPublicPlansV1, PublicPlansResponseSchema } from '../sources/app/plans/publicPlansProjection';

/** An offline deployment-shaped input. Provider values are inert placeholders. */
export function cloudPublicPlansSnapshotEnv(): NodeJS.ProcessEnv {
    const { config, addOns } = HAPPIER_CLOUD_PLANS_CATALOG_V1;
    let productIndex = 0;
    const productId = () => `00000000-0000-4000-8000-${String(++productIndex).padStart(12, '0')}`;

    return {
        HAPPIER_PLANS__CONFIG: 'cloud',
        HAPPIER_PLANS__PROVIDER_PRODUCTS: JSON.stringify({ polar: {
            planPrices: config.plans.flatMap(({ id: planId, prices }) => prices
                .filter(({ amountMinor }) => amountMinor > 0)
                .map(({ interval }) => ({ planId, interval, productId: productId() }))),
            teamSeat: productId(),
            supporter: { monthly: productId(), once: productId() },
            alwaysOn: { managedServers: productId(), serverMonitors: productId() },
        } }),
        POLAR_ACCESS_TOKEN: 'offline-plans-snapshot',
        POLAR_WEBHOOK_SECRET: 'offline-plans-snapshot',
        HAPPIER_FEATURE_VOICE__ENABLED: 'true',
        VOICE_BRIDGE_WS_URL: 'wss://snapshot.invalid/v1/realtime',
        VOICE_BRIDGE_SIGNING_SECRET: 'offline-plans-snapshot',
        VOICE_BRIDGE_INTERNAL_SECRET: 'offline-plans-snapshot',
        HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [{ ...addOns.voicePack, polarProductId: productId() }] }),
        HAPPIER_BACKUP_VAULT__CONFIG: JSON.stringify({ v: 1, tiers: addOns.backupVault.map(({ storageGb, amountMinor, currency }, index) => ({
            id: BACKUP_VAULT_TIER_IDS.at(index),
            storageBytes: storageGb * 1_000_000_000,
            amountMinor,
            currency,
            polarProductId: productId(),
        })) }),
        HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
            v: 1,
            endpoint: 'https://unused.snapshot.invalid.backblazeb2.com',
            region: 'offline',
            bucket: 'offline',
            bucketId: 'offline',
            applicationKeyId: 'offline-plans-snapshot',
            applicationKey: 'offline-plans-snapshot',
        }),
    };
}

export function renderPublicPlansSnapshot(env = cloudPublicPlansSnapshotEnv()): string {
    const limits = resolveLimitTable(env);
    if (!limits.ok) throw new Error(limits.error);
    const plans = PublicPlansResponseSchema.parse(projectPublicPlansV1(env, limits));
    return JSON.stringify(plans, null, 2) + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.stdout.write(renderPublicPlansSnapshot());
}
