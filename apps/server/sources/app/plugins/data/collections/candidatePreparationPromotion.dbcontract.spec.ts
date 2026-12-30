import { randomBytes, randomUUID } from "node:crypto";

import { candidateRowQuotaCases, expectBuildsShareOneStagedCopy, expectCandidateRowQuota, expectPromotedRowsMatchOrdinaryWrites, expectPromotionKeepsOnlyTheCurrentIndex } from "./collectionLayoutChange.testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readPluginsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { db, initDbMysql, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";

import { applyCandidatePromotionRowUpdatesSetwiseInTx } from "./candidatePreparationPromotion";

type ContractProvider = "postgres" | "mysql";

function provider(): ContractProvider {
    const value = String(process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? "postgres")
        .trim()
        .toLowerCase();
    if (value === "postgres" || value === "postgresql") return "postgres";
    if (value === "mysql") return "mysql";
    throw new Error(`Unsupported candidate-promotion contract provider: ${value}`);
}

async function seedPromotionRows(rowCount: number): Promise<Readonly<{
    accountId: string;
    source: Readonly<{ contractId: string; schemaVersion: number; contractDigest: string }>;
    target: Readonly<{ contractId: string; schemaVersion: number; contractDigest: string }>;
    candidateIdentity: string;
    rowCount: number;
}>> {
    const suffix = randomUUID();
    const accountId = `candidate-promotion-${suffix}`;
    const pluginId = `example.candidate-promotion.${suffix}`;
    const collectionId = "tasks";
    const sourceContract = await db.pluginCollectionContract.create({
        data: {
            pluginId,
            collectionId,
            schemaVersion: 1,
            contractDigest: randomBytes(32).toString("base64url"),
            normalizedSchema: {},
            indexes: [],
            relations: [],
            privacyProjection: {},
        },
    });
    const targetContract = await db.pluginCollectionContract.create({
        data: {
            pluginId,
            collectionId,
            schemaVersion: 2,
            contractDigest: randomBytes(32).toString("base64url"),
            normalizedSchema: {},
            indexes: [],
            relations: [],
            privacyProjection: {},
        },
    });
    await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: "plain" } });
    await db.pluginCollectionRow.createMany({
        data: Array.from({ length: rowCount }, (_, index) => ({
            accountId,
            pluginId,
            collectionId,
            rowId: `task-${index}`,
            schemaVersion: 1,
            revision: 1,
            contractId: sourceContract.id,
            contractDigest: sourceContract.contractDigest,
            contentEnvelope: { t: "plain", v: { value: index } },
        })),
    });
    const persistedRows = await db.pluginCollectionRow.findMany({
        where: { accountId },
        orderBy: { rowId: "asc" },
        select: { id: true, rowId: true },
    });
    const candidateIdentity = randomBytes(32).toString("base64url");
    const staged = persistedRows.map((row) => ({
        accountId,
        pluginId,
        collectionId,
        candidateIdentity,
        sourceRowDbId: row.id,
        rowId: row.rowId,
        sourceContractId: sourceContract.id,
        sourceSchemaVersion: 1,
        sourceContractDigest: sourceContract.contractDigest,
        sourceRevision: 1,
        targetContractId: targetContract.id,
        targetSchemaVersion: 2,
        targetContractDigest: targetContract.contractDigest,
        candidateReleaseVersion: "2.0.0",
        candidateArtifactDigest: "artifact",
        targetContentEnvelope: { t: "plain", v: { value: row.rowId, migrated: true } },
        targetProjection: {},
    }));
    await db.pluginCollectionCandidatePreparationStage.createMany({
        data: [...staged, { ...staged[0]!, candidateIdentity: randomBytes(32).toString("base64url"), targetContentEnvelope: { t: "plain", v: {} } }],
    });
    return {
        accountId,
        source: {
            contractId: sourceContract.id,
            schemaVersion: sourceContract.schemaVersion,
            contractDigest: sourceContract.contractDigest,
        },
        target: {
            contractId: targetContract.id,
            schemaVersion: targetContract.schemaVersion,
            contractDigest: targetContract.contractDigest,
        },
        candidateIdentity,
        rowCount,
    };
}

describe("Collection candidate-promotion native database contract", () => {
    const current = provider();
    const accountIds: string[] = [];
    const contractIds: string[] = [];
    const maximumBatchRows = readPluginsFeatureEnv(process.env).collectionLimits.maxBatchRows;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
        if (current === "mysql") await initDbMysql(); else initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        await db.account.deleteMany({ where: { id: { in: accountIds } } });
        await db.pluginCollectionContract.deleteMany({ where: { id: { in: contractIds } } });
        await db.$disconnect();
    });

    it("stores promoted rows exactly like ordinary writes", expectPromotedRowsMatchOrdinaryWrites, 120_000);

    it.each(candidateRowQuotaCases)("candidate row quota $name", expectCandidateRowQuota);

    it("stages one copy per layout, whichever build prepares it", expectBuildsShareOneStagedCopy, 120_000);

    it("keeps only the current layout's index and reads it once per promotion", expectPromotionKeepsOnlyTheCurrentIndex, 120_000);

    it(`promotes one configured maximum batch atomically on ${current}`, async () => {
        const fixture = await seedPromotionRows(maximumBatchRows);
        accountIds.push(fixture.accountId);
        contractIds.push(fixture.source.contractId, fixture.target.contractId);

        await expect(inTx(async (tx) => applyCandidatePromotionRowUpdatesSetwiseInTx({
            tx,
            provider: current,
            accountId: fixture.accountId,
            source: fixture.source,
            target: fixture.target,
            candidateIdentity: fixture.candidateIdentity,
            rowCount: fixture.rowCount,
        }))).resolves.toBe(true);

        await expect(db.pluginCollectionRow.count({
            where: {
                accountId: fixture.accountId,
                contractId: fixture.target.contractId,
                schemaVersion: fixture.target.schemaVersion,
                contractDigest: fixture.target.contractDigest,
                revision: 2,
            },
        })).resolves.toBe(maximumBatchRows);
        await expect(db.pluginCollectionRow.findFirstOrThrow({
            where: { accountId: fixture.accountId, rowId: "task-0" },
            select: { contentEnvelope: true },
        })).resolves.toEqual({ contentEnvelope: { t: "plain", v: { value: "task-0", migrated: true } } });
    });

    it(`rolls back one configured maximum batch after an injected late failure on ${current}`, async () => {
        const fixture = await seedPromotionRows(maximumBatchRows);
        accountIds.push(fixture.accountId);
        contractIds.push(fixture.source.contractId, fixture.target.contractId);

        await expect(inTx(async (tx) => {
            const promoted = await applyCandidatePromotionRowUpdatesSetwiseInTx({
                tx,
                provider: current,
                accountId: fixture.accountId,
                source: fixture.source,
                target: fixture.target,
                candidateIdentity: fixture.candidateIdentity,
                rowCount: fixture.rowCount,
            });
            expect(promoted).toBe(true);
            throw new Error("injected late candidate-promotion failure");
        })).rejects.toThrow("injected late candidate-promotion failure");

        await expect(db.pluginCollectionRow.count({
            where: {
                accountId: fixture.accountId,
                contractId: fixture.source.contractId,
                schemaVersion: fixture.source.schemaVersion,
                contractDigest: fixture.source.contractDigest,
                revision: 1,
            },
        })).resolves.toBe(maximumBatchRows);
        await expect(db.pluginCollectionRow.count({
            where: { accountId: fixture.accountId, contractId: fixture.target.contractId },
        })).resolves.toBe(0);
    });
});
