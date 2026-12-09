import { armDeadlineTimer } from "@happier-dev/protocol/common/deadlineTimer";

import { workerLeaseActiveWhere, workerLeaseExpiredWhere } from "@/app/workers/workerLeaseContract";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/config/databaseProvider";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { delay } from "@/utils/runtime/delay";

export const MIN_GLOBAL_LOCK_TTL_MS = 30_000;

export interface GlobalLockLease {
    readonly expiresAtMs: number;
    readonly renew: (params: Readonly<{ ttlMs: number; now?: Date }>) => Promise<boolean>;
    readonly sealUntil: (expiresAt: Date) => Promise<boolean>;
    readonly release: () => Promise<void>;
    readonly isHeldInTx: (tx: Tx) => Promise<boolean>;
}

export async function readGlobalLockExpiryMs(key: string): Promise<number | null> {
    const row = await db.globalLock.findUnique({ where: { key }, select: { expiresAt: true } });
    return row?.expiresAt.getTime() ?? null;
}

export async function isGlobalLockHeldInTx(tx: Tx, key: string): Promise<boolean> {
    return await tx.globalLock.findFirst({
        where: { key, expiresAt: workerLeaseActiveWhere(new Date()) }, select: { key: true },
    }) !== null;
}

export async function acquireGlobalLock(params: Readonly<{
    key: string;
    ttlMs: number;
    now?: Date;
}>, tx: Tx | typeof db = db): Promise<GlobalLockLease | null> {
    const now = params.now ?? new Date();
    const ttlMs = Math.max(MIN_GLOBAL_LOCK_TTL_MS, params.ttlMs);
    let expiresAt = new Date(now.getTime() + ttlMs);
    const value = randomKeyNaked(16);

    // Losing admission is normal across replicas; it must not raise a unique
    // violation for every pass while another worker owns the lease.
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const inserted = provider === "mysql"
        ? (await tx.globalLock.createMany({
            data: { key: params.key, value, expiresAt },
            skipDuplicates: true,
        })).count
        : await tx.$executeRaw`
            INSERT INTO "GlobalLock" ("key", "value", "expiresAt", "createdAt", "updatedAt")
            VALUES (${params.key}, ${value}, ${provider === "sqlite" ? expiresAt.getTime() : expiresAt},
                ${provider === "sqlite" ? Date.now() : new Date()}, ${provider === "sqlite" ? Date.now() : new Date()})
            ON CONFLICT ("key") DO NOTHING
        `;
    if (inserted === 0) {
        const updated = await tx.globalLock.updateMany({
            where: {
                key: params.key,
                expiresAt: workerLeaseExpiredWhere(now),
            },
            data: {
                value,
                expiresAt,
            },
        });
        if (updated.count !== 1) return null;

        const current = await tx.globalLock.findUnique({
            where: { key: params.key },
            select: { value: true },
        });
        if (!current || current.value !== value) return null;
    }

    const setExpiry = async (now: Date, nextExpiry: Date, nextValue?: string) => {
        if (nextExpiry <= now) return false;
        const updated = await db.globalLock.updateMany({
            where: { key: params.key, value, expiresAt: workerLeaseActiveWhere(now) },
            data: { expiresAt: nextExpiry, ...(nextValue === undefined ? {} : { value: nextValue }) },
        });
        if (updated.count !== 1) return false;
        expiresAt = nextExpiry;
        return true;
    };

    return {
        get expiresAtMs() { return expiresAt.getTime(); },
        renew: (renewParams) => {
            const now = renewParams.now ?? new Date();
            const ttlMs = Math.max(MIN_GLOBAL_LOCK_TTL_MS, renewParams.ttlMs);
            return setExpiry(now, new Date(now.getTime() + ttlMs));
        },
        // A sealed slot stays held even if a pending renewal or release arrives later.
        sealUntil: (until) => setExpiry(new Date(), until, randomKeyNaked(16)),
        isHeldInTx: async tx => await tx.globalLock.findFirst({
            where: { key: params.key, value, expiresAt: workerLeaseActiveWhere(new Date()) }, select: { key: true },
        }) !== null,
        release: async () => {
            await db.globalLock.deleteMany({
                where: {
                    key: params.key,
                    value,
                },
            }).catch(() => {});
        },
    };
}

/** Keep a short GlobalLock lease alive while its worker can still act. */
export function startGlobalLockLeaseMaintenance(lease: GlobalLockLease): AbortController {
    const maintenance = new AbortController();
    const { signal } = maintenance;
    const run = async () => {
        try {
            while (!signal.aborted) {
                const expiresAt = lease.expiresAtMs;
                if (expiresAt <= Date.now()) return;
                // Renew halfway through the existing lease floor. Local expiry
                // still ends ownership when an in-flight database call stalls.
                const disarm = armDeadlineTimer(expiresAt, () => maintenance.abort(), { unref: true });
                try {
                    await delay(Math.max(0, expiresAt - Date.now() - MIN_GLOBAL_LOCK_TTL_MS / 2), signal);
                    if (signal.aborted || !await lease.renew({ ttlMs: MIN_GLOBAL_LOCK_TTL_MS })) return;
                } finally {
                    disarm();
                }
            }
        } catch {
            // A failed renewal ends local ownership below.
        } finally {
            maintenance.abort();
        }
    };
    void run();
    return maintenance;
}
