import { randomUUID } from "node:crypto";
import * as privacyKit from "privacy-kit";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { AccountSettingsV2HistoryMutationRequest } from "@happier-dev/protocol/account/settings/accountSettingsApiV2";
import { deriveSavedSecretImportResourceIdV1 } from "@happier-dev/protocol/account/settings/savedSecretMutationOwner";
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { sealProfileTransferContentV1 } from "@happier-dev/protocol/profiles/profileTransferV1";
import { emptyPromptLibraryRecordV1 } from "@happier-dev/protocol/prompts/library/promptLibraryCatalogV1";
import { buildPromptLibraryPhysicalKeyV1 } from "@happier-dev/protocol/prompts/library/promptLibraryRowsV1";

import { createSavedSecretResourceInTx } from "@/app/account/savedSecrets/savedSecretResourceService";
import { deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { PROFILE_TRANSFER_ACCOUNT_KV_KEY } from "@/app/kv/accountScopedKv";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import {
    accountSettingsSnapshotToContent,
    encodeAccountSettingsSnapshotDbValue,
} from "./accountSettingsHistoryContent";
import { mutateAccountSettingsHistorySnapshotInTx, mutateAccountSettingsHistorySnapshotsBatchInTx } from "./accountSettingsHistoryRepository";
import { writeAccountSettingsInTx } from "./writeAccountSettingsInTx";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

type MeasuredRun<T> = Readonly<{
    result: T;
    summary: TelemetrySummary;
    maxConcurrentTxOps: number;
    overlaps: readonly string[];
}>;

async function measureTxAndSqlTelemetry<T>(label: string, fn: () => Promise<T>): Promise<MeasuredRun<T>> {
    const inFlightByTx = new Map<string, string[]>();
    let maxConcurrentTxOps = 0;
    const overlaps: string[] = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            if (!req.transactionId) return;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(", ")}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? "raw"}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const captured = await captureSqlTelemetry(fn);
        if (!captured.summary) {
            throw new Error(`Expected SQL telemetry summary for ${label}`);
        }
        return {
            result: captured.result,
            summary: captured.summary,
            maxConcurrentTxOps,
            overlaps,
        };
    } finally {
        stop();
    }
}

const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

const makeOriginalPlain = (version: number) => ({
    promptFoldersV1: { v: 1, folders: [{ id: `folder-${version}`, name: `Folder ${version}` }] },
    promptStacksV1: { v: 1, surfaces: { coding: [], voice: [], profilesById: { private: [] } } },
    preferredLanguage: `lang-${version}`,
});

const makeNormalizedPlain = (version: number) => ({
    promptStacksV1: { v: 1, surfaces: { voice: [], profilesById: { private: [] } } },
    preferredLanguage: `lang-${version}`,
});

describe("W26-4 account settings history rewrite batching (SQLite integration)", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST", "none");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST", "none");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w26-4-settings-history-rewrite-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none",
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: "none",
            },
        });
    }, 120_000);

    afterEach(async () => {
        await db.savedSecretResourceKeyEnvelope.deleteMany();
        await db.savedSecretResource.deleteMany();
        await db.accountSettingsSnapshot.deleteMany();
        await db.userKVStore.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedPlainPromptAccount(snapshotVersions: readonly number[]) {
        const account = await db.account.create({
            data: {
                publicKey: `w26-4-plain-${randomUUID()}`,
                encryptionMode: "plain",
                settingsVersion: 20,
            },
            select: { id: true },
        });
        await db.userKVStore.createMany({
            data: [
                {
                    accountId: account.id,
                    key: buildPromptLibraryPhysicalKeyV1("coding"),
                    version: 4,
                    value: jsonBytes({ t: "plain", v: emptyPromptLibraryRecordV1("coding") }),
                },
                {
                    accountId: account.id,
                    key: buildPromptLibraryPhysicalKeyV1("folders"),
                    version: 5,
                    value: null,
                },
            ],
        });
        if (snapshotVersions.length > 0) {
            await db.accountSettingsSnapshot.createMany({
                data: snapshotVersions.map((version) => ({
                    accountId: account.id,
                    version,
                    encryptionMode: "plain",
                    contentKind: "plain",
                    settingsDbValue: JSON.stringify({ t: "plain", v: makeOriginalPlain(version) }),
                    settingsDbValueBytes: null,
                })),
            });
        }
        return account.id;
    }

    function makePlainNormalizeMutation(version: number): AccountSettingsV2HistoryMutationRequest {
        return {
            expectedSettingsVersion: 20,
            expectedProfileTransferRevision: "absent",
            expectedEncryptionCurrentness: {
                mode: "plain",
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
            },
            expectedContent: { t: "plain", v: makeOriginalPlain(version) },
            operation: {
                kind: "normalize",
                removedRoots: ["promptFoldersV1"],
                transferredPromptLibraryKeys: ["coding", "folders"],
                content: { t: "plain", v: makeNormalizedPlain(version) },
            },
        };
    }

    it("keeps AccountSettingsSnapshot rewrite UPDATE count at 1 from N=2 to N=10 with serialized tx ops", async () => {
        async function runRewriteBatch(count: number) {
            const versions = Array.from({ length: count }, (_, idx) => idx + 1);
            const accountId = await seedPlainPromptAccount(versions);
            const mutations = versions.map((version) => ({
                version,
                mutation: makePlainNormalizeMutation(version),
            }));
            const measured = await measureTxAndSqlTelemetry(`rewrite-N=${count}`, () =>
                inTx((tx) => mutateAccountSettingsHistorySnapshotsBatchInTx({
                    tx,
                    accountId,
                    mutations,
                })),
            );
            expect(measured.result).toEqual(versions.map((version) => ({ version, status: "applied" })));
            const persisted = await db.accountSettingsSnapshot.findMany({
                where: { accountId },
                orderBy: { version: "asc" },
            });
            expect(persisted).toHaveLength(count);
            for (const row of persisted) {
                expect(row.contentKind).toBe("plain");
                expect(row.settingsDbValueBytes).toBeNull();
                expect(accountSettingsSnapshotToContent(row)).toEqual({
                    t: "plain",
                    v: makeNormalizedPlain(row.version),
                });
            }
            return measured;
        }

        const run2 = await runRewriteBatch(2);
        const run10 = await runRewriteBatch(10);

        const updates2 = countTableVerb(run2.summary, "UPDATE", "AccountSettingsSnapshot");
        const updates10 = countTableVerb(run10.summary, "UPDATE", "AccountSettingsSnapshot");

        expect(updates2).toBe(1);
        expect(updates10).toBe(1);
        expect(run2.maxConcurrentTxOps).toBe(1);
        expect(run10.maxConcurrentTxOps).toBe(1);
        expect(run2.overlaps).toEqual([]);
        expect(run10.overlaps).toEqual([]);
    });

    it("preserves exact byte/text/null content parity across mixed plain, byte-E2EE, and legacy-text E2EE rewrites in one batch", async () => {
        const accountId = await seedPlainPromptAccount([]);

        const v2BeforeB64 = privacyKit.encodeBase64(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]));
        const v2AfterB64 = privacyKit.encodeBase64(new Uint8Array([11, 12, 13, 14, 15, 16, 17, 18, 19]));
        const v3AfterB64 = privacyKit.encodeBase64(new Uint8Array([21, 22, 23, 24, 25, 26]));
        const v4BeforeB64 = privacyKit.encodeBase64(new Uint8Array([31, 32, 33, 34, 35, 36]));

        const v2EncodedBefore = encodeAccountSettingsSnapshotDbValue({ encryptionMode: "e2ee", settingsDbValue: v2BeforeB64 });
        const v4EncodedBefore = encodeAccountSettingsSnapshotDbValue({ encryptionMode: "e2ee", settingsDbValue: v4BeforeB64 });
        expect(v2EncodedBefore.settingsDbValue).toBe("");
        expect(v2EncodedBefore.settingsDbValueBytes).toBeInstanceOf(Uint8Array);
        expect(v4EncodedBefore.settingsDbValue).toBe("");
        expect(v4EncodedBefore.settingsDbValueBytes).toBeInstanceOf(Uint8Array);

        await db.accountSettingsSnapshot.createMany({
            data: [
                {
                    accountId,
                    version: 1,
                    encryptionMode: "plain",
                    contentKind: "plain",
                    settingsDbValue: JSON.stringify({ t: "plain", v: makeOriginalPlain(1) }),
                    settingsDbValueBytes: null,
                },
                {
                    accountId,
                    version: 2,
                    encryptionMode: "e2ee",
                    contentKind: "encrypted",
                    settingsDbValue: v2EncodedBefore.settingsDbValue,
                    settingsDbValueBytes: v2EncodedBefore.settingsDbValueBytes,
                },
                {
                    accountId,
                    version: 3,
                    encryptionMode: "e2ee",
                    contentKind: "encrypted",
                    settingsDbValue: "legacy-opaque-v3",
                    settingsDbValueBytes: null,
                },
                {
                    accountId,
                    version: 4,
                    encryptionMode: "e2ee",
                    contentKind: "encrypted",
                    settingsDbValue: v4EncodedBefore.settingsDbValue,
                    settingsDbValueBytes: v4EncodedBefore.settingsDbValueBytes,
                },
            ],
        });

        const baseExpectations = {
            expectedSettingsVersion: 20,
            expectedProfileTransferRevision: "absent" as const,
            expectedEncryptionCurrentness: {
                mode: "plain" as const,
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
            },
        };

        const measured = await measureTxAndSqlTelemetry("mixed-byte-text-null", () =>
            inTx((tx) => mutateAccountSettingsHistorySnapshotsBatchInTx({
                tx,
                accountId,
                mutations: [
                    { version: 1, mutation: makePlainNormalizeMutation(1) },
                    {
                        version: 2,
                        mutation: {
                            ...baseExpectations,
                            expectedContent: { t: "encrypted", c: v2BeforeB64 },
                            operation: {
                                kind: "normalize",
                                removedRoots: ["promptFoldersV1"],
                                transferredPromptLibraryKeys: ["coding", "folders"],
                                content: { t: "encrypted", c: v2AfterB64 },
                            },
                        },
                    },
                    {
                        version: 3,
                        mutation: {
                            ...baseExpectations,
                            expectedContent: { t: "encrypted", c: "legacy-opaque-v3" },
                            operation: {
                                kind: "normalize",
                                removedRoots: ["promptFoldersV1"],
                                transferredPromptLibraryKeys: ["coding", "folders"],
                                content: { t: "encrypted", c: v3AfterB64 },
                            },
                        },
                    },
                    {
                        version: 4,
                        mutation: {
                            ...baseExpectations,
                            expectedContent: { t: "encrypted", c: v4BeforeB64 },
                            operation: {
                                kind: "normalize",
                                removedRoots: ["promptFoldersV1"],
                                transferredPromptLibraryKeys: ["coding", "folders"],
                                content: { t: "encrypted", c: "non-base64-v4" },
                            },
                        },
                    },
                ],
            })),
        );

        expect(measured.result).toEqual([
            { version: 1, status: "applied" },
            { version: 2, status: "applied" },
            { version: 3, status: "applied" },
            { version: 4, status: "applied" },
        ]);
        expect(countTableVerb(measured.summary, "UPDATE", "AccountSettingsSnapshot")).toBe(1);
        expect(measured.maxConcurrentTxOps).toBe(1);

        const rows = await db.accountSettingsSnapshot.findMany({
            where: { accountId },
            orderBy: { version: "asc" },
        });
        expect(rows).toHaveLength(4);

        // v1: plain JSON text, null bytes
        expect(rows[0]!.contentKind).toBe("plain");
        expect(rows[0]!.settingsDbValueBytes).toBeNull();
        expect(accountSettingsSnapshotToContent(rows[0]!)).toEqual({ t: "plain", v: makeNormalizedPlain(1) });

        // v2: canonical base64 E2EE bytes -> canonical base64 E2EE bytes
        expect(rows[1]!.contentKind).toBe("encrypted");
        expect(rows[1]!.settingsDbValue).toBe("");
        expect(Buffer.from(rows[1]!.settingsDbValueBytes!)).toEqual(Buffer.from([11, 12, 13, 14, 15, 16, 17, 18, 19]));
        expect(accountSettingsSnapshotToContent(rows[1]!)).toEqual({ t: "encrypted", c: v2AfterB64 });

        // v3: legacy text E2EE -> canonical base64 E2EE bytes
        expect(rows[2]!.contentKind).toBe("encrypted");
        expect(rows[2]!.settingsDbValue).toBe("");
        expect(Buffer.from(rows[2]!.settingsDbValueBytes!)).toEqual(Buffer.from([21, 22, 23, 24, 25, 26]));
        expect(accountSettingsSnapshotToContent(rows[2]!)).toEqual({ t: "encrypted", c: v3AfterB64 });

        // v4: canonical base64 E2EE bytes -> non-base64 legacy text, null bytes
        expect(rows[3]!.contentKind).toBe("encrypted");
        expect(rows[3]!.settingsDbValue).toBe("non-base64-v4");
        expect(rows[3]!.settingsDbValueBytes).toBeNull();
        expect(accountSettingsSnapshotToContent(rows[3]!)).toEqual({ t: "encrypted", c: "non-base64-v4" });
    });

    it.each(["single", "batch"] as const)("refuses %s purge of live Settings and keeps purged older versions absent after saving", async (kind) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const save = (expectedVersion: number, preferredLanguage: string) => inTx(tx => writeAccountSettingsInTx({
            tx,
            accountId: account.id,
            expectedVersion,
            next: { kind: "v2", content: { t: "plain", v: { preferredLanguage } } },
        }));
        await expect(save(0, "en")).resolves.toMatchObject({ status: "success", version: 1 });
        await expect(save(1, "de")).resolves.toMatchObject({ status: "success", version: 2 });

        const mutation: AccountSettingsV2HistoryMutationRequest = {
            expectedSettingsVersion: 2,
            expectedProfileTransferRevision: "absent",
            expectedEncryptionCurrentness: {
                mode: "plain",
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
            },
            operation: { kind: "purge" },
        };
        const single = (version: number) => inTx(tx => mutateAccountSettingsHistorySnapshotInTx({
            tx, accountId: account.id, version, mutation,
        }));
        if (kind === "single") {
            expect.soft(await single(2)).toEqual({ status: "conflict" });
            expect(await single(1)).toEqual({ status: "applied" });
        } else {
            expect.soft(await inTx(tx => mutateAccountSettingsHistorySnapshotsBatchInTx({
                tx, accountId: account.id, mutations: [2, 1].map(version => ({ version, mutation })),
            }))).toEqual([
                { version: 2, status: "conflict" },
                { version: 1, status: "applied" },
            ]);
        }

        await expect(save(2, "fr")).resolves.toMatchObject({ status: "success", version: 3 });
        expect(await db.accountSettingsSnapshot.findMany({
            where: { accountId: account.id },
            select: { version: true },
            orderBy: { version: "asc" },
        })).toEqual([{ version: 0 }, { version: 2 }, { version: 3 }]);
    });

    it("handles mixed rewrite + purge batches and preserves duplicate-version sequential ordering", async () => {
        const accountId = await seedPlainPromptAccount([1, 2, 3, 4, 5, 6]);
        const purgeMutation: AccountSettingsV2HistoryMutationRequest = {
            expectedSettingsVersion: 20,
            expectedProfileTransferRevision: "absent",
            expectedEncryptionCurrentness: {
                mode: "plain",
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
            },
            operation: { kind: "purge" },
        };

        const measured = await measureTxAndSqlTelemetry("mixed-rewrite-purge-dup", () =>
            inTx((tx) => mutateAccountSettingsHistorySnapshotsBatchInTx({
                tx,
                accountId,
                mutations: [
                    { version: 1, mutation: makePlainNormalizeMutation(1) },
                    { version: 3, mutation: purgeMutation },
                    { version: 5, mutation: makePlainNormalizeMutation(5) },
                    { version: 6, mutation: makePlainNormalizeMutation(6) },
                    { version: 2, mutation: makePlainNormalizeMutation(2) },
                    { version: 4, mutation: purgeMutation },
                    { version: 5, mutation: purgeMutation },
                    { version: 6, mutation: makePlainNormalizeMutation(6) },
                    { version: 999, mutation: makePlainNormalizeMutation(1) },
                ],
            })),
        );

        expect(measured.result).toEqual([
            { version: 1, status: "applied" },
            { version: 3, status: "applied" },
            { version: 5, status: "applied" },
            { version: 6, status: "applied" },
            { version: 2, status: "applied" },
            { version: 4, status: "applied" },
            { version: 5, status: "applied" },
            { version: 6, status: "conflict" },
            { version: 999, status: "not_found" },
        ]);
        // v1 & v2 batch into 1 UPDATE + inline v5 & v6 = 3 UPDATEs (vs 4 unbatched).
        expect(countTableVerb(measured.summary, "UPDATE", "AccountSettingsSnapshot")).toBe(3);
        // v3 & v4 batch into 1 DELETE + inline v5 = 2 DELETEs.
        expect(countTableVerb(measured.summary, "DELETE", "AccountSettingsSnapshot")).toBe(2);
        expect(measured.maxConcurrentTxOps).toBe(1);

        const remaining = await db.accountSettingsSnapshot.findMany({
            where: { accountId },
            orderBy: { version: "asc" },
        });
        expect(remaining.map((row) => row.version)).toEqual([1, 2, 6]);
        for (const row of remaining) {
            expect(accountSettingsSnapshotToContent(row)).toEqual({
                t: "plain",
                v: makeNormalizedPlain(row.version),
            });
        }
    });

    it("detects exact partial and full CAS mismatches on batched rewrites without clobbering drifted rows", async () => {
        const accountId = await seedPlainPromptAccount([1, 2, 3]);
        const driftedV2 = JSON.stringify({ t: "plain", v: { preferredLanguage: "drifted-v2" } });

        const partial = await measureTxAndSqlTelemetry("partial-cas-conflict", () =>
            inTx(async (tx) => {
                let drifted = false;
                const wrappedSnapshotDelegate = new Proxy(tx.accountSettingsSnapshot, {
                    get(target, prop) {
                        if (prop === "findMany") {
                            return async (...args: Parameters<typeof target.findMany>) => {
                                const rows = await target.findMany(...args);
                                if (!drifted) {
                                    drifted = true;
                                    await target.update({
                                        where: { accountId_version: { accountId, version: 2 } },
                                        data: { settingsDbValue: driftedV2 },
                                    });
                                }
                                return rows;
                            };
                        }
                        const value = Reflect.get(target, prop, target);
                        return typeof value === "function" ? value.bind(target) : value;
                    },
                });
                const wrappedTx = new Proxy(tx, {
                    get(target, prop) {
                        if (prop === "accountSettingsSnapshot") return wrappedSnapshotDelegate;
                        const value = Reflect.get(target, prop, target);
                        return typeof value === "function" ? value.bind(target) : value;
                    },
                }) as typeof tx;
                return await mutateAccountSettingsHistorySnapshotsBatchInTx({
                    tx: wrappedTx,
                    accountId,
                    mutations: [1, 2, 3].map((version) => ({
                        version,
                        mutation: makePlainNormalizeMutation(version),
                    })),
                });
            }),
        );

        expect(partial.result).toEqual([
            { version: 1, status: "applied" },
            { version: 2, status: "conflict" },
            { version: 3, status: "applied" },
        ]);
        expect(partial.maxConcurrentTxOps).toBe(1);

        const afterPartial = await db.accountSettingsSnapshot.findMany({
            where: { accountId },
            orderBy: { version: "asc" },
        });
        expect(accountSettingsSnapshotToContent(afterPartial[0]!)).toEqual({ t: "plain", v: makeNormalizedPlain(1) });
        expect(afterPartial[1]!.settingsDbValue).toBe(driftedV2);
        expect(accountSettingsSnapshotToContent(afterPartial[2]!)).toEqual({ t: "plain", v: makeNormalizedPlain(3) });

        // Full CAS mismatch (affected === 0): all versions report conflict with no read-back SELECT.
        const accountIdFull = await seedPlainPromptAccount([1, 2]);
        const driftedAll = JSON.stringify({ t: "plain", v: { preferredLanguage: "drifted-all" } });
        const full = await measureTxAndSqlTelemetry("full-cas-conflict", () =>
            inTx(async (tx) => {
                let drifted = false;
                const wrappedSnapshotDelegate = new Proxy(tx.accountSettingsSnapshot, {
                    get(target, prop) {
                        if (prop === "findMany") {
                            return async (...args: Parameters<typeof target.findMany>) => {
                                const rows = await target.findMany(...args);
                                if (!drifted) {
                                    drifted = true;
                                    await target.updateMany({
                                        where: { accountId: accountIdFull },
                                        data: { settingsDbValue: driftedAll },
                                    });
                                }
                                return rows;
                            };
                        }
                        const value = Reflect.get(target, prop, target);
                        return typeof value === "function" ? value.bind(target) : value;
                    },
                });
                const wrappedTx = new Proxy(tx, {
                    get(target, prop) {
                        if (prop === "accountSettingsSnapshot") return wrappedSnapshotDelegate;
                        const value = Reflect.get(target, prop, target);
                        return typeof value === "function" ? value.bind(target) : value;
                    },
                }) as typeof tx;
                return await mutateAccountSettingsHistorySnapshotsBatchInTx({
                    tx: wrappedTx,
                    accountId: accountIdFull,
                    mutations: [1, 2].map((version) => ({
                        version,
                        mutation: makePlainNormalizeMutation(version),
                    })),
                });
            }),
        );

        expect(full.result).toEqual([
            { version: 1, status: "conflict" },
            { version: 2, status: "conflict" },
        ]);
        expect(countTableVerb(full.summary, "SELECT", "AccountSettingsSnapshot")).toBe(1);
        expect(full.maxConcurrentTxOps).toBe(1);
    });

    it("avoids per-entry write-policy Account reads and deduplicates identical savedSecretTransfers proofs in one batch", async () => {
        // 1. Write-policy rejection: 4 predecessor ciphertexts + 2 canonical v2 ciphertexts.
        const binding = createSignedAccountContentBinding();
        const switchedAt = new Date(12);
        const e2eeAccount = await db.account.create({
            data: {
                ...binding,
                encryptionMode: "e2ee",
                settingsVersion: 9,
            },
            select: {
                id: true,
                publicKey: true,
                contentPublicKey: true,
            },
        });
        await db.$executeRaw`UPDATE "Account" SET "accountScopedWriteV2At" = ${switchedAt} WHERE "id" = ${e2eeAccount.id}`;
        const keyMaterial = {
            type: "dataKey" as const,
            machineKey: new Uint8Array(32).fill(10),
            contentRoot: new Uint8Array(32).fill(20),
        };
        const seal = (payload: unknown, accountScopedWriteV2At: number | null) => sealAccountScopedBlobCiphertext({
            kind: "account_settings",
            material: keyMaterial,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At }),
            payload,
            randomBytes: (length) => new Uint8Array(length),
        });
        await db.userKVStore.create({
            data: {
                accountId: e2eeAccount.id,
                key: PROFILE_TRANSFER_ACCOUNT_KV_KEY,
                version: 2,
                value: jsonBytes(sealProfileTransferContentV1({
                    writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                    mode: "e2ee",
                    material: keyMaterial,
                    record: { v: 1, phase: "active", sourceSettingsVersion: 8, migratedLogicalRevision: 1, inventory: [] },
                })),
            },
        });
        const historical = Array.from({ length: 6 }, (_, idx) =>
            seal({ profiles: [{ id: `moved-${idx + 1}` }], futurePreference: idx + 1 }, null),
        );
        await db.accountSettingsSnapshot.createMany({
            data: historical.map((ciphertext, idx) => ({
                accountId: e2eeAccount.id,
                version: idx + 1,
                encryptionMode: "e2ee",
                contentKind: "encrypted",
                ...encodeAccountSettingsSnapshotDbValue({ encryptionMode: "e2ee", settingsDbValue: ciphertext }),
            })),
        });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(e2eeAccount);
        const policyMeasured = await measureTxAndSqlTelemetry("write-policy-batch", () =>
            inTx((tx) => mutateAccountSettingsHistorySnapshotsBatchInTx({
                tx,
                accountId: e2eeAccount.id,
                mutations: historical.map((before, idx) => {
                    const version = idx + 1;
                    const replacement = seal({ futurePreference: version }, idx < 4 ? null : switchedAt.getTime());
                    return {
                        version,
                        mutation: {
                            expectedSettingsVersion: 9,
                            expectedProfileTransferRevision: 2,
                            expectedEncryptionCurrentness: { mode: "e2ee", ...fingerprints },
                            expectedContent: { t: "encrypted", c: before },
                            operation: {
                                kind: "normalize",
                                removedRoots: ["profiles", "secretBindingsByProfileId"],
                                transferredProfileIds: [],
                                content: { t: "encrypted", c: replacement },
                            },
                        },
                    };
                }),
            })),
        );
        expect(policyMeasured.result).toEqual([
            { version: 1, status: "conflict" },
            { version: 2, status: "conflict" },
            { version: 3, status: "conflict" },
            { version: 4, status: "conflict" },
            { version: 5, status: "applied" },
            { version: 6, status: "applied" },
        ]);
        // Only the 1 fence Account read; zero per-entry Account reads on write-policy rejection.
        expect(countTableVerb(policyMeasured.summary, "SELECT", "Account")).toBe(1);
        expect(countTableVerb(policyMeasured.summary, "UPDATE", "AccountSettingsSnapshot")).toBe(1);
        expect(policyMeasured.maxConcurrentTxOps).toBe(1);

        // 2. Identical savedSecretTransfers proof across 6 snapshots validates once in the tx.
        const secretAccount = await db.account.create({
            data: {
                publicKey: `w26-4-secret-${randomUUID()}`,
                encryptionMode: "plain",
                settingsVersion: 20,
            },
            select: { id: true },
        });
        const resourceId = deriveSavedSecretImportResourceIdV1({
            accountId: secretAccount.id,
            source: { kind: "legacy-inference-openai-key" },
        });
        const createdSecret = await inTx((tx) => createSavedSecretResourceInTx(tx, {
            accountId: secretAccount.id,
            resourceId,
            displayName: "Legacy Inference Key",
            kind: "token",
            encryptionMode: "plain",
            storedContent: {
                t: "plain",
                v: { v: 1, name: "Legacy Inference Key", kind: "token", value: "sk-legacy-fixture" },
            },
        }));
        expect(createdSecret).toMatchObject({ ok: true });
        const secretVersions = [1, 2, 3, 4, 5, 6];
        await db.accountSettingsSnapshot.createMany({
            data: secretVersions.map((version) => ({
                accountId: secretAccount.id,
                version,
                encryptionMode: "plain",
                contentKind: "plain",
                settingsDbValue: JSON.stringify({
                    t: "plain",
                    v: { inferenceOpenAIKey: "sk-legacy-fixture", preferredLanguage: `s-${version}` },
                }),
                settingsDbValueBytes: null,
            })),
        });
        const transferProof = {
            resourceId,
            expectedRevision: 1,
            source: { kind: "legacy-inference-openai-key" as const },
        };
        const secretCaptured = await captureSqlTelemetry(() =>
            inTx((tx) => mutateAccountSettingsHistorySnapshotsBatchInTx({
                tx,
                accountId: secretAccount.id,
                mutations: secretVersions.map((version) => ({
                    version,
                    mutation: {
                        expectedSettingsVersion: 20,
                        expectedProfileTransferRevision: "absent",
                        expectedEncryptionCurrentness: {
                            mode: "plain",
                            signingKeyFingerprint: null,
                            contentKeyFingerprint: null,
                        },
                        expectedContent: {
                            t: "plain",
                            v: { inferenceOpenAIKey: "sk-legacy-fixture", preferredLanguage: `s-${version}` },
                        },
                        operation: {
                            kind: "normalize",
                            removedRoots: [],
                            savedSecretTransfers: [transferProof],
                            content: {
                                t: "plain",
                                v: { preferredLanguage: `s-${version}` },
                            },
                        },
                    },
                })),
            })),
        );
        expect(secretCaptured.result).toEqual(secretVersions.map((version) => ({ version, status: "applied" })));
        expect(countTableVerb(secretCaptured.summary!, "SELECT", "SavedSecretResource")).toBe(1);
        expect(countTableVerb(secretCaptured.summary!, "UPDATE", "AccountSettingsSnapshot")).toBe(1);
    });
});
