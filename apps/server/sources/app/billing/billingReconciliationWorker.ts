import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { db } from "@/storage/db";
import { acquireGlobalLock } from "@/storage/globalLock";
import { log } from "@/utils/logging/log";

import { createPolarClient } from "./polarClient";
import { BILLING_RECONCILE_PAGE_SIZE, readDueAccountBillingPage } from "./providerPlanCandidates";
import { readBillingConfig } from "./readBillingConfig";
import { reconcileBillingForRef } from "./reconcileBilling";
import { reconcileTeamBilling } from "./reconcileTeamBilling";
import { createRevenueCatClient } from "./revenueCatClient";
import { drainTeamBillingCancellationOutbox } from "./teamBillingCancellation";

const UTC_DAY_MS = 86_400_000;
const BILLING_SWEEP_LOCK_KEY = "server.billing.daily-reconciliation";

function utcDayStartMs(nowMs: number): number {
    return Math.floor(nowMs / UTC_DAY_MS) * UTC_DAY_MS;
}

/** Re-read due billing facts once per UTC day across the Home's runtime workers. */
export function startBillingReconciliationWorker(input: Readonly<{
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
}> = {}): { stop: () => Promise<void> } | null {
    const { polar: polarConfig, revenueCat: revenueCatConfig } = readBillingConfig(input.env ?? process.env);
    if (!polarConfig && !revenueCatConfig) return null;
    const polar = polarConfig ? createPolarClient(polarConfig, input.fetchImpl) : null;
    const revenueCat = revenueCatConfig ? createRevenueCatClient(revenueCatConfig.secret, input.fetchImpl) : null;

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active: Promise<void>;

    const run = async () => {
        const env = await readHomeEffectiveEnv({ env: input.env });
        if (stopped) return;
        const now = new Date();
        // Retain today's existing lock slot until the next UTC day. A restart
        // or a second runtime replica must not repeat this provider sweep.
        const dailySlot = await acquireGlobalLock({
            key: BILLING_SWEEP_LOCK_KEY, now: new Date(utcDayStartMs(now.getTime())), ttlMs: UTC_DAY_MS,
        });
        if (!dailySlot) return;

        const apply = async (kind: "account" | "team", id: string, reconcile: () => Promise<unknown>) => {
            try {
                await reconcile();
            } catch (error) {
                log({ module: "billing", level: "warn", kind, id },
                    "Daily billing reconciliation deferred", error instanceof Error ? error.name : "Error");
            }
        };

        if (polar && !stopped) {
            try {
                await drainTeamBillingCancellationOutbox(polar, () => stopped);
            } catch (error) {
                log({ module: "billing", level: "warn" }, "Daily Team billing cancellation drain deferred",
                    error instanceof Error ? error.name : "Error");
            }
        }

        let accountAfterId: string | undefined;
        do {
            const page = await readDueAccountBillingPage(accountAfterId, now);
            for (const id of page.accountIds) {
                if (stopped) return;
                await apply("account", id, () => reconcileBillingForRef(id, { env, polar, revenueCat }));
            }
            accountAfterId = page.nextAfterId;
        } while (accountAfterId && !stopped);

        if (!polar || stopped) return;
        let teamAfterId: string | undefined;
        do {
            const teams: { id: string }[] = await db.team.findMany({
                where: { ...(teamAfterId ? { id: { gt: teamAfterId } } : {}), archivedAt: null, paidSeats: { gt: 0 } },
                orderBy: { id: "asc" },
                select: { id: true },
                take: BILLING_RECONCILE_PAGE_SIZE,
            });
            for (const { id } of teams) {
                if (stopped) return;
                await apply("team", id, () => reconcileTeamBilling(id, { env, polar }));
            }
            teamAfterId = teams.length === BILLING_RECONCILE_PAGE_SIZE ? teams.at(-1)?.id : undefined;
        } while (teamAfterId && !stopped);
    };

    const tick = () => {
        active = run().catch((error: unknown) => {
            log({ module: "billing", level: "warn" },
                "Daily billing sweep deferred", error instanceof Error ? error.name : "Error");
        }).finally(() => {
            if (stopped) return;
            const nowMs = Date.now();
            timer = setTimeout(tick, utcDayStartMs(nowMs) + UTC_DAY_MS - nowMs);
            timer.unref();
        });
    };
    tick();
    return {
        async stop() {
            stopped = true;
            clearTimeout(timer);
            await active;
        },
    };
}
