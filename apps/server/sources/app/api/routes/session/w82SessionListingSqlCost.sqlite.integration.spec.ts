import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { AutomationRunState as StoredAutomationRunState } from "@/storage/prisma";
import { isTerminalAutomationRunState } from "@/app/automations/automationTypes";
import { encodeAutomationRunCause } from "@/app/automations/automationRunCauseCodec";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { V2SessionListResponseSchema } from "@happier-dev/protocol/sessions/control/contract";
import { AutomationRunCauseSchema } from "@happier-dev/protocol/automations/run-cause";
import { registerSessionListingRoutes } from "./registerSessionListingRoutes";

function countTableReads(
    fingerprints: ReadonlyArray<Readonly<{ verb: string; table: string | null; count: number }>>,
    table: string,
): number {
    return fingerprints
        .filter((entry) => entry.verb === "SELECT" && entry.table === table)
        .reduce((sum, entry) => sum + entry.count, 0);
}

describe("W82 GET /v2/sessions SQL cost & parity (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "w82-list-sql-cost-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 180_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it("uses the state index to count every open review Run when listing Sessions", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const automation = await db.automation.create({
            data: { accountId: owner.id, name: "Review", templateCiphertext: "{}" },
        });
        const states = Object.values(StoredAutomationRunState);
        const time = new Date();
        const sessions = await Promise.all(Array.from({ length: 20 }, async (_, index) => {
            const state = states[index % states.length]!;
            const session = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: randomUUID(),
                    metadata: "{}",
                    metadataLayoutVersion: 1,
                    ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
                    encryptionMode: "plain",
                    meaningfulActivityAt: new Date(time.getTime() - index * 1000),
                },
            });
            return { id: session.id, state };
        }));
        await db.automationRun.createMany({ data: sessions.map(({ id, state }) => ({
            accountId: owner.id,
            linkedAccountId: owner.id,
            automationId: automation.id,
            state,
            executionInputEnvelope: "{}",
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                kind: "trigger", triggerKind: "sessionLifecycle", triggerId: randomUUID(), triggerRevision: 1,
                occurredAt: time.getTime(), occurrenceKey: randomBytes(32).toString("base64url"),
                evidence: { event: "parentTurnCompleted", sourceSessionId: id, sourceTurnId: randomUUID(),
                    policy: { kind: "everyMatch" } },
            })),
            scheduledAt: time,
            dueAt: time,
        })) });

        const stateFilters: unknown[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === "AutomationRun" && request.action === "groupBy") {
                stateFilters.push((request.args as { where?: { state?: unknown } })?.where?.state);
            }
        } });
        try {
            await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
                const headers = { "x-test-user-id": owner.id, "x-happier-account-stored-content-protocol": "4" };
                const expectedById = new Map(sessions.map(({ id, state }) => [id, Number(!isTerminalAutomationRunState(state))]));
                const measured: Array<{ sql: number; reviewReads: number }> = [];
                for (const limit of [2, 20]) {
                    const { result, summary } = await captureSqlTelemetry(() =>
                        app.inject({ method: "GET", url: `/v2/sessions?limit=${limit}`, headers }),
                    );
                    expect(result.statusCode, result.body).toBe(200);
                    const page = V2SessionListResponseSchema.parse(result.json());
                    expect(page.sessions).toHaveLength(limit);
                    for (const session of page.sessions) {
                        expect(session.pendingReviewRuns).toBe(expectedById.get(session.id));
                    }
                    measured.push({
                        sql: summary!.sqlCount,
                        reviewReads: countTableReads(summary!.sqlFingerprints ?? [], "AutomationRun"),
                    });
                }
                console.info("B2-15 SQLite list SQL (2 and 20 Sessions)", measured);
                expect(measured.map(({ reviewReads }) => reviewReads)).toEqual([1, 1]);

                const interrupted = sessions.find(({ state }) => state === "interrupted")!;
                await db.automationRun.updateMany({
                    where: { causeSourceSessionId: interrupted.id },
                    data: { state: "cancelled" },
                });
                const reopened = await app.inject({ method: "GET", url: "/v2/sessions?limit=20", headers });
                expect(reopened.statusCode, reopened.body).toBe(200);
                expect(V2SessionListResponseSchema.parse(reopened.json()).sessions.find(({ id }) => id === interrupted.id)?.pendingReviewRuns).toBe(0);
            });
            const openStates = states.filter(state => !isTerminalAutomationRunState(state));
            expect(stateFilters).toEqual(Array.from({ length: 3 }, () => ({ in: openStates })));
        } finally {
            stop();
        }
    });

    it("eliminates duplicate Account, SessionShare, and SessionFollowEdge queries on GET /v2/sessions while preserving full parity for shared & managed sessions", async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W82 Owner", username: "w82-list-owner" },
        });
        const collaborator = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain", name: "W82 Collab", username: "w82-list-collab" },
        });
        const sessionIds: string[] = [];
        for (let i = 0; i < 6; i++) {
            const s = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: randomUUID(),
                    metadata: "{}",
                    metadataLayoutVersion: 1,
                    ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
                    encryptionMode: "plain",
                    active: i < 2,
                    meaningfulActivityAt: new Date(Date.now() - i * 1000),
                },
            });
            sessionIds.push(s.id);
        }

        await withAuthenticatedTestApp(registerSessionListingRoutes, async (app) => {
            const headers = {
                "x-test-user-id": owner.id,
                "x-happier-account-stored-content-protocol": "4",
            };
            // Warmup
            const warm = await app.inject({ method: "GET", url: "/v2/sessions", headers });
            expect(warm.statusCode, warm.body).toBe(200);

            // 1. Ordinary personal sessions (0 shares, 0 manager edges): must cut Account, SessionShare, SessionFollowEdge!
            const { result: res, summary } = await captureSqlTelemetry(() =>
                app.inject({ method: "GET", url: "/v2/sessions", headers }),
            );
            expect(res.statusCode, res.body).toBe(200);
            const body = res.json();
            expect(body.sessions).toHaveLength(6);
            expect(summary).toBeDefined();
            const fp = summary!.sqlFingerprints ?? [];
            const accountReads = countTableReads(fp, "Account");
            const shareReads = countTableReads(fp, "SessionShare");
            const followEdgeReads = countTableReads(fp, "SessionFollowEdge");
            console.info("W82_V2_SESSIONS_SQL", JSON.stringify({
                ormCount: summary!.ormCount,
                sqlCount: summary!.sqlCount,
                txCount: summary!.txCount,
                accountReads,
                shareReads,
                followEdgeReads,
            }));
            // Before W82: accountReads=5, shareReads=3, followEdgeReads=1
            expect(accountReads).toBeLessThanOrEqual(4);
            expect(shareReads).toBeLessThanOrEqual(2);
            expect(followEdgeReads).toBe(0);

            // 2. Active sessions route also gets the cut
            const { result: activeRes, summary: activeSummary } = await captureSqlTelemetry(() =>
                app.inject({ method: "GET", url: "/v2/sessions/active", headers }),
            );
            expect(activeRes.statusCode, activeRes.body).toBe(200);
            expect(activeRes.json().sessions).toHaveLength(2);
            expect(countTableReads(activeSummary!.sqlFingerprints ?? [], "SessionFollowEdge")).toBe(0);

            // 3. Parity check: add a direct share on session[0] and a manager edge session[1] -> session[0]
            await db.sessionGrant.create({
                data: {
                    principalKind: "account",
                    sessionId: sessionIds[0]!,
                    createdByAccountId: owner.id,
                    accountId: collaborator.id,
                    accessLevel: "view",
                },
            });
            await db.sessionFollowEdge.create({
                data: {
                    sourceKey: `session:${sessionIds[1]!}`,
                    sourceSessionId: sessionIds[1]!,
                    managerSourceSessionId: sessionIds[1]!,
                    destinationSessionId: sessionIds[0]!,
                    relation: "manager",
                    policyJson: JSON.stringify({ v: 1, mode: "off" }),
                },
            });

            const sharedRes = await app.inject({ method: "GET", url: "/v2/sessions", headers });
            expect(sharedRes.statusCode, sharedRes.body).toBe(200);
            const sharedById = new Map<string, any>(sharedRes.json().sessions.map((s: any) => [s.id, s]));
            expect(sharedById.get(sessionIds[0]!)?.hasOtherNamedCollaborator).toBe(true);
            expect(sharedById.get(sessionIds[1]!)?.hasOtherNamedCollaborator).toBe(false);
            expect(sharedById.get(sessionIds[0]!)?.managedSessions?.total).toBe(1);
            expect(sharedById.get(sessionIds[1]!)?.manager?.sessionId).toBe(sessionIds[0]);
        });
    });
});
