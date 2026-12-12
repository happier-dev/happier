import { describe, expect, it, vi } from "vitest";
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from "@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent";
import type { Tx } from "@/storage/inTx";

import {
    admitAutomationEventV1,
    createRequestLocalDurablePushCurrentnessReads,
} from "./automationEventAdmissionService";

describe("request-local durable-push currentness reads", () => {
    it("validates one invocation once and reads each distinct endpoint once", async () => {
        const validateInvocation = vi.fn().mockResolvedValue({ kind: "ready" });
        const readEndpoint = vi.fn(async (webhookEndpointId: string) => ({ webhookEndpointId }));
        const reads = createRequestLocalDurablePushCurrentnessReads({
            validateInvocation,
            readEndpoint,
        });

        await expect(Promise.all([
            reads.validateInvocation(),
            reads.validateInvocation(),
        ])).resolves.toEqual([{ kind: "ready" }, { kind: "ready" }]);
        await expect(Promise.all([
            reads.readEndpoint("endpoint-1"),
            reads.readEndpoint("endpoint-1"),
            reads.readEndpoint("endpoint-2"),
        ])).resolves.toEqual([
            { webhookEndpointId: "endpoint-1" },
            { webhookEndpointId: "endpoint-1" },
            { webhookEndpointId: "endpoint-2" },
        ]);

        expect(validateInvocation).toHaveBeenCalledTimes(1);
        expect(readEndpoint.mock.calls).toEqual([
            ["endpoint-1"],
            ["endpoint-2"],
        ]);
    });
});

describe("SEP3415 event admission overlap parity (P1 #8)", () => {
    it("applies the canonical default pluginEvent overlap policy when overlapPolicy is omitted", async () => {
        const triggerId = "tr_sep_overlap_default";
        const automationId = "auto_sep_overlap_default";
        const sourceSelectorId = "11111111-1111-4111-8111-111111111111";
        const definitionEnvelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: "plain",
            binding: {
                v: 1,
                automationId,
                triggerId,
                triggerRevision: 1,
                triggerKind: "pluginEvent",
                eventRef: {
                    pluginId: "happier.example",
                    localId: "issue-opened",
                },
                sourceSelectorId,
            },
            definition: {
                v: 1,
                sourceInstanceId: "source-1",
                sourceConfig: {},
                displayLabel: "Test source",
                filter: null,
                maximumObservationAgeMs: 60_000,
                // overlapPolicy intentionally omitted -> must default to canonical pluginEvent policy (queue_all)
            },
        }));

        const now = 1_700_000_100_000;
        const tx = {
            $executeRaw: vi.fn(async () => 0),
            $queryRawUnsafe: vi.fn(async () => [{ id: "account-1" }]),
            account: {
                findUnique: vi.fn(async () => ({
                    publicKey: null,
                    seq: 1,
                    encryptionMode: "plain",
                    contentPublicKey: null,
                    contentPublicKeySig: null,
                    accountScopedWriteV2At: null,
                })),
            },
            automationTrigger: {
                findMany: vi.fn(async () => [{
                    id: triggerId,
                    automationId,
                    enabled: true,
                    deletedAt: null,
                    revision: 1,
                    kind: "pluginEvent",
                    scheduleKind: null,
                    eventPluginId: "happier.example",
                    eventLocalId: "issue-opened",
                    sourceSelectorId,
                    sourceContractVersion: 1,
                    observationTransport: "durablePush",
                    observationStartsAt: new Date(now - 10_000),
                    webhookEndpointId: "ep-1",
                    definitionEnvelope,
                    automation: {
                        id: automationId,
                        accountId: "account-1",
                        enabled: true,
                        deletedAt: null,
                        scopeSessionId: null,
                    },
                }]),
            },
            automationRun: {
                findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
                    // First call is findAutomationOccurrencesTx (has OR or occurrenceKey), second is active runs overlap check
                    if (where.state && typeof where.state === "object" && "notIn" in where.state) {
                        return [{ id: "run-active-1", triggerId, subjectKey: "issue-42" }];
                    }
                    return [];
                }),
            },
        } as unknown as Tx;

        const result = await admitAutomationEventV1({
            kind: "verifiedSep3415Webhook",
            tx,
            accountId: "account-1",
            event: {
                endpointId: "ep-1",
                triggerId,
                sourceIdentity: "source-1",
                routingSourceInstanceId: "source-1",
                eventId: "evt-new-1",
                occurredAt: now - 1_000,
                observationReceivedAt: now,
                payload: { issueId: "issue-42" },
                subjectKey: "issue-42",
            } as never,
        });

        expect(result).toEqual({ kind: "skipped", reason: "overlap_coalesced" });
    });
});
