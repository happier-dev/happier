import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SessionOrganizationSnapshotRequestSchema } from "@happier-dev/protocol/sessions/organization/snapshot";

import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { hashSessionOrganizationKey } from "./hashKeys";
import {
    fetchSessionFolderAssignmentsForSessions,
    fetchSessionOrganizationSnapshot,
    fetchSessionTagAssignmentsForAdmittedSessionsInTx,
} from "./organizationQueries";

describe("Session organization batch reads", () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-organization-batches-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.sessionOrganizationOrderEntry.deleteMany(),
            () => db.sessionFolderAssignment.deleteMany(),
            () => db.sessionTagAssignment.deleteMany(),
            () => db.sessionOrganizationFolder.deleteMany(),
            () => db.sessionOrganizationTag.deleteMany(),
            () => db.sessionPin.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("returns large exact order scopes in the snapshot", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const sessions = await Promise.all(
            Array.from({ length: 3 }, (_, i) =>
                db.session.create({
                    data: { accountId: owner.id, tag: `s-${i}-${randomUUID()}`, metadata: "{}", agentState: null },
                }),
            ),
        );

        const orderScopes = Array.from({ length: 350 }, (_, i) => ({
            scopeKind: "group" as const,
            scopeKey: `scope-${String(i).padStart(3, "0")}`,
        }));

        const targetScopeIndices = [0, 175, 349];
        await db.sessionOrganizationOrderEntry.createMany({
            data: targetScopeIndices.map((scopeIdx, idx) => ({
                accountId: owner.id,
                scopeKind: "group",
                scopeKey: orderScopes[scopeIdx]!.scopeKey,
                scopeHash: hashSessionOrganizationKey(orderScopes[scopeIdx]!.scopeKey),
                itemKind: "session",
                itemKey: sessions[idx]!.id,
                itemHash: hashSessionOrganizationKey(sessions[idx]!.id),
                sortKey: `a${idx}`,
            })),
        });

        const request = SessionOrganizationSnapshotRequestSchema.parse({ orderScopes });
        const snapshot = await fetchSessionOrganizationSnapshot({
            accountId: owner.id,
            request,
            authentication,
        });

        const expected = targetScopeIndices
            .map((scopeIdx, idx) => ({
                scopeKind: "group",
                scopeKey: orderScopes[scopeIdx]!.scopeKey,
                scopeHash: hashSessionOrganizationKey(orderScopes[scopeIdx]!.scopeKey),
                itemKind: "session",
                itemKey: sessions[idx]!.id,
                sortKey: `a${idx}`,
            }))
            .sort((a, b) => a.scopeHash.localeCompare(b.scopeHash) || a.sortKey.localeCompare(b.sortKey))
            .map(({ scopeKind, scopeKey, itemKind, itemKey, sortKey }) => ({
                scopeKind,
                scopeKey,
                itemKind,
                itemKey,
                sortKey,
            }));

        expect(snapshot.orderEntries).toEqual(expected);
    });

    it("returns tags for admitted Sessions across a large batch", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const sessionIds = Array.from({ length: 1_050 }, (_, i) => `sess-tag-${String(i).padStart(4, "0")}`);
        await db.session.createMany({
            data: sessionIds.map(id => ({
                id,
                accountId: owner.id,
                tag: `t-${id}`,
                metadata: "{}",
                agentState: null,
            })),
        });
        const tagA = await db.sessionOrganizationTag.create({
            data: { accountId: owner.id, tagKey: "tag-a", tagHash: hashSessionOrganizationKey("tag-a") },
        });
        const tagB = await db.sessionOrganizationTag.create({
            data: { accountId: owner.id, tagKey: "tag-b", tagHash: hashSessionOrganizationKey("tag-b") },
        });
        const sortedTags = [tagA.id, tagB.id].sort();
        await db.sessionTagAssignment.createMany({
            data: [
                { accountId: owner.id, sessionId: sessionIds[0]!, tagId: tagB.id },
                { accountId: owner.id, sessionId: sessionIds[0]!, tagId: tagA.id },
                { accountId: owner.id, sessionId: sessionIds[525]!, tagId: tagA.id },
                { accountId: owner.id, sessionId: sessionIds[1_049]!, tagId: tagB.id },
            ],
        });

        const result = await inReadSnapshot(tx =>
            fetchSessionTagAssignmentsForAdmittedSessionsInTx(tx, owner.id, [...sessionIds].reverse()),
        );

        expect(Array.from(result.keys())).toEqual([sessionIds[0]!, sessionIds[525]!, sessionIds[1_049]!]);
        expect(result.get(sessionIds[0]!)).toEqual(sortedTags);
        expect(result.get(sessionIds[525]!)).toEqual([tagA.id]);
        expect(result.get(sessionIds[1_049]!)).toEqual([tagB.id]);
    });

    it("returns folder assignments only for readable Sessions across a large batch", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const foreign = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const sessionIds = Array.from({ length: 1_050 }, (_, i) => `sess-fld-${String(i).padStart(4, "0")}`);
        const foreignSessionId = "sess-fld-foreign";
        await db.session.createMany({
            data: [
                ...sessionIds.map(id => ({
                    id,
                    accountId: owner.id,
                    tag: `f-${id}`,
                    metadata: "{}",
                    agentState: null,
                })),
                {
                    id: foreignSessionId,
                    accountId: foreign.id,
                    tag: `f-${foreignSessionId}`,
                    metadata: "{}",
                    agentState: null,
                },
            ],
        });
        const folder = await db.sessionOrganizationFolder.create({
            data: {
                accountId: owner.id,
                folderKey: "work",
                folderHash: hashSessionOrganizationKey("work"),
                parentHash: "",
            },
        });
        await db.sessionFolderAssignment.createMany({
            data: [
                { accountId: owner.id, sessionId: sessionIds[0]!, folderId: folder.id },
                { accountId: owner.id, sessionId: sessionIds[1_049]!, folderId: folder.id },
                { accountId: owner.id, sessionId: foreignSessionId, folderId: folder.id },
            ],
        });

        const rows = await fetchSessionFolderAssignmentsForSessions({
            accountId: owner.id,
            sessionIds: [...sessionIds, foreignSessionId],
            authentication,
        });

        expect(rows).toEqual([
            { sessionId: sessionIds[0]!, folderId: folder.id },
            { sessionId: sessionIds[1_049]!, folderId: folder.id },
        ]);
    });


    it.each(["folder", "tag"] as const)("combines a full Session and %s selector without duplicating assignments", async (kind) => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: "{}" },
        });
        const key = "selected";
        let selectedId: string;
        if (kind === "folder") {
            const folder = await db.sessionOrganizationFolder.create({
                data: { accountId: owner.id, folderKey: key, folderHash: hashSessionOrganizationKey(key), parentHash: "" },
            });
            selectedId = folder.id;
            await db.sessionFolderAssignment.create({ data: { accountId: owner.id, sessionId: session.id, folderId: folder.id } });
        } else {
            const tag = await db.sessionOrganizationTag.create({
                data: { accountId: owner.id, tagKey: key, tagHash: hashSessionOrganizationKey(key) },
            });
            selectedId = tag.id;
            await db.sessionTagAssignment.create({ data: { accountId: owner.id, sessionId: session.id, tagId: tag.id } });
        }
        const assignmentSessionIds = [session.id, ...Array.from({ length: 499 }, (_, index) => `session-${index}`)];
        const selectedIds = [selectedId, ...Array.from({ length: 499 }, (_, index) => `selector-${index}`)];
        const request = SessionOrganizationSnapshotRequestSchema.parse({
            assignmentSessionIds,
            ...(kind === "folder" ? { folderIds: selectedIds } : { tagIds: selectedIds }),
        });

        const snapshot = await fetchSessionOrganizationSnapshot({ accountId: owner.id, request, authentication });

        if (kind === "folder") expect(snapshot.folderAssignments).toEqual([{ sessionId: session.id, folderId: selectedId }]);
        else expect(snapshot.tagAssignments).toEqual([{ sessionId: session.id, tagIds: [selectedId] }]);
    });
});
