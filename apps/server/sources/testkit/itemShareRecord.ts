import { createItemShareStoreV1, type ItemShareKindV1 } from "@happier-dev/protocol/teams/itemShareRecordV1";

/** One Account's own share record, kept in memory: what an encrypted client opens before it shares or delivers a key. */
export function createItemShareRecordForTest(itemKind: ItemShareKindV1) {
    let row = { value: null as unknown, version: 0 };
    const store = createItemShareStoreV1(itemKind, {
        read: async () => row,
        compareAndSet: async (value, version) => {
            if (version !== row.version) return { success: false, ...row };
            row = { value, version: version + 1 };
            return { success: true, version: row.version };
        },
    });
    return { mode: "e2ee", accountId: null, store } as const;
}
