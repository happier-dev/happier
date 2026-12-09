import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { writeAccountSettingsInTx } from "./writeAccountSettingsInTx";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W57-F Seam A: Account Settings double KV read cost contract", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w57f-seama-",
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 300_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        await db.accountSettingsSnapshot.deleteMany();
        await db.accountChange.deleteMany();
        await db.userKVStore.deleteMany();
        await db.account.deleteMany();
    });

    it("reads profile-transfer and legacy catalog KV rows once instead of twice in writeAccountSettingsInTx", async () => {
        const account = await db.account.create({
            data: {
                publicKey: `w57f-settings-${randomUUID()}`,
                encryptionMode: "plain",
                settings: JSON.stringify({ t: "plain", v: { preferredLanguage: "en" } }),
                settingsVersion: 1,
            },
        });

        const ordinary = await captureSqlTelemetry(() =>
            inTx((tx) => writeAccountSettingsInTx({
                tx,
                accountId: account.id,
                expectedVersion: 1,
                next: { kind: "v2", content: { t: "plain", v: { preferredLanguage: "fr" } } },
            })),
        );
        expect(ordinary.result).toMatchObject({ status: "success", version: 2 });
        const ordinaryKvSelects = countTableVerb(ordinary.summary!, "SELECT", "UserKVStore");
        console.log("[W57F-METRIC] SeamA ordinary:", JSON.stringify({
            sql: ordinary.summary!.sqlCount,
            orm: ordinary.summary!.ormCount,
            userKvSelects: ordinaryKvSelects,
        }));

        const catalogWrite = await captureSqlTelemetry(() =>
            inTx((tx) => writeAccountSettingsInTx({
                tx,
                accountId: account.id,
                expectedVersion: 2,
                next: {
                    kind: "v2",
                    content: {
                        t: "plain",
                        v: {
                            preferredLanguage: "fr",
                            providerSettingsV1: { v: 1, connections: [] },
                            mcpServersSettingsV1: { v: 1, servers: [], bindings: [] },
                        },
                    },
                },
            })),
        );
        expect(catalogWrite.result).toMatchObject({ status: "success", version: 3 });
        const catalogKvSelects = countTableVerb(catalogWrite.summary!, "SELECT", "UserKVStore");
        console.log("[W57F-METRIC] SeamA catalogChange:", JSON.stringify({
            sql: catalogWrite.summary!.sqlCount,
            orm: catalogWrite.summary!.ormCount,
            userKvSelects: catalogKvSelects,
        }));

        expect(ordinaryKvSelects).toBe(1);
        expect(catalogKvSelects).toBe(2);
    });
});
