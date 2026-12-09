import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { resolveVoiceQuotaWindow } from "./voiceQuotaWindow";

type PruneExpiredVoiceSessionLeasesParams = Readonly<{
    cutoff: Date;
    now?: Date;
    accountId?: string;
    limit?: number;
    dryRun?: boolean;
}>;

/**
 * Prunes expired Voice leases without changing settled usage.
 *
 * Current application cleanup paths converge here and copy the exact lease-owned grant
 * before deletion. The schema migration's deletion trigger is a bounded rolling-deploy
 * adapter for older binaries that cannot call this owner; it has the same exact source
 * value and a removal condition rather than a second quota decision.
 */
export async function pruneExpiredVoiceSessionLeases(
    params: PruneExpiredVoiceSessionLeasesParams,
): Promise<number> {
    // PostgreSQL/Prisma permits 32,767 binds. Reserve one for the DELETE cutoff;
    // the UPDATE uses one bind per lease. Retention resumes remaining rows next run.
    const batchSize = 32_767 - 1;
    const { periodKey, dayStart } = resolveVoiceQuotaWindow(params.now ?? new Date());
    return await inTx(async (tx) => {
        const where = {
            ...(params.accountId ? { accountId: params.accountId } : {}),
            expiresAt: { lt: params.cutoff },
            OR: [
                { conversation: { isNot: null } },
                // Expiry releases concurrency and unused reservation. Retain attested
                // usage for recovery until both quota windows have excluded the row.
                { periodKey: { lt: periodKey }, createdAt: { lt: dayStart }, OR: [
                    { packReservedSeconds: 0 }, { attestedDurationSeconds: null }, { attestedDurationSeconds: 0 },
                ] },
            ],
        };
        const leases = await tx.voiceSessionLease.findMany({
            where,
            orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
            take: Math.min(params.limit ?? batchSize, batchSize),
            select: { id: true },
        });
        if (params.dryRun || leases.length === 0) {
            return leases.length;
        }

        const leaseIds = leases.map((lease) => lease.id);
        // Transfer provenance as a set before the FK detaches leases. COALESCE
        // preserves each already-attested field, including partial legacy rows.
        const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
        const quote = (name: string) => prismaRuntime.raw(dialect === "mysql" ? `\`${name}\`` : `"${name}"`);
        const conversation = quote("VoiceConversation");
        const lease = quote("VoiceSessionLease");
        const leaseId = quote("leaseId");
        const grantedBy = quote("grantedBy");
        const grantPeriodKey = quote("grantPeriodKey");
        const period = quote("periodKey");
        const id = quote("id");
        let deletedCount = 0;
        for (const leaseIdChunk of portableQueryChunks({ values: leaseIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            await tx.$executeRaw(prismaRuntime.sql`
                UPDATE ${conversation}
                SET ${grantedBy} = COALESCE(${grantedBy},
                        (SELECT ${lease}.${grantedBy} FROM ${lease} WHERE ${lease}.${id} = ${conversation}.${leaseId})),
                    ${grantPeriodKey} = COALESCE(${grantPeriodKey},
                        (SELECT ${lease}.${period} FROM ${lease} WHERE ${lease}.${id} = ${conversation}.${leaseId}))
                WHERE ${leaseId} IN (${prismaRuntime.join([...leaseIdChunk])})
                    AND (${grantedBy} IS NULL OR ${grantPeriodKey} IS NULL)
            `);

            const result = await tx.voiceSessionLease.deleteMany({
                where: {
                    id: { in: [...leaseIdChunk] },
                    // The selected cohort already passed quota-source admission.
                    // Do not read VoiceConversation in this DELETE: MySQL's legacy
                    // provenance trigger updates that table before detaching it.
                    expiresAt: { lt: params.cutoff },
                },
            });
            deletedCount += result.count;
        }
        return deletedCount;
    });
}
