import type { Prisma } from "@prisma/client";
import type { ReorderSessionOrganizationRequest } from '@happier-dev/protocol/sessions/organization/mutations';

import { buildSessionAccessWhere } from "@/app/session/access/sessionAccessWhere";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { createVisibleUnarchivedOrganizationSessionWhere } from "./sessionVisibility";
import type { SessionOrganizationTx } from "./types";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";

type OrderEntityReader = SessionOrganizationTx;

interface OrderEntryLike {
    readonly scopeKind: string;
    readonly scopeKey: string;
    readonly itemKind: string;
    readonly itemKey: string;
}

interface ActiveOrderEntitySets {
    readonly sessionIds: ReadonlySet<string>;
    readonly folderIds: ReadonlySet<string>;
    readonly tagIds: ReadonlySet<string>;
}

function unique(values: readonly string[]): string[] {
    return Array.from(new Set(values));
}

function collectServerOwnedOrderEntityIds(entries: readonly OrderEntryLike[]) {
    return {
        sessionIds: unique(entries
            .filter((entry) => entry.itemKind === "session")
            .map((entry) => entry.itemKey)),
        folderIds: unique(entries
            .flatMap((entry) => [
                ...(entry.scopeKind === "folder" ? [entry.scopeKey] : []),
                ...(entry.itemKind === "folder" ? [entry.itemKey] : []),
            ])),
        tagIds: unique(entries
            .flatMap((entry) => [
                ...(entry.scopeKind === "tag" ? [entry.scopeKey] : []),
                ...(entry.itemKind === "tag" ? [entry.itemKey] : []),
            ])),
    };
}

async function fetchActiveOrderEntitySets(params: Readonly<{
    accountId: string;
    entries: readonly OrderEntryLike[];
    reader: OrderEntityReader;
    authentication: SessionAccessAuthentication;
    sessionWhere?: Prisma.SessionWhereInput;
    knownReadableSessionIds?: ReadonlySet<string>;
    activeFolderIds?: ReadonlySet<string>;
    activeTagIds?: ReadonlySet<string>;
}>): Promise<ActiveOrderEntitySets> {
    const { sessionIds, folderIds, tagIds } = collectServerOwnedOrderEntityIds(params.entries);

    const activeSessionIds = new Set<string>();
    const missingSessionIds = params.knownReadableSessionIds
        ? sessionIds.filter((sessionId) => {
            if (params.knownReadableSessionIds!.has(sessionId)) {
                activeSessionIds.add(sessionId);
                return false;
            }
            return true;
        })
        : sessionIds;

    if (missingSessionIds.length > 0) {
        const sessionWhere = params.sessionWhere ?? await buildSessionAccessWhere({
            tx: params.reader,
            accountId: params.accountId,
            capability: 'readTranscript',
            mode: 'effective_access_v1',
            authentication: params.authentication,
        });
        for (const chunk of portableQueryChunks({
            values: missingSessionIds,
            bindingsPerValue: 1,
            fixedBindings: 150,
        })) {
            const sessions = await params.reader.session.findMany({
                where: {
                    AND: [{ id: { in: [...chunk] } }, sessionWhere],
                },
                select: { id: true },
            });
            for (const session of sessions) activeSessionIds.add(session.id);
        }
    }

    let activeFolderIds: ReadonlySet<string>;
    if (params.activeFolderIds) {
        activeFolderIds = params.activeFolderIds;
    } else {
        const foundFolderIds = new Set<string>();
        for (const chunk of portableQueryChunks({
            values: folderIds,
            bindingsPerValue: 1,
            fixedBindings: 102,
        })) {
            const folders = await params.reader.sessionOrganizationFolder.findMany({
                where: { accountId: params.accountId, id: { in: [...chunk] }, archivedAt: null },
                select: { id: true },
            });
            for (const folder of folders) foundFolderIds.add(folder.id);
        }
        activeFolderIds = foundFolderIds;
    }

    let activeTagIds: ReadonlySet<string>;
    if (params.activeTagIds) {
        activeTagIds = params.activeTagIds;
    } else {
        const foundTagIds = new Set<string>();
        for (const chunk of portableQueryChunks({
            values: tagIds,
            bindingsPerValue: 1,
            fixedBindings: 102,
        })) {
            const tags = await params.reader.sessionOrganizationTag.findMany({
                where: { accountId: params.accountId, id: { in: [...chunk] }, archivedAt: null },
                select: { id: true },
            });
            for (const tag of tags) foundTagIds.add(tag.id);
        }
        activeTagIds = foundTagIds;
    }

    return {
        sessionIds: activeSessionIds,
        folderIds: activeFolderIds,
        tagIds: activeTagIds,
    };
}

function isOrderEntryValidForActiveEntities(entry: OrderEntryLike, active: ActiveOrderEntitySets): boolean {
    if (entry.scopeKind === "pinned") return false;
    if (entry.scopeKind === "folder" && !active.folderIds.has(entry.scopeKey)) return false;
    if (entry.scopeKind === "tag" && !active.tagIds.has(entry.scopeKey)) return false;
    if (entry.itemKind === "session" && !active.sessionIds.has(entry.itemKey)) return false;
    if (entry.itemKind === "folder" && !active.folderIds.has(entry.itemKey)) return false;
    if (entry.itemKind === "tag" && !active.tagIds.has(entry.itemKey)) return false;
    return true;
}

export async function validateSessionOrganizationOrderRequest(params: Readonly<{
    accountId: string;
    reader: OrderEntityReader;
    request: ReorderSessionOrganizationRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<boolean> {
    const entries = params.request.entries.length > 0
        ? params.request.entries.map((entry) => ({
            scopeKind: params.request.scopeKind,
            scopeKey: params.request.scopeKey,
            itemKind: entry.itemKind,
            itemKey: entry.itemKey,
        }))
        : [{
            scopeKind: params.request.scopeKind,
            scopeKey: params.request.scopeKey,
            itemKind: "group" as const,
            itemKey: params.request.scopeKey,
        }];
    const active = await fetchActiveOrderEntitySets({
        accountId: params.accountId,
        entries,
        reader: params.reader,
        authentication: params.authentication,
    });
    return entries.every((entry) => isOrderEntryValidForActiveEntities(entry, active));
}

export async function validateSessionOrganizationSessionOrderItems(params: Readonly<{
    accountId: string;
    reader: OrderEntityReader;
    entries: ReorderSessionOrganizationRequest["entries"];
    authentication: SessionAccessAuthentication;
}>): Promise<boolean> {
    if (params.entries.some((entry) => entry.itemKind !== "session")) return false;

    const entries = params.entries.map((entry) => ({
        scopeKind: "group" as const,
        scopeKey: "session-order-validation",
        itemKind: entry.itemKind,
        itemKey: entry.itemKey,
    }));
    const sessionIds = unique(entries.map((entry) => entry.itemKey));
    const visibleUnarchivedSessionIds = new Set<string>();
    if (sessionIds.length > 0) {
        const visibleSessionWhere = await createVisibleUnarchivedOrganizationSessionWhere(
            params.reader,
            params.accountId,
            params.authentication,
        );
        for (const chunk of portableQueryChunks({
            values: sessionIds,
            bindingsPerValue: 1,
            fixedBindings: 150,
        })) {
            const sessions = await params.reader.session.findMany({
                where: {
                    id: { in: [...chunk] },
                    ...visibleSessionWhere,
                },
                select: { id: true },
            });
            for (const session of sessions) visibleUnarchivedSessionIds.add(session.id);
        }
    }
    return entries.every((entry) => visibleUnarchivedSessionIds.has(entry.itemKey));
}

export async function filterValidSessionOrganizationOrderEntries<T extends OrderEntryLike>(params: Readonly<{
    accountId: string;
    entries: readonly T[];
    reader: OrderEntityReader;
    authentication: SessionAccessAuthentication;
    sessionWhere?: Prisma.SessionWhereInput;
    knownReadableSessionIds?: ReadonlySet<string>;
    activeFolderIds?: ReadonlySet<string>;
    activeTagIds?: ReadonlySet<string>;
}>): Promise<T[]> {
    if (params.entries.length === 0) return [];

    const active = await fetchActiveOrderEntitySets({
        accountId: params.accountId,
        entries: params.entries,
        reader: params.reader,
        authentication: params.authentication,
        sessionWhere: params.sessionWhere,
        knownReadableSessionIds: params.knownReadableSessionIds,
        activeFolderIds: params.activeFolderIds,
        activeTagIds: params.activeTagIds,
    });
    return params.entries.filter((entry) => isOrderEntryValidForActiveEntities(entry, active));
}
