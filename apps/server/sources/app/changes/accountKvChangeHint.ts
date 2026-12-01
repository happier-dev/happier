import { AccountKvChangeHintV1Schema } from '@happier-dev/protocol/changes/accountKv';
import { z } from 'zod/mini';

import { ACCOUNT_KV_BULK_READ_MAX } from '@/app/kv/kvBulkGet';
import type { Tx } from '@/storage/inTx';

const retainedKvChangeHintSchema = z.strictObject({
    keys: z.array(z.string()).check(z.maxLength(ACCOUNT_KV_BULK_READ_MAX)),
    kvCoverage: z.strictObject({
        latestKeys: z.array(z.string()).check(z.maxLength(ACCOUNT_KV_BULK_READ_MAX)),
        previousCursor: z.int(),
        fullBeforeCursor: z.int(),
    }),
});

/** An exact hint fits in one physical KV bulk read. */
export function compactAccountKvChangeHint(hint: unknown): unknown {
    if (!hint || typeof hint !== 'object' || Array.isArray(hint)
        || !('keys' in hint) || !Array.isArray(hint.keys)) return hint;
    if (hint.keys.length > ACCOUNT_KV_BULK_READ_MAX
        || hint.keys.some(key => typeof key !== 'string' || key.trim().length === 0)) return { full: true };
    return hint;
}

export async function coalesceAccountKvChangeHintInTx(
    tx: Tx, accountId: string, entityId: string, hint: unknown,
): Promise<unknown> {
    const next = AccountKvChangeHintV1Schema.safeParse(hint);
    if (!next.success || 'full' in next.data) return hint;
    // Publication holds the Account writer fence.
    const current = await tx.accountChange.findUnique({
        where: { accountId_kind_entityId: { accountId, kind: 'kv', entityId } },
        select: { hint: true, cursor: true },
    });
    if (!current) return next.data;

    const retained = retainedKvChangeHintSchema.safeParse(current.hint);
    const previous = retained.data ?? AccountKvChangeHintV1Schema.safeParse(current.hint).data;
    const previousKeys = previous && 'keys' in previous ? previous.keys : undefined;
    const keys = [...new Set([...(previousKeys ?? []), ...next.data.keys])];
    const canKeepHistory = previousKeys !== undefined && keys.length <= ACCOUNT_KV_BULK_READ_MAX;
    return {
        keys: canKeepHistory ? keys : next.data.keys,
        kvCoverage: {
            latestKeys: next.data.keys,
            previousCursor: current.cursor,
            // A consumed full invalidation (or evicted key history) cannot
            // make future writes full for readers that covered this cursor.
            fullBeforeCursor: canKeepHistory ? retained.data?.kvCoverage.fullBeforeCursor ?? 0 : current.cursor,
        },
    };
}

export function projectAccountKvChangeHint(hint: unknown, after: number): unknown {
    if (!hint || typeof hint !== 'object' || !('kvCoverage' in hint)) return hint;
    const parsed = retainedKvChangeHintSchema.safeParse(hint);
    if (!parsed.success) return { full: true };
    const { keys, kvCoverage } = parsed.data;
    if (after >= kvCoverage.previousCursor) return { keys: kvCoverage.latestKeys };
    return after < kvCoverage.fullBeforeCursor ? { full: true } : { keys };
}
