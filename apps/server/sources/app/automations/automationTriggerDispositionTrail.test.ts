import { describe, expect, it, vi } from "vitest";
import {
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
} from "@happier-dev/protocol";
import { projectTriageEntryAutomationSubjectV1 } from "@happier-dev/protocol/automations/automationSubjectV1";
import type { Tx } from "@/storage/inTx";

const admissionTestState = vi.hoisted(() => ({
    currentTx: null as unknown as Tx,
    admitRunsResult: [] as Array<
        | { kind: "admitted"; run: { id: string; errorCode: string | null } }
        | { kind: "ineligible"; reason: string }
    >,
    encryptionAccount: null as null | {
        currentness: { encryptionMode: "plain" | "e2ee" };
        version: number;
        contentKeyFingerprint: string | null;
    },
    eventDeclarationRelease: null as null | Record<string, unknown>,
}));

vi.mock("@/storage/db", () => ({
    db: {
        $transaction: async <T>(fn: (tx: Tx) => Promise<T>) => await fn(admissionTestState.currentTx),
    },
}));

vi.mock("@/app/workflows/acquireWorkflowPublicationLocksInTx", () => ({
    acquireWorkflowPublicationLocksInTx: vi.fn(async () => {}),
}));

vi.mock("@/app/encryption/accountEncryptionTransition", () => ({
    acquireAccountEncryptionTransitionFenceInTx: async () => ({
        status: "ready",
        account: admissionTestState.encryptionAccount ?? {
            currentness: { encryptionMode: "plain" },
            version: 1,
            contentKeyFingerprint: null,
        },
    }),
}));

vi.mock("@/app/serverIdentity/serverIdentity", () => ({
    getOrCreateServerIdentityId: async () => "srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    readCurrentServerIdentityId: async () => "srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
}));

vi.mock("./automationEventCurrentness", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./automationEventCurrentness")>();
    return {
        ...actual,
        assertCurrentAutomationEventCallerMaterializationTx: async () => ({
            version: "1.0.0",
            pluginMaterializationRevision: 1n,
            eventDeclarationRelease: admissionTestState.eventDeclarationRelease ?? {
                pluginId: "com.happier.disposition-live-test",
                version: "1.0.0",
                releaseHash: "a".repeat(64),
            },
        }),
        resolveCurrentAutomationEventContributionTx: async () => ({
            payloadSchema: { type: "object" },
            automation: {
                source: {
                    sourceContractVersion: 1,
                    supportedObservationTransports: ["checkpointedPull"],
                },
                subjects: [],
            },
            subjectKinds: [],
        }),
    };
});

vi.mock("./automationRunAdmissionService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./automationRunAdmissionService")>();
    return {
        ...actual,
        admitAutomationRunsTx: vi.fn(async () => admissionTestState.admitRunsResult),
    };
});

import {
    AUTOMATION_TRIGGER_DISPOSITION_CODES_V1,
    projectTriggerDispositionTrailV1,
    type AutomationTriggerDispositionEntryV1,
} from "@happier-dev/protocol/automations/automationTriggerDispositionV1";
import {
    admitAutomationEventV1,
    classifyAutomationAdmissionDispositionV1,
    createBoundedTriggerDispositionTrailStore,
    listTriggerDispositionsForAutomation,
    readTriggerDispositionTrailV1,
    recordTriggerDispositionV1,
} from "./automationEventAdmissionService";

describe("bounded 5-state trigger disposition trail", () => {
    it("exposes all 5 canonical disposition states", () => {
        expect(AUTOMATION_TRIGGER_DISPOSITION_CODES_V1).toEqual([
            "source_unavailable",
            "no_matching_event",
            "filter_rejected",
            "admitted_ran",
            "failed",
        ]);
    });

    it("classifies server admission outcomes into canonical disposition codes", () => {
        expect(classifyAutomationAdmissionDispositionV1({ kind: "blocked", reason: "temporarilyUnavailable", checkpointSafe: false })).toBe("source_unavailable");
        expect(classifyAutomationAdmissionDispositionV1({ kind: "refreshDefinition", reason: "observationTargetChanged", checkpointSafe: false })).toBe("source_unavailable");
        expect(classifyAutomationAdmissionDispositionV1({ kind: "skipped", reason: "filtered", checkpointSafe: true })).toBe("filter_rejected");
        // Non-filter skips must NOT be mislabeled as filter_rejected
        expect(classifyAutomationAdmissionDispositionV1({ kind: "skipped", reason: "outsideFreshness", checkpointSafe: true })).toBe("no_matching_event");
        expect(classifyAutomationAdmissionDispositionV1({ kind: "skipped", reason: "beforeObservationStart", checkpointSafe: true })).toBe("no_matching_event");
        expect(classifyAutomationAdmissionDispositionV1({ kind: "skipped", reason: "bot_paused", checkpointSafe: true })).toBe("no_matching_event");
        expect(classifyAutomationAdmissionDispositionV1({ kind: "skipped", reason: "overlap_coalesced" as never, checkpointSafe: true })).toBe("no_matching_event");
        expect(classifyAutomationAdmissionDispositionV1({ kind: "admitted", runId: "run-1", checkpointSafe: true })).toBe("admitted_ran");
        expect(classifyAutomationAdmissionDispositionV1({ kind: "rejoined", runId: "run-1", checkpointSafe: true })).toBe("admitted_ran");
        expect(classifyAutomationAdmissionDispositionV1({ kind: "observed", checkpointSafe: true })).toBe("no_matching_event");
    });

    it("records and projects all 5 states with bounded per-trigger retention", () => {
        const store = createBoundedTriggerDispositionTrailStore({ maxPerTrigger: 5 });

        // Empty trigger projects no_matching_event
        const emptyTrail = store.readTrail({ triggerId: "trig-empty", canDecryptContent: true });
        expect(emptyTrail.entries).toHaveLength(0);
        expect(emptyTrail.emptyDisposition).toBe("no_matching_event");

        // Record all 5 dispositions
        store.record({
            id: "d1",
            triggerId: "trig-1",
            automationId: "auto-1",
            disposition: "source_unavailable",
            observedAt: 1000,
            reasonCode: "temporarilyUnavailable",
            payloadExcerpt: "sensitive-source-note",
        });
        store.record({
            id: "d2",
            triggerId: "trig-1",
            automationId: "auto-1",
            disposition: "no_matching_event",
            observedAt: 2000,
        });
        store.record({
            id: "d3",
            triggerId: "trig-1",
            automationId: "auto-1",
            disposition: "filter_rejected",
            observedAt: 3000,
            reasonCode: "filtered",
            filterRuleIndex: 1,
            payloadExcerpt: "secret-invoice.pdf",
        });
        store.record({
            id: "d4",
            triggerId: "trig-1",
            automationId: "auto-1",
            disposition: "admitted_ran",
            observedAt: 4000,
            runId: "run-42",
            payloadExcerpt: "matched-report.pdf",
        });
        store.record({
            id: "d5",
            triggerId: "trig-1",
            automationId: "auto-1",
            disposition: "failed",
            observedAt: 5000,
            runId: "run-43",
            reasonCode: "step_failed",
            payloadExcerpt: "error-context",
        });

        const ownerTrail = store.readTrail({ triggerId: "trig-1", canDecryptContent: true });
        expect(ownerTrail.entries.map((e) => e.disposition)).toEqual([
            "failed",
            "admitted_ran",
            "filter_rejected",
            "no_matching_event",
            "source_unavailable",
        ]);
        expect(ownerTrail.counts).toEqual({
            source_unavailable: 1,
            no_matching_event: 1,
            filter_rejected: 1,
            admitted_ran: 1,
            failed: 1,
        });
        expect(ownerTrail.entries.find((e) => e.id === "d3")?.payloadExcerpt).toBe("secret-invoice.pdf");
        expect(ownerTrail.entries.find((e) => e.id === "d3")?.contentLocked).toBe(false);

        // Overflow bound: 6th entry evicts oldest (d1)
        store.record({
            id: "d6",
            triggerId: "trig-1",
            automationId: "auto-1",
            disposition: "admitted_ran",
            observedAt: 6000,
            runId: "run-44",
        });
        const boundedTrail = store.readTrail({ triggerId: "trig-1", canDecryptContent: true });
        expect(boundedTrail.entries).toHaveLength(5);
        expect(boundedTrail.entries.map((e) => e.id)).toEqual(["d6", "d5", "d4", "d3", "d2"]);
    });

    it("enforces E2EE Content locked boundary for Team viewers without decryption keys", () => {
        const entries: AutomationTriggerDispositionEntryV1[] = [
            {
                v: 1,
                id: "d-filter",
                triggerId: "trig-team",
                automationId: "auto-team",
                disposition: "filter_rejected",
                observedAt: 10_000,
                reasonCode: "filtered",
                filterRuleIndex: 0,
                contentLocked: false,
                payloadExcerpt: "confidential-customer-record.pdf",
            },
            {
                v: 1,
                id: "d-run",
                triggerId: "trig-team",
                automationId: "auto-team",
                disposition: "admitted_ran",
                observedAt: 11_000,
                runId: "run-99",
                contentLocked: false,
                payloadExcerpt: "private-webhook-body",
            },
        ];

        const teamLocked = projectTriggerDispositionTrailV1({
            triggerId: "trig-team",
            entries,
            canDecryptContent: false,
        });

        expect(teamLocked.entries).toHaveLength(2);
        for (const entry of teamLocked.entries) {
            expect(entry.contentLocked).toBe(true);
            expect(entry.payloadExcerpt).toBeUndefined();
        }
        // Non-sensitive disposition metadata remains navigable
        expect(teamLocked.entries[0]?.disposition).toBe("admitted_ran");
        expect(teamLocked.entries[0]?.runId).toBe("run-99");
        expect(teamLocked.entries[1]?.disposition).toBe("filter_rejected");
        expect(teamLocked.entries[1]?.filterRuleIndex).toBe(0);
    });

    it("lists trigger dispositions across triggers for an automation while preserving E2EE content locking", () => {
        const automationId = "auto-list-reader-1";
        recordTriggerDispositionV1({
            id: "list-d1",
            triggerId: "trig-list-a",
            automationId,
            disposition: "filter_rejected",
            observedAt: 20_000,
            reasonCode: "filtered",
            payloadExcerpt: "sensitive-a",
        });
        recordTriggerDispositionV1({
            id: "list-d2",
            triggerId: "trig-list-b",
            automationId,
            disposition: "admitted_ran",
            observedAt: 21_000,
            runId: "run-list-1",
            payloadExcerpt: "sensitive-b",
        });
        recordTriggerDispositionV1({
            id: "list-d-other",
            triggerId: "trig-list-other",
            automationId: "auto-list-reader-other",
            disposition: "failed",
            observedAt: 22_000,
            reasonCode: "boom",
        });

        const ownerList = listTriggerDispositionsForAutomation({
            automationId,
            canDecryptContent: true,
        });
        expect(ownerList.map((e) => e.id)).toEqual(["list-d2", "list-d1"]);
        expect(ownerList[0]?.payloadExcerpt).toBe("sensitive-b");
        expect(ownerList[0]?.contentLocked).toBe(false);

        const lockedList = listTriggerDispositionsForAutomation({
            automationId,
            canDecryptContent: false,
        });
        expect(lockedList.map((e) => e.id)).toEqual(["list-d2", "list-d1"]);
        for (const entry of lockedList) {
            expect(entry.contentLocked).toBe(true);
            expect(entry.payloadExcerpt).toBeUndefined();
        }
    });

    it("populates the bounded trigger disposition trail during live admitAutomationEventV1 calls", async () => {
        const accountId = "acct-disposition-live-1";
        const automationId = "auto-disposition-live-1";
        const triggerAdmitId = AutomationTriggerIdSchema.parse("trig_dispadmit111111111111");
        const triggerFilterId = AutomationTriggerIdSchema.parse("trig_dispfilter11111111111");
        const triggerStaleId = AutomationTriggerIdSchema.parse("trig_dispstale111111111111");
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse("11111111-1111-4111-8111-111111111111");
        const now = Date.now();
        const createdAt = new Date(now - 60_000);

        const makeTriggerRow = (id: string, filter: unknown) => ({
            id,
            automationId,
            enabled: true,
            deletedAt: null,
            revision: 1,
            createdAt,
            kind: "pluginEvent",
            scheduleKind: null,
            eventPluginId: "com.happier.disposition-live-test",
            eventLocalId: "issue-opened",
            sourceSelectorId,
            sourceContractVersion: 1,
            observationTransport: "checkpointedPull",
            webhookEndpointId: null,
            observationStartsAt: createdAt,
            watcherMachineId: "machine-1",
            watcherMachineInstallationId: "install-1",
            watcherPluginId: "com.happier.disposition-live-test",
            watcherMaterializationId: "mat-1",
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1,
                    automationId,
                    triggerId: id,
                    triggerRevision: 1,
                    triggerKind: "pluginEvent",
                    eventRef: { pluginId: "com.happier.disposition-live-test", localId: "issue-opened" },
                    sourceSelectorId,
                },
                definition: {
                    v: 1,
                    sourceInstanceId: "src-disp-1",
                    sourceConfig: {},
                    displayLabel: "Disposition live test source",
                    filter: filter as never ?? null,
                    maximumObservationAgeMs: 60_000,
                },
            })),
            automation: {
                id: automationId,
                enabled: true,
                deletedAt: null,
                scopeSessionId: null,
            },
        });

        const triggerRows = [
            makeTriggerRow(triggerAdmitId, null),
            makeTriggerRow(triggerFilterId, {
                v: 1,
                all: [{ field: "/priority", op: "eq", value: "urgent" }],
            }),
            makeTriggerRow(triggerStaleId, null),
        ];

        admissionTestState.admitRunsResult = [
            { kind: "admitted", run: { id: "run-live-disp-1", errorCode: null } },
        ];
        admissionTestState.currentTx = {
            $queryRaw: async () => [{ statement_timeout: "0" }],
            $executeRawUnsafe: async () => 0,
            $queryRawUnsafe: async () => [],
            account: {
                findUnique: async () => ({ encryptionMode: "plain" }),
            },
            automationRun: {
                findMany: async () => [],
            },
            automationEventCatalogState: {
                findUnique: async () => ({ eventSourceDefinitionsRevision: 1n }),
            },
            automationTrigger: {
                findMany: async () => triggerRows,
            },
        } as unknown as Tx;

        const caller = {
            pluginId: "com.happier.disposition-live-test",
            machineId: "machine-1",
            machineInstallationId: "install-1",
            materializationId: "mat-1",
            occurrenceId: "occ-live-disp-1",
            sourceCustody: {
                kind: "managed" as const,
                immutableGenerationId: "gen-1",
                installSource: "archive" as const,
            },
        };

        const response = await admitAutomationEventV1({
            accountId,
            caller,
            request: {
                v: 1,
                caller: {
                    pluginId: caller.pluginId,
                    occurrenceId: caller.occurrenceId,
                    sourceCustody: caller.sourceCustody,
                    materialization: {
                        pluginId: caller.pluginId,
                        machineId: caller.machineId,
                        materializationId: caller.materializationId,
                    },
                },
                hostEvidence: {
                    v: 1,
                    t: "plain",
                    accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
                },
                input: {
                    eventRef: { pluginId: "com.happier.disposition-live-test", localId: "issue-opened" },
                    occurrenceId: "occ-live-disp-1",
                    occurredAt: now - 1_000,
                    observationReceivedAt: now,
                    payload: { priority: "low" },
                    definitions: [
                        { automationId, triggerId: triggerAdmitId, triggerRevision: 1, sourceSelectorId },
                        { automationId, triggerId: triggerFilterId, triggerRevision: 1, sourceSelectorId },
                        { automationId, triggerId: triggerStaleId, triggerRevision: 99, sourceSelectorId },
                    ],
                },
            },
        });

        expect(response.results.map((r) => r.kind)).toEqual(["admitted", "skipped", "refreshDefinition"]);

        // Verify per-trigger trail reader reflects live admission dispositions
        // Newly admitted run carries reasonCode "admitted" to distinguish admitted-not-yet-finished from executed
        const admitTrail = readTriggerDispositionTrailV1({
            triggerId: triggerAdmitId,
            canDecryptContent: true,
        });
        expect(admitTrail.entries.some((e) => e.disposition === "admitted_ran" && e.runId === "run-live-disp-1" && e.reasonCode === "admitted")).toBe(true);

        const filterTrail = readTriggerDispositionTrailV1({
            triggerId: triggerFilterId,
            canDecryptContent: true,
        });
        expect(filterTrail.entries.some((e) => e.disposition === "filter_rejected" && e.reasonCode === "filtered")).toBe(true);

        const staleTrail = readTriggerDispositionTrailV1({
            triggerId: triggerStaleId,
            canDecryptContent: true,
        });
        expect(staleTrail.entries.some((e) => e.disposition === "source_unavailable" && e.reasonCode === "definitionStale")).toBe(true);

        // Verify automation-wide reader aggregates all 3 live admission dispositions
        const automationDispositions = listTriggerDispositionsForAutomation({
            automationId,
            canDecryptContent: true,
        });
        expect(automationDispositions.map((e) => e.disposition)).toEqual(
            expect.arrayContaining(["admitted_ran", "filter_rejected", "source_unavailable"]),
        );
    });

    it("evicts least-recently-used triggers beyond maxTrackedTriggers and keeps automation index consistent", () => {
        const store = createBoundedTriggerDispositionTrailStore({
            maxPerTrigger: 5,
            maxTrackedTriggers: 2,
        });

        store.record({
            id: "lru-1",
            triggerId: "trig-lru-a",
            automationId: "auto-lru-a",
            disposition: "admitted_ran",
            observedAt: 1_000,
        });
        store.record({
            id: "lru-2",
            triggerId: "trig-lru-b",
            automationId: "auto-lru-b",
            disposition: "filter_rejected",
            observedAt: 2_000,
        });
        // Touch trig-lru-a so trig-lru-b becomes the LRU entry
        store.record({
            id: "lru-3",
            triggerId: "trig-lru-a",
            automationId: "auto-lru-a",
            disposition: "no_matching_event",
            observedAt: 3_000,
        });
        // Recording a 3rd distinct trigger evicts trig-lru-b
        store.record({
            id: "lru-4",
            triggerId: "trig-lru-c",
            automationId: "auto-lru-c",
            disposition: "failed",
            observedAt: 4_000,
        });

        expect(store.readTrail({ triggerId: "trig-lru-b", canDecryptContent: true }).entries).toHaveLength(0);
        expect(store.listForAutomation({ automationId: "auto-lru-b", canDecryptContent: true })).toHaveLength(0);
        expect(store.readTrail({ triggerId: "trig-lru-a", canDecryptContent: true }).entries.map((e) => e.id)).toEqual(["lru-3", "lru-1"]);
        expect(store.listForAutomation({ automationId: "auto-lru-a", canDecryptContent: true }).map((e) => e.id)).toEqual(["lru-3", "lru-1"]);
        expect(store.listForAutomation({ automationId: "auto-lru-c", canDecryptContent: true }).map((e) => e.id)).toEqual(["lru-4"]);
    });

    it("does not record trigger dispositions when the admission transaction rolls back", async () => {
        const accountId = "acct-disposition-rollback-1";
        const automationId = "auto-disposition-rollback-1";
        const triggerRollbackId = AutomationTriggerIdSchema.parse("trig_disprollback111111111");
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse("22222222-2222-4222-8222-222222222222");
        const now = Date.now();
        const createdAt = new Date(now - 60_000);

        // Simulate a transaction whose admission result is assigned, then throws before commit.
        admissionTestState.admitRunsResult = [
            { kind: "admitted", run: { id: "run-rollback-1", errorCode: null } },
        ];
        let triggerRowFindCount = 0;
        admissionTestState.currentTx = {
            $queryRaw: async () => [{ statement_timeout: "0" }],
            $executeRawUnsafe: async () => 0,
            $queryRawUnsafe: async () => [],
            account: {
                findUnique: async () => ({ encryptionMode: "plain" }),
            },
            automationRun: {
                findMany: async () => [],
            },
            automationEventCatalogState: {
                findUnique: async () => ({ eventSourceDefinitionsRevision: 1n }),
            },
            automationTrigger: {
                findMany: async () => {
                    triggerRowFindCount += 1;
                    return [
                        {
                            id: triggerRollbackId,
                            automationId,
                            enabled: true,
                            deletedAt: null,
                            revision: 1,
                            createdAt,
                            kind: "pluginEvent",
                            scheduleKind: null,
                            eventPluginId: "com.happier.disposition-live-test",
                            eventLocalId: "issue-opened",
                            sourceSelectorId,
                            sourceContractVersion: 1,
                            observationTransport: "checkpointedPull",
                            webhookEndpointId: null,
                            observationStartsAt: createdAt,
                            watcherMachineId: "machine-1",
                            watcherMachineInstallationId: "install-1",
                            watcherPluginId: "com.happier.disposition-live-test",
                            watcherMaterializationId: "mat-1",
                            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                                mode: "plain",
                                binding: {
                                    v: 1,
                                    automationId,
                                    triggerId: triggerRollbackId,
                                    triggerRevision: 1,
                                    triggerKind: "pluginEvent",
                                    eventRef: { pluginId: "com.happier.disposition-live-test", localId: "issue-opened" },
                                    sourceSelectorId,
                                },
                                definition: {
                                    v: 1,
                                    sourceInstanceId: "src-disp-rollback-1",
                                    sourceConfig: {},
                                    displayLabel: "Disposition rollback test source",
                                    filter: null,
                                    maximumObservationAgeMs: 60_000,
                                },
                            })),
                            automation: {
                                id: automationId,
                                enabled: true,
                                deletedAt: null,
                                scopeSessionId: null,
                            },
                        },
                    ];
                },
            },
        } as unknown as Tx;

        // Force a post-assignGroupResult failure inside $transaction by making account.findUnique
        // or the flush step throw — here we throw from db.$transaction after fn resolves (commit failure).
        const { db } = await import("@/storage/db");
        const originalTransaction = db.$transaction;
        (db as unknown as { $transaction: typeof db.$transaction }).$transaction = (async <T>(fn: (tx: Tx) => Promise<T>) => {
            await fn(admissionTestState.currentTx);
            throw new Error("simulated commit rollback");
        }) as unknown as typeof db.$transaction;

        try {
            const caller = {
                pluginId: "com.happier.disposition-live-test",
                machineId: "machine-1",
                machineInstallationId: "install-1",
                materializationId: "mat-1",
                occurrenceId: "occ-rollback-1",
                sourceCustody: {
                    kind: "managed" as const,
                    immutableGenerationId: "gen-1",
                    installSource: "archive" as const,
                },
            };

            await expect(admitAutomationEventV1({
                accountId,
                caller,
                request: {
                    v: 1,
                    caller: {
                        pluginId: caller.pluginId,
                        occurrenceId: caller.occurrenceId,
                        sourceCustody: caller.sourceCustody,
                        materialization: {
                            pluginId: caller.pluginId,
                            machineId: caller.machineId,
                            materializationId: caller.materializationId,
                        },
                    },
                    hostEvidence: {
                        v: 1,
                        t: "plain",
                        accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
                    },
                    input: {
                        eventRef: { pluginId: "com.happier.disposition-live-test", localId: "issue-opened" },
                        occurrenceId: "occ-rollback-1",
                        occurredAt: now - 1_000,
                        observationReceivedAt: now,
                        payload: { priority: "high" },
                        definitions: [
                            { automationId, triggerId: triggerRollbackId, triggerRevision: 1, sourceSelectorId },
                        ],
                    },
                },
            })).rejects.toThrow("simulated commit rollback");

            expect(triggerRowFindCount).toBe(1);
            // Rolled-back transaction must NOT record phantom dispositions.
            expect(readTriggerDispositionTrailV1({ triggerId: triggerRollbackId, canDecryptContent: true }).entries).toHaveLength(0);
            expect(listTriggerDispositionsForAutomation({ automationId, canDecryptContent: true })).toHaveLength(0);
        } finally {
            (db as unknown as { $transaction: typeof db.$transaction }).$transaction = originalTransaction;
        }
    });

    it("enforces configured preflightFilter and overlapPolicy during live admitAutomationEventV1 calls", async () => {
        const accountId = "acct-disposition-d1-live-1";
        const automationId = "auto-disposition-d1-live-1";
        const triggerPreflightId = AutomationTriggerIdSchema.parse("trig_disppreflight11111111");
        const triggerOverlapId = AutomationTriggerIdSchema.parse("trig_dispoverlap1111111111");
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse("33333333-3333-4333-8333-333333333333");
        const now = Date.now();
        const createdAt = new Date(now - 60_000);

        const makeRow = (id: string, extraDef: Record<string, unknown>) => ({
            id,
            automationId,
            enabled: true,
            deletedAt: null,
            revision: 1,
            createdAt,
            kind: "pluginEvent",
            scheduleKind: null,
            eventPluginId: "com.happier.disposition-live-test",
            eventLocalId: "issue-opened",
            sourceSelectorId,
            sourceContractVersion: 1,
            observationTransport: "checkpointedPull",
            webhookEndpointId: null,
            observationStartsAt: createdAt,
            watcherMachineId: "machine-1",
            watcherMachineInstallationId: "install-1",
            watcherPluginId: "com.happier.disposition-live-test",
            watcherMaterializationId: "mat-1",
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1,
                    automationId,
                    triggerId: id,
                    triggerRevision: 1,
                    triggerKind: "pluginEvent",
                    eventRef: { pluginId: "com.happier.disposition-live-test", localId: "issue-opened" },
                    sourceSelectorId,
                },
                definition: {
                    v: 1,
                    sourceInstanceId: "src-d1-live-1",
                    sourceConfig: {},
                    displayLabel: "D1 live test source",
                    filter: null,
                    maximumObservationAgeMs: 60_000,
                    ...extraDef,
                } as never,
            })),
            automation: {
                id: automationId,
                enabled: true,
                deletedAt: null,
                scopeSessionId: null,
            },
        });

        const triggerRows = [
            makeRow(triggerPreflightId, {
                preflightFilter: { v: 1, all: [{ field: "/conclusion", op: "eq", value: "failure" }] },
            }),
            makeRow(triggerOverlapId, {
                overlapPolicy: "skip_duplicate",
            }),
        ];

        admissionTestState.admitRunsResult = [];
        let runFindCount = 0;
        admissionTestState.currentTx = {
            $queryRaw: async () => [{ statement_timeout: "0" }],
            $executeRawUnsafe: async () => 0,
            $queryRawUnsafe: async () => [],
            account: {
                findUnique: async () => ({ encryptionMode: "plain" }),
            },
            automationRun: {
                findMany: async () => {
                    runFindCount += 1;
                    // First call checks existing occurrences; second checks active runs for overlapPolicy
                    if (runFindCount === 1) return [];
                    return [{ id: "run-active-overlap-1", triggerId: triggerOverlapId, subjectKey: null }];
                },
            },
            automationEventCatalogState: {
                findUnique: async () => ({ eventSourceDefinitionsRevision: 1n }),
            },
            automationTrigger: {
                findMany: async () => triggerRows,
            },
        } as unknown as Tx;

        const caller = {
            pluginId: "com.happier.disposition-live-test",
            machineId: "machine-1",
            machineInstallationId: "install-1",
            materializationId: "mat-1",
            occurrenceId: "occ-d1-live-1",
            sourceCustody: {
                kind: "managed" as const,
                immutableGenerationId: "gen-1",
                installSource: "archive" as const,
            },
        };

        admissionTestState.admitRunsResult = [
            { kind: "admitted", run: { id: "run-preflight-skipped", errorCode: "no_work" } },
        ];
        const { admitAutomationRunsTx } = await import("./automationRunAdmissionService");
        const admitRunsMock = vi.mocked(admitAutomationRunsTx);
        admitRunsMock.mockClear();

        const response = await admitAutomationEventV1({
            accountId,
            caller,
            request: {
                v: 1,
                caller: {
                    pluginId: caller.pluginId,
                    occurrenceId: caller.occurrenceId,
                    sourceCustody: caller.sourceCustody,
                    materialization: {
                        pluginId: caller.pluginId,
                        machineId: caller.machineId,
                        materializationId: caller.materializationId,
                    },
                },
                hostEvidence: {
                    v: 1,
                    t: "plain",
                    accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
                },
                input: {
                    eventRef: { pluginId: "com.happier.disposition-live-test", localId: "issue-opened" },
                    occurrenceId: "occ-d1-live-1",
                    occurredAt: now - 1_000,
                    observationReceivedAt: now,
                    payload: { conclusion: "success" },
                    definitions: [
                        { automationId, triggerId: triggerPreflightId, triggerRevision: 1, sourceSelectorId },
                        { automationId, triggerId: triggerOverlapId, triggerRevision: 1, sourceSelectorId },
                    ],
                },
            },
        });

        expect(admitRunsMock).toHaveBeenCalledTimes(1);
        expect(admitRunsMock.mock.calls[0]?.[0]?.admissions).toEqual([
            expect.objectContaining({
                automationId,
                terminalSkippedReason: "no_work",
            }),
        ]);
        expect(response.results).toEqual([
            { kind: "skipped", reason: "filtered", checkpointSafe: true },
            { kind: "skipped", reason: "overlap_coalesced", checkpointSafe: true },
        ]);

        const filterTrail = readTriggerDispositionTrailV1({ triggerId: triggerPreflightId, canDecryptContent: true });
        expect(filterTrail.entries.some((e) => e.disposition === "filter_rejected" && e.reasonCode === "filtered")).toBe(true);
        const overlapTrail = readTriggerDispositionTrailV1({ triggerId: triggerOverlapId, canDecryptContent: true });
        expect(overlapTrail.entries.some((e) => e.disposition === "no_matching_event" && e.reasonCode === "overlap_coalesced")).toBe(true);
    });

    it("D1-R9: applies default per-subject coalescing when pluginEvent trigger omits overlapPolicy", async () => {
        const accountId = "acct-d1-r9-default";
        const automationId = "auto-d1-r9-default";
        const triggerId = AutomationTriggerIdSchema.parse("trig_d1r9default111111111");
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse("44444444-4444-4444-8444-444444444444");
        const now = Date.now();
        const createdAt = new Date(now - 60_000);

        const triggerRow = {
            id: triggerId,
            automationId,
            kind: "pluginEvent",
            enabled: true,
            revision: 1,
            createdAt,
            deletedAt: null,
            eventPluginId: "com.happier.disposition-live-test",
            eventLocalId: "issue-opened",
            sourceSelectorId,
            sourceContractVersion: 1,
            observationTransport: "checkpointedPull",
            webhookEndpointId: null,
            observationStartsAt: createdAt,
            watcherMachineId: "machine-1",
            watcherMachineInstallationId: "install-1",
            watcherPluginId: "com.happier.disposition-live-test",
            watcherMaterializationId: "mat-1",
            scheduleKind: null,
            subjectKind: "pr",
            subjectKey: "pr:42",
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1,
                    automationId,
                    triggerId,
                    triggerRevision: 1,
                    triggerKind: "pluginEvent",
                    eventRef: { pluginId: "com.happier.disposition-live-test", localId: "issue-opened" },
                    sourceSelectorId,
                },
                definition: {
                    v: 1,
                    sourceInstanceId: "src-d1-r9-1",
                    sourceConfig: {},
                    displayLabel: "D1 R9 default overlap source",
                    filter: null,
                    maximumObservationAgeMs: 60_000,
                    // overlapPolicy intentionally omitted -> must default to queue_all per-subject coalescing
                } as never,
            })),
            automation: {
                id: automationId,
                enabled: true,
                deletedAt: null,
                scopeSessionId: null,
            },
        };

        const entryRef = {
            source: { pluginId: "com.happier.disposition-live-test", localId: "github-forge" },
            kindId: "pull-request",
            collisionScope: "github:42",
            entryId: "17",
        };
        const projectedSubject = projectTriageEntryAutomationSubjectV1("srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", entryRef);

        admissionTestState.admitRunsResult = [];
        let runFindCount = 0;
        admissionTestState.currentTx = {
            $queryRaw: async () => [{ statement_timeout: "0" }],
            $executeRawUnsafe: async () => 0,
            $queryRawUnsafe: async () => [],
            account: { findUnique: async () => ({ encryptionMode: "plain" }) },
            automationRun: {
                findMany: async () => {
                    runFindCount += 1;
                    if (runFindCount === 1) return [];
                    return [{ id: "run-active-pr42", triggerId, subjectKey: projectedSubject.subjectKey }];
                },
            },
            automationEventCatalogState: {
                findUnique: async () => ({ eventSourceDefinitionsRevision: 1n }),
            },
            automationTrigger: {
                findMany: async () => [triggerRow],
            },
        } as unknown as Tx;

        const caller = {
            pluginId: "com.happier.disposition-live-test",
            machineId: "machine-1",
            machineInstallationId: "install-1",
            materializationId: "mat-1",
            occurrenceId: "occ-d1-r9-same-subject",
            sourceCustody: {
                kind: "managed" as const,
                immutableGenerationId: "gen-1",
                installSource: "archive" as const,
            },
        };

        const response = await admitAutomationEventV1({
            accountId,
            caller,
            request: {
                v: 1,
                caller: {
                    pluginId: caller.pluginId,
                    occurrenceId: caller.occurrenceId,
                    sourceCustody: caller.sourceCustody,
                    materialization: {
                        pluginId: caller.pluginId,
                        machineId: caller.machineId,
                        materializationId: caller.materializationId,
                    },
                },
                hostEvidence: {
                    v: 1,
                    t: "plain",
                    accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
                },
                input: {
                    eventRef: { pluginId: "com.happier.disposition-live-test", localId: "issue-opened" },
                    occurrenceId: "occ-d1-r9-same-subject",
                    occurredAt: now - 1_000,
                    observationReceivedAt: now,
                    payload: { reviewTarget: { entryRef } },
                    definitions: [
                        { automationId, triggerId, triggerRevision: 1, sourceSelectorId },
                    ],
                },
            },
        });

        expect(response.results).toEqual([
            { kind: "skipped", reason: "overlap_coalesced", checkpointSafe: true },
        ]);
    });

    it("D1-R6-OVERLAP: respects sealed allow_concurrent overlapPolicy on encrypted pluginEvent admission", async () => {
        const accountId = "acc-d1-r6-enc-overlap";
        const automationId = "auto-d1-r6-enc-overlap";
        const triggerAllowId = "tr_d1_r6_enc_allow";
        const triggerDefaultId = "tr_d1_r6_enc_default";
        const sourceSelectorId = "33333333-3333-4333-8333-333333333333";
        const now = 1_700_000_200_000;
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import("@happier-dev/protocol");
        const encryptedCiphertext = sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
            kind: "automation_trigger_evidence",
            material: { type: "dataKey", machineKey: new Uint8Array(32).fill(7) },
            payload: { v: 1 },
            randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
        });
        const definitionEnvelope = JSON.stringify({
            t: "encrypted",
            c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                kind: "automation_trigger_definition",
                material: { type: "dataKey", machineKey: new Uint8Array(32).fill(7) },
                payload: { v: 1 },
                randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
            }),
        });
        const subjectKey = "A".repeat(43);

        const makeRow = (id: string) => ({
            id,
            automationId,
            enabled: true,
            deletedAt: null,
            revision: 1,
            createdAt: new Date(now - 60_000),
            kind: "pluginEvent",
            scheduleKind: null,
            eventPluginId: "com.happier.disposition-live-test",
            eventLocalId: "events/issue-opened",
            sourceSelectorId,
            sourceContractVersion: 1,
            observationTransport: "checkpointedPull",
            webhookEndpointId: null,
            observationStartsAt: new Date(now - 60_000),
            watcherMachineId: "machine-1",
            watcherMachineInstallationId: "install-1",
            watcherPluginId: "com.happier.disposition-live-test",
            watcherMaterializationId: "mat-1",
            definitionEnvelope,
            automation: {
                id: automationId,
                enabled: true,
                deletedAt: null,
                scopeSessionId: null,
            },
        });

        admissionTestState.encryptionAccount = {
            currentness: { encryptionMode: "e2ee" },
            version: 1,
            contentKeyFingerprint: "aemk1_content_key",
        };
        admissionTestState.eventDeclarationRelease = {
            release: { pluginId: "com.happier.disposition-live-test", version: "1.0.0" },
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
        };
        try {
        let overlapQueriedTriggerIds: string[] = [];
        admissionTestState.currentTx = {
            $queryRaw: async () => [{ statement_timeout: "0" }],
            $executeRawUnsafe: async () => 0,
            $queryRawUnsafe: async () => [],
            automationEventCatalogState: {
                findUnique: async () => ({ eventSourceDefinitionsRevision: 9n }),
            },
            automationTrigger: {
                findMany: async () => [makeRow(triggerAllowId), makeRow(triggerDefaultId)],
            },
            automationRun: {
                findMany: async ({ where }: { where?: Record<string, unknown> }) => {
                    if (where?.state && typeof where.state === "object" && "notIn" in where.state) {
                        const inIds = (where.triggerId as { in?: string[] } | undefined)?.in ?? [];
                        overlapQueriedTriggerIds.push(...inIds);
                        return inIds.map((tid) => ({ id: `active-${tid}`, triggerId: tid, subjectKey }));
                    }
                    return [];
                },
            },
        } as unknown as Tx;

        admissionTestState.admitRunsResult = [
            { kind: "admitted", run: { id: "run-enc-allow-concurrent", errorCode: null } },
            { kind: "admitted", run: { id: "run-enc-default-coalesced", errorCode: "overlap_coalesced" } },
        ];
        const { admitAutomationRunsTx } = await import("./automationRunAdmissionService");
        const admitRunsMock = vi.mocked(admitAutomationRunsTx);
        admitRunsMock.mockClear();

        const caller = {
            pluginId: "com.happier.disposition-live-test",
            machineId: "machine-1",
            machineInstallationId: "install-1",
            materializationId: "mat-1",
            occurrenceId: "occ-d1-r6-enc",
            sourceCustody: {
                kind: "managed" as const,
                immutableGenerationId: "gen-1",
                installSource: "archive" as const,
            },
        };

        const response = await admitAutomationEventV1({
            accountId,
            caller,
            request: {
                v: 1,
                caller: {
                    pluginId: caller.pluginId,
                    occurrenceId: caller.occurrenceId,
                    sourceCustody: caller.sourceCustody,
                    materialization: {
                        pluginId: caller.pluginId,
                        machineId: caller.machineId,
                        materializationId: caller.materializationId,
                    },
                },
                hostEvidence: {
                    v: 1,
                    t: "encrypted",
                    accountCurrentness: { mode: "e2ee", version: 1, contentKeyFingerprint: "aemk1_content_key" },
                    adoptedRevision: "9",
                    eventRef: { pluginId: "com.happier.disposition-live-test", localId: "events/issue-opened" },
                    eventDeclarationRelease: {
                        release: { pluginId: "com.happier.disposition-live-test", version: "1.0.0" },
                        archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                    },
                    definitions: [
                        {
                            automationId,
                            triggerId: triggerAllowId,
                            triggerRevision: 1,
                            sourceSelectorId,
                            sourceContractVersion: 1,
                            observationTransport: "checkpointedPull",
                            occurrenceKey: "A".repeat(43),
                            occurredAt: now - 1_000,
                            triggerEvidenceEnvelope: { t: "encrypted", c: encryptedCiphertext },
                            occurrenceEvidenceEqualityTag: "A".repeat(43),
                            outcome: { kind: "matched" },
                            workflowSubject: { subjectKind: "plugin", subjectKey },
                            overlapPolicy: "allow_concurrent",
                        },
                        {
                            automationId,
                            triggerId: triggerDefaultId,
                            triggerRevision: 1,
                            sourceSelectorId,
                            sourceContractVersion: 1,
                            observationTransport: "checkpointedPull",
                            occurrenceKey: "A".repeat(43),
                            occurredAt: now - 1_000,
                            triggerEvidenceEnvelope: { t: "encrypted", c: encryptedCiphertext },
                            occurrenceEvidenceEqualityTag: "A".repeat(43),
                            outcome: { kind: "matched" },
                            workflowSubject: { subjectKind: "plugin", subjectKey },
                        },
                    ],
                },
            },
        });

        expect(overlapQueriedTriggerIds).toEqual([triggerDefaultId]);
        expect(admitRunsMock).toHaveBeenCalledTimes(1);
        const passedAdmissions = admitRunsMock.mock.calls[0]?.[0]?.admissions ?? [];
        expect(passedAdmissions[0]?.terminalSkippedReason).toBeUndefined();
        expect(passedAdmissions[1]?.terminalSkippedReason).toBe("overlap_coalesced");
        expect(response.results).toEqual([
            { kind: "admitted", runId: "run-enc-allow-concurrent", checkpointSafe: true },
            { kind: "skipped", reason: "overlap_coalesced", checkpointSafe: true },
        ]);
        } finally {
            admissionTestState.encryptionAccount = null;
            admissionTestState.eventDeclarationRelease = null;
        }
    });
});
