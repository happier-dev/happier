import { createHash, randomUUID } from "node:crypto";
import { PluginManifestV2Schema } from "@happier-dev/protocol";
import { expect } from "vitest";

import { createPluginAvailabilityOperations } from "@/app/plugins/availability/operations";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";

import { pagePluginCollectionCandidatePreparationSource, stagePluginCollectionCandidatePreparation } from "./candidatePreparation";
import { mutatePluginCollection } from "./mutation";

const authentication = createPresentUserSessionAccessAuthentication();
const fields = ["status", "owner"] as const;

/** One Account whose plugin changes its Collection layout through the real claim, staging and promotion. */
export async function createCollectionLayoutChangeFixture(
    quotaByLayout: Readonly<Partial<Record<number, { maxRowEncodedBytes: number; maxCollectionEncodedBytes?: number }>>> = {},
) {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
    const pluginId = `example.layout-${randomUUID()}`;
    const operations = createPluginAvailabilityOperations();
    /** Each layout narrows a field, so it needs a real migration; `build` changes only the plugin around it. */
    const manifest = (layout: number, build = "first") => {
        const quota = quotaByLayout[layout];
        return PluginManifestV2Schema.parse({ schemaVersion: 2, id: pluginId,
            version: `${layout}.0.0`, displayName: build, engines: { happier: "^1.0.0" }, runtime: { apiVersion: 1 },
            contributes: { accountCollections: [{ id: "items", schemaVersion: layout, rowIdField: "id",
                schema: { type: "object", properties: { id: { type: "string", maxLength: 256 }, title: { type: "string", maxLength: 1000 - layout },
                    ...Object.fromEntries(fields.map(field => [field, { type: "string", maxLength: 64 }])) },
                    required: ["id", ...fields], additionalProperties: false },
                serverReadable: [...fields], relations: [],
                ...(quota ? { quota } : {}),
                indexes: fields.map(field => ({ id: `by-${field}`, fields: [{ field, direction: "asc" }] })),
                ...(layout > 1 ? { readableSchemaVersions: [layout - 1],
                    migrations: [{ id: `to-${layout}`, fromSchemaVersion: layout - 1, toSchemaVersion: layout }] } : {}) }] } });
    };
    const currentRef = async () => {
        const intent = await db.accountPluginIntent.findUniqueOrThrow({ where: { accountId_pluginId: { accountId, pluginId } } });
        return (intent.writableCollections as { schemaVersion: number; contractDigest: string }[])[0]!;
    };
    const put = (rowId: string, expectedRevision: number | "absent", status: string, title = "t") => ({ kind: "put" as const, rowId,
        ...(expectedRevision === "absent" ? { expectedRevision, expectedAbsenceEpoch: 0 } : { expectedRevision }),
        content: { t: "plain" as const, v: { title } }, projection: { status, owner: rowId } });
    const write = async (writes: readonly (ReturnType<typeof put> | { kind: "delete"; rowId: string; expectedRevision: number })[]) => {
        const { schemaVersion, contractDigest } = await currentRef();
        return await mutatePluginCollection({ accountId, authentication, request: { pluginId, collectionId: "items",
            writerContext: { schemaVersion, contractDigest }, operations: [...writes] } });
    };
    const seed = async (rows: number) => {
        await operations.claimCollectionWriters({ accountId, input: { manifest: manifest(1) } });
        for (let start = 0; start < rows; start += 100) {
            const result = await write(Array.from({ length: Math.min(100, rows - start) }, (_, index) =>
                put(`row-${start + index}`, "absent", index % 2 ? "open" : "closed")));
            expect(result).toMatchObject({ status: "updated" });
        }
    };
    const stage = async (layout: number, build?: string) => {
        const prepared = await operations.claimCollectionWriters({ accountId, input: { manifest: manifest(layout, build), prepare: true } });
        const { binding } = prepared.preparation![0]!;
        let cursor: string | undefined;
        let staged = 0;
        do {
            const page = await pagePluginCollectionCandidatePreparationSource({ accountId, request: { binding, limit: 100, ...(cursor ? { cursor } : {}) } });
            const items = page.rows.filter(row => !row.alreadyStaged).map(row => ({ source: { rowId: row.rowId, revision: row.revision },
                target: { content: row.content, projection: row.projection } }));
            if (items.length > 0) await stagePluginCollectionCandidatePreparation({ accountId, request: { binding, items } });
            staged += items.length;
            cursor = page.nextCursor;
        } while (cursor);
        return staged;
    };
    const promote = (layout: number, build?: string) => operations.claimCollectionWriters({ accountId, input: { manifest: manifest(layout, build) } });
    const stored = async () => ({
        layouts: await db.pluginCollectionIndexState.count({ where: { accountId } }) / fields.length,
        entries: await db.pluginCollectionIndexEntry.count({ where: { indexState: { accountId } } }),
        staged: await db.pluginCollectionCandidatePreparationStage.count({ where: { accountId } }),
    });
    const close = async () => {
        await db.accountChange.deleteMany({ where: { accountId } });
        await db.account.delete({ where: { id: accountId } });
        await db.pluginCollectionContract.deleteMany({ where: { pluginId } });
    };
    return { accountId, pluginId, operations, manifest, put, write, seed, stage, promote, stored, close, indexes: fields.length };
}

/** A promotion keeps one index per Collection and reads it once, however many layouts came before. */
export async function expectPromotionKeepsOnlyTheCurrentIndex(): Promise<void> {
    const fixture = await createCollectionLayoutChangeFixture();
    const rows = 220;
    try {
        await fixture.seed(rows);
        const promotions: { entriesRead: number; stateReads: number }[] = [];
        for (const layout of [2, 3, 4]) {
            await fixture.stage(layout);
            const reads = { entriesRead: 0, stateReads: 0 };
            const stop = observePrismaRequests(db, { after(request, result) {
                if (request.action !== "findMany") return;
                if (request.model === "PluginCollectionIndexEntry") reads.entriesRead += (result as unknown[]).length;
                if (request.model === "PluginCollectionIndexState") reads.stateReads++;
            } });
            try { await fixture.promote(layout); } finally { stop(); }
            promotions.push(reads);
            expect(await fixture.stored()).toEqual({ layouts: 1, entries: rows * fixture.indexes, staged: 0 });
        }
        for (const { entriesRead } of promotions) expect(entriesRead).toBe(rows * fixture.indexes);
        expect(new Set(promotions.map(({ stateReads }) => stateReads)).size).toBe(1);
        expect(promotions[0]!.stateReads, "index states are read per promotion, not per batch").toBeLessThan(8);
        const changed = await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId: fixture.accountId, rowId: "row-0" } });
        expect(await fixture.write([fixture.put("row-0", changed.revision, "after"), fixture.put("row-new", "absent", "after")]))
            .toMatchObject({ status: "updated" });
    } finally { await fixture.close(); }
}

/** Two builds that change to the same layout continue one preparation; copies staged per build before that never block it. */
export async function expectBuildsShareOneStagedCopy(): Promise<void> {
    const fixture = await createCollectionLayoutChangeFixture();
    const rows = 120;
    try {
        await fixture.seed(rows);
        expect(await fixture.stage(2, "first")).toBe(rows);
        expect(await fixture.stage(2, "second")).toBe(0);
        expect(await fixture.stored()).toMatchObject({ staged: rows });
        const copies = await db.pluginCollectionCandidatePreparationStage.findMany({ where: { accountId: fixture.accountId } });
        for (let start = 0; start < rows; start += 40) await db.pluginCollectionCandidatePreparationStage.createMany({
            data: copies.slice(start, start + 40).map(({ id: _id, targetContentEnvelope, targetProjection, ...copy }) => ({ ...copy,
                candidateIdentity: createHash("sha256").update("staged-per-build").digest("base64url"),
                targetContentEnvelope: targetContentEnvelope as object, targetProjection: targetProjection as object })) });
        const promoted = await fixture.promote(2, "second");
        expect(promoted.intent.writableCollections).toMatchObject([{ schemaVersion: 2 }]);
        expect(await fixture.stored()).toEqual({ layouts: 1, entries: rows * fixture.indexes, staged: 0 });
    } finally { await fixture.close(); }
}

/** What a promotion stores for a row is what an ordinary write of the same content stores. */
export async function expectPromotedRowsMatchOrdinaryWrites(): Promise<void> {
    const fixture = await createCollectionLayoutChangeFixture();
    const rows = 130;
    const snapshot = async () => ({
        projections: (await db.pluginCollectionProjection.findMany({ where: { accountId: fixture.accountId },
            select: { rowId: true, fieldId: true, typedEncodedValue: true, pluginId: true, collectionId: true } }))
            .map(row => JSON.stringify(Object.entries(row).sort())).sort(),
        entries: (await db.pluginCollectionIndexEntry.findMany({ where: { indexState: { accountId: fixture.accountId } },
            select: { rowId: true, encodedSortKey: true, indexState: { select: { indexId: true } } } }))
            .map(row => `${row.indexState.indexId} ${row.rowId} ${Buffer.from(row.encodedSortKey).toString("hex")}`).sort(),
    });
    try {
        await fixture.seed(rows);
        await fixture.stage(2);
        const started = Date.now();
        await fixture.promote(2);
        const promoted = await snapshot();
        expect(promoted.projections).toHaveLength(rows * fixture.indexes);
        expect(promoted.entries).toHaveLength(rows * fixture.indexes);
        const stamps = await db.pluginCollectionProjection.findFirstOrThrow({ where: { accountId: fixture.accountId }, select: { createdAt: true, updatedAt: true } });
        for (const stamp of [stamps.createdAt, stamps.updatedAt]) expect(Math.abs(stamp.getTime() - started)).toBeLessThan(120_000);
        const current = await db.pluginCollectionRow.findMany({ where: { accountId: fixture.accountId }, orderBy: { rowId: "asc" }, select: { rowId: true, revision: true } });
        for (let start = 0; start < rows; start += 100) {
            expect(await fixture.write(current.slice(start, start + 100).map(row =>
                fixture.put(row.rowId, row.revision, Number(row.rowId.slice(4)) % 2 ? "open" : "closed")))).toMatchObject({ status: "updated" });
        }
        expect(await snapshot()).toEqual(promoted);
    } finally { await fixture.close(); }
}

export const candidateRowQuotaCases = [
    { name: "stages and promotes a sole replacement within its raised limit", sourceLimit: 600, targetLimit: 950,
        sourceCollectionLimit: 650, sourceTitles: [100], targetTitles: [650] },
    { name: "stages two shrinking replacements separately and promotes both", sourceLimit: 1100, targetLimit: 500,
        sourceTitles: [700, 700], targetTitles: [100, 100] },
    { name: "refuses a staged row above its own target limit", sourceLimit: 1100, targetLimit: 950,
        sourceTitles: [100], targetTitles: [950], refusal: { dimension: "maxRowEncodedBytes", effectiveMaximum: 950 } },
    { name: "retains the Collection limit of a contract with a surviving row", sourceLimit: 1100, targetLimit: 950,
        sourceCollectionLimit: 850, sourceTitles: [100, 100], targetTitles: [700],
        refusal: { dimension: "maxCollectionEncodedBytes", effectiveMaximum: 850 } },
] as const;

export async function expectCandidateRowQuota(input: typeof candidateRowQuotaCases[number]): Promise<void> {
    const fixture = await createCollectionLayoutChangeFixture({
        1: { maxRowEncodedBytes: input.sourceLimit,
            ...("sourceCollectionLimit" in input ? { maxCollectionEncodedBytes: input.sourceCollectionLimit } : {}) },
        2: { maxRowEncodedBytes: input.targetLimit },
    });
    try {
        await fixture.seed(0);
        await expect(fixture.write(input.sourceTitles.map((length, index) =>
            fixture.put(`row-${index}`, "absent", "open", "s".repeat(length))))).resolves.toMatchObject({ status: "updated" });
        const prepared = await fixture.operations.claimCollectionWriters({
            accountId: fixture.accountId, input: { manifest: fixture.manifest(2), prepare: true },
        });
        const { binding } = prepared.preparation![0]!;
        const { rows } = await pagePluginCollectionCandidatePreparationSource({
            accountId: fixture.accountId, request: { binding, limit: 100 },
        });

        for (const [index, length] of input.targetTitles.entries()) {
            const row = rows.find(({ rowId }) => rowId === `row-${index}`)!;
            const staged = stagePluginCollectionCandidatePreparation({ accountId: fixture.accountId, request: { binding, items: [{
                source: { rowId: row.rowId, revision: row.revision },
                target: { content: { t: "plain", v: { title: "t".repeat(length) } }, projection: row.projection },
            }] } });
            if ("refusal" in input) {
                await expect(staged).rejects.toMatchObject({ code: "collection_quota_incompatible", ...input.refusal });
                expect(await fixture.stored()).toMatchObject({ staged: 0 });
                return;
            }
            await expect(staged).resolves.toEqual({ results: [{ status: "staged" }] });
        }

        const promoted = await fixture.promote(2);
        expect(promoted.intent.writableCollections).toMatchObject([{ schemaVersion: 2 }]);
        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: fixture.accountId }, orderBy: { rowId: "asc" },
            select: { schemaVersion: true, contentEnvelope: true },
        })).resolves.toEqual(input.targetTitles.map(length => ({
            schemaVersion: 2, contentEnvelope: { t: "plain", v: { title: "t".repeat(length) } },
        })));
        expect(await fixture.stored()).toMatchObject({ staged: 0 });
    } finally { await fixture.close(); }
}
