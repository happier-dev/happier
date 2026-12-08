import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { afterTx, type Tx } from "@/storage/inTx";
import { log } from "@/utils/logging/log";

import { createPolarClient, readPolarConfig } from "./polarClient";

export type PolarUnitQuantityClient = Readonly<{
    changeSubscriptionUnits(subscriptionId: string, units: number): Promise<{ units: number }>;
}>;

/**
 * Canonical Polar subscription-quantity sync owner shared across unit-billed SKUs
 * (Team seats, Extra Managed Targets, Server Monitor packs). Avoids redundant PATCHes
 * when Polar already matches `desiredUnits` and returns Polar's confirmed quantity.
 */
export async function syncPolarSubscriptionUnits(
    polar: PolarUnitQuantityClient,
    subscription: Readonly<{ id: string; units: number }>,
    desiredUnits: number,
): Promise<number> {
    if (desiredUnits === subscription.units) return subscription.units;
    return (await polar.changeSubscriptionUnits(subscription.id, desiredUnits)).units;
}

const pendingQuantitySyncs = new WeakMap<Tx, Set<string>>();

/**
 * Deduplicates post-commit Polar quantity syncs per `(tx, key)` so multi-row transactions
 * reconcile once against the final committed count and rollbacks discard the callback.
 */
export function schedulePolarQuantitySyncInTx(
    tx: Tx,
    key: string,
    run: (input: Readonly<{ env: NodeJS.ProcessEnv; polar: ReturnType<typeof createPolarClient> }>) => Promise<void>,
    logContext: Readonly<Record<string, unknown>>,
): void {
    if (!readPolarConfig(process.env)) return;
    let keys = pendingQuantitySyncs.get(tx);
    if (!keys) pendingQuantitySyncs.set(tx, keys = new Set());
    if (keys.has(key)) return;
    keys.add(key);
    afterTx(tx, () => {
        void (async () => {
            const env = await readHomeEffectiveEnv();
            const config = readPolarConfig(env);
            if (!config) return;
            await run({ env, polar: createPolarClient(config) });
        })().catch((error: unknown) => {
            log({ module: "billing", level: "warn", ...logContext }, "Polar subscription quantity sync deferred", error instanceof Error ? error.name : "Error");
        });
    });
}
