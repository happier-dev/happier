import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { listTeamGroupsForActorInTx } from "@/app/teams/groups/groupService";
import { resolveTeamAdmissionModeApplicabilityInTx } from "@/app/teams/identity/teamAdmissionModeApplicability";
import { listTeamIdentityConnectionsForActor } from "@/app/teams/identity/teamIdentityConnectionAdministration";
import { readTeamIdentityCurrentnessInputsInTx } from "@/app/teams/identity/teamIdentityConnectionProjection";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";

async function measureMaxConcurrentTxOps<T>(
    run: () => Promise<T>,
    options?: Readonly<{ models?: ReadonlySet<string> }>,
): Promise<{ result: T; maxConcurrentTxOps: number }> {
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const stop = observeSqliteRequests({
        before: (req) => {
            if (req.transactionId !== undefined && (!options?.models || (req.model !== undefined && options.models.has(req.model)))) {
                const next = (inFlightByTx.get(req.transactionId) ?? 0) + 1;
                inFlightByTx.set(req.transactionId, next);
                if (next > maxConcurrentTxOps) maxConcurrentTxOps = next;
            }
        },
        after: (req) => {
            if (req.transactionId !== undefined && (!options?.models || (req.model !== undefined && options.models.has(req.model)))) {
                inFlightByTx.set(
                    req.transactionId,
                    Math.max(0, (inFlightByTx.get(req.transactionId) ?? 1) - 1),
                );
            }
        },
    });
    try {
        const result = await run();
        return { result, maxConcurrentTxOps };
    } finally {
        stop();
    }
}

describe("Wave-21 teams, governance, and GitHub identity interactive-tx query serialization (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w21-teams-gov-tx-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("serializes interactive-tx queries across admission applicability, identity currentness, connection listing, and team groups", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const team = await db.team.create({
            data: { name: "W21 Serial Team" },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
        });
        await db.teamGroup.create({
            data: { teamId: team.id, name: storedPlainPrivateLabel("Engineers") },
        });

        // 1. teamAdmissionModeApplicability.ts:43 (4-way Promise.all -> 1)
        const applicability = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            resolveTeamAdmissionModeApplicabilityInTx({ tx, env: process.env, teamId: team.id }),
        ));
        expect(applicability.result.modes).toBeDefined();
        expect(applicability.maxConcurrentTxOps).toBe(1);

        // 2. teamIdentityConnectionProjection.ts:98 (3-way Promise.all -> 1)
        const currentness = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readTeamIdentityCurrentnessInputsInTx(tx, {
                env: process.env,
                teamId: null,
                homeProviderInstanceIds: ["prov-w21"],
            }),
        ));
        expect(currentness.result.home).toBeDefined();
        expect(currentness.maxConcurrentTxOps).toBe(1);

        // 3. groupService.ts:396 (2-way Promise.all -> 1)
        const groups = await measureMaxConcurrentTxOps(
            () => inTx((tx) =>
                listTeamGroupsForActorInTx(tx, {
                    teamId: team.id,
                    actorAccountId: owner.id,
                    archived: "active",
                }),
            ),
            { models: new Set(["TeamGroupMembership", "TeamDirectoryGroupBinding"]) },
        );
        expect(groups.result.ok).toBe(true);
        if (groups.result.ok) {
            expect(groups.result.value.items).toHaveLength(1);
        }
        expect(groups.maxConcurrentTxOps).toBe(1);

        // 4. teamIdentityConnectionAdministration.ts:288 (2-way Promise.all -> 1)
        const connections = await measureMaxConcurrentTxOps(
            () =>
                listTeamIdentityConnectionsForActor({
                    teamId: team.id,
                    actorAccountId: owner.id,
                    env: process.env,
                }),
            { models: new Set(["TeamDirectorySource", "TeamExternalGroupBinding"]) },
        );
        expect(connections.result.ok).toBe(true);
        expect(connections.maxConcurrentTxOps).toBe(1);
    });
});
