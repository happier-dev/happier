import { describe, expect, it } from "vitest";
import { SESSION_FOLDER_MAX_DEPTH } from "@happier-dev/protocol/sessions/folders/folderSettings";

import { hashSessionOrganizationKey } from "./hashKeys";
import { validateSessionOrganizationFolderParentChange } from "./folderIdentity";
import type { SessionOrganizationTx } from "./types";

type FolderRow = Readonly<{ folderKey: string; parentKey: string | null }>;

function createFolderTreeTx(rows: readonly FolderRow[]) {
    let keyedReads = 0;
    let inventoryReads = 0;
    const tx = {
        sessionOrganizationFolder: {
            findMany: async ({ where }: Readonly<{ where: Readonly<{ folderHash?: Readonly<{ in: readonly string[] }> }> }>) => {
                if (where.folderHash === undefined) {
                    inventoryReads += 1;
                    return rows;
                }
                keyedReads += 1;
                const hashes = where.folderHash.in;
                return rows.filter((row) => hashes.includes(hashSessionOrganizationKey(row.folderKey)));
            },
        },
    } as unknown as SessionOrganizationTx;
    return {
        tx,
        reads: () => ({ keyedReads, inventoryReads }),
    };
}

describe("session organization folder identity", () => {
    it("walks only the bounded parent chain when creating beneath a nested folder", async () => {
        const rows: FolderRow[] = [];
        for (let depth = 1; depth < SESSION_FOLDER_MAX_DEPTH; depth += 1) {
            rows.push({ folderKey: `level-${depth}`, parentKey: depth === 1 ? null : `level-${depth - 1}` });
        }
        rows.push(...Array.from({ length: 50 }, (_, index) => ({ folderKey: `unrelated-${index}`, parentKey: null })));
        const tree = createFolderTreeTx(rows);
        const parentFolder = rows.find(row => row.folderKey === `level-${SESSION_FOLDER_MAX_DEPTH - 1}`)!;

        await expect(validateSessionOrganizationFolderParentChange({
            tx: tree.tx,
            accountId: "account",
            folderKey: "new-child",
            parentFolderKey: `level-${SESSION_FOLDER_MAX_DEPTH - 1}`,
            parentFolder,
        })).resolves.toBe(true);

        expect(tree.reads()).toEqual({
            keyedReads: SESSION_FOLDER_MAX_DEPTH - 1,
            inventoryReads: 0,
        });
    });

    it("loads the active subtree only when an existing folder changes parent", async () => {
        const rows: FolderRow[] = [
            { folderKey: "root", parentKey: null },
            { folderKey: "unchanged", parentKey: "root" },
            { folderKey: "moved", parentKey: null },
            { folderKey: "child", parentKey: "moved" },
        ];
        const tree = createFolderTreeTx(rows);

        await expect(validateSessionOrganizationFolderParentChange({
            tx: tree.tx,
            accountId: "account",
            folderKey: "unchanged",
            parentFolderKey: "root",
        })).resolves.toBe(true);
        expect(tree.reads().inventoryReads).toBe(0);

        await expect(validateSessionOrganizationFolderParentChange({
            tx: tree.tx,
            accountId: "account",
            folderKey: "moved",
            parentFolderKey: "root",
        })).resolves.toBe(true);
        expect(tree.reads().inventoryReads).toBe(1);
    });
});
