import { USAGE_WORK_REST_MULTIPLIER } from '@happier-dev/protocol/changes';
import type { UsageCounted } from '@prisma/client';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { readDatabaseTransactionConfigFromEnv } from '@/config/databaseTransactions';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { log } from '@/utils/logging/log';
import { recordUsageAccountingChange } from '../nativeUsageSourceCoverage';
import { foldUsageConversation } from './foldUsageConversation';
import { loadUsageConversation, normalizeUsageConversation, runUsageCountSlices } from './loadUsageConversation';
import { noteUsageWritten, onUsageCountWritten, readCountedSessionEventIdentities } from './noteUsageWritten';
import {
    discoverFirstUsageCountPage, guardUsageCountReplacement, initializeUsageCount, requireUsageCountVersion,
    UsageCountVersionMismatchError, usageCountDiscoveryFinished,
} from './usageCountProgress';
import { countedEventSubject, usageCountHead } from './usageCountedSubject';
import type { UsageCountSubject } from './usageCountedSubject';
import { usageCountedAmountMask, usageCountedRowKey, usageCountedSourceIdentity, type UsageCountedRowInput } from './usageCountedRow';
import { encodeUsageCountedRows, insertUsageCountedRows, pruneUsageCountedSources } from './writeUsageCountedRows';

export { readUsageCountState } from './usageCountProgress';

const active = new Map<string, Promise<boolean>>();

function sameRow(prior: UsageCounted, priorSourceIdentity: string | undefined, next: UsageCountedRowInput): boolean {
    const { id: _id, sourceId: _sourceId, ...fact } = prior;
    return priorSourceIdentity === usageCountedSourceIdentity(next, usageCountedAmountMask(next))
        && Object.entries(fact).every(([key, value]) => isDeepStrictEqual(value,
            Reflect.get(next, key) ?? (key === 'retentionBoundary' ? false : key === 'modelChanges' ? 0 : null)));
}

function* compareUsageRows(priorRows: UsageCounted[], priorSourceIdentities: ReadonlyMap<number, string>,
    nextRows: UsageCountedRowInput[], shouldYield: () => boolean) {
    const before = new Map<string, UsageCounted>();
    for (const row of priorRows) {
        before.set(usageCountedRowKey(row), row);
        if (shouldYield()) yield;
    }
    const insert: UsageCountedRowInput[] = [];
    for (const row of nextRows) {
        const key = usageCountedRowKey(row);
        const prior = before.get(key);
        if (!prior || !sameRow(prior, priorSourceIdentities.get(prior.sourceId), row)) insert.push(row);
        else before.delete(key);
        if (shouldYield()) yield;
    }
    const remove: number[] = [];
    const prunableSources = new Set<number>();
    for (const { id, sourceId } of before.values()) {
        remove.push(id);
        prunableSources.add(sourceId);
        if (shouldYield()) yield;
    }
    return { remove, insert, prunableSources: [...prunableSources] };
}

/**
 * The facts are read in short separate statements, so a long conversation holds no snapshot.
 * Every write raises `written` together with its rows, so a count that met one stays
 * waiting and runs again.
 */
async function replaceUsageConversation(id: string, deferredFirstCountNotices?: Set<string>, signal?: AbortSignal): Promise<boolean> {
    await requireUsageCountVersion(db);
    const head = await db.usageCountedConversation.findUnique({ where: { id } });
    if (!head || head.written <= head.counted) return false;
    const raw = await loadUsageConversation(db, head.accountId, JSON.parse(head.subject) as UsageCountSubject, signal);
    const prior = await db.usageCounted.findMany({ where: { conversationId: id } });
    // Filter descriptions by the conversation in SQL. A Prisma relation include can bind
    // a key for each prior fact and exceed SQLite's parameter limit on large recounts.
    const descriptions = prior.length === 0 ? [] : await db.usageCountedSource.findMany({
        where: { accountId: head.accountId, rows: { some: { conversationId: id } } },
        select: { id: true, identity: true },
    });
    signal?.throwIfAborted();
    const { rows, ownedIds } = await runUsageCountSlices(shouldYield => normalizeUsageConversation(raw, shouldYield));
    const nextRows = await runUsageCountSlices(shouldYield => foldUsageConversation(
        { accountId: head.accountId, conversationId: id }, rows, ownedIds, shouldYield));
    const sourceIdentities = new Map(descriptions.map(({ id, identity }) => [id, identity]));
    const delta = await runUsageCountSlices(shouldYield => compareUsageRows(prior, sourceIdentities, nextRows, shouldYield));
    const changed = delta.remove.length > 0 || delta.insert.length > 0;
    const batches = await runUsageCountSlices(shouldYield => encodeUsageCountedRows(delta.insert, shouldYield));
    const defer = head.firstCount && deferredFirstCountNotices !== undefined;
    const advanced = await inTx(async tx => {
        await guardUsageCountReplacement(tx);
        // The saved row comparison used this exact counted version. If another
        // counter committed in between, compare again against its rows.
        const where = { id, generation: head.generation, counted: head.counted };
        const empty = ownedIds.size === 0;
        const deleted = empty && (await tx.usageCountedConversation.deleteMany({
            where: { ...where, written: head.written },
        })).count > 0;
        if (!deleted) {
            const updated = await tx.usageCountedConversation.updateMany({
                where, data: { counted: head.written, firstCount: false },
            });
            if (!updated.count) return false;
            for (const ids of portableQueryChunks({ values: delta.remove, bindingsPerValue: 1 })) {
                await tx.usageCounted.deleteMany({ where: { id: { in: [...ids] } } });
            }
            await insertUsageCountedRows(tx, batches);
        }
        await pruneUsageCountedSources(tx, head.accountId, delta.prunableSources);
        // Clearing firstCount can settle query coverage even when counted rows are unchanged.
        if ((changed || head.firstCount) && !defer) await recordUsageAccountingChange(tx, head.accountId);
        return true;
    });
    if (advanced && defer) deferredFirstCountNotices.add(head.accountId);
    return advanced;
}

/** Background and exact reads share the same in-process fold and durable compare-and-set. */
export async function countUsageConversation(id: string, deferredFirstCountNotices?: Set<string>, signal?: AbortSignal): Promise<boolean> {
    const pending = active.get(id);
    if (pending) return pending;
    const promise = replaceUsageConversation(id, deferredFirstCountNotices, signal);
    active.set(id, promise);
    try { return await promise; }
    finally { active.delete(id); }
}

type WaitingConversation = { id: string; firstCount: boolean };

export function usageCountWaitingSql(accountId?: string, ids?: readonly string[], after?: WaitingConversation) {
    const { sql, identifier, mysql } = storageSql();
    const written = identifier('written');
    const counted = identifier('counted');
    const first = identifier('firstCount');
    const pending = mysql ? sql.sql`(${written} > ${counted}) = 1` : sql.sql`${written} > ${counted}`;
    return sql.sql`
        SELECT id, ${first} FROM ${identifier('UsageCountedConversation')}
        WHERE ${pending}
        ${accountId === undefined ? sql.empty : sql.sql`AND ${identifier('accountId')} = ${accountId}`}
        ${ids === undefined ? sql.empty : sql.sql`AND id IN (${sql.join(ids)})`}
        ${after === undefined ? sql.empty : sql.sql`AND (${first}, id) > (${after.firstCount}, ${after.id})`}
        ORDER BY ${first}, id LIMIT 1`;
}

function waiting(accountId?: string, ids?: readonly string[], after?: WaitingConversation) {
    return db.$queryRaw<WaitingConversation[]>(usageCountWaitingSql(accountId, ids, after));
}

async function sessionConversationIds(accountId: string, sessionIds: readonly string[]): Promise<string[]> {
    return inTx(async tx => {
        await requireUsageCountVersion(tx);
        const discover = !await usageCountDiscoveryFinished(tx);
        const ids = new Set<string>();
        for (const chunk of portableQueryChunks({ values: [...new Set(sessionIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
            const where = { accountId, sessionId: { in: [...chunk] } };
            const [raw, stored, reports] = await Promise.all([
                readCountedSessionEventIdentities(tx, accountId, chunk),
                tx.usageCounted.findMany({ where, distinct: ['conversationId'], select: { conversationId: true } }),
                tx.usageReport.findMany({ where, select: { sessionId: true, key: true } }),
            ]);
            if (discover) await noteUsageWritten(tx, accountId, raw, reports);
            for (const row of raw) {
                const subject = countedEventSubject(row);
                if (subject) ids.add(usageCountHead(accountId, subject).id);
            }
            for (const report of reports) ids.add(usageCountHead(accountId, ['report', report.sessionId, report.key]).id);
            for (const row of stored) ids.add(row.conversationId);
        }
        return [...ids];
    });
}

async function settleWaiting(accountId: string, ids?: readonly string[]) {
    let [next] = await waiting(accountId, ids);
    while (next) {
        await countUsageConversation(next.id);
        [next] = await waiting(accountId, ids);
    }
}

export async function settleUsageCount(accountId: string, sessionIds?: readonly string[]): Promise<void> {
    if (sessionIds === undefined) {
        await requireUsageCountVersion(db);
        await settleWaiting(accountId);
        return;
    }
    const ids = await sessionConversationIds(accountId, sessionIds);
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
        await settleWaiting(accountId, chunk);
    }
}

export function startUsageCounter(): { stop(): Promise<void> } {
    const stop = new AbortController();
    const { retryMaxDelayMs } = readDatabaseTransactionConfigFromEnv(process.env, getDbProviderFromEnv(process.env, 'postgres'));
    const resting = new Map<string, number>();
    const notices = new Set<string>();
    const flushNotices = async () => {
        for (const accountId of notices) {
            await inTx(async tx => {
                await requireUsageCountVersion(tx);
                const account = await tx.account.findUnique({ where: { id: accountId }, select: { id: true } });
                if (account) await recordUsageAccountingChange(tx, accountId);
            }).catch(error => {
                if (error instanceof UsageCountVersionMismatchError) notices.clear();
                else throw error;
            });
            notices.delete(accountId);
        }
    };
    let changed = false;
    let unlock: (() => void) | undefined;
    const wake = () => { changed = true; unlock?.(); };
    const unsubscribe = onUsageCountWritten(wake);
    const task = async () => {
        let initialized = false;
        let discovering = true;
        while (!stop.signal.aborted) {
            try {
                if (!initialized) {
                    await initializeUsageCount();
                    initialized = true;
                }
                changed = false;
                const now = performance.now();
                for (const [id, at] of resting) if (at <= now) resting.delete(id);
                let [next] = await waiting();
                while (next && resting.has(next.id)) [next] = await waiting(undefined, undefined, next);
                if (next) {
                    const started = performance.now();
                    try {
                        if (await countUsageConversation(next.id, notices, stop.signal)) {
                            const duration = performance.now() - started;
                            resting.set(next.id, performance.now() + USAGE_WORK_REST_MULTIPLIER * duration);
                            if (next.firstCount) await setTimeout(duration, undefined, { signal: stop.signal });
                        }
                    } catch (error) {
                        if (stop.signal.aborted || error instanceof UsageCountVersionMismatchError) return;
                        resting.set(next.id, performance.now() + Math.max(retryMaxDelayMs, USAGE_WORK_REST_MULTIPLIER * (performance.now() - started)));
                        log({ module: 'usage', level: 'error' }, `Could not count usage conversation ${next.id}: ${error instanceof Error ? error.name : typeof error}`);
                    }
                    continue;
                }
                if (discovering) {
                    discovering = await discoverFirstUsageCountPage(notices);
                    await flushNotices();
                    await setImmediate();
                    continue;
                }
                await flushNotices();
                if (changed || stop.signal.aborted) continue;
                let nextRest = Infinity;
                for (const at of resting.values()) nextRest = Math.min(nextRest, at);
                // A write or shutdown also releases a resting conversation's wait.
                const wait = new AbortController();
                try {
                    await Promise.race([
                        new Promise<void>(resolve => { unlock = resolve; }),
                        Number.isFinite(nextRest) ? setTimeout(nextRest - performance.now(), undefined, { signal: wait.signal })
                            : new Promise<void>(() => {}),
                    ]);
                } finally { unlock = undefined; wait.abort(); }
            } catch (error) {
                if (stop.signal.aborted || error instanceof UsageCountVersionMismatchError) return;
                log({ module: 'usage', level: 'error' }, `Could not advance usage count: ${error instanceof Error ? error.name : typeof error}`);
                try { await setTimeout(retryMaxDelayMs, undefined, { signal: stop.signal }); }
                catch (error) { if (!stop.signal.aborted) throw error; }
            }
        }
    };
    const finished = task().finally(unsubscribe);
    return { async stop() { stop.abort(); wake(); await finished; await flushNotices(); } };
}
