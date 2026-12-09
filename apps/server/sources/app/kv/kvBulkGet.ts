import { inReadSnapshot } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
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

    if (uniqueKeys.length === 0) {
        return { values: [] };
    }

    const keyChunks = portableQueryChunks({
        values: uniqueKeys,
        bindingsPerValue: 1,
        fixedBindings: 3, // Account id and Prisma's LIMIT/OFFSET binds.
    });
    const results = await inReadSnapshot(
        async (tx) => {
            const rows: Array<{ key: string; value: Uint8Array | null; version: number }> = [];
            for (const keyChunk of keyChunks) {
                rows.push(...await tx.userKVStore.findMany({
                    where: {
                        accountId: ctx.uid,
                        key: {
                            in: [...keyChunk],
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
                }));
            }
            return rows;
        },
        keyChunks.length <= 1 ? { singleStatementRead: true } : undefined,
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
