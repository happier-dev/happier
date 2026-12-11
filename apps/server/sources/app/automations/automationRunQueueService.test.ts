import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    parseAutomationRunExecutionRecipeV1,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
    type AutomationStoredDefinitionExecutionRecipeV1,
} from "@happier-dev/protocol";

const transaction = vi.hoisted(() => vi.fn());
// This in-memory Prisma boundary models SQLite; PostgreSQL SQL/budgets run in the real DB-contract lane.
beforeEach(() => vi.stubEnv("HAPPIER_DB_PROVIDER", "sqlite"));
afterEach(() => vi.unstubAllEnvs());
// Only Prisma is faked; Run admission, Account changes and after-commit behavior stay real.
vi.mock("@/storage/db", () => ({ db: { $transaction: transaction } }));
import { encodeScheduleTriggerPolicyEnvelopeV1 } from "../workflows/workflowPreflightAndDedupe";
import { inTx, type ResolvedTransactionResult, type Tx } from "@/storage/inTx";

import {
    admitDueAutomationScheduleTriggerTx as admitDueAutomationScheduleTriggerOwner,
    admitDueAutomationScheduleTriggersTx as admitDueAutomationScheduleTriggersOwner,
    ensureAutomationScheduleCursorsTx as ensureAutomationScheduleCursorsOwner,
    resolveScheduledRunDueAt,
} from "./automationRunQueueService";

async function inFixtureTransaction<T>(tx: Tx, operation: (tx: Tx) => Promise<T>): Promise<ResolvedTransactionResult<T>> {
    transaction.mockImplementationOnce(async (callback: (tx: Tx) => Promise<unknown>) => callback(tx));
    return inTx(operation);
}

function admitDueAutomationScheduleTriggerTx(params: Parameters<typeof admitDueAutomationScheduleTriggerOwner>[0]) {
    return inFixtureTransaction(params.tx, (tx) => admitDueAutomationScheduleTriggerOwner({ ...params, tx }));
}

function admitDueAutomationScheduleTriggersTx(params: Parameters<typeof admitDueAutomationScheduleTriggersOwner>[0]) {
    return inFixtureTransaction(params.tx, (tx) => admitDueAutomationScheduleTriggersOwner({ ...params, tx }));
}

function ensureAutomationScheduleCursorsTx(params: Parameters<typeof ensureAutomationScheduleCursorsOwner>[0]) {
    return inFixtureTransaction(params.tx, (tx) => ensureAutomationScheduleCursorsOwner({ ...params, tx }));
}

function strictRecipe(params: Readonly<{
    templateVersion: number;
    prompt: string;
}>): string {
    const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: params.templateVersion,
        template: { t: "plain", v: { v: 1, prompt: params.prompt } },
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server", machineId: "machine" },
                directory: { kind: "path", path: "/tmp/automation-run-queue" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
    } satisfies AutomationStoredDefinitionExecutionRecipeV1);
    if (serialized.kind !== "available") throw new Error("Test recipe did not serialize");
    return serialized.serialized;
}

function txFixture(params: Readonly<{
    recipe?: string;
    templateVersion?: number;
    assignments?: readonly (string | Readonly<{ machineId: string; priority: number }>)[];
    triggers?: readonly Readonly<{
        id: string;
        revision: number;
        scheduleKind: "interval" | "cron" | "once";
        scheduleExpr: string | null;
        everyMs: number | null;
        timezone: string | null;
        nextRunAt: Date | null;
        schedulePolicyEnvelope?: string | null;
    }>[];
}> = {}) {
    let recipe = params.recipe ?? strictRecipe({ templateVersion: 1, prompt: "current recipe" });
    let templateVersion = params.templateVersion ?? 1;
    let assignments = (params.assignments ?? ["machine"]).map((assignment) => {
        const value = typeof assignment === "string"
            ? { machineId: assignment, priority: 0 }
            : assignment;
        return {
            ...value,
            machine: {
                accountId: "account",
                revokedAt: null,
                replacedByMachineId: null,
            },
        };
    });
    const triggers = [...(params.triggers ?? [])];
    const created: Array<Record<string, unknown>> = [];
    const runAssignments: Array<Record<string, unknown>> = [];
    const triggerUpdates: Array<Record<string, unknown>> = [];
    let accountSeq = 0;
    const tx = {
        simpleCache: { findUnique: vi.fn(async () => null) },
        managedMachine: { findFirst: vi.fn(async () => null) },
        homeSettings: { findUnique: vi.fn(async () => null) },
        homeGovernancePolicy: { findUnique: vi.fn(async () => null) },
        account: {
            update: vi.fn(async () => ({ seq: ++accountSeq })),
        },
        accountChange: { upsert: vi.fn(async () => ({})) },
        automation: {
            findUnique: vi.fn(async () => ({
                id: "automation",
                accountId: "account",
                enabled: true,
                deletedAt: null,
                triggers,
            })),
            findMany: vi.fn(async () => [{
                id: "automation",
                enabled: true,
                scopeSessionId: null,
                targetType: "new_session",
                templateVersion,
                templateCiphertext: recipe,
                assignments,
                triggers: [],
            }]),
            findFirst: vi.fn(async () => ({
                enabled: true,
                scopeSessionId: null,
                targetType: "new_session",
                templateVersion,
                templateCiphertext: recipe,
                assignments,
            })),
            update: vi.fn(async () => ({})),
        },
        automationTrigger: {
            findMany: vi.fn(async (query: Readonly<{
                where?: Readonly<{ kind?: string; automation?: Readonly<{ scopeSessionId?: unknown }> }>;
            }>) => query.where?.kind === "runLifecycle" || query.where?.automation?.scopeSessionId
                ? []
                : triggers.map((trigger) => ({
                    ...trigger,
                    automationId: "automation",
                    enabled: true,
                    deletedAt: null,
                    kind: "schedule",
                    eventPluginId: null,
                    eventLocalId: null,
                    sourceSelectorId: null,
                    sessionLifecycleFilterJson: null,
                    sessionLifecycleEventsJson: null,
                    sessionLifecyclePolicyKind: null,
                    sessionLifecycleMatchCount: null,
                    remainingOccurrences: null,
                    sourceSessionId: null,
                    sourceTurnId: null,
                    automation: { accountId: "account", scopeSessionId: null },
                }))),
            findFirst: vi.fn(async ({ where }: { where: {
                id: string;
                revision?: number;
                nextRunAt?: Date;
            } }) => {
                const trigger = triggers.find((candidate) => candidate.id === where.id);
                if (
                    !trigger
                    || (where.revision !== undefined && trigger.revision !== where.revision)
                    || (where.nextRunAt instanceof Date
                        && trigger.nextRunAt?.getTime() !== where.nextRunAt.getTime())
                ) return null;
                return trigger
                    ? {
                        ...trigger,
                        automationId: "automation",
                        enabled: true,
                        deletedAt: null,
                        kind: "schedule",
                        automation: { accountId: "account", scopeSessionId: null },
                    }
                    : null;
            }),
            updateMany: vi.fn(async (query: Record<string, unknown>) => {
                triggerUpdates.push(query);
                return { count: 1 };
            }),
        },
        automationRun: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
                const run = created.find(row => row.id === where.id);
                return run ? { ...run, claimedByMachineId: null,
                    assignments: runAssignments.filter(assignment => assignment.runId === run.id) } : null;
            }),
            findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => created.filter((run) => {
                const triggerIdFilter = where.triggerId as string | { in?: readonly string[] } | undefined;
                const stateFilter = where.state as { notIn?: readonly string[] } | undefined;
                return (
                    (where.accountId === undefined || run.accountId === where.accountId)
                    && (triggerIdFilter === undefined
                        || (typeof triggerIdFilter === "string"
                            ? run.triggerId === triggerIdFilter
                            : Array.isArray(triggerIdFilter.in) && triggerIdFilter.in.includes(String(run.triggerId))))
                    && (typeof where.causeTriggerKind !== "string" || run.causeTriggerKind === where.causeTriggerKind)
                    && (!Array.isArray(stateFilter?.notIn) || !stateFilter.notIn.includes(String(run.state)))
                    && (!Array.isArray(where.OR) || where.OR.some((discriminator: Record<string, unknown>) => (
                        Object.entries(discriminator).every(([key, value]) => run[key] === value)
                    )))
                );
            })),
            findFirst: vi.fn(async ({ where }: { where: Readonly<{
                triggerId?: string;
                causeTriggerKind?: string;
                occurrenceKey?: string;
                automationId?: string;
                legacyManualIdempotencyKey?: string;
                state?: Readonly<{ notIn?: readonly string[] }>;
            }> }) => created.find((run) => {
                const state = run.state as string;
                return (
                    (where.triggerId === undefined || run.triggerId === where.triggerId)
                    && (where.causeTriggerKind === undefined || run.causeTriggerKind === where.causeTriggerKind)
                    && (where.occurrenceKey === undefined || run.occurrenceKey === where.occurrenceKey)
                    && (where.automationId === undefined || run.automationId === where.automationId)
                    && (where.legacyManualIdempotencyKey === undefined
                        || run.legacyManualIdempotencyKey === where.legacyManualIdempotencyKey)
                    && (!Array.isArray(where.state?.notIn) || !where.state.notIn.includes(state))
                );
            }) ?? null),
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                const run = {
                    id: `run-${created.length + 1}`,
                    originKind: "automation",
                    originSessionId: null,
                    ...data,
                    createdAt: new Date("2026-08-27T12:00:00.000Z"),
                    updatedAt: new Date("2026-08-27T12:00:00.000Z"),
                };
                created.push(run);
                const nestedAssignments = (data.assignments as {
                    create?: Array<{ machineId: string; priority: number }>;
                } | undefined)?.create ?? [];
                runAssignments.push(...nestedAssignments.map((assignment) => ({
                    runId: run.id,
                    ...assignment,
                })));
                return run;
            }),
        },
    };
    return {
        // The synthetic adapter implements only database methods reached by these global schedules.
        tx: tx as unknown as Tx,
        created,
        runAssignments,
        triggerUpdates,
        editDefinition(next: Readonly<{
            recipe: string;
            templateVersion: number;
            assignments: readonly Readonly<{ machineId: string; priority: number }>[];
        }>) {
            recipe = next.recipe;
            templateVersion = next.templateVersion;
            assignments = next.assignments.map((assignment) => ({
                ...assignment,
                machine: {
                    accountId: "account",
                    revokedAt: null,
                    replacedByMachineId: null,
                },
            }));
        },
        editTrigger(triggerId: string, next: Readonly<{ revision: number; nextRunAt: Date }>) {
            const index = triggers.findIndex((trigger) => trigger.id === triggerId);
            if (index < 0) throw new Error(`Unknown trigger ${triggerId}`);
            triggers[index] = { ...triggers[index]!, ...next };
        },
    };
}

describe("Automation Run queue admission", () => {
    it("computes the next interval occurrence without treating an overdue hint as authority", () => {
        const now = new Date("2026-08-27T12:00:00.000Z");
        expect(resolveScheduledRunDueAt({
            now,
            scheduleKind: "interval",
            everyMs: 60_000,
            scheduleExpr: null,
            timezone: null,
            nextRunAt: new Date("2026-08-27T11:59:00.000Z"),
        })?.toISOString()).toBe("2026-08-27T12:01:00.000Z");
    });

    it("initializes every schedule cursor without admitting a future Run", async () => {
        const fixture = txFixture({
            triggers: [
                {
                    id: "schedule-one",
                    revision: 3,
                    scheduleKind: "interval",
                    scheduleExpr: null,
                    everyMs: 60_000,
                    timezone: null,
                    nextRunAt: null,
                },
                {
                    id: "schedule-two",
                    revision: 8,
                    scheduleKind: "interval",
                    scheduleExpr: null,
                    everyMs: 120_000,
                    timezone: null,
                    nextRunAt: null,
                },
            ],
        });
        const now = new Date("2026-08-27T12:00:00.000Z");

        await ensureAutomationScheduleCursorsTx({
            tx: fixture.tx,
            automationId: "automation",
            now,
        });

        expect(fixture.created).toHaveLength(0);
        expect(fixture.triggerUpdates).toHaveLength(2);
        expect(fixture.triggerUpdates.map((update) => update.data)).toEqual([
            { nextRunAt: new Date("2026-08-27T12:01:00.000Z") },
            { nextRunAt: new Date("2026-08-27T12:02:00.000Z") },
        ]);
    });

    it("admits a due schedule through the shared occurrence owner", async () => {
        const fixture = txFixture({
            triggers: [{
                id: "schedule-at-capacity",
                revision: 4,
                scheduleKind: "interval",
                scheduleExpr: null,
                everyMs: 60_000,
                timezone: null,
                nextRunAt: new Date("2026-08-27T12:00:00.000Z"),
            }],
        });
        const now = new Date("2026-08-27T12:00:00.000Z");

        const result = await admitDueAutomationScheduleTriggerTx({
            tx: fixture.tx,
            triggerId: "schedule-at-capacity",
            expectedRevision: 4,
            expectedNextRunAt: now,
            now,
        });

        expect(result?.kind).toBe("admitted");
        expect(fixture.created[0]).toMatchObject({
            state: "queued",
            triggerId: "schedule-at-capacity",
            causeKind: "trigger",
            causeTriggerKind: "schedule",
            causeTriggerRevision: 4,
            executionDispatchState: null,
        });
        expect(fixture.triggerUpdates).toEqual([]);
    });

    it("admits no Run when the enabled definition has zero enabled assignments", async () => {
        const dueAt = new Date("2026-08-27T12:00:00.000Z");
        const fixture = txFixture({
            assignments: [],
            triggers: [{
                id: "schedule-unassigned",
                revision: 2,
                scheduleKind: "interval",
                scheduleExpr: null,
                everyMs: 60_000,
                timezone: null,
                nextRunAt: dueAt,
            }],
        });

        // Defense in depth: the definition writers reject an enabled
        // Automation with zero enabled assignments; a corrupted or raced legacy
        // row must yield a typed non-admission and no permanently unclaimable
        // queued Run.
        const result = await admitDueAutomationScheduleTriggerTx({
            tx: fixture.tx,
            triggerId: "schedule-unassigned",
            expectedRevision: 2,
            expectedNextRunAt: dueAt,
            now: dueAt,
        });

        expect(result).toBeNull();
        expect(fixture.created).toHaveLength(0);
        expect(fixture.runAssignments).toHaveLength(0);
    });

    it("freezes the due-time recipe and assignments and rejoins those bytes after later edits", async () => {
        const dueAt = new Date("2026-08-27T12:00:00.000Z");
        const fixture = txFixture({
            recipe: strictRecipe({ templateVersion: 1, prompt: "before due" }),
            templateVersion: 1,
            assignments: [{ machineId: "machine-before", priority: 1 }],
            triggers: [{
                id: "schedule-current",
                revision: 6,
                scheduleKind: "interval",
                scheduleExpr: null,
                everyMs: 60_000,
                timezone: null,
                nextRunAt: dueAt,
            }],
        });
        fixture.editDefinition({
            recipe: strictRecipe({ templateVersion: 2, prompt: "edited before admission" }),
            templateVersion: 2,
            assignments: [{ machineId: "machine-at-due", priority: 9 }],
        });

        const admitted = await admitDueAutomationScheduleTriggerTx({
            tx: fixture.tx,
            triggerId: "schedule-current",
            expectedRevision: 6,
            expectedNextRunAt: dueAt,
            now: dueAt,
        });
        const frozenEnvelope = fixture.created[0]?.executionInputEnvelope as string;
        expect(admitted?.kind).toBe("admitted");
        expect(parseAutomationRunExecutionRecipeV1(frozenEnvelope)).toMatchObject({
            kind: "available",
            recipe: { templateVersion: 2, assignmentMachineIds: ["machine-at-due"] },
        });

        fixture.editDefinition({
            recipe: strictRecipe({ templateVersion: 3, prompt: "edited after admission" }),
            templateVersion: 3,
            assignments: [{ machineId: "machine-after", priority: 2 }],
        });
        const rejoined = await admitDueAutomationScheduleTriggerTx({
            tx: fixture.tx,
            triggerId: "schedule-current",
            expectedRevision: 6,
            expectedNextRunAt: dueAt,
            now: new Date("2026-08-27T12:00:30.000Z"),
        });

        expect(rejoined?.kind).toBe("rejoined");
        expect(fixture.created).toHaveLength(1);
        expect(fixture.created[0]?.executionInputEnvelope).toBe(frozenEnvelope);
        expect(fixture.runAssignments).toEqual([{
            runId: "run-1",
            machineId: "machine-at-due",
            priority: 9,
        }]);
    });

    it("admits independent due occurrences for every schedule trigger", async () => {
        const dueAt = new Date("2026-08-27T12:00:00.000Z");
        const fixture = txFixture({
            triggers: [
                {
                    id: "schedule-one",
                    revision: 2,
                    scheduleKind: "interval",
                    scheduleExpr: null,
                    everyMs: 60_000,
                    timezone: null,
                    nextRunAt: dueAt,
                },
                {
                    id: "schedule-two",
                    revision: 5,
                    scheduleKind: "interval",
                    scheduleExpr: null,
                    everyMs: 120_000,
                    timezone: null,
                    nextRunAt: dueAt,
                },
            ],
        });

        for (const trigger of [{ id: "schedule-one", revision: 2 }, { id: "schedule-two", revision: 5 }]) {
            await admitDueAutomationScheduleTriggerTx({
                tx: fixture.tx,
                triggerId: trigger.id,
                expectedRevision: trigger.revision,
                expectedNextRunAt: dueAt,
                now: dueAt,
            });
        }

        expect(fixture.created.map((run) => run.triggerId)).toEqual(["schedule-one", "schedule-two"]);
    });

    it("suppresses an edited schedule cursor until the prior trigger Run is terminal", async () => {
        const firstDueAt = new Date("2026-08-27T12:00:00.000Z");
        const fixture = txFixture({
            triggers: [{
                id: "schedule-edited",
                revision: 1,
                scheduleKind: "interval",
                scheduleExpr: null,
                everyMs: 60_000,
                timezone: null,
                nextRunAt: firstDueAt,
            }],
        });
        await admitDueAutomationScheduleTriggerTx({
            tx: fixture.tx,
            triggerId: "schedule-edited",
            expectedRevision: 1,
            expectedNextRunAt: firstDueAt,
            now: firstDueAt,
        });

        const editedDueAt = new Date("2026-08-27T12:05:00.000Z");
        fixture.editTrigger("schedule-edited", { revision: 2, nextRunAt: editedDueAt });
        const suppressed = await admitDueAutomationScheduleTriggerTx({
            tx: fixture.tx,
            triggerId: "schedule-edited",
            expectedRevision: 2,
            expectedNextRunAt: editedDueAt,
            now: editedDueAt,
        });

        expect(suppressed).toBeNull();
        expect(fixture.created).toHaveLength(1);
    });

    it("advances nextRunAt cleanly when a scheduled trigger is rejected by preflightFilter", async () => {
        const dueAt = new Date("2026-08-27T12:00:00.000Z");
        const fixture = txFixture({
            triggers: [{
                id: "schedule-preflight-recurring",
                revision: 2,
                scheduleKind: "interval",
                scheduleExpr: null,
                everyMs: 60_000,
                timezone: null,
                nextRunAt: dueAt,
                schedulePolicyEnvelope: encodeScheduleTriggerPolicyEnvelopeV1({
                    preflightFilter: { v: 1, all: [{ op: "eq", field: "/triggerId", value: "nonmatching-trigger" }] },
                }),
            }],
        });

        const admitted = await admitDueAutomationScheduleTriggersTx({
            tx: fixture.tx,
            accountId: "account",
            candidates: [{
                triggerId: "schedule-preflight-recurring",
                expectedRevision: 2,
                expectedNextRunAt: dueAt,
            }],
            now: dueAt,
        });

        expect(admitted).toMatchObject([{ run: { state: "skipped", errorCode: "no_work" } }]);
        expect(fixture.created).toHaveLength(1);
        expect(fixture.triggerUpdates).toHaveLength(1);
        expect(fixture.triggerUpdates[0]?.data).toEqual({
            nextRunAt: new Date("2026-08-27T12:01:00.000Z"),
        });
    });

    it("tombstones a once schedule trigger when rejected by preflightFilter", async () => {
        const dueAt = new Date("2026-08-27T12:00:00.000Z");
        const fixture = txFixture({
            triggers: [{
                id: "schedule-preflight-once",
                revision: 3,
                scheduleKind: "once",
                scheduleExpr: null,
                everyMs: null,
                timezone: null,
                nextRunAt: dueAt,
                schedulePolicyEnvelope: encodeScheduleTriggerPolicyEnvelopeV1({
                    preflightFilter: { v: 1, all: [{ op: "eq", field: "/triggerId", value: "nonmatching-trigger" }] },
                }),
            }],
        });

        const admitted = await admitDueAutomationScheduleTriggersTx({
            tx: fixture.tx,
            accountId: "account",
            candidates: [{
                triggerId: "schedule-preflight-once",
                expectedRevision: 3,
                expectedNextRunAt: dueAt,
            }],
            now: dueAt,
        });

        expect(admitted).toMatchObject([{ run: { state: "skipped", errorCode: "no_work" } }]);
        expect(fixture.created).toHaveLength(1);
        expect(fixture.triggerUpdates).toHaveLength(1);
        expect(fixture.triggerUpdates[0]?.data).toEqual({
            nextRunAt: null,
            remainingOccurrences: 0,
        });
    });

});
