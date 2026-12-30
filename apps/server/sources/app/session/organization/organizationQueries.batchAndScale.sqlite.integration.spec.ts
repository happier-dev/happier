import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } from "@happier-dev/protocol/sessions/organization/constants";
import { SessionOrganizationSnapshotRequestSchema } from "@happier-dev/protocol/sessions/organization/snapshot";

import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { hashSessionOrganizationKey } from "./hashKeys";
import { filterValidSessionOrganizationOrderEntries } from "./organizationOrderValidation";
import {
    fetchSessionOrganizationSnapshot,
    fetchSessionTagAssignmentsForAdmittedSessionsInTx,
} from "./organizationQueries";

describe("session organization scale (P2029) & snapshot deduplication contracts (SQLite)", () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-org-scale-dedupe-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: { HAPPIER_SQL_TELEMETRY: "1", HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1" },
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

    it("handles orderScopes=350 in fetchSessionOrganizationSnapshot without P2029 and preserves order", async () => {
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

    it("handles N=1,050 sessions in fetchSessionTagAssignmentsForAdmittedSessionsInTx without P2029", async () => {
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

    it("batches 1,050 selected Session folders and excludes unreadable Sessions from the snapshot", async () => {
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

        const selected = [...sessionIds, foreignSessionId];
        const assignments = [];
        for (let offset = 0; offset < selected.length; offset += SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS) {
            const snapshot = await fetchSessionOrganizationSnapshot({
                accountId: owner.id,
                request: SessionOrganizationSnapshotRequestSchema.parse({
                    assignmentSessionIds: selected.slice(offset, offset + SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS),
                }),
                authentication,
            });
            assignments.push(...snapshot.folderAssignments);
        }

        expect(assignments).toEqual([
            { sessionId: sessionIds[0]!, folderId: folder.id },
            { sessionId: sessionIds[1_049]!, folderId: folder.id },
        ]);
    });

    it("eliminates duplicate access evaluation and folder/tag re-reads in fetchSessionOrganizationSnapshot", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const activeFolder = await db.sessionOrganizationFolder.create({
            data: { accountId: owner.id, folderKey: "f-active", folderHash: hashSessionOrganizationKey("f-active"), parentHash: "" },
        });
        const archivedFolder = await db.sessionOrganizationFolder.create({
            data: { accountId: owner.id, folderKey: "f-archived", folderHash: hashSessionOrganizationKey("f-archived"), parentHash: "", archivedAt: new Date() },
        });
        const activeTag = await db.sessionOrganizationTag.create({
            data: { accountId: owner.id, tagKey: "t-active", tagHash: hashSessionOrganizationKey("t-active") },
        });
        const archivedTag = await db.sessionOrganizationTag.create({
            data: { accountId: owner.id, tagKey: "t-archived", tagHash: hashSessionOrganizationKey("t-archived"), archivedAt: new Date() },
        });
        const assignedSession = await db.session.create({
            data: { accountId: owner.id, tag: `assigned-${randomUUID()}`, metadata: "{}", agentState: null },
        });
        const unassignedSession = await db.session.create({
            data: { accountId: owner.id, tag: `unassigned-${randomUUID()}`, metadata: "{}", agentState: null },
        });
        await db.sessionFolderAssignment.create({
            data: { accountId: owner.id, sessionId: assignedSession.id, folderId: activeFolder.id },
        });

        await db.sessionOrganizationOrderEntry.createMany({
            data: [
                {
                    accountId: owner.id,
                    scopeKind: "folder",
                    scopeKey: activeFolder.id,
                    scopeHash: hashSessionOrganizationKey(activeFolder.id),
                    itemKind: "session",
                    itemKey: assignedSession.id,
                    itemHash: hashSessionOrganizationKey(assignedSession.id),
                    sortKey: "a",
                },
                {
                    accountId: owner.id,
                    scopeKind: "tag",
                    scopeKey: activeTag.id,
                    scopeHash: hashSessionOrganizationKey(activeTag.id),
                    itemKind: "session",
                    itemKey: unassignedSession.id,
                    itemHash: hashSessionOrganizationKey(unassignedSession.id),
                    sortKey: "b",
                },
                // Stale entries that MUST be filtered out:
                {
                    accountId: owner.id,
                    scopeKind: "folder",
                    scopeKey: archivedFolder.id,
                    scopeHash: hashSessionOrganizationKey(archivedFolder.id),
                    itemKind: "session",
                    itemKey: assignedSession.id,
                    itemHash: hashSessionOrganizationKey(assignedSession.id),
                    sortKey: "c",
                },
                {
                    accountId: owner.id,
                    scopeKind: "tag",
                    scopeKey: archivedTag.id,
                    scopeHash: hashSessionOrganizationKey(archivedTag.id),
                    itemKind: "session",
                    itemKey: assignedSession.id,
                    itemHash: hashSessionOrganizationKey(assignedSession.id),
                    sortKey: "d",
                },
                {
                    accountId: owner.id,
                    scopeKind: "group",
                    scopeKey: "root",
                    scopeHash: hashSessionOrganizationKey("root"),
                    itemKind: "session",
                    itemKey: "nonexistent-session",
                    itemHash: hashSessionOrganizationKey("nonexistent-session"),
                    sortKey: "e",
                },
            ],
        });

        const request = SessionOrganizationSnapshotRequestSchema.parse({
            includeFolders: true,
            includeTags: true,
            includeAllFolderAssignments: true,
            includeAllTagAssignments: true,
        });

        // Warm up SQLite read-snapshot client.
        await fetchSessionOrganizationSnapshot({ accountId: owner.id, request, authentication });

        const t0 = performance.now();
        const measured = await captureSqlTelemetry(() =>
            fetchSessionOrganizationSnapshot({ accountId: owner.id, request, authentication }),
        );
        const ms = performance.now() - t0;

        const countsByTable = new Map<string, number>();
        for (const fp of measured.summary?.sqlFingerprints ?? []) {
            if (!fp.table) continue;
            countsByTable.set(fp.table, (countsByTable.get(fp.table) ?? 0) + fp.count);
        }
        console.info("W37B_ORG_SNAPSHOT", JSON.stringify({
            sql: measured.summary?.sqlCount,
            orm: measured.summary?.ormCount,
            ms: Number(ms.toFixed(2)),
            tables: Object.fromEntries(countsByTable.entries()),
        }));

        expect(measured.result.orderEntries.map(e => e.sortKey).sort()).toEqual(["a", "b"]);
        // Zero duplicate folder/tag/access re-reads during order entry validation:
        expect(countsByTable.get("SessionOrganizationFolder") ?? 0).toBe(1);
        expect(countsByTable.get("SessionOrganizationTag") ?? 0).toBe(1);
        expect(countsByTable.get("TeamMembership") ?? 0).toBeLessThanOrEqual(1);
        expect(countsByTable.get("SessionGrant") ?? 0).toBeLessThanOrEqual(1);
        expect(countsByTable.get("SessionShare") ?? 0).toBeLessThanOrEqual(1);
        // Account is read once for encryption mode + once for buildSessionAccessWhere (never 3x).
        expect(countsByTable.get("Account") ?? 0).toBeLessThanOrEqual(2);

        // When includeFolders=false & includeTags=false, valid folder/tag order entries MUST STILL be preserved.
        const partialSnapshot = await fetchSessionOrganizationSnapshot({
            accountId: owner.id,
            request: SessionOrganizationSnapshotRequestSchema.parse({
                includeFolders: false,
                includeTags: false,
                includeLabels: false,
            }),
            authentication,
        });
        expect(partialSnapshot.orderEntries.map(e => e.sortKey).sort()).toEqual(["a", "b"]);
    });

    it("chunks standalone filterValidSessionOrganizationOrderEntries for N=1,050 session entries without P2029", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const sessionIds = Array.from({ length: 1_050 }, (_, i) => `sess-ord-${String(i).padStart(4, "0")}`);
        await db.session.createMany({
            data: sessionIds.map(id => ({
                id,
                accountId: owner.id,
                tag: `o-${id}`,
                metadata: "{}",
                agentState: null,
            })),
        });
        const entries = sessionIds.map((sessionId, idx) => ({
            scopeKind: "group",
            scopeKey: "root",
            itemKind: "session",
            itemKey: sessionId,
            sortKey: String(idx),
        }));

        const valid = await inReadSnapshot(tx =>
            filterValidSessionOrganizationOrderEntries({
                accountId: owner.id,
                entries,
                reader: tx,
                authentication,
            }),
        );
        expect(valid).toHaveLength(1_050);
    });
});
