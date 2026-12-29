import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { inTx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { queryUsageAnalytics } from '../usageQueryService';
import { noteUsageWritten } from './noteUsageWritten';
import { settleUsageCount } from './usageCount';
import { discoverFirstUsageCountPage, initializeUsageCount } from './usageCountProgress';
import { usageCountEventIdentitySelect } from './usageCountedSubject';

/** Finish first-count discovery on a fresh fixture database. */
export async function finishUsageCountDiscovery(): Promise<void> {
    await initializeUsageCount();
    while (await discoverFirstUsageCountPage()) {
        // Discovery visits raw events and reports in separate pages.
    }
}

/** Seed exact stored row shapes while informing the same counter used by real writes. */
export async function seedCountedUsageEvents({ data }: {
    data: Prisma.UsageEventCreateManyInput | Prisma.UsageEventCreateManyInput[];
}) {
    const rows = (Array.isArray(data) ? data : [data])
        .map(row => ({ ...row, id: row.id ?? randomUUID() }));
    await inTx(async tx => {
        await tx.usageEvent.createMany({ data: rows });
        for (const ids of portableQueryChunks({ values: rows.map(row => row.id), bindingsPerValue: 1 })) {
            const identities = await tx.usageEvent.findMany({
                where: { id: { in: [...ids] } }, select: { ...usageCountEventIdentitySelect, accountId: true },
            });
            const byAccount = new Map<string, typeof identities>();
            for (const row of identities) {
                const accountRows = byAccount.get(row.accountId) ?? [];
                accountRows.push(row);
                byAccount.set(row.accountId, accountRows);
            }
            for (const [accountId, accountRows] of byAccount) {
                await noteUsageWritten(tx, accountId, accountRows);
            }
        }
    });
    return rows;
}

export async function seedCountedUsageReport({ data }: { data: Prisma.UsageReportCreateManyInput }): Promise<void> {
    await inTx(async tx => {
        const report = await tx.usageReport.create({ data, select: { accountId: true, sessionId: true, key: true } });
        await noteUsageWritten(tx, report.accountId, [], [report]);
    });
}

export async function querySettledUsage(...args: Parameters<typeof queryUsageAnalytics>) {
    await settleUsageCount(args[0]);
    return queryUsageAnalytics(...args);
}
