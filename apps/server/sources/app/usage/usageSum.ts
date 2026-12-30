import { z } from 'zod';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

/** A quarter of an hour starts together with the hours and days of every time zone, also those at :30 and :45. */
export const USAGE_SUM_QUARTER_MS = 15 * 60_000;
export const USAGE_SUM_KEY_PREFIX = 'usage_sum:v1:';

/** A reply is listed by the start of the key that its Agent's log and its Happier Runner share. */
export const USAGE_SUM_REPLY_KEY_LENGTH = 12;

const UsageSumAmountsSchema = z.object({
    columns: z.array(z.number().nullable()),
    breakdown: z.record(z.string(), z.number()).optional(),
    longCacheWriteTokens: z.number().optional(),
});
export type UsageSumAmounts = z.infer<typeof UsageSumAmountsSchema>;

const UsageSumSchema = createStoredReadSchema(z.object({
    role: z.enum(['replies', 'total']),
    /** Replies: how many totals of the same quarter stand before them. */
    after: z.number().int().min(0).optional(),
    /** Records in this row. */
    records: z.number().int().min(0),
    /** Those that said something new: a running total can repeat the one before it. */
    counted: z.number().int().min(0),
    fromMs: z.number(),
    /** Keys of the replies, one after the other. */
    replyKeys: z.string().optional(),
    /** Only the newest reply can still change, so only its amounts and capture frontier are kept. */
    newest: z.object({ key: z.string(), atMs: z.number(), amounts: UsageSumAmountsSchema.optional(), asOfMs: z.number().optional() }),
}));
export type UsageSum = z.infer<typeof UsageSumSchema>;

/** The sum a stored UsageEvent stands for, or null for a single record. */
export function readUsageSum(metadata: unknown): UsageSum | null {
    const value = metadata && typeof metadata === 'object' ? Reflect.get(metadata, 'usageSum') : undefined;
    if (value === undefined) return null;
    const parsed = UsageSumSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

export function usageSumReplyKey(inferenceId: string): string {
    return inferenceId.slice(0, USAGE_SUM_REPLY_KEY_LENGTH);
}

export function usageSumReplyKeys({ replyKeys = '' }: UsageSum): string[] {
    return Array.from({ length: replyKeys.length / USAGE_SUM_REPLY_KEY_LENGTH }, (_, index) =>
        replyKeys.slice(index * USAGE_SUM_REPLY_KEY_LENGTH, (index + 1) * USAGE_SUM_REPLY_KEY_LENGTH));
}

export function usageSumHoldsReply(sum: UsageSum, key: string): boolean {
    for (let index = sum.replyKeys?.indexOf(key) ?? -1; index >= 0; index = sum.replyKeys!.indexOf(key, index + 1)) {
        if (index % USAGE_SUM_REPLY_KEY_LENGTH === 0) return true;
    }
    return false;
}

type UsageSumAccounting = Readonly<{ counterEpoch?: unknown; inputIncludesCache?: boolean; outputIncludesReasoning?: boolean; longCacheWriteTokens?: number }>;

/**
 * What the pages, prices and the fold tell apart. Only records that agree in all of it are added up: in a stored sum
 * and when a period is read. The key of a stored sum is made of it, so its parts and their order stay.
 */
export function usageSumDimensions(row: Readonly<{ agentId: string | null; backendMode?: string | null; modelId?: string | null; projectKey?: string | null;
    workspaceId?: string | null; billingContext?: string | null; costSource?: string | null; currency?: string }>,
accounting: UsageSumAccounting | null | undefined, amounts: readonly (number | null | undefined)[], breakdown: Readonly<Record<string, number>> | undefined): unknown[] {
    return [row.agentId, row.backendMode, row.modelId, row.projectKey, row.workspaceId, row.billingContext, row.costSource, row.currency,
        accounting?.counterEpoch, accounting?.inputIncludesCache, accounting?.outputIncludesReasoning,
        amounts.map(value => value == null), Object.keys(breakdown ?? {}).sort(), accounting?.longCacheWriteTokens === undefined];
}

/** How many Agent records a stored row stands for. Every place that counts records asks here. */
export function usageRowRecordCount(row: Readonly<{ metadata?: unknown }>): number {
    return readUsageSum(row.metadata)?.records ?? 1;
}

/** The records of a row that count as work on the Usage pages. */
export function usageRowCountedRecords(row: Readonly<{ metadata?: unknown }>): number {
    return readUsageSum(row.metadata)?.counted ?? 1;
}
