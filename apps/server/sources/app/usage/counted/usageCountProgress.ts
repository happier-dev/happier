import { db } from '@/storage/db';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { writeUsageCountHeads } from './noteUsageWritten';
import { countedEventSubject, countedReportSubject, usageCountEventIdentitySelect, usageCountHead } from './usageCountedSubject';

const progressId = 1;
export const usageCountVersion = 1;
const phases = { events: 0, reports: 1, finished: 2 } as const;

export class UsageCountVersionMismatchError extends Error {
    constructor(readonly storedVersion: number) {
        super(`Usage count rules ${storedVersion} are incompatible with ${usageCountVersion}`);
        this.name = 'UsageCountVersionMismatchError';
    }
}

function checkVersion(progress: { version: number } | null) {
    if (progress && progress.version !== usageCountVersion) throw new UsageCountVersionMismatchError(progress.version);
}

export async function requireUsageCountVersion(read: Pick<Tx, 'usageCountProgress'>) {
    checkVersion(await read.usageCountProgress.findUnique({ where: { id: progressId }, select: { version: true } }));
}

export async function guardUsageCountReplacement(tx: Tx) {
    const { sql, identifier, dialect } = storageSql();
    if (dialect === 'sqlite') return requireUsageCountVersion(tx);
    // Keep an upgrade from replacing the rules while the short write transaction is installing rows.
    const [progress] = await tx.$queryRaw<{ version: number }[]>(sql.sql`
        SELECT version FROM ${identifier('UsageCountProgress')} WHERE id = ${progressId} FOR SHARE`);
    checkVersion(progress ?? null);
}

export async function initializeUsageCount() {
    await inTx(async tx => {
        await tx.usageCountProgress.upsert({ where: { id: progressId },
            create: { id: progressId, version: usageCountVersion, phase: phases.events }, update: {} });
        const changed = await tx.usageCountProgress.updateMany({
            where: { id: progressId, version: { lt: usageCountVersion } },
            data: { version: usageCountVersion, phase: phases.events, cursorAt: null, cursorId: null },
        });
        if (changed.count > 0) {
            await tx.usageCounted.deleteMany();
            await tx.usageCountedSource.deleteMany();
            await tx.usageCountedConversation.updateMany({ data: { written: { increment: 1 }, firstCount: true } });
        }
        await requireUsageCountVersion(tx);
    });
}

export async function discoverFirstUsageCountPage(notices?: Set<string>): Promise<boolean> {
    return inTx(async tx => {
        const progress = await tx.usageCountProgress.findUniqueOrThrow({ where: { id: progressId } });
        checkVersion(progress);
        if (progress.phase === phases.finished) return false;
        const isEvent = progress.phase === phases.events;
        const take = portableQueryMaxChunkSize({ bindingsPerValue: 5 });
        const cursor = progress.cursorAt !== null && progress.cursorId !== null
            ? { at: progress.cursorAt, id: progress.cursorId } : undefined;
        const heads = new Map<string, ReturnType<typeof usageCountHead>>();
        let last: { at: Date; id: string } | undefined;
        let size: number;
        if (isEvent) {
            const rows = await tx.usageEvent.findMany({
                where: cursor ? { observedAt: { lte: cursor.at }, OR: [{ observedAt: { lt: cursor.at } }, { observedAt: cursor.at, id: { lt: cursor.id } }] } : {},
                orderBy: [{ observedAt: 'desc' }, { id: 'desc' }], take,
                select: { ...usageCountEventIdentitySelect, accountId: true, observedAt: true },
            });
            for (const row of rows) {
                const subject = countedEventSubject(row);
                if (subject !== undefined) {
                    const head = usageCountHead(row.accountId, subject);
                    heads.set(head.id, head);
                }
                last = { at: row.observedAt, id: row.id };
            }
            size = rows.length;
        } else {
            const reports = await tx.usageReport.findMany({
                where: cursor ? { updatedAt: { lte: cursor.at }, OR: [{ updatedAt: { lt: cursor.at } }, { updatedAt: cursor.at, id: { lt: cursor.id } }] } : {},
                orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take,
                select: { id: true, accountId: true, sessionId: true, key: true, updatedAt: true },
            });
            for (const report of reports) {
                const head = usageCountHead(report.accountId, countedReportSubject(report));
                heads.set(head.id, head);
                last = { at: report.updatedAt, id: report.id };
            }
            size = reports.length;
        }
        const advance = size < take;
        const updated = await tx.usageCountProgress.updateMany({
            where: { id: progressId, version: progress.version, phase: progress.phase,
                cursorAt: progress.cursorAt, cursorId: progress.cursorId },
            data: { phase: advance ? progress.phase + 1 : progress.phase,
                cursorAt: advance ? null : last?.at, cursorId: advance ? null : last?.id },
        });
        if (updated.count) {
            await writeUsageCountHeads(tx, [...heads.values()], true);
            if (notices && !isEvent && advance) {
                // This transition completes discovery for Accounts whose heads already counted.
                const { sql, identifier } = storageSql();
                const accounts = await tx.$queryRaw<{ accountId: string }[]>(sql.sql`
                    SELECT ${identifier('accountId')} FROM ${identifier('UsageCountedConversation')}
                    GROUP BY ${identifier('accountId')}
                    HAVING MAX(CASE WHEN ${identifier('firstCount')} THEN 1 ELSE 0 END) = 0`);
                afterTx(tx, () => { for (const { accountId } of accounts) notices.add(accountId); });
            }
        }
        return true;
    });
}

export async function usageCountDiscoveryFinished(tx: Pick<Tx, 'usageCountProgress'>): Promise<boolean> {
    const progress = await tx.usageCountProgress.findUnique({
        where: { id: progressId }, select: { version: true, phase: true },
    });
    return progress?.version === usageCountVersion && progress.phase === phases.finished;
}

export async function readUsageCountState(accountId: string, read: Pick<Tx, 'usageCountProgress' | 'usageCountedConversation'> = db): Promise<{ complete: boolean }> {
    if (!await usageCountDiscoveryFinished(read)) return { complete: false };
    const pending = await read.usageCountedConversation.findFirst({ where: { accountId, firstCount: true }, select: { id: true } });
    return { complete: pending === null };
}
