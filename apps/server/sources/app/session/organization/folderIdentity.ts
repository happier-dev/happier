import { SESSION_FOLDER_MAX_DEPTH } from '@happier-dev/protocol/sessions/folders/folderSettings';

import type { SessionOrganizationTx } from "./types";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { hashSessionOrganizationKey } from "./hashKeys";

export interface ActiveSessionOrganizationFolderRef {
    readonly id: string;
    readonly folderKey: string;
    readonly parentKey: string | null;
}

interface ActiveSessionOrganizationFolderTreeRow {
    readonly folderKey: string;
    readonly parentKey: string | null;
}

export async function findActiveSessionOrganizationFoldersById(params: Readonly<{
    tx: SessionOrganizationTx;
    accountId: string;
    folderIds: readonly string[];
}>): Promise<ActiveSessionOrganizationFolderRef[]> {
    const folderIds = Array.from(new Set(params.folderIds.filter((folderId) => folderId.length > 0)));
    if (folderIds.length === 0) return [];

    const results: ActiveSessionOrganizationFolderRef[] = [];
    for (const chunk of portableQueryChunks({ values: folderIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await params.tx.sessionOrganizationFolder.findMany({
            where: {
                accountId: params.accountId,
                id: { in: [...chunk] },
                archivedAt: null,
            },
            select: {
                id: true,
                folderKey: true,
                parentKey: true,
            },
        });
        results.push(...rows);
    }
    return results;
}

export async function resolveActiveSessionOrganizationFolderById(params: Readonly<{
    tx: SessionOrganizationTx;
    accountId: string;
    folderId: string;
}>): Promise<ActiveSessionOrganizationFolderRef | null> {
    const folders = await findActiveSessionOrganizationFoldersById({
        tx: params.tx,
        accountId: params.accountId,
        folderIds: [params.folderId],
    });
    return folders[0] ?? null;
}

export async function resolveActiveSessionOrganizationParentFolder(params: Readonly<{
    tx: SessionOrganizationTx;
    accountId: string;
    parentFolderId: string | null;
    parentFolderKey: string | null;
}>): Promise<ActiveSessionOrganizationFolderRef | null | { error: "invalid-parent-folder" }> {
    if (params.parentFolderId === null && params.parentFolderKey === null) {
        return null;
    }
    if (params.parentFolderId === null || params.parentFolderKey === null) {
        return { error: "invalid-parent-folder" };
    }

    const parent = await resolveActiveSessionOrganizationFolderById({
        tx: params.tx,
        accountId: params.accountId,
        folderId: params.parentFolderId,
    });
    if (!parent || parent.folderKey !== params.parentFolderKey) {
        return { error: "invalid-parent-folder" };
    }
    return parent;
}

export async function findActiveSessionOrganizationFoldersByKey(params: Readonly<{
    tx: SessionOrganizationTx;
    accountId: string;
    folderKeys: readonly string[];
}>): Promise<ReadonlyMap<string, ActiveSessionOrganizationFolderTreeRow>> {
    const folderKeys = new Set(params.folderKeys);
    const results = new Map<string, ActiveSessionOrganizationFolderTreeRow>();
    for (const chunk of portableQueryChunks({ values: [...folderKeys], bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await params.tx.sessionOrganizationFolder.findMany({
            where: {
                accountId: params.accountId,
                folderHash: { in: chunk.map(hashSessionOrganizationKey) },
                archivedAt: null,
            },
            select: { folderKey: true, parentKey: true },
        });
        for (const row of rows) {
            if (folderKeys.has(row.folderKey)) results.set(row.folderKey, row);
        }
    }
    return results;
}

export async function validateSessionOrganizationFolderParentChange(params: Readonly<{
    tx: SessionOrganizationTx;
    accountId: string;
    folderKey: string;
    parentFolderKey: string | null;
    /** The mutation owner already read this exact key for collision and limit handling. */
    existingFolder?: ActiveSessionOrganizationFolderTreeRow | null;
    /** The mutation owner already resolved the requested direct parent by id and key. */
    parentFolder?: ActiveSessionOrganizationFolderTreeRow | null;
}>): Promise<boolean> {
    if (params.parentFolderKey === null) return true;
    if (params.parentFolderKey === params.folderKey) return false;

    const findActiveByKey = async (folderKey: string) => {
        const folders = await findActiveSessionOrganizationFoldersByKey({
            tx: params.tx, accountId: params.accountId, folderKeys: [folderKey],
        });
        return folders.get(folderKey) ?? null;
    };
    const existingFolder = params.existingFolder === undefined
        ? await findActiveByKey(params.folderKey)
        : params.existingFolder;

    let ancestor = params.parentFolder ?? null;
    let ancestorKey: string | null = params.parentFolderKey;
    const seenAncestors = new Set<string>();
    while (ancestorKey !== null) {
        if (ancestorKey === params.folderKey) return false;
        if (seenAncestors.has(ancestorKey)) return false;
        seenAncestors.add(ancestorKey);
        if (seenAncestors.size >= SESSION_FOLDER_MAX_DEPTH) return false;
        if (!ancestor || ancestor.folderKey !== ancestorKey) ancestor = await findActiveByKey(ancestorKey);
        if (!ancestor) return false;
        ancestorKey = ancestor.parentKey;
    }

    const branchRootDepth = seenAncestors.size + 1;
    if (!existingFolder || existingFolder.parentKey === params.parentFolderKey) return true;

    const folders = await params.tx.sessionOrganizationFolder.findMany({
        where: { accountId: params.accountId, archivedAt: null },
        select: { folderKey: true, parentKey: true },
    }) as ActiveSessionOrganizationFolderTreeRow[];

    const childrenByParentKey = new Map<string, string[]>();
    for (const folder of folders) {
        if (folder.parentKey === null) continue;
        const children = childrenByParentKey.get(folder.parentKey);
        if (children) children.push(folder.folderKey);
        else childrenByParentKey.set(folder.parentKey, [folder.folderKey]);
    }
    const fits = (key: string, depth: number): boolean => depth <= SESSION_FOLDER_MAX_DEPTH
        && (childrenByParentKey.get(key) ?? []).every(child => fits(child, depth + 1));
    return fits(params.folderKey, branchRootDepth);
}
