import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { decodeStoredContent } from "@/storage/storedContent";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

export const EXTERNAL_SESSION_AUTHORITY_NAMESPACE = "external_sessions";
export const EXTERNAL_LINKED_TAKEOVER_ADMISSION_KIND = "takeover_admission";

export function readExternalLinkedTakeoverRuntimeBound(content: unknown): boolean {
    return content !== null && typeof content === "object"
        && "v" in content && content.v === 1
        && "runtimeBound" in content && content.runtimeBound === true;
}

type SessionStorage = Readonly<{ id: string; currentStorageState: string; accountId?: string }>;

/** Read the owner's private input authority. The published transcript has its own bounds. */
export async function readExternalLinkedInputAuthority(
    sessions: readonly SessionStorage[],
    accountId?: string,
    store: Pick<Tx, "sessionSystemRecord"> = db,
): Promise<ReadonlySet<string>> {
    const ids = sessions.filter(session => session.currentStorageState === "snapshot_complete"
        && (accountId === undefined || session.accountId === accountId)).map(session => session.id);
    const bound = new Set<string>();
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: accountId === undefined ? 3 : 4 })) {
        const records = await store.sessionSystemRecord.findMany({
            where: {
                sessionId: { in: [...chunk] },
                ...(accountId === undefined ? {} : { accountId }),
                ownerKind: "host",
                namespace: EXTERNAL_SESSION_AUTHORITY_NAMESPACE,
                kind: EXTERNAL_LINKED_TAKEOVER_ADMISSION_KIND,
            },
            select: { sessionId: true, content: true, contentBytes: true },
        });
        for (const record of records) {
            if (readExternalLinkedTakeoverRuntimeBound(decodeStoredContent(record))) bound.add(record.sessionId);
        }
    }
    return bound;
}
