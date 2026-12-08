import { inReadSnapshot } from "@/storage/inTx";
import * as privacyKit from "privacy-kit";

import { assertPublicGenericKvKey } from "./accountScopedKv";

export const ACCOUNT_KV_BULK_READ_MAX = 100;

export interface KVBulkGetResult {
    values: Array<{
        key: string;
        value: string;
        version: number;
    }>;
}

/**
 * Get multiple key-value pairs for the authenticated user.
 * Only returns existing keys with non-null values; missing or deleted keys are omitted.
 */
export async function kvBulkGet(
    ctx: { uid: string },
    keys: string[]
): Promise<KVBulkGetResult> {
    const uniqueKeys = Array.from(new Set(keys));
    for (const key of uniqueKeys) {
        assertPublicGenericKvKey(key);
    }

    const results = await inReadSnapshot(
        tx => tx.userKVStore.findMany({
            where: {
                accountId: ctx.uid,
                key: {
                    in: uniqueKeys,
                },
                value: {
                    not: null, // Exclude deleted entries
                },
            },
            select: {
                key: true,
                value: true,
                version: true,
            },
        }),
        { singleStatementRead: true },
    );

    return {
        values: results
            .filter(r => r.value !== null)  // Extra safety check
            .map(r => ({
                key: r.key,
                value: privacyKit.encodeBase64(r.value!),
                version: r.version
            }))
    };
}
