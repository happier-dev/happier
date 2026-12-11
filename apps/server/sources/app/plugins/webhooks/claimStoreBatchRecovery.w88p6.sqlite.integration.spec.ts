import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import {
    ageOverduePluginWebhookDeliveriesV1,
    recoverExpiredPluginWebhookClaimsV1,
} from "./claimStore";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;
function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

const NOW = new Date("2026-12-10T12:00:00.000Z");
const ENVELOPE = {
    t: "plain",
    v: {
        v: 1,
        receivedAtMs: NOW.getTime(),
        contentType: "application/json",
        headers: [{ name: "x-github-event", value: "issues" }],
        rawBodyBytes: 2,
        rawBodyBase64: "e30=",
        verified: {
            verifier: "github_hmac_sha256_v1",
            providerDeliveryId: "provider-w12",
            eventType: "issues",
            credentialVersionId: "cred-w12",
        },
    },
} as const;

describe("pluginWebhook claim recovery & queue aging O(1) transaction batching cost contract (W88-P6 W12)", () => {
    let harness: LightSqliteHarness;
    const observedSql: string[] = [];

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w88p6-w12-",
            initAuth: false,
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_SERVER_IDENTITY_ID: `srv_${"q".repeat(32)}`,
            },
        });
    }, 120_000);

    afterEach(async () => {
        observedSql.length = 0;
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness.close();
    });

    async function seedMultiTargetDeliveries() {
        const accountIds: string[] = [];
        const pluginIds = ["acme.plugin.alpha", "acme.plugin.beta"];
        for (let a = 0; a < 3; a += 1) {
            const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
            accountIds.push(account.id);
            for (const pluginId of pluginIds) {
                const route = await db.pluginWebhookRoute.create({
                    data: {
                        id: `route-${a}-${pluginId}-${randomUUID()}`,
                        opaqueRouteId: `opaque-${a}-${pluginId}-${randomUUID()}`,
                        verifierKind: "github_hmac_sha256_v1",
                        routingKind: "accountEndpoint",
                    },
                });
                const endpoint = await db.pluginWebhookEndpoint.create({
                    data: {
                        id: `wh_ep_${a}_${pluginId.replace(/\./g, "_")}_${randomUUID().slice(0, 8)}`,
                        accountId: account.id,
                        pluginId,
                        webhookContributionId: "github-events",
                        handlerActionId: "handle-webhook",
                        sourceInstanceId: `src-${a}-${pluginId}`,
                        ensureIdempotencyKey: `idem-${a}-${pluginId}-${randomUUID()}`,
                        ensureRequestFingerprint: "a".repeat(64),
                        setupKind: "accountEndpointV1",
                        routeId: route.id,
                        routingKind: "accountEndpoint",
                        targetMachineId: `m-${a}`,
                        targetMachineInstallationId: `inst-${a}`,
                        targetMaterializationId: `mat-${a}`,
                        targetPluginVersion: "1.0.0",
                    },
                });
                const common = {
                    endpointId: endpoint.id,
                    accountId: account.id,
                    routeId: route.id,
                    verifierKind: "github_hmac_sha256_v1",
                    targetMachineId: `m-${a}`,
                    targetMachineInstallationId: `inst-${a}`,
                    targetMaterializationId: `mat-${a}`,
                    targetPluginId: pluginId,
                    targetPluginVersion: "1.0.0",
                    endpointRevision: endpoint.revision,
                    endpointWebhookContributionId: "github-events",
                    endpointHandlerActionId: "handle-webhook",
                    endpointSourceInstanceId: `src-${a}-${pluginId}`,
                    payloadKind: "plain",
                    payload: ENVELOPE,
                    payloadBytes: 256n,
                    wireVersion: 1,
                    payloadVersion: 1,
                    receivedAt: NOW,
                };
                // 1 retryable expired claim (never started -> immediate retry)
                await db.pluginWebhookDelivery.create({
                    data: {
                        ...common,
                        id: `del-retry-${a}-${pluginId}-${randomUUID()}`,
                        deliveryIdentityDigest: randomUUID().replace(/-/g, "").repeat(2),
                        state: "claimed",
                        attemptCount: 1,
                        nextAttemptAt: new Date(NOW.getTime() - 60_000),
                        leaseId: `lease-r-${a}-${pluginId}`,
                        claimedByMachineId: `m-${a}`,
                        claimedByMachineInstallationId: `inst-${a}`,
                        firstClaimAt: new Date(NOW.getTime() - 60_000),
                        leaseExpiresAt: new Date(NOW.getTime() - 10_000),
                        executionStartedAt: null,
                        metadataDeleteAt: new Date(NOW.getTime() + 86_400_000),
                        revision: 1,
                    },
                });
                // 1 terminal expired claim (max attempts reached -> dead_letter)
                await db.pluginWebhookDelivery.create({
                    data: {
                        ...common,
                        id: `del-term-${a}-${pluginId}-${randomUUID()}`,
                        deliveryIdentityDigest: randomUUID().replace(/-/g, "").repeat(2),
                        state: "claimed",
                        attemptCount: 12,
                        nextAttemptAt: new Date(NOW.getTime() - 60_000),
                        leaseId: `lease-t-${a}-${pluginId}`,
                        claimedByMachineId: `m-${a}`,
                        claimedByMachineInstallationId: `inst-${a}`,
                        firstClaimAt: new Date(NOW.getTime() - 60_000),
                        leaseExpiresAt: new Date(NOW.getTime() - 10_000),
                        executionStartedAt: new Date(NOW.getTime() - 35_000),
                        metadataDeleteAt: new Date(NOW.getTime() + 86_400_000),
                        revision: 1,
                    },
                });
                // 1 overdue offline queued delivery
                await db.pluginWebhookDelivery.create({
                    data: {
                        ...common,
                        id: `del-off-${a}-${pluginId}-${randomUUID()}`,
                        deliveryIdentityDigest: randomUUID().replace(/-/g, "").repeat(2),
                        state: "queued",
                        attemptCount: 1,
                        nextAttemptAt: new Date(NOW.getTime() - 60_000),
                        offlineSinceAt: new Date(NOW.getTime() - 10 * 86_400_000),
                        metadataDeleteAt: new Date(NOW.getTime() + 86_400_000),
                        revision: 1,
                    },
                });
                // 1 retention-expired queued delivery
                await db.pluginWebhookDelivery.create({
                    data: {
                        ...common,
                        id: `del-ret-${a}-${pluginId}-${randomUUID()}`,
                        deliveryIdentityDigest: randomUUID().replace(/-/g, "").repeat(2),
                        state: "queued",
                        attemptCount: 1,
                        nextAttemptAt: new Date(NOW.getTime() - 60_000),
                        offlineSinceAt: null,
                        metadataDeleteAt: new Date(NOW.getTime() - 1_000),
                        revision: 1,
                    },
                });
            }
        }
        return { accountIds, pluginIds };
    }

    it("collapses 6 (account, plugin) groups into 1 single transaction and <=2 delivery UPDATEs for both recovery and aging", async () => {
        const { accountIds, pluginIds } = await seedMultiTargetDeliveries();

        observedSql.length = 0;
        const recoverCaptured = await captureSqlTelemetry(() =>
            recoverExpiredPluginWebhookClaimsV1({ now: NOW }),
        );
        expect(recoverCaptured.result).toEqual({ requeued: 6, deadLettered: 6 });
        const recoverBegins = observedSql.filter((sql) => /^\s*BEGIN\b/i.test(sql)).length;
        expect(recoverBegins).toBe(1);
        expect(countTableVerb(recoverCaptured.summary!, "UPDATE", "PluginWebhookDelivery")).toBeLessThanOrEqual(2);

        observedSql.length = 0;
        const agingCaptured = await captureSqlTelemetry(() =>
            ageOverduePluginWebhookDeliveriesV1({ now: NOW }),
        );
        expect(agingCaptured.result).toEqual({ deadLettered: 12 });
        const agingBegins = observedSql.filter((sql) => /^\s*BEGIN\b/i.test(sql)).length;
        expect(agingBegins).toBe(1);
        expect(countTableVerb(agingCaptured.summary!, "UPDATE", "PluginWebhookDelivery")).toBeLessThanOrEqual(2);

        const changes = await db.accountChange.findMany({
            where: { accountId: { in: accountIds }, kind: "pluginDomain" },
            select: { accountId: true, entityId: true },
        });
        expect(changes).toHaveLength(accountIds.length * pluginIds.length);
    });
});
