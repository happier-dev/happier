import type { ReorderSessionOrganizationRequest, ReorderSessionOrganizationResponse } from '@happier-dev/protocol/sessions/organization/mutations';

import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { hashSessionOrganizationKey } from "./hashKeys";
import { acquireSessionOrganizationMutationAdmissionInTx, markSessionOrganizationChanged } from "./changes";
import { mapSessionOrganizationOrderEntry } from "./organizationSnapshot";
import {
    validateSessionOrganizationOrderRequest,
    validateSessionOrganizationSessionOrderItems,
} from "./organizationOrderValidation";
import type { SessionOrganizationTx } from "./types";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";

interface OrderEntryHashGuardRow {
    readonly scopeKey: string;
    readonly itemKind: string;
    readonly itemKey: string;
    readonly itemHash?: string;
}

function hasSessionOrganizationOrderHashCollision(params: Readonly<{
    scopeKey: string;
    itemKeysByHash: ReadonlyMap<string, string>;
    rows: readonly OrderEntryHashGuardRow[];
}>): boolean {
    for (const row of params.rows) {
        if (row.scopeKey !== params.scopeKey) return true;

        const expectedItemKey = params.itemKeysByHash.get(
            `${row.itemKind}\u0000${row.itemHash ?? hashSessionOrganizationKey(row.itemKey)}`,
        );
        if (expectedItemKey !== undefined && expectedItemKey !== row.itemKey) {
            return true;
        }
    }

    return false;
}

export async function reorderSessionPinsInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    request: ReorderSessionOrganizationRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<
    | ReorderSessionOrganizationResponse
    | { readonly error: "invalid-session-organization-order" }
> {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
    const valid = await validateSessionOrganizationSessionOrderItems({
        accountId: params.accountId,
        entries: params.request.entries,
        reader: tx,
        authentication: params.authentication,
    });
    if (!valid) {
        return { error: "invalid-session-organization-order" };
    }

    const reorderedEntries: ReorderSessionOrganizationRequest["entries"] = [];
    const uniqueSessionIds = [...new Set(params.request.entries.map((entry) => entry.itemKey))];
    const pinnedSortKeys = new Map<string, string | null>();
    for (const ids of portableQueryChunks({ values: uniqueSessionIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const existingPins = await tx.sessionPin.findMany({
            where: {
                accountId: params.accountId,
                sessionId: { in: [...ids] },
                OR: [{ listPinned: true }, { railPinned: true }],
            },
            select: { sessionId: true, sortKey: true },
        });
        for (const pin of existingPins) {
            pinnedSortKeys.set(pin.sessionId, pin.sortKey);
        }
    }

    const desiredEntries: ReorderSessionOrganizationRequest["entries"] = [];
    const changedSortKeyBySessionId = new Map<string, string>();
    for (const entry of params.request.entries) {
        // Ordering cannot mint membership, including after a last-unpin commits.
        if (!pinnedSortKeys.has(entry.itemKey)) continue;
        desiredEntries.push(entry);
        const currentSortKey = pinnedSortKeys.get(entry.itemKey);
        if (currentSortKey !== entry.sortKey) {
            changedSortKeyBySessionId.set(entry.itemKey, entry.sortKey);
            pinnedSortKeys.set(entry.itemKey, entry.sortKey);
        }
    }
    const changedUpdates = [...changedSortKeyBySessionId.entries()].map(([sessionId, sortKey]) => ({ sessionId, sortKey }));
    const rejectedSessionIds = new Set<string>();
    if (changedUpdates.length > 1 && typeof (tx as { $executeRaw?: unknown }).$executeRaw === "function") {
        const { sql, identifier } = storageSql();
        const table = identifier("SessionPin");
        const sessionIdCol = identifier("sessionId");
        const sortKeyCol = identifier("sortKey");
        const updatedAtCol = identifier("updatedAt");
        const accountIdCol = identifier("accountId");
        const listPinnedCol = identifier("listPinned");
        const railPinnedCol = identifier("railPinned");
        const now = new Date();
        for (const chunk of portableQueryChunks({ values: changedUpdates, bindingsPerValue: 3, fixedBindings: 5 })) {
            const sortKeyCases = sql.join(
                chunk.map(({ sessionId, sortKey }) => sql.sql`WHEN ${sessionId} THEN ${sortKey}`),
                " ",
            );
            const sessionIdList = sql.join(chunk.map(({ sessionId }) => sql.sql`${sessionId}`));
            const updatedCount = await tx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${sortKeyCol} = CASE ${sessionIdCol} ${sortKeyCases} ELSE ${sortKeyCol} END,
                    ${updatedAtCol} = ${now}
                WHERE ${accountIdCol} = ${params.accountId}
                    AND ${sessionIdCol} IN (${sessionIdList})
                    AND (${listPinnedCol} = ${true} OR ${railPinnedCol} = ${true})
            `);
            if (updatedCount !== chunk.length) {
                // Defensive fallback if an external anomaly removed a pin within the chunk.
                for (const { sessionId, sortKey } of chunk) {
                    const fallback = await tx.sessionPin.updateMany({
                        where: {
                            accountId: params.accountId,
                            sessionId,
                            OR: [{ listPinned: true }, { railPinned: true }],
                        },
                        data: { sortKey },
                    });
                    if (fallback.count === 0) rejectedSessionIds.add(sessionId);
                }
            }
        }
    } else {
        for (const { sessionId, sortKey } of changedUpdates) {
            const updated = await tx.sessionPin.updateMany({
                where: {
                    accountId: params.accountId,
                    sessionId,
                    OR: [{ listPinned: true }, { railPinned: true }],
                },
                data: { sortKey },
            });
            if (updated.count === 0) rejectedSessionIds.add(sessionId);
        }
    }
    for (const entry of desiredEntries) {
        if (!rejectedSessionIds.has(entry.itemKey)) {
            reorderedEntries.push(entry);
        }
    }

    if (reorderedEntries.length > 0) {
        await markSessionOrganizationChanged(tx, {
            accountId: params.accountId,
            scope: "pins",
            sessionIds: reorderedEntries.map((entry) => entry.itemKey),
        });
    }

    return {
        orderEntries: reorderedEntries.map((entry) => ({
            scopeKind: params.request.scopeKind,
            scopeKey: params.request.scopeKey,
            itemKind: entry.itemKind,
            itemKey: entry.itemKey,
            sortKey: entry.sortKey,
        })),
    };
}

export async function reorderSessionPins(params: Readonly<{
    accountId: string;
    request: ReorderSessionOrganizationRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<
    | ReorderSessionOrganizationResponse
    | { readonly error: "invalid-session-organization-order" }
> {
    return await inTx(async (tx) => await reorderSessionPinsInTx(tx, params), { isolationLevel: "ReadCommitted" });
}

type SessionOrganizationOrderWrite = Readonly<{
    accountId: string;
    request: ReorderSessionOrganizationRequest;
    authentication: SessionAccessAuthentication;
}>;

async function writeSessionOrganizationOrderInTx(
    tx: SessionOrganizationTx,
    params: SessionOrganizationOrderWrite,
    mode: "replace" | "insert-missing",
) {
    const valid = await validateSessionOrganizationOrderRequest({
        accountId: params.accountId,
        request: params.request,
        reader: tx,
        authentication: params.authentication,
    });
    if (!valid) {
        return { error: "invalid-session-organization-order" };
    }

    const { accountId, request: { scopeKind, scopeKey, entries } } = params;
    const scopeHash = hashSessionOrganizationKey(scopeKey);
    const where = { accountId, scopeKind, scopeHash };
    // Sequential upserts used the last sort key for repeated items. Preserve that order contract.
    const replacement = new Map(entries.map(({ itemKind, itemKey, sortKey }) => {
        const itemHash = hashSessionOrganizationKey(itemKey);
        const key: string = `${itemKind}\u0000${itemHash}`;
        return [key, { ...where, scopeKey, itemKind, itemKey, itemHash, sortKey }] as const;
    }));
    const rows = await tx.sessionOrganizationOrderEntry.findMany({
        where,
        select: { scopeKey: true, itemKind: true, itemKey: true, itemHash: true },
    });
    if (hasSessionOrganizationOrderHashCollision({
        scopeKey,
        rows,
        itemKeysByHash: new Map([...replacement].map(([key, row]) => [key, row.itemKey])),
    })) {
        return { error: "invalid-session-organization-order" };
    }

    if (mode === "replace") {
        // Explicit reorder owns the complete scope.
        await tx.sessionOrganizationOrderEntry.deleteMany({ where });
    } else {
        for (const row of rows) {
            replacement.delete(`${row.itemKind}\u0000${row.itemHash}`);
        }
        if (replacement.size === 0) return { orderEntries: [] };
    }

    const writtenRows = [...replacement.values()];
    for (const batch of portableQueryChunks({
        values: writtenRows,
        bindingsPerValue: 11,
        fixedBindings: 1,
    })) {
        await tx.sessionOrganizationOrderEntry.createMany({ data: [...batch] });
    }

    const orderEntries = writtenRows.sort((left, right) =>
        left.sortKey < right.sortKey ? -1 : left.sortKey > right.sortKey ? 1 : 0,
    );

    await markSessionOrganizationChanged(tx, {
        accountId: params.accountId,
        scope: "order",
        scopeKeys: [params.request.scopeKey],
    });

    return { orderEntries: orderEntries.map(mapSessionOrganizationOrderEntry) };
}

/** Import is already inside the Account's mutation admission. */
export async function insertMissingSessionOrganizationOrderInTx(tx: SessionOrganizationTx, params: SessionOrganizationOrderWrite) {
    return await writeSessionOrganizationOrderInTx(tx, params, "insert-missing");
}

export async function reorderSessionOrganizationInTx(tx: SessionOrganizationTx, params: SessionOrganizationOrderWrite) {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
    return await writeSessionOrganizationOrderInTx(tx, params, "replace");
}

export async function reorderSessionOrganization(params: Readonly<{
    accountId: string;
    request: ReorderSessionOrganizationRequest;
    authentication: SessionAccessAuthentication;
}>) {
    return await inTx(async (tx) => await reorderSessionOrganizationInTx(tx, params), { isolationLevel: "ReadCommitted" });
}
