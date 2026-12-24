import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import type { ProjectSourceGrantV1, ProjectSourceOwnerV1 } from "@happier-dev/protocol/projects/sources/projectSourceV1";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { admitProjectSourcePrincipalSelectionInTx } from "@/app/projects/sources/projectSourcePrincipalAccess";

describe("W58-C ProjectSource Principal Access P2029 Cost Contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w58c-server-cost-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("3. admitProjectSourcePrincipalSelectionInTx handles 1,050 requested teams without SQLite P2029", async () => {
        const ownerAccount = await db.account.create({
            data: { publicKey: `w58c-paccess-owner-${randomUUID()}`, encryptionMode: "plain" },
        });
        const teamCount = 1_050;
        const teams = Array.from({ length: teamCount }, (_, i) => ({
            id: `w58c-pteam-${ownerAccount.id}-${i}`,
            name: `Team ${i}`,
        }));
        for (let i = 0; i < teams.length; i += 200) {
            await db.team.createMany({ data: teams.slice(i, i + 200) });
        }

        const owner: ProjectSourceOwnerV1 = { kind: "account", accountId: ownerAccount.id };
        const audience: ProjectSourceGrantV1[] = teams.map((team) => ({
            principal: { kind: "team", teamId: team.id },
            level: "view",
        }));
        const requestedTeamIds = teams.map((team) => team.id);

        const t0 = performance.now();
        const admitted = await inTx((tx) =>
            admitProjectSourcePrincipalSelectionInTx(tx, {
                owner,
                audience,
                accountIds: [],
                teamIds: requestedTeamIds,
                groups: [],
            }),
        );
        const elapsedMs = performance.now() - t0;

        // eslint-disable-next-line no-console
        console.log(
            `[W58-C BENCH] admitProjectSourcePrincipalSelectionInTx (1,050 requested teams): admitted=${admitted}, elapsed=${elapsedMs.toFixed(2)}ms`,
        );
        expect(admitted).toBe(true);
    }, 60_000);
});
