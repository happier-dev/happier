import { workerLeaseActiveWhere, workerLeaseExpiredWhere } from "@/app/workers/workerLeaseContract";
import { db } from "@/storage/db";
import { getDbProviderFromEnv } from "@/config/databaseProvider";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";

export const MIN_GLOBAL_LOCK_TTL_MS = 30_000;

export interface GlobalLockLease {
    readonly expiresAtMs: number;
    readonly renew: (params: Readonly<{ ttlMs: number; now?: Date }>) => Promise<boolean>;
    readonly release: () => Promise<void>;
}

export async function acquireGlobalLock(params: Readonly<{
    key: string;
    ttlMs: number;
    now?: Date;
}>): Promise<GlobalLockLease | null> {
    const now = params.now ?? new Date();
    const ttlMs = Math.max(MIN_GLOBAL_LOCK_TTL_MS, params.ttlMs);
    let expiresAt = new Date(now.getTime() + ttlMs);
    const value = randomKeyNaked(16);

    // Losing admission is normal across replicas; it must not raise a unique
    // violation for every pass while another worker owns the lease.
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const inserted = provider === "mysql"
        ? (await db.globalLock.createMany({
            data: { key: params.key, value, expiresAt },
            skipDuplicates: true,
        })).count
        : await db.$executeRaw`
            INSERT INTO "GlobalLock" ("key", "value", "expiresAt", "createdAt", "updatedAt")
            VALUES (${params.key}, ${value}, ${provider === "sqlite" ? expiresAt.getTime() : expiresAt},
                ${provider === "sqlite" ? Date.now() : new Date()}, ${provider === "sqlite" ? Date.now() : new Date()})
            ON CONFLICT ("key") DO NOTHING
        `;
    if (inserted === 0) {
        const updated = await db.globalLock.updateMany({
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

        const current = await db.globalLock.findUnique({
            where: { key: params.key },
            select: { value: true },
        });
        if (!current || current.value !== value) return null;
    }

    return {
        get expiresAtMs() { return expiresAt.getTime(); },
        renew: async (renewParams) => {
            const renewNow = renewParams.now ?? new Date();
            const renewTtlMs = Math.max(MIN_GLOBAL_LOCK_TTL_MS, renewParams.ttlMs);
            const renewedExpiry = new Date(renewNow.getTime() + renewTtlMs);
            const updated = await db.globalLock.updateMany({
                where: {
                    key: params.key,
                    value,
                    expiresAt: workerLeaseActiveWhere(renewNow),
                },
                data: { expiresAt: renewedExpiry },
            });
            if (updated.count !== 1) return false;
            expiresAt = renewedExpiry;
            return true;
        },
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
