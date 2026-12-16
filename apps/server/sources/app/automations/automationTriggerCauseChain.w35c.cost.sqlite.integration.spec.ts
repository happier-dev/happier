import { createHash, randomUUID } from "node:crypto";

import {
    AutomationRunCauseSchema,
    AutomationTriggerIdSchema,
} from "@happier-dev/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { encodeAutomationRunCause } from "./automationRunCauseCodec";
import {
    readAutomationRunCauseChainTx,
    readAutomationRunOriginTriggerIdsByRunIdTx,
} from "./automationTriggerCauseChain";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function occurrenceKey(label: string): string {
    return createHash("sha256").update(label).digest("base64url");
}

function countTableReads(summary: TelemetrySummary, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((entry) => (entry.verb === "SELECT" || entry.verb === "WITH") && entry.table === table)
        .reduce((acc, entry) => acc + entry.count, 0);
}

function countAllSelectOrWith(summary: TelemetrySummary): number {
    return (summary.sqlFingerprints ?? [])
        .filter((entry) => entry.verb === "SELECT" || entry.verb === "WITH")
        .reduce((acc, entry) => acc + entry.count, 0);
}

describe("W35-C automationTriggerCauseChain SQL & CPU cost contract (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w35c-cause-chain-",
            initEncrypt: false,
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedChainFixtures(rootCount: number, depth: number) {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const automationId = `auto-cause-${randomUUID()}`;
        const triggerIds: string[] = [];
        for (let d = 0; d < depth; d += 1) {
            triggerIds.push(AutomationTriggerIdSchema.parse(randomUUID()));
        }
        await db.automation.create({
            data: {
                id: automationId,
                accountId: account.id,
                name: "W35-C Cause Chain Automation",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: "{}",
                templateVersion: 1,
            },
            select: { id: true },
        });

        const now = new Date("2026-09-01T12:00:00.000Z");
        const rootRunIds: string[] = [];
        const allRunIds: string[] = [];
        const expectedTriggersByRoot = new Map<string, Set<string>>();

        for (let r = 0; r < rootCount; r += 1) {
            let parentRunId: string | null = null;
            const chainTriggerIds = new Set<string>();
            for (let d = 0; d < depth; d += 1) {
                const runId = `run-r${r}-d${d}-${randomUUID()}`;
                const triggerId = triggerIds[d]!;
                chainTriggerIds.add(triggerId);

                let encodedCause;
                if (d === 0) {
                    encodedCause = encodeAutomationRunCause(
                        AutomationRunCauseSchema.parse({
                            kind: "trigger",
                            triggerKind: "schedule",
                            triggerId,
                            triggerRevision: 0,
                            occurrenceKey: occurrenceKey(`occ-r${r}-d${d}-${randomUUID()}`),
                            occurredAt: now.getTime(),
                            evidence: { scheduledFor: now.getTime() },
                        }),
                    );
                } else if (d % 3 === 1) {
                    encodedCause = encodeAutomationRunCause(
                        AutomationRunCauseSchema.parse({
                            kind: "trigger",
                            triggerKind: "runLifecycle",
                            triggerId,
                            triggerRevision: 0,
                            occurrenceKey: occurrenceKey(`occ-r${r}-d${d}-${randomUUID()}`),
                            occurredAt: now.getTime(),
                            evidence: {
                                condition: "terminal",
                                sourceRevision: 1,
                                source: { kind: "workflow_run", runId: parentRunId! },
                            },
                        }),
                    );
                } else if (d % 3 === 2) {
                    encodedCause = encodeAutomationRunCause(
                        AutomationRunCauseSchema.parse({
                            kind: "trigger",
                            triggerKind: "action",
                            triggerId,
                            triggerRevision: 0,
                            occurrenceKey: occurrenceKey(`occ-r${r}-d${d}-${randomUUID()}`),
                            occurredAt: now.getTime(),
                            evidence: {
                                actionId: "session.archive",
                                requestId: `req-r${r}-d${d}`,
                                phase: "after",
                                status: "succeeded",
                                originRunId: parentRunId!,
                            },
                        }),
                    );
                } else {
                    encodedCause = encodeAutomationRunCause(
                        AutomationRunCauseSchema.parse({
                            kind: "trigger",
                            triggerKind: "sessionLifecycle",
                            triggerId,
                            triggerRevision: 0,
                            occurrenceKey: occurrenceKey(`occ-r${r}-d${d}-${randomUUID()}`),
                            occurredAt: now.getTime(),
                            evidence: {
                                event: "sessionArchived",
                                sourceSessionId: `sess-r${r}-d${d}`,
                                originRunId: parentRunId!,
                                policy: { kind: "everyMatch" },
                            },
                        }),
                    );
                }

                await db.automationRun.create({
                    data: {
                        id: runId,
                        accountId: account.id,
                        automationId,
                        originKind: "automation",
                        state: "succeeded",
                        scheduledAt: now,
                        dueAt: now,
                        ...encodedCause,
                    },
                    select: { id: true },
                });
                allRunIds.push(runId);
                parentRunId = runId;
            }
            rootRunIds.push(parentRunId!);
            expectedTriggersByRoot.set(parentRunId!, chainTriggerIds);
        }

        return { accountId: account.id, automationId, rootRunIds, allRunIds, triggerIds, expectedTriggersByRoot };
    }

    it("keeps cause reads independent of ancestor depth while preserving every ancestor", async () => {
        const samples: Array<{ depth: number; readQueries: number; sqlCount: number }> = [];
        for (const depth of [1, 10]) {
            const fixture = await seedChainFixtures(2, depth);
            const measured = await captureSqlTelemetry(() => inReadSnapshot((tx) =>
                readAutomationRunCauseChainTx(tx, fixture.rootRunIds)));
            expect(measured.result.runIds).toEqual(new Set(fixture.allRunIds));
            expect(measured.result.triggerIds).toEqual(new Set(fixture.triggerIds));
            const summary = measured.summary!;
            samples.push({ depth, readQueries: countAllSelectOrWith(summary), sqlCount: summary.sqlCount });
        }
        // The resource owner batches roots into a recursive query. Deeper ancestry
        // changes returned data, not the number of database round trips.
        expect(samples[0]!.readQueries).toBeGreaterThan(0);
        expect(samples[1]!.readQueries).toBe(samples[0]!.readQueries);
    });

    it("walks 20 roots x depth 10 (200 runs) in O(1) SQL via recursive CTE with zero giant Zod parse", async () => {
        const fixture = await seedChainFixtures(20, 10);

        // Warm once to exclude first-query SQLite plan cache noise from wall-time.
        await inReadSnapshot((tx) => readAutomationRunCauseChainTx(tx, [fixture.rootRunIds[0]!]));

        const startMs = performance.now();
        const measured = await captureSqlTelemetry(
            async () => inReadSnapshot((tx) => readAutomationRunCauseChainTx(tx, fixture.rootRunIds)),
        );
        const wallMs = performance.now() - startMs;

        const summary = measured.summary!;
        const readQueries = countAllSelectOrWith(summary);
        const metrics = {
            sqlCount: summary.sqlCount,
            readQueries,
            runSelects: countTableReads(summary, "AutomationRun"),
            wallMs: Number(wallMs.toFixed(2)),
            runCount: measured.result.runIds.size,
            triggerCount: measured.result.triggerIds.size,
        };
        // eslint-disable-next-line no-console
        console.log("[W35-C cause-chain metrics]", JSON.stringify(metrics));

        expect(measured.result.runIds.size).toBe(200);
        expect(measured.result.triggerIds.size).toBe(10);
        expect(measured.result.sessionLifecycleEvents.has("sessionArchived")).toBe(true);

        // Cost contract: single recursive CTE (not 10 depth round-trips!) + fast CPU.
        expect(readQueries).toBeLessThanOrEqual(2);
        expect(summary.sqlCount).toBeLessThanOrEqual(5);

        // Also verify per-root trigger projection matches exact expected sets.
        const byRoot = await inReadSnapshot((tx) =>
            readAutomationRunOriginTriggerIdsByRunIdTx(tx, fixture.rootRunIds),
        );
        expect(byRoot.size).toBe(20);
        for (const rootId of fixture.rootRunIds) {
            expect(byRoot.get(rootId)).toEqual(fixture.expectedTriggersByRoot.get(rootId));
        }
    });

    it("traverses Session.originRunId, SessionTurn.workflowInvocationJson, cycles, and missing parents accurately", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const automationId = `auto-edge-${randomUUID()}`;
        const trigA = AutomationTriggerIdSchema.parse(randomUUID());
        const trigB = AutomationTriggerIdSchema.parse(randomUUID());
        const trigC = AutomationTriggerIdSchema.parse(randomUUID());
        const trigD = AutomationTriggerIdSchema.parse(randomUUID());
        const now = new Date("2026-09-01T12:00:00.000Z");

        await db.automation.create({
            data: {
                id: automationId,
                accountId: account.id,
                name: "W35-C Edge Cases",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: "{}",
                templateVersion: 1,
            },
        });

        const missingParentId = `run-missing-${randomUUID()}`;
        const run0Id = `run-0-${randomUUID()}`;
        const run1Id = `run-1-${randomUUID()}`;
        const run2Id = `run-2-${randomUUID()}`;
        const cycleAId = `run-cycle-a-${randomUUID()}`;
        const cycleBId = `run-cycle-b-${randomUUID()}`;

        const sessionId = `sess-edge-${randomUUID()}`;
        await db.session.create({
            data: {
                id: sessionId,
                accountId: account.id,
                tag: `edge-${randomUUID()}`,
                metadata: "{}",
                originRunId: run0Id,
            },
        });
        await db.sessionTurn.create({
            data: {
                sessionId,
                turnId: "turn-wf-1",
                status: "completed",
                initiator: "workflow",
                workDepth: 1,
                workflowInvocationJson: JSON.stringify({ runId: run1Id, invocationRecordId: "inv-1" }),
                startedAt: 1n,
                updatedAt: 2n,
            },
        });

        // run2 (parentTurnCompleted via SessionTurn) -> run1 (sessionStarted via Session.originRunId) -> run0 (sessionArchived -> missingParentId)
        await db.automationRun.create({
            data: {
                id: run0Id,
                accountId: account.id,
                automationId,
                originKind: "automation",
                state: "succeeded",
                scheduledAt: now,
                dueAt: now,
                ...encodeAutomationRunCause(
                    AutomationRunCauseSchema.parse({
                        kind: "trigger",
                        triggerKind: "sessionLifecycle",
                        triggerId: trigA,
                        triggerRevision: 0,
                        occurrenceKey: occurrenceKey(`occ-0-${randomUUID()}`),
                        occurredAt: now.getTime(),
                        evidence: {
                            event: "sessionArchived",
                            sourceSessionId: sessionId,
                            originRunId: missingParentId,
                            policy: { kind: "everyMatch" },
                        },
                    }),
                ),
            },
        });
        await db.automationRun.create({
            data: {
                id: run1Id,
                accountId: account.id,
                automationId,
                originKind: "automation",
                state: "succeeded",
                scheduledAt: now,
                dueAt: now,
                ...encodeAutomationRunCause(
                    AutomationRunCauseSchema.parse({
                        kind: "trigger",
                        triggerKind: "sessionLifecycle",
                        triggerId: trigA,
                        triggerRevision: 0,
                        occurrenceKey: occurrenceKey(`occ-1-${randomUUID()}`),
                        occurredAt: now.getTime(),
                        evidence: {
                            event: "sessionStarted",
                            sourceSessionId: sessionId,
                            policy: { kind: "everyMatch" },
                        },
                    }),
                ),
            },
        });
        await db.automationRun.create({
            data: {
                id: run2Id,
                accountId: account.id,
                automationId,
                originKind: "automation",
                state: "succeeded",
                scheduledAt: now,
                dueAt: now,
                ...encodeAutomationRunCause(
                    AutomationRunCauseSchema.parse({
                        kind: "trigger",
                        triggerKind: "sessionLifecycle",
                        triggerId: trigB,
                        triggerRevision: 0,
                        occurrenceKey: occurrenceKey(`occ-2-${randomUUID()}`),
                        occurredAt: now.getTime(),
                        evidence: {
                            event: "parentTurnCompleted",
                            sourceSessionId: sessionId,
                            sourceTurnId: "turn-wf-1",
                            policy: { kind: "everyMatch" },
                        },
                    }),
                ),
            },
        });

        // Cycle: cycleA -> cycleB -> cycleA
        await db.automationRun.create({
            data: {
                id: cycleAId,
                accountId: account.id,
                automationId,
                originKind: "automation",
                state: "succeeded",
                scheduledAt: now,
                dueAt: now,
                ...encodeAutomationRunCause(
                    AutomationRunCauseSchema.parse({
                        kind: "trigger",
                        triggerKind: "runLifecycle",
                        triggerId: trigC,
                        triggerRevision: 0,
                        occurrenceKey: occurrenceKey(`occ-ca-${randomUUID()}`),
                        occurredAt: now.getTime(),
                        evidence: {
                            condition: "terminal",
                            sourceRevision: 1,
                            source: { kind: "workflow_run", runId: cycleBId },
                        },
                    }),
                ),
            },
        });
        await db.automationRun.create({
            data: {
                id: cycleBId,
                accountId: account.id,
                automationId,
                originKind: "automation",
                state: "succeeded",
                scheduledAt: now,
                dueAt: now,
                ...encodeAutomationRunCause(
                    AutomationRunCauseSchema.parse({
                        kind: "trigger",
                        triggerKind: "runLifecycle",
                        triggerId: trigD,
                        triggerRevision: 0,
                        occurrenceKey: occurrenceKey(`occ-cb-${randomUUID()}`),
                        occurredAt: now.getTime(),
                        evidence: {
                            condition: "terminal",
                            sourceRevision: 1,
                            source: { kind: "workflow_run", runId: cycleAId },
                        },
                    }),
                ),
            },
        });

        const measured = await captureSqlTelemetry(
            async () => inReadSnapshot((tx) => readAutomationRunCauseChainTx(tx, [run2Id, cycleAId])),
        );

        expect(measured.result.runIds).toEqual(new Set([run2Id, run1Id, run0Id, missingParentId, cycleAId, cycleBId]));
        expect(measured.result.triggerIds).toEqual(new Set([trigA, trigB, trigC, trigD]));
        expect(measured.result.sessionLifecycleEvents).toEqual(
            new Set(["parentTurnCompleted", "sessionStarted", "sessionArchived"]),
        );
        expect(countAllSelectOrWith(measured.summary!)).toBeLessThanOrEqual(2);
    });
});
