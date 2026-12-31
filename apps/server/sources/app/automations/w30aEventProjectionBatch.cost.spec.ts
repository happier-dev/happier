import { beforeEach, describe, expect, it, vi } from "vitest";
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1 } from "@happier-dev/protocol/dataViews/homeViewCheckV1";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol/automations/automationTriggerIdentity";
import type { Tx } from "@/storage/inTx";

const mocks = vi.hoisted(() => ({
    materializationWhereCalls: [] as unknown[],
    endpointWhereCalls: [] as unknown[],
    resolveDeclarationRefCounts: [] as number[],
}));

vi.mock("@/storage/db", () => ({
    db: {
        pluginWebhookEndpoint: {
            findMany: vi.fn(async (args: { where?: { OR?: unknown[] } }) => {
                mocks.endpointWhereCalls.push(args.where?.OR ?? []);
                return [{
                    id: "ep-shared-1",
                    accountId: "acc-1",
                    pluginId: "happier.channel-slack",
                    targetMachineId: "mach-1",
                    targetMachineInstallationId: "inst-1",
                    targetMaterializationId: "mat-1",
                }];
            }),
        },
        automationEventSourceStatus: {
            findMany: vi.fn(async () => []),
        },
        automationEventSourceCatalogStatus: {
            findMany: vi.fn(async () => []),
        },
    },
}));

vi.mock("@/storage/inTx", () => ({
    inReadSnapshot: async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
        const fakeTx = {
            pluginMachineMaterialization: {
                findMany: vi.fn(async (args: { where?: { OR?: unknown[] } }) => {
                    mocks.materializationWhereCalls.push(args.where?.OR ?? []);
                    return [{
                        accountId: "acc-1",
                        pluginId: "happier.channel-slack",
                        machineId: "mach-1",
                        materializationId: "mat-1",
                        version: "1.0.0",
                        machine: { installationId: "inst-1" },
                    }];
                }),
            },
        } as unknown as Tx;
        return await fn(fakeTx);
    },
}));

vi.mock("@/app/plugins/availability/currentDeclaration", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/plugins/availability/currentDeclaration")>();
    return {
        ...actual,
        resolveCurrentPluginDeclarationsTx: vi.fn(async (params: { refs: readonly unknown[] }) => {
            mocks.resolveDeclarationRefCounts.push(params.refs.length);
            const key = actual.currentPluginDeclarationKeyV1(
                "happier.channel-slack",
                "1.0.0",
                "mach-1",
                "inst-1",
            );
            return new Map([[key, {
                manifest: {
                    contributes: {
                        events: [{
                            kind: "event",
                            id: "message.received",
                            payloadSchema: { type: "object", properties: { text: { type: "string" } } },
                            automation: {
                                eligible: true,
                                source: {
                                    sourceContractVersion: 1,
                                    supportedObservationTransports: ["durablePush"],
                                },
                            },
                        }],
                    },
                },
            }]]);
        }),
    };
});

import {
    loadAutomationEventContributions,
    readAutomationTriggerEventDeclarations,
} from "./automationEventPayloadSchemaProjection";
import { loadAutomationEventStatusProjections } from "./automationEventStatusProjection";

describe("W30-A Server Automation Event Status & Payload Schema Projection Deduplication Cost Contracts", () => {
    beforeEach(() => {
        mocks.materializationWhereCalls.length = 0;
        mocks.endpointWhereCalls.length = 0;
        mocks.resolveDeclarationRefCounts.length = 0;
    });

    it("deduplicates 50 durable-push triggers sharing 1 webhook endpoint to 1 OR clause in loadAutomationEventStatusProjections", async () => {
        const txEndpointOrLengths: number[] = [];
        const tx = {
            automationEventSourceStatus: {
                findMany: vi.fn(async () => []),
            },
            pluginWebhookEndpoint: {
                findMany: vi.fn(async (args: { where?: { OR?: unknown[] } }) => {
                    txEndpointOrLengths.push(args.where?.OR?.length ?? 0);
                    return [{
                        id: "ep-shared-1",
                        accountId: "acc-1",
                        pluginId: "happier.channel-slack",
                        targetMachineId: "mach-1",
                        targetMachineInstallationId: "inst-1",
                        targetMaterializationId: "mat-1",
                    }];
                }),
            },
            automationEventSourceCatalogStatus: {
                findMany: vi.fn(async () => []),
            },
        } as unknown as Tx;

        const automations = Array.from({ length: 50 }, (_, idx) => ({
            id: `auto-${idx}`,
            accountId: "acc-1",
            triggers: [{
                id: `trg-${idx}`,
                kind: "pluginEvent",
                revision: 1,
                observationTransport: "durablePush",
                eventPluginId: "happier.channel-slack",
                eventLocalId: "message.received",
                sourceSelectorId: `sel-${idx}`,
                sourceContractVersion: 1,
                watcherMachineId: null,
                watcherMachineInstallationId: null,
                watcherPluginId: null,
                watcherMaterializationId: null,
                webhookEndpointId: "ep-shared-1",
            }],
        })) as unknown as Parameters<typeof loadAutomationEventStatusProjections>[0]["automations"];

        const projections = await loadAutomationEventStatusProjections({ automations, tx });
        expect(projections.size).toBe(50);
        for (let idx = 0; idx < 50; idx += 1) {
            expect(projections.get(`trg-${idx}`)?.durablePushEndpointMaterializationRef).toEqual({
                machineId: "mach-1",
                materializationId: "mat-1",
                pluginId: "happier.channel-slack",
            });
        }
        // 50 duplicate triggers sharing 1 endpoint must issue 1 OR branch, not 50.
        expect(txEndpointOrLengths).toEqual([1]);
    });

    it("deduplicates 50 identical materialization & endpoint lookups to 1 OR clause and 1 declaration ref", async () => {
        const sources = Array.from({ length: 50 }, (_, idx) => ({
            triggerId: `trg-${idx}`,
            accountId: "acc-1",
            pluginId: "happier.channel-slack",
            eventLocalId: "message.received",
            sourceContractVersion: 1,
            machineId: "mach-1",
            machineInstallationId: "inst-1",
            materializationId: "mat-1",
        }));

        const contributions = await loadAutomationEventContributions(sources);
        expect(contributions.size).toBe(50);
        expect(contributions.get("trg-49")?.payloadSchema).toEqual({
            type: "object",
            properties: { text: { type: "string" } },
        });
        expect(mocks.materializationWhereCalls).toHaveLength(1);
        expect((mocks.materializationWhereCalls[0] as unknown[]).length).toBe(1);
        expect(mocks.resolveDeclarationRefCounts).toEqual([1]);

        mocks.materializationWhereCalls.length = 0;
        mocks.endpointWhereCalls.length = 0;
        mocks.resolveDeclarationRefCounts.length = 0;

        const declResponse = await readAutomationTriggerEventDeclarations("acc-1", {
            triggerEventDeclarations: Array.from({ length: 50 }, () => ({
                kind: "pluginEvent" as const,
                eventRef: { pluginId: "happier.channel-slack", localId: "message.received" },
                observationTransport: {
                    kind: "durablePush" as const,
                    webhookEndpointId: "ep-shared-1",
                    endpointMaterializationRef: { machineId: "mach-1", materializationId: "mat-1", pluginId: "happier.channel-slack" },
                    webhookRoutingSourceInstanceId: "source-1",
                },
            })),
        });
        expect(declResponse.triggerEvents).toHaveLength(50);
        expect(declResponse.triggerEvents[49]?.payloadSchema).toEqual({
            type: "object",
            properties: { text: { type: "string" } },
        });
        expect(mocks.endpointWhereCalls).toHaveLength(1);
        expect((mocks.endpointWhereCalls[0] as unknown[]).length).toBe(1);
        expect(mocks.materializationWhereCalls).toHaveLength(1);
        expect((mocks.materializationWhereCalls[0] as unknown[]).length).toBe(1);
        expect(mocks.resolveDeclarationRefCounts).toEqual([1]);
    });

    it("answers without a plugin declaration for a chart check the Home itself reads", async () => {
        const eventRef = HOME_VIEW_CHECK_REACHED_EVENT_REF_V1;
        await expect(readAutomationTriggerEventDeclarations("acc-1", {
            triggerEventDeclarations: [{
                kind: "pluginEvent",
                eventRef,
                observationTransport: { kind: "checkpointedPull" },
                homeViewCheck: { automationId: "source-automation", triggerId: AutomationTriggerIdSchema.parse("source-trigger"), viewId: "owner-view", viewRevision: 3 },
            }],
        })).resolves.toEqual({ triggerEvents: [{ event: eventRef, payloadSchema: null }] });
        expect(mocks.materializationWhereCalls).toHaveLength(0);
    });
});
