import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { UsageAccountingMetadata, UsageNativeAccountingSubject } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { readUsageSum, usageSumDimensions, usageSumHoldsReply, usageSumReplyKey, usageSumReplyKeys, USAGE_SUM_KEY_PREFIX, USAGE_SUM_QUARTER_MS, USAGE_SUM_REPLY_KEY_LENGTH, type UsageSum, type UsageSumAmounts } from './usageSum';

/**
 * An Agent's own history is stored as sums of a quarter of an hour, so no page changes. In the order of time, one
 * quarter of a conversation has the replies its running total includes, the last running total, and the replies
 * written after it, which the next total includes. A counter that falls starts another total. The accounting fold
 * reads these rows exactly as it reads the single records.
 */
type SumData = Prisma.UsageEventUncheckedCreateInput;
type SumMetadata = { usageAccounting: UsageAccountingMetadata; accountingSubject?: UsageNativeAccountingSubject };
/** The row as the database holds it, to notice a change by somebody else. */
type StoredSum = Readonly<{ id: string; createdAt: Date; observedAt: Date; metadata: Prisma.JsonValue }>;

type Measured = Readonly<{
    data: SumData;
    atMs: number;
    amounts: UsageSumAmounts;
    /** `usageSumDimensions`: only records that agree in all of it share a row. */
    dimensions: string;
}>;
type Replies = Measured & Readonly<{ sum: UsageSum }>;
export type NativeUsageSum = Replies & Readonly<{ stored?: StoredSum; changed?: true }>;
/** The sums of each quarter, by the key they share. */
export type NativeUsageSums = Map<string, readonly NativeUsageSum[]>;

export type NativeUsageSumRecord = Measured & Readonly<{
    /** The conversation, the same for its Agent's log and its Happier Runner. */
    thread: string;
    key: string;
    isTotal: boolean;
    quarterKey: string;
    /** Its own quarter first, then its neighbours: a reply that is written again can move into the next one. */
    quarterKeys: readonly string[];
}>;

const hash = (parts: readonly unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

const amountColumns = ['inputTokens', 'outputTokens', 'reasoningTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens',
    'reportedCostUsd', 'estimatedCostUsd', 'invoiceCostUsd'] as const;

const accountingOf = (data: SumData) => (data.metadata as SumMetadata).usageAccounting;

function withAccounting(data: SumData, change: Partial<UsageAccountingMetadata>): SumData {
    return { ...data, metadata: { ...data.metadata as SumMetadata, usageAccounting: { ...accountingOf(data), ...change } } };
}

function measure(data: SumData): Measured {
    const accounting = accountingOf(data);
    const { longCacheWriteTokens } = accounting;
    const amounts: UsageSumAmounts = {
        columns: amountColumns.map(column => data[column] ?? null),
        ...(data.costBreakdown ? { breakdown: JSON.parse(data.costBreakdown) as Record<string, number> } : {}),
        ...(longCacheWriteTokens !== undefined ? { longCacheWriteTokens } : {}),
    };
    return { data, amounts, atMs: (data.observedAt as Date).getTime(),
        dimensions: JSON.stringify(usageSumDimensions(data, accounting, amounts.columns, amounts.breakdown)) };
}

/** A native record that a sum can hold. Records with a Session or their own detail stay single. */
export function toNativeUsageSumRecord(data: SumData): NativeUsageSumRecord | null {
    const { nativeSessionKey: thread, inferenceId, status } = accountingOf(data);
    const isTotal = data.scope === 'session_cumulative' && data.isCumulative === true;
    const key = isTotal ? data.idempotencyKey?.slice(-USAGE_SUM_REPLY_KEY_LENGTH) : inferenceId && usageSumReplyKey(inferenceId);
    if (!key || !thread || !isTotal && (data.scope !== 'turn_delta' || data.isCumulative)
        || status !== 'available' && status !== 'partial'
        || data.contextUsedTokens != null || data.contextWindowTokens != null || data.turnId != null) return null;
    const { accountingSubject, ...metadata } = data.metadata as SumMetadata;
    const { linkedSessionId: _linkedSessionId, ...subject } = accountingSubject ?? {};
    // A sum belongs to no Session, also when the reply it lists is now known to be from one.
    const measured = measure({ ...data, sessionId: null, metadata: accountingSubject ? { ...metadata, accountingSubject: subject } : metadata });
    // Each source keeps its own sums: a second one with the same conversations stays whole when the first is deleted.
    const source = accountingSubject?.sourceRootKey;
    const quarter = Math.floor(measured.atMs / USAGE_SUM_QUARTER_MS);
    const quarterKeys = [quarter, quarter - 1, quarter + 1]
        .map(start => `${USAGE_SUM_KEY_PREFIX}${hash([data.accountId, thread, data.source, source, start])}`);
    return { ...measured, thread, key, isTotal, quarterKey: quarterKeys[0]!, quarterKeys };
}

/** Equal dimensions also know the same amounts, so unknown never becomes zero. */
function addAmounts(left: UsageSumAmounts, right: UsageSumAmounts, sign: 1 | -1 = 1): UsageSumAmounts {
    const add = (a: number, b = 0) => Math.max(0, a + sign * b);
    return {
        columns: left.columns.map((value, index) => value === null ? null : add(value, right.columns[index] ?? 0)),
        ...(left.breakdown ? { breakdown: Object.fromEntries(Object.entries(left.breakdown)
            .map(([key, value]) => [key, add(value, right.breakdown?.[key])])) } : {}),
        ...(left.longCacheWriteTokens !== undefined
            ? { longCacheWriteTokens: add(left.longCacheWriteTokens, right.longCacheWriteTokens) } : {}),
    };
}

const isSameAmounts = (left: UsageSumAmounts | undefined, right: UsageSumAmounts) => JSON.stringify(left) === JSON.stringify(right);
const fallsBelow = (next: UsageSumAmounts, previous: UsageSumAmounts) =>
    previous.columns.some((value, index) => value !== null && (next.columns[index] ?? 0) < value)
    || Object.entries(previous.breakdown ?? {}).some(([key, value]) => (next.breakdown?.[key] ?? 0) < value);

/** A new row. Its key decides when two batches start the same one at once: the second batch reads again. */
function startSum(quarterKey: string, measured: Measured, sum: UsageSum): NativeUsageSum {
    const id = hash([quarterKey, sum.role, sum.after, sum.role === 'total' ? sum.newest.key : measured.dimensions]);
    const data = { ...measured.data, externalKey: quarterKey, idempotencyKey: `${USAGE_SUM_KEY_PREFIX}${id}` };
    // A sum of replies is one fact of its own; the replies in it are listed in the sum.
    return { ...measured, sum, changed: true, data: sum.role === 'total' ? data : withAccounting(data, { inferenceId: id }) };
}

/** The first row takes in the second. */
function join(into: NativeUsageSum, from: Replies): NativeUsageSum {
    const { status, asOfMs } = accountingOf(from.data);
    return { ...into, changed: true, amounts: addAmounts(into.amounts, from.amounts), atMs: Math.max(into.atMs, from.atMs),
        data: withAccounting(into.data, { status, ...(asOfMs !== undefined ? { asOfMs } : {}) }),
        sum: { ...into.sum, records: into.sum.records + from.sum.records, counted: into.sum.counted + from.sum.counted,
            fromMs: Math.min(into.sum.fromMs, from.sum.fromMs), replyKeys: `${into.sum.replyKeys}${from.sum.replyKeys}`,
            newest: from.sum.newest.atMs >= into.sum.newest.atMs ? from.sum.newest : into.sum.newest } };
}

function withoutNewest(row: NativeUsageSum): NativeUsageSum {
    const { newest, records, counted } = row.sum;
    return { ...row, changed: true, amounts: addAmounts(row.amounts, newest.amounts!, -1),
        sum: { ...row.sum, records: records - 1, counted: counted - 1,
            replyKeys: usageSumReplyKeys(row.sum).filter(key => key !== newest.key).join('') } };
}

const totalsOf = (rows: readonly NativeUsageSum[] = []) => rows.filter(row => row.sum.role === 'total')
    .sort((left, right) => left.atMs - right.atMs);

/** Rows of the same instant have no order, so the replies stand just before the total that includes them. */
function beforeTotals(rows: readonly NativeUsageSum[]): readonly NativeUsageSum[] {
    const totals = totalsOf(rows);
    return rows.map(row => {
        const totalMs = row.sum.after === undefined ? undefined : totals[row.sum.after]?.atMs;
        if (totalMs === undefined || row.atMs < totalMs) return row;
        return { ...row, changed: true, atMs: Math.max(Math.floor(totalMs / USAGE_SUM_QUARTER_MS) * USAGE_SUM_QUARTER_MS, totalMs - 1) };
    });
}

function holderOf(sums: NativeUsageSums, record: NativeUsageSumRecord) {
    for (const quarterKey of record.quarterKeys) {
        const row = sums.get(quarterKey)?.find(({ sum }) => usageSumHoldsReply(sum, record.key));
        if (row) return { quarterKey, row };
    }
}

/** True when a sum lists this reply. What its log says about it later belongs to that sum, never to a row beside it. */
export function isReplyInNativeUsageSums(sums: NativeUsageSums, record: NativeUsageSumRecord): boolean {
    return !record.isTotal && holderOf(sums, record) !== undefined;
}

/** Replays order by observation time, then by capture frontier when both observations have one. */
export function isOlderNativeUsageObservation(
    incomingAt: number, storedAt: number, incomingAsOf?: number, storedAsOf?: number,
): boolean {
    return incomingAt < storedAt || (incomingAt === storedAt && incomingAsOf !== undefined
        && storedAsOf !== undefined && incomingAsOf < storedAsOf);
}

/** True when the sums already hold this record and it says nothing new. */
export function isInNativeUsageSums(sums: NativeUsageSums, record: NativeUsageSumRecord): boolean {
    if (record.isTotal) {
        const total = totalsOf(sums.get(record.quarterKey)).at(-1);
        if (!total || record.atMs > total.atMs) return false;
        // The same running total can come again after its source was read to the end.
        return total.sum.newest.key === record.key ? isSameAmounts(total.amounts, record.amounts)
            && accountingOf(total.data).historyComplete === accountingOf(record.data).historyComplete
            : record.atMs < total.atMs || fallsBelow(record.amounts, total.amounts);
    }
    const holder = holderOf(sums, record);
    if (!holder) return false;
    // A reply can be written again with other numbers, or later. That is settled for the newest one.
    const { dimensions, sum: { newest } } = holder.row;
    return newest.key !== record.key || isOlderNativeUsageObservation(record.atMs, newest.atMs, accountingOf(record.data).asOfMs, newest.asOfMs)
        || holder.quarterKey === record.quarterKey && dimensions === record.dimensions && isSameAmounts(newest.amounts, record.amounts);
}

/** The stored row that answers for a record. */
export function nativeUsageSumRowFor(sums: NativeUsageSums, record: NativeUsageSumRecord): StoredSum | undefined {
    const rows = sums.get(record.quarterKey);
    return ((record.isTotal ? totalsOf(rows).at(-1) : holderOf(sums, record)?.row) ?? rows?.[0])?.stored;
}

/** Put a record that is not in the sums yet into its quarter. */
export function addToNativeUsageSums(sums: NativeUsageSums, record: NativeUsageSumRecord): void {
    sums.set(record.quarterKey, record.isTotal ? withTotal(sums, record) : withReply(sums, record));
}

/** Add replies to the row that stands after as many totals and has their dimensions. */
function putReplies(rows: readonly NativeUsageSum[], quarterKey: string, after: number, added: Replies): readonly NativeUsageSum[] {
    const previous = rows.find(row => row.sum.after === after && row.dimensions === added.dimensions);
    // An emptied row keeps its place in the database until it is written, so it can be filled again.
    const next = previous && previous.sum.records > 0 ? join(previous, added)
        : { ...startSum(quarterKey, added, { ...added.sum, after }), stored: previous?.stored };
    return previous ? rows.map(row => row === previous ? next : row) : [...rows, next];
}

function withReply(sums: NativeUsageSums, record: NativeUsageSumRecord): readonly NativeUsageSum[] {
    const { quarterKey, key, atMs, amounts } = record;
    const { asOfMs } = accountingOf(record.data);
    const holder = holderOf(sums, record);
    if (holder) sums.set(holder.quarterKey, sums.get(holder.quarterKey)!.map(row => row === holder.row ? withoutNewest(row) : row));
    const rows = sums.get(quarterKey) ?? [];
    const totals = totalsOf(rows).filter(total => total.atMs <= atMs);
    return beforeTotals(putReplies(rows, quarterKey, totals.length, {
        ...record, atMs: Math.max(atMs, (totals.at(-1)?.atMs ?? -Infinity) + 1),
        sum: { role: 'replies', records: 1, counted: 1, fromMs: atMs, replyKeys: key,
            newest: { key, atMs, amounts, ...(asOfMs === undefined ? {} : { asOfMs }) } },
    }));
}

function withTotal(sums: NativeUsageSums, record: NativeUsageSumRecord): readonly NativeUsageSum[] {
    const { quarterKey, quarterKeys, key, atMs, amounts, dimensions, data } = record;
    const rows = sums.get(quarterKey) ?? [];
    const replies = rows.filter(row => row.sum.role === 'replies');
    // The next total says everything that this older one says.
    if (replies.some(row => row.sum.newest.atMs > atMs)) return rows;
    const totals = totalsOf(rows);
    const total = totals.at(-1);
    const history = [...totalsOf(sums.get(quarterKeys[1]!)), ...totals].map(row => row.amounts);
    const last = history.at(-1);
    const beforeLast = history.at(-2);
    const isSame = total?.sum.newest.key === key;
    // Replies that it includes are counted themselves, and a repeated total is no more work.
    const counted = !isSame && !isSameAmounts(last, amounts)
        && !replies.some(row => row.sum.newest.atMs > (total?.atMs ?? -Infinity)) ? 1 : 0;
    const newest = { key, atMs };
    // A total that fell stays a row of its own, or the growth after it would hide the fall. After a pause the total
    // before it is out of reach, so the first one stays too.
    const canHaveFallen = total?.sum.records === 1 && (!beforeLast || fallsBelow(total.amounts, beforeLast));
    if (!total || !isSame && (canHaveFallen || fallsBelow(amounts, total.amounts) || total.dimensions !== dimensions)) {
        return beforeTotals([...rows, startSum(quarterKey, record, { role: 'total', records: 1, counted, fromMs: atMs, newest })]);
    }
    const next: NativeUsageSum = { ...total, changed: true, atMs, amounts, dimensions,
        data: { ...data, externalKey: quarterKey, idempotencyKey: total.data.idempotencyKey },
        sum: { ...total.sum, newest, records: total.sum.records + (isSame ? 0 : 1), counted: total.sum.counted + counted } };
    // It now includes the replies written since.
    let settled: readonly NativeUsageSum[] = rows.map(row => row === total ? next : row);
    for (const later of replies.filter(row => row.sum.after === totals.length && row.sum.records > 0)) {
        settled = putReplies(settled, quarterKey, totals.length - 1, later)
            .map(row => row === later ? { ...later, changed: true, sum: { ...later.sum, records: 0, replyKeys: '' } } : row);
    }
    return beforeTotals(settled);
}

/** The row to write. It has its id already, so that the same batch can change it again. */
export function toNativeUsageSumRow({ data, sum, amounts, atMs, stored }: NativeUsageSum): SumData & StoredSum {
    const { longCacheWriteTokens, breakdown } = amounts;
    const measured = longCacheWriteTokens === undefined ? data : withAccounting(data, { longCacheWriteTokens });
    return { ...measured, ...Object.fromEntries(amountColumns.map((column, index) => [column, amounts.columns[index]])),
        costBreakdown: breakdown ? JSON.stringify(breakdown) : null, observedAt: new Date(atMs),
        id: stored?.id ?? randomUUID(), createdAt: stored?.createdAt ?? new Date(),
        metadata: { ...measured.metadata as Prisma.JsonObject, usageSum: sum } };
}

export function fromStoredNativeUsageSum(row: Omit<SumData, 'metadata'> & Omit<StoredSum, 'metadata'> & { metadata: unknown }): NativeUsageSum | null {
    const sum = readUsageSum(row.metadata);
    if (!sum) return null;
    const { id, createdAt, updatedAt: _updatedAt, metadata: storedMetadata, ...data } = row;
    const metadata = storedMetadata as Prisma.JsonObject;
    const { usageSum: _usageSum, ...rest } = metadata;
    return { ...measure({ ...data, metadata: rest }), sum, stored: { id, createdAt, observedAt: row.observedAt, metadata } };
}
