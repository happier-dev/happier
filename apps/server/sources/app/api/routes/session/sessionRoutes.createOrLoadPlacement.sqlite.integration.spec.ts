import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { changesRoutes } from "../changes/changesRoutes";
import { sessionPendingRoutes } from "./pendingRoutes";
import { sessionRoutes } from "./sessionRoutes";

const plainOwnerMetadata = { t: "plain", v: { v: 1 } } as const;

describe("session create-or-load placement (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-create-placement-",
            initAuth: false,
            env: { HAPPIER_SQL_TELEMETRY: "1" },
        });
        // A running Server knows its identity since startup.
        await getOrCreateServerIdentityId();
    }, 600_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    beforeEach(() => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        });
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.sessionTagAssignment.deleteMany(),
            () => db.sessionFolderAssignment.deleteMany(),
            () => db.sessionOrganizationTag.deleteMany(),
            () => db.sessionOrganizationFolder.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function withApp(run: (app: FastifyInstance) => Promise<void>) {
        await withAuthenticatedTestApp(
            (app) => sessionRoutes(app),
            run,
        );
    }

    it.each([
        { nested: false, tagCount: 0, expectedSqlCount: 26 },
        { nested: true, tagCount: 0, expectedSqlCount: 26 },
        { nested: false, tagCount: 1, expectedSqlCount: 30 },
        { nested: false, tagCount: 50, expectedSqlCount: 30 },
    ])("creates a layout-v1 session with a folder (nested=$nested) and $tagCount tags in $expectedSqlCount SQL statements", async ({
        nested, tagCount, expectedSqlCount,
    }) => {
        const account = await db.account.create({
            data: { publicKey: "pk-create-placement", encryptionMode: "plain" },
            select: { id: true },
        });
        const parent = nested ? await db.sessionOrganizationFolder.create({
            data: { accountId: account.id, folderKey: "release", folderHash: "release-hash" },
        }) : null;
        const folder = await db.sessionOrganizationFolder.create({
            data: {
                accountId: account.id,
                folderKey: "folder-create-placement",
                folderHash: "folder-create-placement-hash",
                parentKey: parent?.folderKey ?? null,
                parentHash: parent?.folderHash ?? null,
            },
            select: { id: true },
        });
        const tags = await db.sessionOrganizationTag.createManyAndReturn({
            data: Array.from({ length: tagCount }, (_, index) => ({
                accountId: account.id,
                tagKey: `tag-create-placement-${index}`,
                tagHash: `tag-create-placement-hash-${index}`,
            })),
            select: { id: true },
        });
        const tagIds = tags.map(({ id }) => id).sort();

        // Open the SQLite reader before counting the request so connection setup isn't measured.
        await inReadSnapshot((tx) => tx.account.findUniqueOrThrow({ where: { id: account.id }, select: { id: true } }));

        await withApp(async (app) => {
            const writes: Array<Readonly<{ model: string; transactionId: string | undefined }>> = [];
            const stopObserving = observeSqliteRequests({ before: ({ model, action, transactionId }) => {
                if ((model === "Session" || model === "SessionFolderAssignment") && /^(create|update|upsert)/.test(action)) {
                    writes.push({ model, transactionId });
                }
            } });
            const { result: response, summary } = await captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    "x-happier-account-stored-content-protocol": "2",
                },
                payload: {
                    tag: "create-placement-session",
                    metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                    ownerMetadata: plainOwnerMetadata,
                    agentState: JSON.stringify({}),
                    dataEncryptionKey: null,
                    encryptionMode: "plain",
                    organizationPlacement: {
                        folderId: folder.id,
                        tagIds,
                    },
                },
            })).finally(stopObserving);

            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({
                created: true,
                organizationPlacement: {
                    folderId: folder.id,
                    tagIds,
                },
            });

            const session = await db.session.findUniqueOrThrow({
                where: { accountId_tag: { accountId: account.id, tag: "create-placement-session" } },
                select: { id: true },
            });
            await expect(db.sessionFolderAssignment.findUniqueOrThrow({
                where: { accountId_sessionId: { accountId: account.id, sessionId: session.id } },
                select: { folderId: true },
            })).resolves.toEqual({ folderId: folder.id });
            await expect(db.sessionTagAssignment.findMany({
                where: { accountId: account.id, sessionId: session.id },
                select: { tagId: true },
                orderBy: { tagId: "asc" },
            })).resolves.toEqual(tagIds.map((tagId) => ({ tagId })));
            expect(summary?.sqlCount).toBe(expectedSqlCount);
            const sessionBirth = writes.find(write => write.model === "Session");
            expect(sessionBirth?.transactionId).toBeTypeOf("string");
            expect(writes.filter(write => write.model === "SessionFolderAssignment"))
                .toEqual([{ model: "SessionFolderAssignment", transactionId: sessionBirth?.transactionId }]);
        });
    });

    it("keeps the original placement visible in the account feed after input is queued on a rejoined Session", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-create-placement-rejoin", encryptionMode: "plain" },
            select: { id: true },
        });
        const [originalFolder, laterFolder] = await Promise.all([
            db.sessionOrganizationFolder.create({
                data: {
                    accountId: account.id,
                    folderKey: "folder-create-placement-original",
                    folderHash: "folder-create-placement-original-hash",
                },
                select: { id: true },
            }),
            db.sessionOrganizationFolder.create({
                data: {
                    accountId: account.id,
                    folderKey: "folder-create-placement-later",
                    folderHash: "folder-create-placement-later-hash",
                },
                select: { id: true },
            }),
        ]);

        await withAuthenticatedTestApp((app) => {
            sessionRoutes(app);
            sessionPendingRoutes(app);
            changesRoutes(app);
        }, async (app) => {
            const create = async (folderId: string) => await app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    "x-happier-account-stored-content-protocol": "2",
                },
                payload: {
                    tag: "create-placement-rejoin-session",
                    metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                    ownerMetadata: plainOwnerMetadata,
                    agentState: JSON.stringify({}),
                    dataEncryptionKey: null,
                    encryptionMode: "plain",
                    organizationPlacement: { folderId, tagIds: [] },
                },
            });

            const first = await create(originalFolder.id);
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json()).toMatchObject({
                created: true,
                organizationPlacement: { folderId: originalFolder.id, tagIds: [] },
            });

            const rejoined = await create(laterFolder.id);
            expect(rejoined.statusCode, rejoined.body).toBe(200);
            expect(rejoined.json()).toMatchObject({
                created: false,
                organizationPlacement: { folderId: originalFolder.id, tagIds: [] },
            });

            const sessionId = first.json().session.id;
            const headers = { "x-test-user-id": account.id, "x-happier-account-stored-content-protocol": "2" };
            const queued = await app.inject({
                method: "POST",
                url: `/v2/sessions/${sessionId}/pending`,
                headers,
                payload: {
                    localId: "first-input",
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: "First input" } } },
                    requestedAction: { v: 1, kind: "enqueue" },
                },
            });
            expect(queued.statusCode, queued.body).toBe(200);
            expect(queued.json()).toMatchObject({ didWrite: true, pendingCount: 1 });

            const feed = await app.inject({ url: "/v2/changes?after=0", headers });
            expect(feed.statusCode, feed.body).toBe(200);
            expect(feed.json().changes).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: "session", entityId: sessionId, hint: expect.objectContaining({ pendingCount: 1 }) }),
                expect.objectContaining({ hint: expect.objectContaining({
                    sessionOrganization: true,
                    scope: "folderAssignments",
                    sessionIds: [sessionId],
                    folderIds: [originalFolder.id],
                }) }),
            ]));
        });
    });

    it("settles concurrent layout-v1 placement creates as one create and one rejoin", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-create-placement-race", encryptionMode: "plain" },
            select: { id: true },
        });
        const [firstFolder, secondFolder] = await Promise.all([
            db.sessionOrganizationFolder.create({
                data: {
                    accountId: account.id,
                    folderKey: "folder-create-placement-race-first",
                    folderHash: "folder-create-placement-race-first-hash",
                },
                select: { id: true },
            }),
            db.sessionOrganizationFolder.create({
                data: {
                    accountId: account.id,
                    folderKey: "folder-create-placement-race-second",
                    folderHash: "folder-create-placement-race-second-hash",
                },
                select: { id: true },
            }),
        ]);

        await withApp(async (app) => {
            const create = async (folderId: string) => await app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    "x-happier-account-stored-content-protocol": "2",
                },
                payload: {
                    tag: "create-placement-race-session",
                    metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                    ownerMetadata: plainOwnerMetadata,
                    agentState: JSON.stringify({}),
                    dataEncryptionKey: null,
                    encryptionMode: "plain",
                    organizationPlacement: { folderId, tagIds: [] },
                },
            });

            const [first, second] = await Promise.all([
                create(firstFolder.id),
                create(secondFolder.id),
            ]);
            expect([first.statusCode, second.statusCode]).toEqual([200, 200]);

            const firstBody = first.json();
            const secondBody = second.json();
            expect(firstBody.session.id).toBe(secondBody.session.id);
            expect([firstBody.created, secondBody.created].sort()).toEqual([false, true]);
            expect(firstBody.organizationPlacement).toEqual(secondBody.organizationPlacement);

            const sessions = await db.session.findMany({
                where: { accountId: account.id, tag: "create-placement-race-session" },
                select: { id: true },
            });
            expect(sessions).toHaveLength(1);
            const assignment = await db.sessionFolderAssignment.findUniqueOrThrow({
                where: {
                    accountId_sessionId: {
                        accountId: account.id,
                        sessionId: sessions[0]!.id,
                    },
                },
                select: { folderId: true },
            });
            expect(firstBody.organizationPlacement).toEqual({
                folderId: assignment.folderId,
                tagIds: [],
            });
        });
    });

    it("rejects an invalid placement without creating a partial session", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-create-placement-invalid", encryptionMode: "plain" },
            select: { id: true },
        });

        await withApp(async (app) => {
            const response = await app.inject({
                method: "POST",
                url: "/v1/sessions",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    "x-happier-account-stored-content-protocol": "2",
                },
                payload: {
                    tag: "create-placement-invalid-session",
                    metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                    ownerMetadata: plainOwnerMetadata,
                    agentState: JSON.stringify({}),
                    dataEncryptionKey: null,
                    encryptionMode: "plain",
                    organizationPlacement: {
                        folderId: "missing-folder",
                        tagIds: [],
                    },
                },
            });

            expect(response.statusCode, response.body).toBe(400);
            expect(response.json()).toMatchObject({
                error: "invalid-params",
                code: "invalid-session-organization-placement",
            });
            await expect(db.session.count({
                where: { accountId: account.id, tag: "create-placement-invalid-session" },
            })).resolves.toBe(0);
        });
    });

    it("rejects foreign and archived folder or tag placement without creating a partial session", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-create-placement-account", encryptionMode: "plain" },
            select: { id: true },
        });
        const foreignAccount = await db.account.create({
            data: { publicKey: "pk-create-placement-foreign", encryptionMode: "plain" },
            select: { id: true },
        });
        const [foreignFolder, archivedFolder, foreignTag, archivedTag] = await Promise.all([
            db.sessionOrganizationFolder.create({
                data: {
                    accountId: foreignAccount.id,
                    folderKey: "folder-create-placement-foreign",
                    folderHash: "folder-create-placement-foreign-hash",
                },
                select: { id: true },
            }),
            db.sessionOrganizationFolder.create({
                data: {
                    accountId: account.id,
                    folderKey: "folder-create-placement-archived",
                    folderHash: "folder-create-placement-archived-hash",
                    archivedAt: new Date(),
                },
                select: { id: true },
            }),
            db.sessionOrganizationTag.create({
                data: {
                    accountId: foreignAccount.id,
                    tagKey: "tag-create-placement-foreign",
                    tagHash: "tag-create-placement-foreign-hash",
                },
                select: { id: true },
            }),
            db.sessionOrganizationTag.create({
                data: {
                    accountId: account.id,
                    tagKey: "tag-create-placement-archived",
                    tagHash: "tag-create-placement-archived-hash",
                    archivedAt: new Date(),
                },
                select: { id: true },
            }),
        ]);

        const invalidPlacements = [
            {
                label: "foreign-folder",
                organizationPlacement: { folderId: foreignFolder.id, tagIds: [] },
            },
            {
                label: "archived-folder",
                organizationPlacement: { folderId: archivedFolder.id, tagIds: [] },
            },
            {
                label: "foreign-tag",
                organizationPlacement: { folderId: null, tagIds: [foreignTag.id] },
            },
            {
                label: "archived-tag",
                organizationPlacement: { folderId: null, tagIds: [archivedTag.id] },
            },
        ] as const;

        await withApp(async (app) => {
            for (const invalid of invalidPlacements) {
                const tag = `create-placement-${invalid.label}`;
                const response = await app.inject({
                    method: "POST",
                    url: "/v1/sessions",
                    headers: {
                        "content-type": "application/json",
                        "x-test-user-id": account.id,
                        "x-happier-account-stored-content-protocol": "2",
                    },
                    payload: {
                        tag,
                        metadataLayoutVersion: 1,
                        sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                        ownerMetadata: plainOwnerMetadata,
                        agentState: JSON.stringify({}),
                        dataEncryptionKey: null,
                        encryptionMode: "plain",
                        organizationPlacement: invalid.organizationPlacement,
                    },
                });

                expect(response.statusCode, `${invalid.label}: ${response.body}`).toBe(400);
                expect(response.json()).toMatchObject({
                    error: "invalid-params",
                    code: "invalid-session-organization-placement",
                });
                await expect(db.session.count({
                    where: { accountId: account.id, tag },
                })).resolves.toBe(0);
            }
        });
    });
});
