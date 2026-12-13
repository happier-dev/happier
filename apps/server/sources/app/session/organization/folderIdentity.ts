import { SESSION_FOLDER_MAX_DEPTH } from '@happier-dev/protocol/sessions/folders/folderSettings';

import type { SessionOrganizationTx } from "./types";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

export interface ActiveSessionOrganizationFolderRef {
    readonly id: string;
    readonly folderKey: string;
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

export async function validateSessionOrganizationFolderParentChange(params: Readonly<{
    tx: SessionOrganizationTx;
    accountId: string;
    folderKey: string;
    parentFolderKey: string | null;
}>): Promise<boolean> {
    if (params.parentFolderKey === null) return true;
    if (params.parentFolderKey === params.folderKey) return false;

    const folders = await params.tx.sessionOrganizationFolder.findMany({
        where: { accountId: params.accountId, archivedAt: null },
        select: { folderKey: true, parentKey: true },
    }) as ActiveSessionOrganizationFolderTreeRow[];
    const foldersByKey = new Map(folders.map((folder) => [folder.folderKey, folder]));
    const existingFolder = foldersByKey.get(params.folderKey);

    let ancestorKey: string | null = params.parentFolderKey;
    const seenAncestors = new Set<string>();
    while (ancestorKey !== null) {
        if (ancestorKey === params.folderKey) return false;
        if (seenAncestors.has(ancestorKey)) return false;
        seenAncestors.add(ancestorKey);
        const ancestor = foldersByKey.get(ancestorKey);
        if (!ancestor) return false;
        ancestorKey = ancestor.parentKey;
    }

    const branchRootDepth = seenAncestors.size + 1;
    if (branchRootDepth > SESSION_FOLDER_MAX_DEPTH) return false;
    if (!existingFolder || existingFolder.parentKey === params.parentFolderKey) return true;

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
