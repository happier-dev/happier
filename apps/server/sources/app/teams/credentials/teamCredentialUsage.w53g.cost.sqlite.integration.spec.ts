import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { usageAccountingProjectionKey } from "@/app/usage/query/usageAccountingProjectionKey";
import { loadTeamCredentialUsageAdmissionRequestsInTx } from "./teamCredentialUsageLimitEvaluation";
import { refreshTeamCredentialUsageCountersInTx } from "./teamCredentialUsageCounters";
import { updateTeamCredentialResourceInTx } from "./resourceUpdate";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W53-G Pillar 2: Team credential usage P2029 unchunked IN & limit-delete N+1 cost contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w53g-cred-usage-cost-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("chunks >999 resourceIds in loadTeamCredentialUsageAdmissionRequestsInTx without SQLite P2029", async () => {
        const actor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const resourceIds = Array.from({ length: 1_200 }, (_, i) => `res-p2029-${i}`);

        const result = await inTx((tx) => loadTeamCredentialUsageAdmissionRequestsInTx(tx, {
            resourceIds,
            actorAccountId: actor.id,
        }));
        expect(result.requests).toEqual([]);
    });

    it("chunks >999 resourceIds in refreshTeamCredentialUsageCountersInTx without SQLite P2029", async () => {
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "W53G Counter P2029 Team" } });
        const existing = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel("Counter P2029 Resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "provider_connection",
                    connectionId: "conn-p2029",
                    connectionSecurityFingerprint: "connection-security:v1:p2029",
                    credentialSlotId: "apiKey",
                }),
            },
        });
        const resourceIds = [existing.id, ...Array.from({ length: 1_200 }, (_, i) => `res-counter-p2029-${i}`)];

        await expect(inTx((tx) => refreshTeamCredentialUsageCountersInTx(tx, {
            resourceIds,
            changedObservedAts: [new Date("2026-12-09T00:00:00Z")],
        }))).resolves.toBeUndefined();
    });

    it("batches UsageAccountingProjection counter deletes when deleting 25 usage limits in updateTeamCredentialResourceInTx", async () => {
        const LIMIT_COUNT = 25;
        const custodian = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
        });
        const team = await db.team.create({ data: { name: "W53G Limit Delete Team" } });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: custodian.id, role: "owner", status: "active" },
        });

        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: storedPlainPrivateLabel("Limit Delete Resource"),
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "provider_connection",
                    connectionId: "conn-limit-del",
                    connectionSecurityFingerprint: "connection-security:v1:limit-del",
                    credentialSlotId: "apiKey",
                }),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                enabled: true,
                revision: 1,
            },
        });

        const limitIds: string[] = [];
        for (let i = 0; i < LIMIT_COUNT; i++) {
            const g = await db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel(`Limit Group ${i}`) },
            });
            const lim = await db.teamCredentialUsageLimit.create({
                data: {
                    resourceId: resource.id,
                    subjectKind: "team_group",
                    subjectId: g.id,
                    period: "monthly",
                    metric: "inference_requests",
                    maximum: "100",
                    enabled: true,
                },
            });
            limitIds.push(lim.id);
            await db.usageAccountingProjection.create({
                data: {
                    recordKey: usageAccountingProjectionKey(["teamSpend", custodian.id, resource.id, lim.id, "", 1_700_000_000_000]),
                    accountId: custodian.id,
                    kind: "teamSpend",
                    itemKey: usageAccountingProjectionKey([resource.id]),
                    subjectHash: usageAccountingProjectionKey([lim.id]),
                    observedAtMs: BigInt(1_700_000_000_000),
                    validFromMs: BigInt(1_700_000_000_000),
                    validUntilMs: BigInt(1_800_000_000_000),
                    payload: JSON.stringify({ limitId: lim.id, actorAccountId: "", recorded: 10, measurementUnavailable: false }),
                },
            });
        }

        const start = performance.now();
        const telemetry = await captureSqlTelemetry(() =>
            inTx((tx) => updateTeamCredentialResourceInTx(tx, {
                actorAccountId: custodian.id,
                authentication: {
                    env: process.env,
                    authenticationAuthority: "present_user",
                    authenticationEvidence: [],
                },
                patch: {
                    resourceId: resource.id,
                    expectedRevision: 1,
                    replacement: {
                        usageLimitDelta: {
                            upserts: [],
                            deleteIds: limitIds,
                        },
                    },
                },
            })),
        );
        const durationMs = performance.now() - start;

        expect(telemetry.result).toEqual({ ok: true, resourceId: resource.id, revision: 1 });
        expect(await db.teamCredentialUsageLimit.count({ where: { resourceId: resource.id } })).toBe(0);
        expect(await db.usageAccountingProjection.count({ where: { accountId: custodian.id, kind: "teamSpend" } })).toBe(0);

        const summary = telemetry.summary!;
        const deleteCounterQueries = countTableVerb(summary, "DELETE", "UsageAccountingProjection");
        console.log("[W53G-P2-MEASURE]", JSON.stringify({
            durationMs: Number(durationMs.toFixed(2)),
            totalQueries: summary.sqlCount,
            ormQueries: summary.ormCount,
            deleteCounterQueries,
        }));

        // Strict O(1)-batch SQL cost contract (BEFORE: 25 individual DELETEs -> AFTER: 1 batched DELETE!)
        expect(deleteCounterQueries).toBeLessThanOrEqual(2);
    });
});
