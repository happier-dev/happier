import type { ReorderSessionOrganizationRequest, ReorderSessionOrganizationResponse } from '@happier-dev/protocol/sessions/organization/mutations';

import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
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

    for (const entry of params.request.entries) {
        // Ordering cannot mint membership, including after a last-unpin commits.
        if (!pinnedSortKeys.has(entry.itemKey)) continue;
        if (pinnedSortKeys.get(entry.itemKey) === entry.sortKey) {
            reorderedEntries.push(entry);
            continue;
        }
        const updated = await tx.sessionPin.updateMany({
            where: {
                accountId: params.accountId,
                sessionId: entry.itemKey,
                OR: [{ listPinned: true }, { railPinned: true }],
            },
            data: {
                sortKey: entry.sortKey,
            },
        });
        if (updated.count > 0) {
            pinnedSortKeys.set(entry.itemKey, entry.sortKey);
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

export async function reorderSessionOrganizationInTx(tx: SessionOrganizationTx, params: Readonly<{
    accountId: string;
    request: ReorderSessionOrganizationRequest;
    authentication: SessionAccessAuthentication;
}>) {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, params.accountId);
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
        return [`${itemKind}\u0000${itemHash}`, { ...where, scopeKey, itemKind, itemKey, itemHash, sortKey }] as const;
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

    // The existing Account mutation fence owns the complete replacement. Row IDs
    // are internal and readers address entries by the scope and item keys.
    await tx.sessionOrganizationOrderEntry.deleteMany({ where });
    if (replacement.size > 0) {
        await tx.sessionOrganizationOrderEntry.createMany({ data: [...replacement.values()] });
    }

    const orderEntries = await tx.sessionOrganizationOrderEntry.findMany({
        where,
        orderBy: { sortKey: "asc" },
        select: { scopeKind: true, scopeKey: true, itemKind: true, itemKey: true, sortKey: true },
    });
    if (orderEntries.some((entry) => entry.scopeKey !== params.request.scopeKey)) {
        return { error: "invalid-session-organization-order" };
    }

    await markSessionOrganizationChanged(tx, {
        accountId: params.accountId,
        scope: "order",
        scopeKeys: [params.request.scopeKey],
    });

    return { orderEntries: orderEntries.map(mapSessionOrganizationOrderEntry) };
}

export async function reorderSessionOrganization(params: Readonly<{
    accountId: string;
    request: ReorderSessionOrganizationRequest;
    authentication: SessionAccessAuthentication;
}>) {
    return await inTx(async (tx) => await reorderSessionOrganizationInTx(tx, params), { isolationLevel: "ReadCommitted" });
}
