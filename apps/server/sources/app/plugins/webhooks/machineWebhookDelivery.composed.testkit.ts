import type { PluginApi } from "@happier-dev/plugin-sdk";
import { createActionExecuteFailureError, isActionExecuteFailure } from "@happier-dev/protocol/actions/actionExecutionResult";
import type { AutomationEventStoredDefinitionProjectionV1 } from "@happier-dev/protocol";
import { SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1 } from "@happier-dev/protocol/mcp/protocol2026V1";
import { PluginWebhookActionResultV1Schema } from "@happier-dev/protocol/plugins/webhooks/deliveryV1";
import { expect } from "vitest";
import { admitAutomationEventV1 } from "@/app/automations/automationEventAdmissionService";
import { reportAutomationEventSourceStatusV1 } from "@/app/automations/automationEventSourceStatusService";
import { readAutomationEventStoredDefinitionsV1 } from "@/app/automations/automationEventStoredDefinitionService";
import {
    accountEncryptionCurrentnessSelect,
    projectAccountEncryptionCurrentnessFromRow,
} from "@/app/encryption/accountEncryptionCurrentness";
import { db } from "@/storage/db";
import type { Credentials } from "../../../../../cli/src/persistence";
import {
    claimPluginWebhookDeliveryV1,
    completePluginWebhookDeliveryV1,
    failPluginWebhookDeliveryV1,
    renewPluginWebhookDeliveryV1,
} from "./claimStore";

/** Runs the signed event waiting for an E2EE Account's own computer through the real worker, handler and admission. */
export async function processMachineWebhookDelivery(params: Readonly<{
    accountId: string;
    machine: Readonly<{ machineId: string; machineInstallationId: string }>;
    credentials: Credentials;
    pluginId: string;
    activate(api: PluginApi): unknown;
    onDefinitions?: (definitions: readonly AutomationEventStoredDefinitionProjectionV1[]) => void;
}>): Promise<void> {
    const { accountId, machine, credentials, pluginId } = params;
    const [{ processClaimedPluginWebhookDeliveryV1 }, { createAutomationEventActionExecutor },
        { createAutomationAccountEncryptionMaterialSnapshotV1 },
        { createAutomationEventAdoptedDefinitionSetHostV1 }] = await Promise.all([
        import("../../../../../cli/src/plugins/runtime/webhooks/webhookDeliveryWorker"),
        import("../../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor"),
        import("../../../../../cli/src/plugins/runtime/automations/automationAccountCurrentness"),
        import("../../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost"),
    ]);
    const claim = await claimPluginWebhookDeliveryV1({ accountId, machine });
    if (claim.kind !== "delivery") throw new Error("Machine did not receive the signed event");
    const handlers = new Map<string, Parameters<PluginApi["actions"]["register"]>[1]>();
    await params.activate({ actions: { register: (id, handler) => { handlers.set(id, handler); } } } as PluginApi);
    const handler = handlers.get(SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1);
    if (!handler) throw new Error("Missing Machine webhook handler");
    const caller = { kind: "plugin" as const, pluginId, occurrenceId: "test-machine-mcp-event",
        contributionLocalId: SEP3415_WEBHOOK_HANDLER_ACTION_LOCAL_ID_V1,
        sourceCustody: { kind: "bundled_first_party" as const,
            packagedRuntime: { kind: "source_declaration" as const, packageName: pluginId } },
        materialization: claim.target.materialization };
    const serverCaller = { ...caller.materialization, ...machine, sourceCustody: caller.sourceCustody };
    const actionFailures: unknown[] = [];
    let admissionResult: unknown;
    const lifecycle = new AbortController();
    const adopted = createAutomationEventAdoptedDefinitionSetHostV1({
        credentials, caller: caller.materialization, occurrenceId: caller.occurrenceId, sourceCustody: caller.sourceCustody,
        transport: { kind: "durablePush" }, occurrenceSignal: lifecycle.signal,
        isOccurrenceCurrent: () => !lifecycle.signal.aborted,
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
        readStoredDefinitions: async ({ input, webhookInvocationReference }) => {
            try {
                const result = await readAutomationEventStoredDefinitionsV1({
                    accountId, caller: serverCaller, input, webhookInvocationReference,
                });
                if (result.kind === "page" && result.definitions.length > 0) params.onDefinitions?.(result.definitions);
                return result;
            } catch (error) {
                actionFailures.push({ where: "stored definitions", error: String(error) });
                throw error;
            }
        },
        resolveAccountEncryptionCurrentness: async () => {
            const row = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: accountEncryptionCurrentnessSelect });
            const currentness = projectAccountEncryptionCurrentnessFromRow(row);
            if (!currentness) {
                actionFailures.push("Account encryption is unavailable");
                throw new Error("Account encryption is unavailable");
            }
            return currentness;
        },
        resolveAccountEncryptionMaterial: async () => createAutomationAccountEncryptionMaterialSnapshotV1(credentials),
    });
    const execute = createAutomationEventActionExecutor({
        credentials,
        transport: { async execute(actionId, request) {
            try {
                if (actionId === "automation.event.admit") {
                    const result = await admitAutomationEventV1({ accountId, caller: serverCaller, request });
                    admissionResult = result;
                    return result;
                }
                if (actionId === "automation.event.source.status.report" && "input" in request) {
                    return await reportAutomationEventSourceStatusV1({ accountId, caller: serverCaller, input: request.input });
                }
                throw new Error("Unexpected automation event Action");
            } catch (error) {
                actionFailures.push({ actionId, error: String(error) });
                throw error;
            }
        } },
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
        resolveAccountId: async () => accountId,
        resolveAdoptedDefinitionSet: (_materialization, _occurrence, transport) => transport.kind === "durablePush" ? adopted : null,
    });
    let executionFailure: unknown;
    let disposition: unknown;
    try {
        const result = await processClaimedPluginWebhookDeliveryV1({
            claim, credentials,
            transport: {
                renew: request => renewPluginWebhookDeliveryV1({ ...request, accountId }),
                complete: request => completePluginWebhookDeliveryV1({ ...request, accountId, disposition: request.result.disposition }),
                fail: request => {
                    disposition = request.result;
                    return failPluginWebhookDeliveryV1({ ...request, accountId });
                },
            },
            execute: async (_id, input, options) => {
                await options?.beforeHandlerInvocation();
                const result = await handler(input, {
                    signal: options?.signal ?? lifecycle.signal,
                    caller: { kind: "host", domain: "ingress", originSurface: "webhook" },
                    services: { actions: { execute: async (actionId: Parameters<typeof execute>[0]["actionId"], input: unknown,
                        options?: { signal?: AbortSignal }) => {
                            const outcome = await execute({ actionId, input, caller, signal: options?.signal });
                            if (isActionExecuteFailure(outcome)) {
                                actionFailures.push({ actionId, outcome });
                                throw createActionExecuteFailureError(outcome);
                            }
                            return outcome;
                        } } },
                } as unknown as Parameters<typeof handler>[1]).catch(error => {
                    executionFailure = error;
                    throw error;
                });
                return PluginWebhookActionResultV1Schema.parse(result);
            },
        });
        if (executionFailure) throw executionFailure;
        expect(result, JSON.stringify({ disposition, admissionResult, actionFailures })).toEqual({ kind: "settled", state: "succeeded" });
        expect(await claimPluginWebhookDeliveryV1({ accountId, machine })).toEqual({ kind: "none", retryAfterMs: null });
    } finally {
        lifecycle.abort();
    }
}
