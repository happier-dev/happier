import { describe, expect, it } from "vitest";
import { sealWorkflowFinalResultStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";
import {
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    serializeAutomationRunExecutionRecipeV1,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
} from "@happier-dev/protocol";

import {
    toAutomationDefinitionDetailApiDto,
    toAutomationDefinitionListItemApiDto,
    toAutomationRunV3DetailApiDto,
    toAutomationRunV3ListApiDto,
} from "./automationApiProjection";
import { AutomationStoredContentReadError } from "./automationStoredContentRead";

const DATE = new Date("2026-08-10T12:00:00.000Z");
const EVENT_OCCURRED_AT = new Date("2026-08-09T12:00:00.000Z");
const CONVERSATION_OCCURRED_AT = new Date("2026-08-08T12:00:00.000Z");
const MANUAL_CREATED_AT = new Date("2026-08-07T12:00:00.000Z");
const SCHEDULE_DUE_AT = new Date("2026-08-06T12:00:00.000Z");
const EVENT_OCCURRENCE_KEY = "uOH4C9cK4HhMeFWkUXMbdF_dtndJ0j9je-kIK3XpV1s";
const SCHEDULE_OCCURRENCE_KEY = "X3IAXoHE7L1ao1iOgOPa8N8GjODPVjiURQigFl_qYJo";
const CONVERSATION_OCCURRENCE_KEY = "izTbwsBetNfiXUjv6s6CRWsWzudgvK6AwVf1KjwueHs";
const ACCOUNT_CURRENTNESS = {
    mode: "plain" as const,
    version: 7,
    contentKeyFingerprint: null,
};
const EVENT_SOURCE_SELECTOR_ID = AutomationSourceSelectorIdV1Schema.parse(
    "00000000-0000-4000-8000-000000000001",
);
const EVENT_TRIGGER_ID = AutomationTriggerIdSchema.parse("trigger-event");

const V2_TEMPLATE_CIPHERTEXT = JSON.stringify({
    kind: "happier_automation_template_plain_v1",
    payload: { prompt: "daily" },
});

function frozenV2ExecutionInput(origin: Readonly<
    | { kind: "scheduled"; scheduledFor: number }
    | { kind: "manual"; invokedAt: number }
>): string {
    // This is the exact released V2 carrier. It intentionally does not pass
    // through the current cause-only V3 schema.
    return JSON.stringify({
        kind: "happier_automation_run_execution_input_v1",
        targetType: "new_session",
        templateVersion: 2,
        templateCiphertext: V2_TEMPLATE_CIPHERTEXT,
        origin,
    });
}

function strictEventExecutionRecipe(): string {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 2,
        template: { t: "plain", v: { v: 1, prompt: "Inspect the frozen Event." } },
        triggerEvidence: {
            t: "plain",
            v: {
                v: 1,
                kind: "pluginEvent",
                eventRef: { pluginId: "com.example.github", localId: "issue-opened" },
                sourceSelectorId: EVENT_SOURCE_SELECTOR_ID,
                occurrenceId: "occurrence-1",
                occurredAt: EVENT_OCCURRED_AT.getTime(),
                payload: { action: "opened" },
                sourceInstanceId: "private-source",
                sourceContractVersion: 2,
                observationReceivedAt: EVENT_OCCURRED_AT.getTime() + 1,
                filter: { version: null, result: "matched" },
            },
        },
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server-1", machineId: "machine-1" },
                directory: { kind: "path", path: "/tmp/event-detail" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
        assignmentMachineIds: ["machine-1"],
    });
    if (serialized.kind !== "available") {
        throw new Error("Strict Event Run fixture must serialize");
    }
    return serialized.serialized;
}

function scheduleAutomation() {
    return {
        id: "automation-schedule",
        accountId: "account-1",
        cloudSiteId: null,
        cloudJobKind: null,
        cloudDataViewId: null,
        cloudDataViewRevision: null,
        cloudScheduledPostId: null,
        cloudMediaHandoffs: null,
        cloudGrowthTarget: null,
        cloudTeamId: null,
        workflowDefinitionId: null,
        scopeSessionId: null,
        name: "Daily summary",
        description: null,
        enabled: true,
        targetType: "new_session" as const,
        templateCiphertext: V2_TEMPLATE_CIPHERTEXT,
        templateVersion: 2,
        lastRunAt: null,
        createdAt: DATE,
        updatedAt: DATE,
        assignments: [{ machineId: "machine-1", enabled: true, priority: 0, updatedAt: DATE }],
        triggers: [{
            id: "trigger-schedule",
            automationId: "automation-schedule",
            kind: "schedule" as const,
            enabled: true,
            revision: 1,
            deletedAt: null,
            scheduleKind: "interval" as const,
            scheduleExpr: null,
            everyMs: 60_000,
            timezone: null,
            nextRunAt: DATE,
            eventPluginId: null,
            eventLocalId: null,
            sourceSelectorId: null,
            sourceContractVersion: null,
            observationTransport: null,
            webhookEndpointId: null,
            observationStartsAt: null,
            watcherMachineId: null,
            watcherMachineInstallationId: null,
            watcherPluginId: null,
            watcherMaterializationId: null,
            definitionEnvelope: null,
            sessionLifecycleFilterJson: null,
            sessionLifecycleEventsJson: null,
            sessionLifecyclePolicyKind: null,
            sessionLifecycleMatchCount: null,
            remainingOccurrences: null,
            sourceSessionId: null,
            sourceTurnId: null,
            createdAt: DATE,
            updatedAt: DATE,
            eventSourceStatus: null,
        }],
    };
}

function eventAutomation() {
    return {
        ...scheduleAutomation(),
        id: "automation-event",
        triggers: [{
            ...scheduleAutomation().triggers[0],
            id: EVENT_TRIGGER_ID,
            automationId: "automation-event",
            kind: "pluginEvent" as const,
            scheduleKind: null,
            everyMs: null,
            nextRunAt: null,
            eventPluginId: "com.example.github",
            eventLocalId: "issue-opened",
            sourceSelectorId: EVENT_SOURCE_SELECTOR_ID,
            sourceContractVersion: 2,
            observationTransport: "durablePush" as const,
            webhookEndpointId: "endpoint-1",
            observationStartsAt: DATE,
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain",
                binding: {
                    v: 1,
                    automationId: "automation-event",
                    triggerId: EVENT_TRIGGER_ID,
                    triggerRevision: 1,
                    triggerKind: "pluginEvent",
                    eventRef: {
                        pluginId: "com.example.github",
                        localId: "issue-opened",
                    },
                    sourceSelectorId: EVENT_SOURCE_SELECTOR_ID,
                },
                definition: {
                    v: 1,
                    sourceInstanceId: "private-source",
                    sourceConfig: { source: "private" },
                    displayLabel: "Private source",
                    filter: null,
                    maximumObservationAgeMs: null,
                },
            })),
        }],
    };
}

function eventStatusProjection() {
    return {
        payloadSchema: { type: "object", properties: { title: { type: "string", title: "Title" } } },
        durablePushEndpointMaterializationRef: {
            machineId: "observation-machine-1",
            materializationId: "observation-materialization-1",
            pluginId: "com.example.github",
        },
        sourceStatus: {
            automationId: "automation-event",
            triggerId: EVENT_TRIGGER_ID,
            triggerRevision: 1,
            eventRef: { pluginId: "com.example.github", localId: "issue-opened" },
            sourceSelectorId: EVENT_SOURCE_SELECTOR_ID,
            reporterMaterializationRef: {
                machineId: "machine-1",
                materializationId: "materialization-1",
                pluginId: "com.example.github",
            },
            reporterSourceCustody: {
                kind: "development" as const,
                registeredRootId: "github-test-source-root",
            },
            state: "attention" as const,
            code: "historyGap" as const,
            lastObservedAt: DATE.getTime(),
            lastDispositionAt: DATE.getTime(),
            nextRetryAt: null,
            observedCount: 4,
            admittedCount: 3,
            skippedCount: 1,
            revision: 7,
        },
        sourceCatalogStatus: {
            observedRevision: "9",
            adoptedRevision: "7",
            state: "reconciling" as const,
            scanStartedAt: DATE.getTime(),
            nextRetryAt: DATE.getTime() + 60_000,
        },
    };
}

function eventRun() {
    return {
        id: "run-event",
        cloudSiteId: null,
        cloudJobKind: null,
        cloudScheduledPostId: null,
        cloudMediaHandoffs: null,
        cloudGrowthTarget: null,
        cloudTeamId: null,
        claimedByWorkerId: null,
        originKind: "automation" as const,
        automationId: "automation-event",
        originSessionId: null,
        accountId: "account-1",
        state: "queued" as const,
        triggerId: "trigger-event",
        triggerRetired: false,
        causeKind: "trigger" as const,
        causeTriggerKind: "pluginEvent" as const,
        causeTriggerRevision: 1,
        causeOccurredAt: EVENT_OCCURRED_AT,
        causeEventPluginId: "com.example.github",
        causeEventLocalId: "issue-opened",
        causeScheduledFor: null,
        causeSessionLifecycleEvent: null,
        causeSourceSessionId: null,
        causeSourceTurnId: null,
        causeSourceProjectId: null,
        causeRunLifecycleEvidenceJson: null,
        causeActionEvidenceJson: null,
        causeOriginRunId: null,
        causeSessionLifecycleRequestId: null,
        causeSessionLifecycleRequestKind: null,
        causeSessionLifecycleAttentionKind: null,
        causeSessionLifecyclePolicyKind: null,
        causeSessionLifecycleConfiguredCount: null,
        occurrenceKey: EVENT_OCCURRENCE_KEY,
        legacyManualIdempotencyKey: null,
        occurrenceEvidenceEqualityTag: null,
        causeSourceSelectorId: EVENT_SOURCE_SELECTOR_ID,
        triggerEvidenceEnvelope: "{\"t\":\"plain\",\"v\":{\"payload\":\"private\"}}",
        executionInputEnvelope: "{\"t\":\"plain\",\"v\":{\"input\":\"private\"}}",
        executionDispatchState: null,
        executionAttempt: 0,
        executionDispatchCommittedAt: null,
        executionDispatchDueAt: null,
        executionNativeRunId: null,
        executionNativeCallId: null,
        executionNativeSidechainId: null,
        resultEnvelope: JSON.stringify({
            t: "plain",
            v: {
                v: 1,
                correspondence: {
                    accountId: "account-1",
                    automationId: "automation-event",
                    runId: "run-event",
                    handoffId: "handoff-1",
                },
                result: { v: 1, kind: "text", text: "private" },
            },
        }),
        replyContextEnvelope: null,
        replyHandoffActionPluginId: null,
        replyHandoffActionLocalId: null,
        replyHandoffTargetMachineId: null,
        replyHandoffTargetMachineInstallationId: null,
        replyHandoffTargetMaterializationId: null,
        replyHandoffId: null,
        replyHandoffState: "none" as const,
        replyHandoffAttempt: 0,
        replyHandoffDueAt: null,
        scheduledAt: DATE,
        dueAt: DATE,
        claimedAt: null,
        startedAt: null,
        finishedAt: null,
        claimedByMachineId: null,
        leaseExpiresAt: null,
        attempt: 0,
        revision: 0,
        summaryCiphertext: null,
        errorCode: "source_waiting",
        errorMessage: "private provider detail",
        producedSessionId: null,
        createdAt: DATE,
        updatedAt: DATE,
    };
}

function manualRun() {
    return {
        ...eventRun(),
        id: "run-manual",
        triggerId: null,
        causeKind: "manual" as const,
        causeTriggerKind: null,
        causeTriggerRevision: null,
        causeOccurredAt: MANUAL_CREATED_AT,
        causeEventPluginId: null,
        causeEventLocalId: null,
        occurrenceKey: null,
        legacyManualIdempotencyKey: null,
        causeSourceSelectorId: null,
        triggerEvidenceEnvelope: null,
        executionInputEnvelope: frozenV2ExecutionInput({
            kind: "manual",
            invokedAt: MANUAL_CREATED_AT.getTime(),
        }),
        errorCode: null,
        errorMessage: null,
    };
}

function scheduledRun() {
    return {
        ...manualRun(),
        id: "run-scheduled",
        triggerId: "trigger-schedule",
        causeKind: "trigger" as const,
        causeTriggerKind: "schedule" as const,
        causeTriggerRevision: 1,
        causeOccurredAt: SCHEDULE_DUE_AT,
        causeScheduledFor: SCHEDULE_DUE_AT,
        occurrenceKey: SCHEDULE_OCCURRENCE_KEY,
        dueAt: SCHEDULE_DUE_AT,
        executionInputEnvelope: frozenV2ExecutionInput({
            kind: "scheduled",
            scheduledFor: SCHEDULE_DUE_AT.getTime(),
        }),
    };
}

function conversationRun() {
    return {
        ...eventRun(),
        id: "run-conversation",
        triggerId: null,
        causeKind: "conversation" as const,
        causeTriggerKind: null,
        causeTriggerRevision: null,
        causeOccurredAt: CONVERSATION_OCCURRED_AT,
        causeEventPluginId: null,
        causeEventLocalId: null,
        occurrenceKey: CONVERSATION_OCCURRENCE_KEY,
        causeSourceSelectorId: null,
    };
}

describe("Automation API projections", () => {
    it("retains the Environment relation for non-executable observation enrollment", () => {
        const deploymentEnvironment = { serverId: 'server', projectSourceId: 'source', environmentId: 'environment' };
        const row = { ...scheduleAutomation(), targetType: null, assignments: [], triggers: [],
            deploymentEnvironmentId: deploymentEnvironment.environmentId, deploymentPreviewRole: null,
            templateCiphertext: JSON.stringify({ kind: 'observationOnly', templateVersion: 2, deploymentEnvironment }) };
        expect(toAutomationDefinitionDetailApiDto(row, ACCOUNT_CURRENTNESS, null)).toMatchObject({
            deploymentEnvironment, observationOnly: { kind: 'observationOnly', deploymentEnvironment }, assignments: [],
        });
    });

    it("carries an incumbent private Automation display envelope on a current Account list", () => {
        const workflow = {
            workspace: { directory: '/workspace/project' }, executionTarget: { kind: 'session' as const },
            display: { name: 'Nightly release review', description: 'Review the release branch every night' },
        };
        const currentWorkflow = {
            ...scheduleAutomation(), id: 'automation-current-workflow', name: 'Automation', description: null,
            targetType: null, assignments: [], templateVersion: 2,
            templateCiphertext: JSON.stringify({ v: 2, templateVersion: 2,
                workflow: { t: 'plain', v: workflow }, triggerEvidence: null }),
        };
        const workflowList = toAutomationDefinitionListItemApiDto(currentWorkflow, null,
            new Map(), new Map(), ACCOUNT_CURRENTNESS);
        expect(workflowList).toMatchObject({ name: 'Automation', description: null,
            executionRecipe: { v: 2, workflow: { t: 'plain', v: workflow } } });

        const actionDisplay = { name: 'Refresh incident index', description: 'Run the incident action' };
        const actionRecipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
            v: 1, templateVersion: 2,
            template: { t: 'plain', v: { v: 1, prompt: '',
                actionInput: { kind: 'literal', value: { incident: 'INC-42' } }, display: actionDisplay } },
            triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.example.incidents', localId: 'refresh' } },
        });
        if (actionRecipe.kind !== 'available') throw new Error('Action display fixture must serialize');
        const actionList = toAutomationDefinitionListItemApiDto({
            ...scheduleAutomation(), id: 'automation-current-action', name: 'Automation', description: null,
            targetType: null, assignments: [], templateVersion: 2, templateCiphertext: actionRecipe.serialized,
        }, null, new Map(), new Map(), ACCOUNT_CURRENTNESS);
        expect(actionList).toMatchObject({ name: 'Automation', description: null,
            executionRecipe: { v: 1, template: { t: 'plain', v: { display: actionDisplay } } } });

        const observation = { ...eventAutomation(), name: 'Automation', description: null,
            targetType: null, assignments: [], templateVersion: 2,
            templateCiphertext: JSON.stringify({ kind: 'observationOnly', templateVersion: 2 }) };
        const observationList = toAutomationDefinitionListItemApiDto(observation, null,
            new Map(), new Map(), ACCOUNT_CURRENTNESS);
        expect(observationList.triggers[0]).toMatchObject({
            kind: 'pluginEvent', triggerDefinitionEnvelope: observation.triggers[0].definitionEnvelope,
        });
    });

    it("opens unknown stored result fields through exact Run detail without widening structural lists", () => {
        const run = { ...eventRun(), executionInputEnvelope: strictEventExecutionRecipe() };
        const envelope = JSON.parse(run.resultEnvelope);
        const stored = { ...run, resultEnvelope: JSON.stringify({ ...envelope, extra: true,
            v: { ...envelope.v, extra: true, correspondence: { ...envelope.v.correspondence, extra: true },
                result: { ...envelope.v.result, extra: true } } }) };
        expect(toAutomationRunV3DetailApiDto(stored, "plain").resultEnvelope).toBe(stored.resultEnvelope);
        expect(toAutomationRunV3ListApiDto(stored)).not.toHaveProperty("resultEnvelope");
        expect(() => toAutomationRunV3DetailApiDto({ ...stored,
            resultEnvelope: JSON.stringify({ ...envelope, v: { ...envelope.v, correspondence: { ...envelope.v.correspondence, runId: null } } }) }, "plain"))
            .toThrow();
    });
    it.each(["prComment", "ciFailed"] as const)("projects %s selection privately through detail only", (kind) => {
        const base = scheduleAutomation();
        const triggerId = AutomationTriggerIdSchema.parse("pr-trigger");
        const envelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: "plain",
            binding: { v: 1, automationId: base.id, triggerId, triggerRevision: 1, triggerKind: kind },
            definition: { kind, pullRequest: { repository: "owner/repo", number: 42 } },
        }));
        const item = { ...base, scopeSessionId: "session-1", triggers: [{ ...base.triggers[0],
            id: triggerId, kind, scheduleKind: null, everyMs: null, nextRunAt: null,
            sourceSessionId: "session-1", definitionEnvelope: envelope,
        }] };
        const listed = toAutomationDefinitionListItemApiDto(item, null);
        expect(listed.triggers[0]).toMatchObject({ kind, sourceSessionId: "session-1" });
        expect(JSON.stringify(listed)).not.toContain("owner/repo");
        expect(listed.triggers[0]).not.toHaveProperty("triggerDefinitionEnvelope");
        expect(toAutomationDefinitionDetailApiDto(item, ACCOUNT_CURRENTNESS, null).triggers[0])
            .toMatchObject({ kind, sourceSessionId: "session-1", triggerDefinitionEnvelope: envelope });
        expect(() => toAutomationDefinitionDetailApiDto(item, { mode: "e2ee", version: 7,
            contentKeyFingerprint: "f".repeat(43) }, null)).toThrow();
    });
    it("projects the current trigger union without source leakage", () => {
        const schedule = scheduleAutomation();
        const event = eventAutomation();

        expect(toAutomationDefinitionDetailApiDto(
            event,
            ACCOUNT_CURRENTNESS, null,
            new Map([["trigger-event", eventStatusProjection()]]),
            new Map(),
        )).toEqual(expect.objectContaining({
            id: "automation-event",
            triggers: [expect.objectContaining({
                id: "trigger-event",
                kind: "pluginEvent",
                eventRef: { pluginId: "com.example.github", localId: "issue-opened" },
                payloadSchema: eventStatusProjection().payloadSchema,
                sourceSelectorId: EVENT_SOURCE_SELECTOR_ID,
                triggerDefinitionEnvelope: event.triggers[0].definitionEnvelope,
                observation: {
                    kind: "durablePush",
                    webhookEndpointId: "endpoint-1",
                    endpointMaterializationRef: {
                        machineId: "observation-machine-1",
                        materializationId: "observation-materialization-1",
                        pluginId: "com.example.github",
                    },
                    observationStartsAt: DATE.getTime(),
                },
                sourceStatus: expect.objectContaining({
                    state: "attention",
                    code: "historyGap",
                    revision: 7,
                    reporterMaterializationRef: {
                        machineId: "machine-1",
                        materializationId: "materialization-1",
                        pluginId: "com.example.github",
                    },
                    reporterSourceCustody: { kind: "development", registeredRootId: "github-test-source-root" },
                }),
                sourceCatalogStatus: {
                    observedRevision: "9",
                    adoptedRevision: "7",
                    state: "reconciling",
                    scanStartedAt: DATE.getTime(),
                    nextRetryAt: DATE.getTime() + 60_000,
                },
            })],
        }));
        expect(toAutomationDefinitionDetailApiDto(event, ACCOUNT_CURRENTNESS, null)).not.toHaveProperty("schedule");
        const listItem = toAutomationDefinitionListItemApiDto(
            event, null,
            new Map([["trigger-event", eventStatusProjection()]]),
        );
        expect(listItem).toMatchObject({
            triggers: [{
                sourceStatus: { state: "attention", code: "historyGap", revision: 7 },
                sourceCatalogStatus: { observedRevision: "9", adoptedRevision: "7" },
            }],
        });
        expect(listItem.triggers[0]).not.toHaveProperty("triggerDefinitionEnvelope");
        expect(listItem.triggers[0]).not.toHaveProperty("payloadSchema");
        expect(listItem).not.toHaveProperty("templateCiphertext");
    });

    it("keeps v3 list rows bounded, rejects generic Event execution envelopes, and reserves private request/result content for exact detail", () => {
        const run = eventRun();
        const manual = manualRun();

        expect(toAutomationRunV3ListApiDto(run)).toEqual(expect.objectContaining({
            id: "run-event",
            revision: 0,
            cause: {
                kind: "trigger",
                triggerId: "trigger-event",
                triggerRevision: 1,
                triggerKind: "pluginEvent",
                occurrenceKey: EVENT_OCCURRENCE_KEY,
                occurredAt: EVENT_OCCURRED_AT.getTime(),
                evidence: {
                    eventRef: {
                        pluginId: "com.example.github",
                        localId: "issue-opened",
                    },
                    sourceSelectorId: EVENT_SOURCE_SELECTOR_ID,
                },
            },
            errorCode: "source_waiting",
        }));
        expect(toAutomationRunV3ListApiDto(run)).not.toHaveProperty("errorMessage");
        expect(toAutomationRunV3ListApiDto(run)).not.toHaveProperty("resultEnvelope");
        expect(toAutomationRunV3ListApiDto(run)).not.toHaveProperty("summaryCiphertext");
        expect(() => toAutomationRunV3DetailApiDto(run, "plain"))
            .toThrow("Automation stored content is invalid");
        expect(() => toAutomationRunV3DetailApiDto({
            ...eventRun(),
            executionInputEnvelope: frozenV2ExecutionInput({
                kind: "manual",
                invokedAt: MANUAL_CREATED_AT.getTime(),
            }),
        }, "plain")).toThrow("Automation stored content is invalid");
    });

    it.each([['waiting_for_review', 'running'], ['pause_requested', 'running'], ['paused', 'running'], ['interrupted', 'failed']] as const)(
        "projects a Workflow %s Run through the retained Automation receipt and detail vocabulary as %s", (state, occurrenceState) => {
            const run = { ...manualRun(), state, workflowCustodyState: 'pending' as const, resultEnvelope: null };
            expect(toAutomationRunV3ListApiDto(run)).toMatchObject({ id: run.id, state: occurrenceState, workflowRunState: state });
            expect(toAutomationRunV3DetailApiDto(run, 'plain')).toMatchObject({
                id: run.id,
                state: occurrenceState,
                workflowRunState: state,
            });
        },
    );

    it("publishes the existing-Session association on the bounded list and withholds it for a retained template", () => {
        const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
            v: 1,
            templateVersion: 2,
            template: { t: "plain", v: { v: 1, prompt: "Summarize this session." } },
            triggerEvidence: null,
            target: { kind: "existingSession", sessionId: "session-77" },
        });
        if (serialized.kind !== "available") {
            throw new Error("Existing-session recipe fixture must serialize");
        }
        const current = {
            ...scheduleAutomation(),
            id: "automation-existing-session",
            targetType: "existing_session" as const,
            templateCiphertext: serialized.serialized,
        };

        const listItem = toAutomationDefinitionListItemApiDto(current, null);
        expect(listItem.existingSessionId).toBe("session-77");
        expect(listItem).not.toHaveProperty("templateCiphertext");
        expect(listItem).not.toHaveProperty("executionRecipe");
        expect(toAutomationDefinitionDetailApiDto(current, ACCOUNT_CURRENTNESS, null).existingSessionId)
            .toBe("session-77");

        // A stale recipe revision and a retained predecessor template are both
        // undisclosed: only a reader that can open the template may trust them.
        expect(toAutomationDefinitionListItemApiDto({
            ...current,
            templateVersion: 3,
        }, null).existingSessionId).toBeNull();
        expect(toAutomationDefinitionListItemApiDto({
            ...current,
            templateCiphertext: V2_TEMPLATE_CIPHERTEXT,
        }, null).existingSessionId).toBeNull();
        expect(toAutomationDefinitionListItemApiDto(scheduleAutomation(), null).existingSessionId)
            .toBeNull();
    });

    it("does not manufacture Event status without the batch projection owner", () => {
        const event = eventAutomation();

        expect(toAutomationDefinitionListItemApiDto(event, null)).toMatchObject({
            triggers: [{ sourceStatus: null, sourceCatalogStatus: null }],
        });
    });

    it("projects Event source status only onto the trigger identity that owns it", () => {
        const event = eventAutomation();
        const secondTrigger = {
            ...event.triggers[0],
            id: "trigger-event-2",
            eventLocalId: "pull-request-opened",
        };
        const list = toAutomationDefinitionListItemApiDto(
            { ...event, triggers: [event.triggers[0], secondTrigger] }, null,
            new Map([["trigger-event", eventStatusProjection()]]),
        );

        expect(list.triggers).toEqual([
            expect.objectContaining({
                id: "trigger-event",
                sourceStatus: expect.objectContaining({
                    triggerId: "trigger-event",
                    triggerRevision: 1,
                }),
            }),
            expect.objectContaining({
                id: "trigger-event-2",
                sourceStatus: null,
                sourceCatalogStatus: null,
            }),
        ]);
    });

    it("projects Session lifecycle status by trigger identity", () => {
        const schedule = scheduleAutomation();
        const lifecycleTrigger = {
            ...schedule.triggers[0],
            id: "trigger-lifecycle",
            automationId: "automation-lifecycle",
            kind: "sessionLifecycle" as const,
            scheduleKind: null,
            everyMs: null,
            nextRunAt: null,
            sessionLifecycleFilterJson: null,
            sessionLifecycleEventsJson: JSON.stringify(["parentTurnCompleted"]),
            sessionLifecyclePolicyKind: "currentTurn" as const,
            sessionLifecycleMatchCount: null,
            remainingOccurrences: 1,
            subjectKind: "session",
            subjectKey: "private-session-selection-digest",
            definitionEnvelope: '{"t":"plain","v":{}}',
            sourceSessionId: "session-source",
            sourceTurnId: "turn-source",
        };
        const automation = {
            ...schedule,
            id: "automation-lifecycle",
            triggers: [lifecycleTrigger],
        };

        expect(toAutomationDefinitionListItemApiDto(
            automation, null,
            new Map(),
            new Map([["trigger-lifecycle", { state: "waiting" as const, runId: null }]]),
        ).triggers).toEqual([
            expect.objectContaining({
                id: "trigger-lifecycle",
                kind: "sessionLifecycle",
                status: { state: "waiting", runId: null },
            }),
        ]);
        expect(() => toAutomationDefinitionListItemApiDto(automation, null))
            .toThrow("Automation row has no sessionLifecycle status for its declared arm");
    });

    it("keeps a missed occurrence readable without claiming an accepted Workflow body", () => {
        const run = { ...eventRun(), state: "missed", workflowCustodyState: "pending" as const,
            workflowAcceptedSnapshotEnvelope: null, resultEnvelope: null,
            errorCode: "machine_offline", startedAt: null };
        const detail = toAutomationRunV3DetailApiDto(run, "plain");
        expect(detail.state).toBe("missed");
        expect(detail.workflowRun).toBeUndefined();
        expect(detail.errorCode).toBe("machine_offline");
    });

    it.each(["plain", "e2ee"] as const)("preserves a %s Workflow result on the bound Automation recovery detail", (mode) => {
        const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            ...(mode === "plain" ? { mode } : { mode, runDataKey: new Uint8Array(32).fill(3),
                randomBytes: (length: number) => new Uint8Array(length).fill(7) }),
            binding: { v: 1, purpose: "final_result", accountId: "account-1", runId: "run-event" },
            finalResult: { kind: "happier.workflow-final-result.v1", result: { kind: "text", value: "Workflow reply" },
                producerInvocation: { recordId: "prompt-invocation" } },
        }));
        const run = { ...eventRun(), state: "succeeded" as const, workflowCustodyState: "settled" as const,
            workflowAcceptedSnapshotEnvelope: "opaque-accepted-snapshot",
            // Automation Workflow admission freezes its Account definition body here;
            // accepted snapshot and result custody remain on the canonical Run reader.
            executionInputEnvelope: JSON.stringify(mode === "plain" ? { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } }
                : { t: "encrypted", c: "opaque-account-definition" }),
            triggerEvidenceEnvelope: null, resultEnvelope,
        };
        expect(toAutomationRunV3DetailApiDto(run, mode)).toEqual(expect.objectContaining({
            automationId: "automation-event", resultEnvelope,
            workflowRun: { recipeKind: "workflow-v2", workflowRunId: "run-event" },
        }));
        expect(() => toAutomationRunV3DetailApiDto(run, mode === "plain" ? "e2ee" : "plain")).toThrow(AutomationStoredContentReadError);
        if (mode === "plain") expect(() => toAutomationRunV3DetailApiDto({ ...run, id: "different-run" }, mode)).toThrow();
    });

    it("returns the retained encrypted Event with exact Workflow Run detail", () => {
        const triggerEvidenceEnvelope = JSON.stringify({ t: "encrypted", c: "opaque-trigger-evidence" });
        const run = { ...eventRun(), workflowCustodyState: "settled" as const,
            workflowAcceptedSnapshotEnvelope: "opaque-accepted-snapshot", triggerEvidenceEnvelope, resultEnvelope: null };

        expect(toAutomationRunV3DetailApiDto(run, "e2ee")).toMatchObject({
            triggerEvidenceEnvelope, executionInputEnvelope: null,
            workflowRun: { recipeKind: "workflow-v2", workflowRunId: "run-event" },
        });
        expect(toAutomationRunV3ListApiDto(run)).not.toHaveProperty("triggerEvidenceEnvelope");
        expect(() => toAutomationRunV3DetailApiDto(run, "plain")).toThrow(AutomationStoredContentReadError);
    });

    it("exposes a strict Event Run frozen recipe to current detail", () => {
        const executionInputEnvelope = strictEventExecutionRecipe();
        const run = {
            ...eventRun(),
            executionInputEnvelope,
        };

        expect(toAutomationRunV3DetailApiDto(run, "plain")).toEqual(expect.objectContaining({
            executionInputEnvelope,
        }));
        expect(() => toAutomationRunV3DetailApiDto(run, "e2ee"))
            .toThrow("Automation stored content mode does not match the Account");
    });

    it("exposes the native execution identity and ordered transition history an uncertain Run needs", () => {
        const uncertain = {
            ...eventRun(),
            executionInputEnvelope: strictEventExecutionRecipe(),
            state: "outcome_uncertain" as const,
            executionDispatchState: "outcomeUnknown" as const,
            executionAttempt: 2,
            executionNativeRunId: "native-run-1",
            executionNativeCallId: "native-call-1",
            executionNativeSidechainId: "native-sidechain-1",
            errorCode: "execution_run_cancelled_outcome_unknown",
            // Persisted newest-first exactly as the detail read selects it.
            events: [
                {
                    ts: new Date(3_000),
                    type: "run_outcome_uncertain",
                    payload: { reason: "cancelled_after_dispatch_permitted" },
                },
                {
                    ts: new Date(2_000),
                    type: "execution_dispatch_retry_scheduled",
                    payload: { machineId: "machine-1", executionAttempt: 1, outcome: "noRunCreated" },
                },
                {
                    ts: new Date(1_000),
                    type: "run_started",
                    payload: { machineId: "machine-1" },
                },
            ],
        };

        const detail = toAutomationRunV3DetailApiDto(uncertain, "plain");

        expect(detail).toEqual(expect.objectContaining({
            executionNativeRunId: "native-run-1",
            executionNativeCallId: "native-call-1",
            executionNativeSidechainId: "native-sidechain-1",
        }));
        // The user reads the history in the order it happened.
        expect(detail.events).toEqual([
            {
                at: 1_000,
                type: "run_started",
                machineId: "machine-1",
                errorCode: null,
                executionAttempt: null,
                outcome: null,
                reason: null,
            },
            {
                at: 2_000,
                type: "execution_dispatch_retry_scheduled",
                machineId: "machine-1",
                errorCode: null,
                executionAttempt: 1,
                outcome: "noRunCreated",
                reason: null,
            },
            {
                at: 3_000,
                type: "run_outcome_uncertain",
                machineId: null,
                errorCode: null,
                executionAttempt: null,
                outcome: null,
                reason: "cancelled_after_dispatch_permitted",
            },
        ]);
    });

    it("never projects an unnamed persisted transition field into the user-facing history", () => {
        const detail = toAutomationRunV3DetailApiDto({
            ...eventRun(),
            executionInputEnvelope: strictEventExecutionRecipe(),
            events: [
                {
                    ts: new Date(1_000),
                    type: "run_failed",
                    payload: {
                        machineId: "machine-1",
                        errorCode: "invalid_template",
                        decryptedPrompt: "secret prompt text",
                    },
                },
            ],
        }, "plain");

        expect(JSON.stringify(detail.events)).not.toContain("secret prompt text");
        expect(detail.events[0]).toEqual({
            at: 1_000,
            type: "run_failed",
            machineId: "machine-1",
            errorCode: "invalid_template",
            executionAttempt: null,
            outcome: null,
            reason: null,
        });
    });

    it("projects every Run cause from immutable bytes", () => {
        const manual = {
            ...manualRun(),
            createdAt: MANUAL_CREATED_AT,
        };

        expect(toAutomationRunV3ListApiDto(scheduledRun()).cause).toEqual({
            kind: "trigger",
            triggerId: "trigger-schedule",
            triggerRevision: 1,
            triggerKind: "schedule",
            occurrenceKey: SCHEDULE_OCCURRENCE_KEY,
            occurredAt: SCHEDULE_DUE_AT.getTime(),
            evidence: { scheduledFor: SCHEDULE_DUE_AT.getTime() },
        });
        expect(toAutomationRunV3ListApiDto(manual).cause).toEqual({
            kind: "manual",
            invokedAt: MANUAL_CREATED_AT.getTime(),
        });
        expect(toAutomationRunV3ListApiDto(eventRun()).cause).toEqual({
            kind: "trigger",
            triggerId: "trigger-event",
            triggerRevision: 1,
            triggerKind: "pluginEvent",
            occurrenceKey: EVENT_OCCURRENCE_KEY,
            occurredAt: EVENT_OCCURRED_AT.getTime(),
            evidence: {
                eventRef: {
                    pluginId: "com.example.github",
                    localId: "issue-opened",
                },
                sourceSelectorId: EVENT_SOURCE_SELECTOR_ID,
            },
        });
        expect(toAutomationRunV3ListApiDto(conversationRun()).cause).toEqual({
            kind: "conversation",
            occurrenceKey: CONVERSATION_OCCURRENCE_KEY,
            occurredAt: CONVERSATION_OCCURRED_AT.getTime(),
        });

    });

    it("keeps an immutable trigger cause renderable after the trigger is retired", () => {
        const historical = toAutomationRunV3ListApiDto({
            ...eventRun(),
            triggerRetired: true,
        });

        expect(historical).toMatchObject({
            triggerId: "trigger-event",
            triggerRetired: true,
            cause: {
                kind: "trigger",
                triggerId: "trigger-event",
                triggerRevision: 1,
                triggerKind: "pluginEvent",
                occurrenceKey: EVENT_OCCURRENCE_KEY,
                occurredAt: EVENT_OCCURRED_AT.getTime(),
                evidence: {
                    eventRef: {
                        pluginId: "com.example.github",
                        localId: "issue-opened",
                    },
                    sourceSelectorId: EVENT_SOURCE_SELECTOR_ID,
                },
            },
        });
    });

    it("fails closed rather than returning a private V3 envelope under the wrong Account mode", () => {
        expect(() => toAutomationRunV3DetailApiDto({
            ...manualRun(),
            executionInputEnvelope: JSON.stringify({
                kind: "happier_automation_run_execution_input_v1",
                targetType: "new_session",
                templateVersion: 2,
                templateCiphertext: JSON.stringify({
                    kind: "happier_automation_template_encrypted_v1",
                    payloadCiphertext: "ciphertext",
                }),
                origin: { kind: "manual", invokedAt: MANUAL_CREATED_AT.getTime() },
            }),
        }, "plain")).toThrow("Automation stored content mode does not match the Account");
    });

    it("reads a frozen schedule/manual execution recipe through its nested Account-mode envelope", () => {
        const executionInputEnvelope = JSON.stringify({
            kind: "happier_automation_run_execution_input_v1",
            targetType: "new_session",
            templateVersion: 1,
            templateCiphertext: JSON.stringify({
                kind: "happier_automation_template_plain_v1",
                payload: { directory: "/tmp/frozen-detail" },
            }),
            origin: { kind: "manual", invokedAt: 1_723_247_201_000 },
        });
        const run = {
            ...manualRun(),
            executionInputEnvelope,
        };

        expect(toAutomationRunV3DetailApiDto(run, "plain")).toEqual(expect.objectContaining({
            executionInputEnvelope,
        }));
        expect(() => toAutomationRunV3DetailApiDto(run, "e2ee"))
            .toThrow("Automation stored content mode does not match the Account");
    });

    it("keeps a current private failure detail out of structural projections", () => {
        const errorDetailEnvelope = JSON.stringify({
            t: "plain",
            v: {
                v: 1,
                correspondence: {
                    automationId: "automation-event",
                    runId: "run-manual",
                },
                detail: "The worker saw /private/project.",
            },
        });
        const run = {
            ...manualRun(),
            errorCode: "worker_crashed",
            errorMessage: errorDetailEnvelope,
        };

        expect(toAutomationRunV3ListApiDto(run)).not.toHaveProperty("errorDetailEnvelope");
        const detail = toAutomationRunV3DetailApiDto(run, "plain");
        expect(detail.errorDetailEnvelope).toBe(errorDetailEnvelope);

    });
    it("classifies a blocked reply handoff by whether anything external could still repair it", () => {
        const blockedBase = {
            ...conversationRun(),
            executionInputEnvelope: null,
            replyContextEnvelope: JSON.stringify({
                t: "plain",
                v: {
                    v: 1,
                    correspondence: {
                        automationId: "automation-event",
                        occurrenceKey: CONVERSATION_OCCURRENCE_KEY,
                    },
                    opaqueContext: { conversationId: "conversation-1", messageId: "message-1" },
                },
            }),
            replyHandoffActionPluginId: "happier.channels",
            replyHandoffActionLocalId: "automation/result-deliver-v1",
            replyHandoffTargetMachineId: "machine-1",
            replyHandoffTargetMachineInstallationId: "installation-1",
            replyHandoffTargetMaterializationId: "materialization-1",
            replyHandoffId: "handoff-1",
            replyHandoffState: "blocked" as const,
        };

        expect(toAutomationRunV3DetailApiDto(blockedBase, "plain").replyHandoffRecoverable).toBe(true);
        expect(toAutomationRunV3DetailApiDto({
            ...blockedBase,
            replyContextEnvelope: JSON.stringify({ t: "plain", v: { v: 1 } }),
        }, "plain").replyHandoffRecoverable).toBe(false);
        expect(toAutomationRunV3DetailApiDto({
            ...blockedBase,
            replyHandoffTargetMaterializationId: null,
        }, "plain").replyHandoffRecoverable).toBe(false);
        expect(toAutomationRunV3DetailApiDto({
            ...blockedBase,
            replyHandoffState: "ready" as const,
        }, "plain").replyHandoffRecoverable).toBeNull();
    });
});
