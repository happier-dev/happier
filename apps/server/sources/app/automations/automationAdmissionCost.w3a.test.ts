import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    admitAccountWritePolicy,
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    buildAutomationPluginEventOccurrenceEvidenceV1,
    deriveAutomationManualOccurrenceKeyV1,
    deriveAutomationOccurrenceKeyV1,
    normalizePluginReleaseFactsV1,
    sealAccountScopedBlobCiphertext,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from "@happier-dev/protocol";
import { automationSubjectKeyV1 } from "@happier-dev/protocol/automations/automationSubjectV1";
import { createPluginEventAutomationSetupResultV1JsonSchema } from "@happier-dev/protocol/automations/event-setup-result";
import type { Tx } from "@/storage/inTx";
import { createMachineAdmissionPersistenceBoundary } from "@/app/api/testkit/machineAdmissionPersistenceBoundary";

const mockState = vi.hoisted(() => ({
    currentTx: null as unknown as Tx,
    afterTxCallbacks: [] as Array<() => void>,
    publishOwnedAutomationWorkflowRunSummaryChangeTx: vi.fn(async () => {}),
    publishManagedRunWakeInTx: vi.fn(async () => {}),
    publishWorkflowRunMachineWakeInTx: vi.fn(async () => {}),
    markAutomationRunSummaryChangedTx: vi.fn(async () => ({ resolveCursor: () => 1 })),
    invalidateSessionReviewProjectionForRunInTx: vi.fn(async () => {}),
    emitAutomationRunTransition: vi.fn(),
    emitAutomationRunUpdatedToMachineOnly: vi.fn(),
    acquireAccountEncryptionTransitionFenceInTx: vi.fn(),
}));

vi.mock("@/storage/db", () => ({
    db: {
        $transaction: async <T>(fn: (tx: Tx) => Promise<T>) => await fn(mockState.currentTx),
    },
}));

// The transaction fixture replaces database initialization; keep using Prisma's real SQL objects.
vi.mock("@/storage/prisma", async (importOriginal) => {
    const prisma = await importOriginal<typeof import("@/storage/prisma")>();
    return { ...prisma, getActivePrismaRuntime: () => prisma.prismaRuntime };
});

vi.mock("@/app/workflows/workflowRunService", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/app/workflows/workflowRunService")>(),
    publishOwnedAutomationWorkflowRunSummaryChangeTx: mockState.publishOwnedAutomationWorkflowRunSummaryChangeTx,
}));

vi.mock("@/app/machines/managed/managedWake", () => ({
    publishManagedRunWakeInTx: mockState.publishManagedRunWakeInTx,
    readManagedWakePublicationAccountIdsInTx: vi.fn(async () => []),
}));

vi.mock("@/app/workflows/workflowRunMachineRouting", () => ({
    publishWorkflowRunMachineWakeInTx: mockState.publishWorkflowRunMachineWakeInTx,
}));

vi.mock("./automationChangePublisher", () => ({
    emitAutomationRunTransition: mockState.emitAutomationRunTransition,
    emitAutomationRunUpdatedToMachineOnly: mockState.emitAutomationRunUpdatedToMachineOnly,
    emitAutomationSourceStatusUpdated: vi.fn(),
    markAutomationRunSummaryChangedTx: mockState.markAutomationRunSummaryChangedTx,
}));

vi.mock("./sessionReviewProjectionInvalidation", () => ({
    getSessionReviewProjectionIdForRun: () => null,
    invalidateSessionReviewProjectionForRunInTx: mockState.invalidateSessionReviewProjectionForRunInTx,
}));

vi.mock("@/app/encryption/accountEncryptionTransition", () => ({
    acquireAccountEncryptionTransitionFenceInTx: mockState.acquireAccountEncryptionTransitionFenceInTx,
}));

vi.mock("@/app/serverIdentity/serverIdentity", () => ({
    getOrCreateServerIdentityId: vi.fn(async () => "srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    readCurrentServerIdentityId: vi.fn(() => "srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
}));

vi.mock("@/app/changes/markAccountChanged", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/app/changes/markAccountChanged")>(),
    markAccountChanged: vi.fn(async () => ({ resolveCursor: () => 1 })),
    acquireAccountChangePublicationLocksInTx: vi.fn(async () => {}),
    flushAccountChangesInTx: vi.fn(async () => {}),
}));

vi.mock("@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx", () => ({
    acquireSessionAccountCursorLocksInTx: vi.fn(async () => []),
}));

vi.mock("@/app/artifacts/artifactAccessService", () => ({
    resolveArtifactAudienceInTx: vi.fn(async () => []),
}));

import { inTx } from "@/storage/inTx";
import { admitAutomationEventV1 } from "./automationEventAdmissionService";
import { admitSessionLifecycleAutomationRunsTx } from "./automationSessionLifecycleAdmission";
import { admitAutomationRunsTx } from "./automationRunAdmissionService";
import { filteredEventOccurrenceId } from "./automationTriggerDispositionStore";

function makeWorkflowTemplateCiphertext(): string {
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 1,
        triggerEvidence: null,
        workflow: {
            t: "plain",
            v: {
                workspace: { directory: "/repo" },
                executionTarget: { kind: "session" },
                inlineDefinition: {
                    version: 1,
                    blocks: [
                        {
                            kind: "action",
                            id: "notice",
                            actionId: "notifications.notify_me",
                            input: { message: { kind: "literal", value: "hello" } },
                        },
                    ],
                },
            },
        },
    });
    if (serialized.kind !== "available") throw new Error("Failed to build test workflow recipe");
    return serialized.serialized;
}

function createEventCallerPersistenceBoundary(pluginId: string, eventLocalId: string) {
    const version = "1.0.0";
    const sourceConfigSchema = { type: "object" } as const;
    const setupActionId = "setup-repository-source";
    const release = normalizePluginReleaseFactsV1({
        ref: { pluginId, version },
        archiveDigestSha256: `sha256:${"a".repeat(64)}`,
        normalizedManifest: {
            schemaVersion: 2,
            id: pluginId,
            version,
            displayName: "Event admission cost fixture",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: "./dist/index.js" },
            contributes: {
                actions: [{
                    id: setupActionId,
                    title: "Set up repository source",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                    inputSchema: sourceConfigSchema,
                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema),
                }],
                events: [{
                    kind: "event",
                    id: eventLocalId,
                    title: "Repository event",
                    payloadSchema: { type: "object" },
                    automation: {
                        v: 1,
                        eligible: true,
                        source: {
                            sourceContractVersion: 1,
                            supportedObservationTransports: ["checkpointedPull"],
                            sourceConfigSchema,
                            setupActionRef: { pluginId, localId: setupActionId },
                        },
                    },
                }],
            },
        },
        collectionContracts: [],
        uiSlots: [],
        packageAssetArchive: {
            archiveDigestSha256: `sha256:${"d".repeat(64)}`,
            resources: [],
        },
    });
    const releaseRow = {
        pluginId,
        version,
        archiveDigestSha256: release.archiveDigestSha256,
        normalizedManifest: release.normalizedManifest,
        uiSlots: release.uiSlots,
    };
    return {
        $queryRaw: vi.fn(async (query: TemplateStringsArray | { sql: string }) => {
            const sql = "sql" in query ? query.sql : query.join("");
            if (sql === "SHOW statement_timeout") return [{ statement_timeout: "0" }];
            if (sql.includes('FROM "PluginMachineMaterialization"')) {
                return [{
                    serverIdentityId: "srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    machineId: "m-watch",
                    materializationId: "mat-1",
                    pluginId,
                    version,
                    sourceClass: "registryPackage",
                    portableRelease: true,
                    archiveDigestSha256: release.archiveDigestSha256,
                    uiArtifacts: [],
                    enabled: true,
                    trustState: "trusted",
                    observedAt: new Date(0),
                    installationId: "inst-1",
                    pluginMaterializationRevision: 1n,
                    operationProtocolCapabilities: null,
                    operationProtocolCapabilitiesRevision: 0,
                    revokedAt: null,
                    replacedByMachineId: null,
                }];
            }
            if (sql.includes('FROM "AccountPluginIntent"')) {
                return [{ pluginId, enabled: true, desiredVersion: version, releaseLessDeclaration: null }];
            }
            throw new Error("Unexpected Event admission database query");
        }),
        accountPluginRelease: {
            findUnique: vi.fn(async () => releaseRow),
            findMany: vi.fn(async () => [releaseRow]),
        },
    };
}

function makeInsertedRunRow(data: Record<string, unknown>, id = "run-admitted-1") {
    const now = new Date(1000);
    return {
        id,
        originKind: "automation",
        automationId: data.automationId ?? "auto-1",
        originSessionId: null,
        workflowAcceptedSnapshotEnvelope: null,
        accountId: data.accountId ?? "acc-1",
        state: data.state ?? "queued",
        legacyManualIdempotencyKey: null,
        occurrenceEvidenceEqualityTag: data.occurrenceEvidenceEqualityTag ?? null,
        triggerEvidenceEnvelope: data.triggerEvidenceEnvelope ?? null,
        executionInputEnvelope: data.executionInputEnvelope ?? null,
        workflowCustodyState: data.workflowCustodyState ?? null,
        executionDispatchState: null,
        executionAttempt: 0,
        executionDispatchCommittedAt: null,
        executionDispatchDueAt: null,
        executionNativeRunId: null,
        executionNativeCallId: null,
        executionNativeSidechainId: null,
        resultEnvelope: null,
        resultEnvelopeBytes: null,
        replyContextEnvelope: null,
        replyHandoffActionPluginId: null,
        replyHandoffActionLocalId: null,
        replyHandoffTargetMachineId: null,
        replyHandoffTargetMachineInstallationId: null,
        replyHandoffTargetMaterializationId: null,
        replyHandoffId: null,
        replyHandoffState: "none",
        replyHandoffAttempt: 0,
        replyHandoffDueAt: null,
        scheduledAt: now,
        dueAt: now,
        claimedAt: null,
        startedAt: null,
        finishedAt: null,
        claimedByMachineId: null,
        leaseExpiresAt: null,
        attempt: 0,
        revision: 0,
        summaryCiphertext: null,
        errorCode: null,
        errorMessage: null,
        producedSessionId: null,
        createdAt: now,
        updatedAt: now,
        triggerId: data.triggerId ?? null,
        causeKind: data.causeKind ?? "manual",
        causeTriggerKind: data.causeTriggerKind ?? null,
        causeTriggerRevision: data.causeTriggerRevision ?? null,
        causeOccurredAt: data.causeOccurredAt ?? null,
        causeEventPluginId: data.causeEventPluginId ?? null,
        causeEventLocalId: data.causeEventLocalId ?? null,
        causeScheduledFor: data.causeScheduledFor ?? null,
        causeScheduleTimezone: data.causeScheduleTimezone ?? null,
        causeSessionLifecycleEvent: data.causeSessionLifecycleEvent ?? null,
        causeSourceSessionId: data.causeSourceSessionId ?? null,
        causeSourceTurnId: data.causeSourceTurnId ?? null,
        causeSourceProjectId: data.causeSourceProjectId ?? null,
        causeRunLifecycleEvidenceJson: data.causeRunLifecycleEvidenceJson ?? null,
        causeActionEvidenceJson: data.causeActionEvidenceJson ?? null,
        causeOriginRunId: data.causeOriginRunId ?? null,
        causeSessionLifecycleRequestId: data.causeSessionLifecycleRequestId ?? null,
        causeSessionLifecycleRequestKind: data.causeSessionLifecycleRequestKind ?? null,
        causeSessionLifecycleAttentionKind: data.causeSessionLifecycleAttentionKind ?? null,
        causeSessionLifecyclePolicyKind: data.causeSessionLifecyclePolicyKind ?? null,
        causeSessionLifecycleConfiguredCount: data.causeSessionLifecycleConfiguredCount ?? null,
        occurrenceKey: data.occurrenceKey ?? null,
        causeSourceSelectorId: data.causeSourceSelectorId ?? null,
    };
}

describe("Wave 3A server admission cost contracts (W3-01, W3-02, W3-03)", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockState.acquireAccountEncryptionTransitionFenceInTx.mockResolvedValue({
            status: "ready",
            account: { currentness: { encryptionMode: "plain" }, version: 1, contentKeyFingerprint: null },
            assertOwner: vi.fn(),
        });
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("W3-01: Event admission batches publication, trigger, occurrence and retained disposition reads across two triggers", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
        const triggerId = AutomationTriggerIdSchema.parse("trig-event-1");
        const filteredTriggerId = AutomationTriggerIdSchema.parse("trig-event-2");
        const triggerIds = [triggerId, filteredTriggerId];
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse("11111111-1111-4111-8111-111111111111");
        const pluginId = "com.happier.event-cost-test";
        const eventLocalId = "repository-event";
        const templateCiphertext = makeWorkflowTemplateCiphertext();
        const nowMs = Date.now();
        const occurrenceId = "occ-1";
        const occurredAt = nowMs - 1000;
        const payload = { ok: true };
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef: { pluginId, localId: eventLocalId },
            sourceSelectorId,
            occurrenceId,
            occurredAt,
            payload,
        });
        const filteredDispositionId = filteredEventOccurrenceId({
            triggerId: filteredTriggerId,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: filteredTriggerId, evidence }),
        });

        let publicationAutomationReads = 0;
        let triggerFindManyCalls = 0;
        let runOccurrenceReads = 0;
        let queuedScopedRunAudienceReads = 0;
        const readRetainedDispositions = vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => (
            where.id.in.includes(filteredDispositionId) ? [{ id: filteredDispositionId, reasonCode: "filtered" }] : []
        ));
        const machineBoundary = createMachineAdmissionPersistenceBoundary("acc-1");

        const eventCaller = createEventCallerPersistenceBoundary(pluginId, eventLocalId);
        const tx = {
            ...eventCaller,
            $executeRaw: vi.fn(async () => 0),
            $executeRawUnsafe: vi.fn(async () => 0),
            $queryRawUnsafe: vi.fn(async (sql: string) => (
                sql.includes("HomeSettings")
                    ? [{ revision: null, values: null, updatedAt: null, authenticationPolicy: null }]
                    : []
            )),
            machine: machineBoundary.db.machine,
            automation: {
                findMany: vi.fn(async (args: { select?: Record<string, unknown> }) => {
                    if (args.select && "workflowDefinitionId" in args.select && !("templateCiphertext" in args.select)) {
                        publicationAutomationReads += 1;
                        return [{
                            id: "auto-1",
                            accountId: "acc-1",
                            workflowDefinitionId: null,
                            scopeSessionId: null,
                            assignments: [{ machineId: "machine-one" }],
                        }];
                    }
                    return [{
                        id: "auto-1",
                        enabled: true,
                        scopeSessionId: null,
                        workflowDefinitionId: null,
                        targetType: null,
                        cloudJobKind: null,
                        cloudSiteId: null,
                        cloudDataViewId: null,
                        templateVersion: 1,
                        templateCiphertext,
                        assignments: [{
                            machineId: "machine-one",
                            priority: 0,
                            machine: {
                                accountId: "acc-1",
                                installationId: null,
                                revokedAt: null,
                                replacedByMachineId: null,
                                active: true,
                                presenceTransitions: [],
                            },
                        }],
                    }];
                }),
            },
            automationTrigger: {
                findMany: vi.fn(async () => {
                    triggerFindManyCalls += 1;
                    return triggerIds.map(triggerId => ({
                        id: triggerId,
                        automationId: "auto-1",
                        enabled: true,
                        deletedAt: null,
                        revision: 1,
                        createdAt: new Date(100),
                        kind: "pluginEvent",
                        scheduleKind: null,
                        eventPluginId: pluginId,
                        eventLocalId,
                        sourceSelectorId,
                        sourceContractVersion: 1,
                        observationTransport: "checkpointedPull",
                        webhookEndpointId: null,
                        observationStartsAt: null,
                        watcherMachineId: "m-watch",
                        watcherMachineInstallationId: "inst-1",
                        watcherPluginId: pluginId,
                        watcherMaterializationId: "mat-1",
                        definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: "plain",
                            binding: {
                                v: 1,
                                automationId: "auto-1",
                                triggerId,
                                triggerRevision: 1,
                                triggerKind: "pluginEvent",
                                eventRef: { pluginId, localId: eventLocalId },
                                sourceSelectorId,
                            },
                            definition: {
                                v: 1,
                                sourceInstanceId: "src-1",
                                sourceConfig: {},
                                displayLabel: "Test event source",
                                filter: null,
                                overlapPolicy: "allow_concurrent",
                                maximumObservationAgeMs: 60_000,
                            },
                        })),
                        automation: { id: "auto-1", enabled: true, deletedAt: null, scopeSessionId: null },
                    }));
                }),
            },
            automationTriggerDisposition: {
                findMany: readRetainedDispositions,
                createMany: vi.fn(async () => ({ count: 1 })),
            },
            automationRun: {
                findMany: vi.fn(async ({ where }: { where: { OR?: unknown[]; state?: string } }) => {
                    if (where.OR) {
                        runOccurrenceReads += 1;
                    } else if (where.state === "queued") {
                        queuedScopedRunAudienceReads += 1;
                    } else {
                        throw new Error("Unexpected Automation Run read during event admission");
                    }
                    return [];
                }),
                create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => makeInsertedRunRow(data, "run-ev-1")),
            },
            session: {
                findMany: vi.fn(async () => []),
            },
            serverSetting: {
                findUnique: vi.fn(async () => null),
            },
            homeSettings: {
                findUnique: vi.fn(async () => null),
            },
            account: {
                findUnique: vi.fn(async () => ({ encryptionMode: "plain" })),
            },
        } as unknown as Tx;
        mockState.currentTx = tx;

        const caller = {
            pluginId,
            occurrenceId: "caller-occ-1",
            machineId: "m-watch",
            machineInstallationId: "inst-1",
            materializationId: "mat-1",
            sourceCustody: {
                kind: "managed" as const,
                immutableGenerationId: "gen-1",
                installSource: "archive" as const,
            },
        };
        const result = await admitAutomationEventV1({
            accountId: "acc-1",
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
                    eventRef: { pluginId, localId: eventLocalId },
                    occurrenceId,
                    occurredAt,
                    observationReceivedAt: nowMs,
                    payload,
                    definitions: triggerIds.map(triggerId => ({
                        automationId: "auto-1",
                        triggerId,
                        triggerRevision: 1,
                        sourceSelectorId,
                    })),
                },
            },
        });

        expect(result.results).toEqual([
            { kind: "admitted", runId: "run-ev-1", checkpointSafe: true },
            { kind: "observed", checkpointSafe: true },
        ]);
        expect(publicationAutomationReads).toBe(1);
        expect(triggerFindManyCalls).toBe(1);
        expect(runOccurrenceReads).toBe(1);
        expect(queuedScopedRunAudienceReads).toBe(1);
        expect(readRetainedDispositions).toHaveBeenCalledTimes(1);
    });

    it("W3-02: parentTurnCompleted with 2 scoped triggers does not reread the Turn and batches trigger locks", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "sqlite");
        const trig1 = AutomationTriggerIdSchema.parse("trig-scoped-1");
        const trig2 = AutomationTriggerIdSchema.parse("trig-scoped-2");
        const templateCiphertext = makeWorkflowTemplateCiphertext();

        const makeLifecycleRow = (id: string, automationId: string) => ({
            id,
            automationId,
            enabled: true,
            revision: 1,
            remainingOccurrences: 3,
            sessionLifecycleEventsJson: JSON.stringify(["parentTurnCompleted"]),
            sessionLifecycleFilterJson: null,
            sessionLifecyclePolicyKind: "nextMatches",
            sessionLifecycleMatchCount: 3,
            sourceSessionId: "sess-1",
            sourceTurnId: null,
            definitionEnvelope: null,
            automation: {
                id: automationId,
                accountId: "acc-1",
                enabled: true,
                scopeSessionId: "sess-1",
            },
        });

        const lifecycleRows = [
            makeLifecycleRow(trig1, "auto-s1"),
            makeLifecycleRow(trig2, "auto-s2"),
        ];

        let sessionTurnFindUniqueCalls = 0;
        let triggerFindUniqueCalls = 0;
        let scopedLockUpdateManyCalls = 0;
        let runCounter = 0;
        const machineBoundary = createMachineAdmissionPersistenceBoundary("acc-1");

        const tx = {
            machine: machineBoundary.db.machine,
            sessionTurn: {
                findUnique: vi.fn(async () => {
                    sessionTurnFindUniqueCalls += 1;
                    return { initiator: "user" };
                }),
            },
            automationTrigger: {
                updateManyAndReturn: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
                    lifecycleRows.filter(({ id }) => where.id.in.includes(id)).map(({ id }) => ({ id })),
                ),
                updateMany: vi.fn(async (args: { data?: { revision?: { increment: number } } }) => {
                    if (args.data && "revision" in args.data) {
                        scopedLockUpdateManyCalls += 1;
                        return { count: 2 };
                    }
                    return { count: 1 };
                }),
                findUnique: vi.fn(async () => {
                    triggerFindUniqueCalls += 1;
                    return { revision: 1, remainingOccurrences: 3 };
                }),
                findUniqueOrThrow: vi.fn(async () => {
                    triggerFindUniqueCalls += 1;
                    return { revision: 1, remainingOccurrences: 3 };
                }),
                findMany: vi.fn(async (args: { select?: Record<string, unknown> }) => {
                    if (args.select && "sessionLifecycleEventsJson" in args.select) {
                        const subjectKey = automationSubjectKeyV1({
                            kind: "session",
                            serverId: "srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                            sessionId: "sess-1",
                        });
                        return lifecycleRows.map((row) => ({
                            ...row,
                            subjectKind: "session",
                            subjectKey,
                        }));
                    }
                    return [
                        { id: trig1, automationId: "auto-s1", enabled: true, revision: 1, kind: "sessionLifecycle", scheduleKind: null, remainingOccurrences: 3 },
                        { id: trig2, automationId: "auto-s2", enabled: true, revision: 1, kind: "sessionLifecycle", scheduleKind: null, remainingOccurrences: 3 },
                    ];
                }),
            },
            automation: {
                findMany: vi.fn(async () => [
                    {
                        id: "auto-s1", enabled: true, scopeSessionId: "sess-1", workflowDefinitionId: null,
                        targetType: null, cloudJobKind: null, cloudSiteId: null, cloudDataViewId: null, templateVersion: 1, templateCiphertext,
                        assignments: [{ machineId: "machine-one", priority: 0, machine: { accountId: "acc-1", installationId: null, revokedAt: null, replacedByMachineId: null, active: true, presenceTransitions: [] } }],
                    },
                    {
                        id: "auto-s2", enabled: true, scopeSessionId: "sess-1", workflowDefinitionId: null,
                        targetType: null, cloudJobKind: null, cloudSiteId: null, cloudDataViewId: null, templateVersion: 1, templateCiphertext,
                        assignments: [{ machineId: "machine-one", priority: 0, machine: { accountId: "acc-1", installationId: null, revokedAt: null, replacedByMachineId: null, active: true, presenceTransitions: [] } }],
                    },
                ]),
            },
            automationRun: {
                findFirst: vi.fn(async () => null),
                findMany: vi.fn(async () => []),
                create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => makeInsertedRunRow(data, `run-sl-${++runCounter}`)),
            },
            session: {
                findMany: vi.fn(async (args: { select?: Record<string, unknown> }) => {
                    if (args.select && "accountId" in args.select) {
                        return [{ id: "sess-1", accountId: "acc-1", account: { status: "active" }, shares: [], teamShares: [] }];
                    }
                    return [];
                }),
            },
            serverSetting: {
                findUnique: vi.fn(async () => null),
            },
            homeSettings: {
                findUnique: vi.fn(async () => null),
            },
            homeGovernancePolicy: {
                findUnique: vi.fn(async () => null),
            },
        } as unknown as Tx;
        mockState.currentTx = tx;

        const results = await inTx((activeTx) => admitSessionLifecycleAutomationRunsTx({
            tx: activeTx,
            accountId: "acc-1",
            sourceTurnFacts: { initiator: "user", workDepth: 0 },
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "parentTurnCompleted",
                sourceSessionId: "sess-1",
                sourceTurnId: "turn-1",
                occurredAt: 1000,
                facts: {},
            },
            sourceSession: {
                id: "sess-1",
                accountId: "acc-1",
                projectKey: null,
                runtimeMachineTarget: null,
            },
            recipientAccountIds: ["acc-1"],
        }));

        expect(results).toHaveLength(2);
        expect(results.every((r) => r.result.kind === "admitted")).toBe(true);
        expect(sessionTurnFindUniqueCalls).toBe(0);
        expect(triggerFindUniqueCalls).toBe(0);
        expect(scopedLockUpdateManyCalls).toBe(1);
    });

    it("W3-03: parses templateCiphertext once per automation in a batch and omits large blob columns on rejoin probe", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "sqlite");
        const templateCiphertext = makeWorkflowTemplateCiphertext();
        const machineBoundary = createMachineAdmissionPersistenceBoundary("acc-1");
        const rejoinProbeSelects: Array<Record<string, unknown>> = [];
        let runCounter = 0;

        const tx = {
            homeSettings: { findUnique: async () => null },
            homeGovernancePolicy: { findUnique: async () => null },
            machine: machineBoundary.db.machine,
            automation: {
                findMany: vi.fn(async () => [{
                    id: "auto-wf-1",
                    enabled: true,
                    scopeSessionId: null,
                    workflowDefinitionId: null,
                    targetType: null,
                    cloudJobKind: null,
                    cloudSiteId: null,
                    cloudDataViewId: null,
                    templateVersion: 1,
                    templateCiphertext,
                    assignments: [{
                        machineId: "machine-one",
                        priority: 0,
                        machine: {
                            accountId: "acc-1",
                            installationId: null,
                            revokedAt: null,
                            replacedByMachineId: null,
                            active: true,
                            presenceTransitions: [],
                        },
                    }],
                }]),
            },
            automationTrigger: {
                findMany: vi.fn(async () => []),
            },
            automationRun: {
                findMany: vi.fn(async (args: { select: Record<string, unknown> }) => {
                    rejoinProbeSelects.push(args.select);
                    return [];
                }),
                create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => makeInsertedRunRow(data, `run-wf-${++runCounter}`)),
            },
            session: {
                findMany: vi.fn(async () => []),
            },
        } as unknown as Tx;
        mockState.currentTx = tx;

        const originalJsonParse = JSON.parse;
        let templateParseCount = 0;
        const parseSpy = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
            if (text === templateCiphertext) templateParseCount += 1;
            return originalJsonParse(text, reviver);
        });

        try {
            const results = await inTx((activeTx) => admitAutomationRunsTx({
                tx: activeTx,
                accountId: "acc-1",
                admissions: [
                    { automationId: "auto-wf-1", now: new Date(1000), cause: { kind: "manual", invokedAt: 1000 }, manualIdempotencyKey: "k1" },
                    { automationId: "auto-wf-1", now: new Date(1000), cause: { kind: "manual", invokedAt: 1000 }, manualIdempotencyKey: "k2" },
                    { automationId: "auto-wf-1", now: new Date(1000), cause: { kind: "manual", invokedAt: 1000 }, manualIdempotencyKey: "k3" },
                ],
            }));

            expect(results.map((r) => r.kind)).toEqual(["admitted", "admitted", "admitted"]);
            expect(templateParseCount).toBe(1);
            expect(rejoinProbeSelects).toHaveLength(1);
            for (const blobCol of [
                "workflowAcceptedSnapshotEnvelope",
                "triggerEvidenceEnvelope",
                "executionInputEnvelope",
                "resultEnvelope",
                "resultEnvelopeBytes",
                "replyContextEnvelope",
                "summaryCiphertext",
            ]) {
                expect(rejoinProbeSelects[0]).not.toHaveProperty(blobCol);
            }
        } finally {
            parseSpy.mockRestore();
        }
    });

    it("W3-03: rejoin collision still rejects mismatched occurrenceEvidenceEqualityTag on lean probe", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "sqlite");
        const occurrenceKey = deriveAutomationManualOccurrenceKeyV1({
            automationId: "auto-wf-1",
            idempotencyKey: "k-collide",
        });

        const tx = {
            automationRun: {
                findMany: vi.fn(async () => [
                    makeInsertedRunRow({
                        automationId: "auto-wf-1",
                        causeKind: "manual",
                        occurrenceKey,
                        occurrenceEvidenceEqualityTag: "tag-original",
                    }, "run-existing-1"),
                ]),
            },
        } as unknown as Tx;
        mockState.currentTx = tx;

        await expect(inTx((activeTx) => admitAutomationRunsTx({
            tx: activeTx,
            accountId: "acc-1",
            admissions: [{
                automationId: "auto-wf-1",
                now: new Date(1000),
                cause: { kind: "manual", invokedAt: 1000 },
                manualIdempotencyKey: "k-collide",
                occurrenceEvidenceEqualityTag: "tag-different",
            }],
        }))).rejects.toThrow("Automation occurrence identity collided with different immutable cause evidence");
    });

    it("W4-05: plain duplicate event rejoin short-circuits before publication locks and encryption fence", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
        const triggerId = AutomationTriggerIdSchema.parse("trig-event-dup-1");
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse("11111111-1111-4111-8111-111111111111");
        const pluginId = "com.happier.event-cost-test";
        const eventLocalId = "repository-event";
        const nowMs = Date.now();
        const occurredAt = nowMs - 1000;
        const payload = { ok: true };
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef: { pluginId, localId: eventLocalId },
            sourceSelectorId,
            occurrenceId: "occ-dup-1",
            occurredAt,
            payload,
        });
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });

        mockState.acquireAccountEncryptionTransitionFenceInTx.mockResolvedValue({
            status: "ready",
            account: { currentness: { encryptionMode: "plain" }, version: 1, contentKeyFingerprint: null },
        });

        let publicationAutomationReads = 0;
        let triggerFindManyCalls = 0;
        let runFindManyCalls = 0;

        const eventCaller = createEventCallerPersistenceBoundary(pluginId, eventLocalId);
        mockState.currentTx = {
            ...eventCaller,
            $executeRawUnsafe: vi.fn(async () => 0),
            $queryRawUnsafe: vi.fn(async () => []),
            automation: {
                findMany: vi.fn(async () => {
                    publicationAutomationReads += 1;
                    return [{ id: "auto-1", accountId: "acc-1", workflowDefinitionId: null, scopeSessionId: null, assignments: [] }];
                }),
            },
            automationTrigger: {
                findMany: vi.fn(async () => {
                    triggerFindManyCalls += 1;
                    return [];
                }),
            },
            automationRun: {
                findMany: vi.fn(async () => {
                    runFindManyCalls += 1;
                    return [{
                        id: "run-ev-dup-plain",
                        errorCode: null,
                        automationId: "auto-1",
                        triggerId,
                        causeKind: "trigger",
                        causeTriggerKind: "pluginEvent",
                        causeEventPluginId: pluginId,
                        causeEventLocalId: eventLocalId,
                        causeOccurredAt: new Date(occurredAt),
                        occurrenceKey,
                        causeSourceSelectorId: sourceSelectorId,
                        occurrenceEvidenceEqualityTag: null,
                        triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: evidence }),
                    }];
                }),
            },
        } as unknown as Tx;

        const caller = {
            pluginId,
            machineId: "m-watch",
            machineInstallationId: "inst-1",
            materializationId: "mat-1",
            sourceCustody: { kind: "managed" as const, immutableGenerationId: "gen-1", installSource: "archive" as const },
        };
        const result = await admitAutomationEventV1({
            accountId: "acc-1",
            caller,
            request: {
                v: 1,
                caller: {
                    pluginId: caller.pluginId,
                    occurrenceId: "caller-occ-dup-1",
                    sourceCustody: caller.sourceCustody,
                    materialization: { pluginId: caller.pluginId, machineId: caller.machineId, materializationId: caller.materializationId },
                },
                hostEvidence: {
                    v: 1,
                    t: "plain",
                    accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
                },
                input: {
                    eventRef: { pluginId, localId: eventLocalId },
                    occurrenceId: "occ-dup-1",
                    occurredAt,
                    observationReceivedAt: nowMs,
                    payload,
                    definitions: [{ automationId: "auto-1", triggerId, triggerRevision: 1, sourceSelectorId }],
                },
            },
        });

        expect(result.results).toEqual([{ kind: "rejoined", runId: "run-ev-dup-plain", checkpointSafe: true }]);
        expect(publicationAutomationReads).toBe(0);
        expect(mockState.acquireAccountEncryptionTransitionFenceInTx).not.toHaveBeenCalled();
        expect(eventCaller.accountPluginRelease.findMany).not.toHaveBeenCalled();
        expect(triggerFindManyCalls).toBe(0);
        expect(runFindManyCalls).toBe(1);
    });

    it("W4-05: encrypted duplicate event rejoin short-circuits before publication locks and encryption fence", async () => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
        const triggerId = AutomationTriggerIdSchema.parse("trig-event-dup-enc-1");
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse("22222222-2222-4222-8222-222222222222");
        const pluginId = "com.happier.event-cost-test";
        const eventLocalId = "repository-event";
        const occurredAt = Date.now() - 1000;
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({
            triggerId,
            evidence: buildAutomationPluginEventOccurrenceEvidenceV1({
                eventRef: { pluginId, localId: eventLocalId },
                sourceSelectorId,
                occurrenceId: "occ-dup-enc-1",
                occurredAt,
                payload: { ok: true },
            }),
        });
        const encryptedCiphertext = sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: "automation_trigger_evidence",
            material: { type: "dataKey", machineKey: new Uint8Array(32).fill(7) },
            payload: { v: 1 },
            randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 1),
        });
        const triggerEvidenceEnvelope = { t: "encrypted" as const, c: encryptedCiphertext };
        const equalityTag = "A".repeat(43);

        mockState.acquireAccountEncryptionTransitionFenceInTx.mockResolvedValue({
            status: "ready",
            account: { currentness: { encryptionMode: "e2ee" }, version: 1, contentKeyFingerprint: "aemk1_content_key" },
        });

        let publicationAutomationReads = 0;
        let triggerFindManyCalls = 0;
        let runFindManyCalls = 0;

        const eventCaller = createEventCallerPersistenceBoundary(pluginId, eventLocalId);
        mockState.currentTx = {
            ...eventCaller,
            $executeRawUnsafe: vi.fn(async () => 0),
            $queryRawUnsafe: vi.fn(async () => []),
            automation: {
                findMany: vi.fn(async () => {
                    publicationAutomationReads += 1;
                    return [{ id: "auto-1", accountId: "acc-1", workflowDefinitionId: null, scopeSessionId: null, assignments: [] }];
                }),
            },
            automationTrigger: {
                findMany: vi.fn(async () => {
                    triggerFindManyCalls += 1;
                    return [];
                }),
            },
            automationRun: {
                findMany: vi.fn(async () => {
                    runFindManyCalls += 1;
                    return [{
                        id: "run-ev-dup-encrypted",
                        errorCode: null,
                        automationId: "auto-1",
                        triggerId,
                        causeKind: "trigger",
                        causeTriggerKind: "pluginEvent",
                        causeEventPluginId: pluginId,
                        causeEventLocalId: eventLocalId,
                        causeOccurredAt: new Date(occurredAt),
                        occurrenceKey,
                        causeSourceSelectorId: sourceSelectorId,
                        occurrenceEvidenceEqualityTag: equalityTag,
                        triggerEvidenceEnvelope: JSON.stringify(triggerEvidenceEnvelope),
                    }];
                }),
            },
        } as unknown as Tx;

        const caller = {
            pluginId,
            machineId: "m-watch",
            machineInstallationId: "inst-1",
            materializationId: "mat-1",
            sourceCustody: { kind: "managed" as const, immutableGenerationId: "gen-1", installSource: "archive" as const },
        };
        const result = await admitAutomationEventV1({
            accountId: "acc-1",
            caller,
            request: {
                v: 1,
                caller: {
                    pluginId: caller.pluginId,
                    occurrenceId: "caller-occ-dup-enc-1",
                    sourceCustody: caller.sourceCustody,
                    materialization: { pluginId: caller.pluginId, machineId: caller.machineId, materializationId: caller.materializationId },
                },
                hostEvidence: {
                    v: 1,
                    t: "encrypted",
                    accountCurrentness: { mode: "e2ee", version: 1, contentKeyFingerprint: "aemk1_content_key" },
                    adoptedRevision: "9",
                    eventRef: { pluginId, localId: eventLocalId },
                    eventDeclarationRelease: { release: { pluginId, version: "1.0.0" }, archiveDigestSha256: `sha256:${"a".repeat(64)}` },
                    definitions: [{
                        automationId: "auto-1",
                        triggerId,
                        triggerRevision: 1,
                        sourceSelectorId,
                        sourceContractVersion: 1,
                        observationTransport: "checkpointedPull",
                        occurrenceKey,
                        occurredAt,
                        triggerEvidenceEnvelope,
                        occurrenceEvidenceEqualityTag: equalityTag,
                        outcome: { kind: "matched" },
                    }],
                },
            },
        });

        expect(result.results).toEqual([{ kind: "rejoined", runId: "run-ev-dup-encrypted", checkpointSafe: true }]);
        expect(publicationAutomationReads).toBe(0);
        expect(mockState.acquireAccountEncryptionTransitionFenceInTx).not.toHaveBeenCalled();
        expect(eventCaller.accountPluginRelease.findMany).not.toHaveBeenCalled();
        expect(triggerFindManyCalls).toBe(0);
        expect(runFindManyCalls).toBe(1);
    });
});
