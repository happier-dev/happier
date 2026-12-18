import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { InactiveSessionRetentionPolicy, RetentionPolicy } from './config/retentionPolicyTypes';
import { RETENTION_DAY_MS } from './retentionNotice';

export type SessionRetentionNoticeIdentity = Readonly<{
    mode: InactiveSessionRetentionPolicy['mode'];
    startsAt: number;
    noticeDays: number;
    retentionDays: number;
}>;

const KEY_PREFIX = 'retention.session-notice.v1:';

export function resolveSessionRetentionNoticeIdentity(
    policy: RetentionPolicy,
    retentionDays: number,
): SessionRetentionNoticeIdentity | null {
    const { mode } = policy.domains.sessions;
    if (mode === 'keep_forever' || policy.startsAt === undefined) return null;
    return { mode, startsAt: policy.startsAt, noticeDays: policy.noticeDays!, retentionDays };
}

function noticeKey(accountId: string): string {
    return `${KEY_PREFIX}${accountId}`;
}

function policyVersion(identity: SessionRetentionNoticeIdentity): string {
    return JSON.stringify([identity.mode, identity.startsAt, identity.noticeDays, identity.retentionDays]);
}

type StoredNotice = Readonly<{ policyVersion: string; firstServedAt: number }>;

function parseNotice(value: string): StoredNotice | null {
    try {
        const parsed: unknown = JSON.parse(value);
        if (typeof parsed !== 'object' || parsed === null) return null;
        const candidate = parsed as Record<string, unknown>;
        if (typeof candidate.policyVersion !== 'string' || typeof candidate.firstServedAt !== 'number'
            || !Number.isSafeInteger(candidate.firstServedAt) || candidate.firstServedAt <= 0) return null;
        return { policyVersion: candidate.policyVersion, firstServedAt: candidate.firstServedAt };
    } catch {
        return null;
    }
}

function noticeDeadline(
    identity: SessionRetentionNoticeIdentity,
    version: string,
    value: string | undefined,
): number | null {
    const stored = value === undefined ? null : parseNotice(value);
    return stored?.policyVersion === version ? stored.firstServedAt + identity.noticeDays * RETENTION_DAY_MS : null;
}

/**
 * Project the stored Account window, or the window that serving this notice would start.
 * `recorded` tells the server whether serving this notice still has to start the window.
 */
export async function readSessionRetentionNoticeDeadline(
    identity: SessionRetentionNoticeIdentity,
    accountId: string,
    servedAt: Date,
    reader: Pick<Tx, 'simpleCache'> = db,
): Promise<Readonly<{ deadline: number; recorded: boolean }>> {
    const row = await reader.simpleCache.findUnique({ where: { key: noticeKey(accountId) }, select: { value: true } });
    const stored = noticeDeadline(identity, policyVersion(identity), row?.value);
    return stored === null
        ? { deadline: servedAt.getTime() + identity.noticeDays * RETENTION_DAY_MS, recorded: false }
        : { deadline: stored, recorded: true };
}

/** A successful notice response starts the Account's window once for this policy version. */
export async function recordDeliveredSessionRetentionNotice(
    identity: SessionRetentionNoticeIdentity,
    accountId: string,
    servedAt: Date,
): Promise<void> {
    const key = noticeKey(accountId);
    const version = policyVersion(identity);
    const existing = await db.simpleCache.findUnique({ where: { key }, select: { value: true } });
    if (existing && parseNotice(existing.value)?.policyVersion === version) return;
    const value = JSON.stringify({ policyVersion: version, firstServedAt: servedAt.getTime() } satisfies StoredNotice);
    await db.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function readElapsedSessionRetentionNoticeAccounts(
    identity: SessionRetentionNoticeIdentity,
    accountIds: readonly string[],
    now: Date,
): Promise<ReadonlySet<string>> {
    if (accountIds.length === 0) return new Set();
    const keys = new Map(accountIds.map(id => [noticeKey(id), id]));
    const rows: Array<{ key: string; value: string }> = [];
    for (const keyChunk of portableQueryChunks({ values: [...keys.keys()], bindingsPerValue: 1 })) {
        rows.push(...await db.simpleCache.findMany({ where: { key: { in: [...keyChunk] } }, select: { key: true, value: true } }));
    }
    const version = policyVersion(identity);
    const elapsed = new Set<string>();
    for (const row of rows) {
        const deadline = noticeDeadline(identity, version, row.value);
        if (deadline !== null && now.getTime() >= deadline) {
            elapsed.add(keys.get(row.key)!);
        }
    }
    return elapsed;
}

/** Remove the Account-scoped notice receipt in the Account erasure transaction. */
export async function eraseSessionRetentionNoticeInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.simpleCache.deleteMany({ where: { key: noticeKey(accountId) } });
}
