import { randomUUID } from "node:crypto";
import { serializeAutomationStoredDefinitionExecutionRecipeV1, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol";
import { projectAutomationSessionLifecycleStructuralTrigger, type AutomationSessionLifecycleTrigger } from "@happier-dev/protocol/automations/automationTriggerDefinition";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol/automations/automationTriggerIdentity";
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from "@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent";
import type { AutomationSessionLifecycleEvent } from "@happier-dev/protocol/automations/automationSessionLifecycle";

import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { applySessionTurnMutation as writeSessionTurnMutation } from "@/app/session/sessionWriteService";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";

import { encodeAutomationSessionLifecycleConfiguration } from "./automationSessionLifecycleConfigurationCodec";

export const sessionLifecycleTestServerId = "srv_00000000000000000000000000000000";
export const sessionLifecycleTestAuthentication = createPresentUserSessionAccessAuthentication();

export function applySessionTurnMutation(
    params: Omit<Extract<Parameters<typeof writeSessionTurnMutation>[0], { actorUserId: string }>, "authentication">,
) {
    return writeSessionTurnMutation({ ...params, authentication: sessionLifecycleTestAuthentication });
}

export async function createSourceSession(params: Readonly<{
    agentId?: string;
    agentTurnId?: string;
    initiator?: "user" | "agent_session" | "host" | "workflow";
    projectKey?: string | null;
    /** An E2EE Account whose content-key binding is absent is not current. */
    inconsistentE2ee?: boolean;
}> = {}) {
    const suffix = randomUUID();
    const account = await db.account.create({
        data: params.inconsistentE2ee === true
            ? {
                publicKey: createSignedAccountContentBinding().publicKey,
                encryptionMode: "e2ee",
            }
            : { publicKey: `key-${suffix}`, encryptionMode: "plain" },
        select: { id: true },
    });
    const session = await db.session.create({
        data: { accountId: account.id, tag: `source-${suffix}`, encryptionMode: "plain", metadata: "{}",
            projectKey: params.projectKey },
        select: { id: true, accountId: true, projectKey: true, runtimeMachineTarget: true },
    });
    const turnId = `turn-${suffix}`;
    await applySessionTurnMutation({
        actorUserId: account.id,
        mutation: {
            v: 1,
            sessionId: session.id,
            mutationId: `begin-${suffix}`,
            action: "begin",
            turnId,
            observedAt: Date.now() - 1_000,
            agentId: params.agentId,
            agentTurnId: params.agentTurnId,
            initiator: params.initiator ?? "user",
            workDepth: 2,
            ...(params.initiator === "workflow" ? {
                workflowInvocation: { runId: `run-${suffix}`, invocationRecordId: `invocation-${suffix}` },
            } : {}),
        },
    });
    return { accountId: account.id, sessionId: session.id, sourceSession: session, turnId, suffix };
}

export async function createSessionLifecycleTrigger(params: Awaited<ReturnType<typeof createSourceSession>> & {
    enabled?: boolean;
    triggerEnabled?: boolean;
    deleted?: boolean;
    scoped?: boolean;
    workflow?: boolean;
    events?: AutomationSessionLifecycleEvent[];
    filter?: AutomationSessionLifecycleTrigger["filter"];
    policy?:
        | { kind: "currentTurn"; sourceTurnId: string }
        | { kind: "firstMatch" }
        | { kind: "nextMatches"; count: number }
        | { kind: "everyMatch" };
}) {
    const recipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: "plain", v: { v: 1, prompt: "Exact turn" } },
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: `server-${params.suffix}`, machineId: `machine-${params.suffix}` },
                directory: { kind: "path", path: "/tmp/exact-turn" },
                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
            },
        },
    });
    if (recipe.kind !== "available") throw new Error("Recipe unavailable");
    const workflowRecipe = params.workflow ? serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2, templateVersion: 1, triggerEvidence: null,
        workflow: { t: "plain", v: { workspace: { directory: "/tmp/exact-turn" }, executionTarget: { kind: "session" } } },
    }) : null;
    if (workflowRecipe?.kind === "contentInvalid") throw new Error("Workflow recipe unavailable");
    const automation = await db.automation.create({
        data: {
            accountId: params.accountId,
            name: "Exact turn",
            enabled: params.enabled ?? true,
            targetType: params.workflow ? null : "new_session",
            templateCiphertext: workflowRecipe?.serialized ?? recipe.serialized,
            templateVersion: 1,
            ...(params.workflow ? { workflowDefinitionId: "builtin:keep-going" } : {}),
            ...(params.scoped ? { scopeSessionId: params.sessionId } : {}),
        },
        select: { id: true },
    });
    // Assignment-liveness: canonical admission refuses an enabled
    // Automation whose execution-assignment set is empty.
    const executionMachineId = `execution-${randomUUID()}`;
    await db.machine.create({
        data: { id: executionMachineId, accountId: params.accountId, metadata: "{}" },
    });
    await db.automationAssignment.create({
        data: {
            automationId: automation.id,
            machineId: executionMachineId,
            enabled: true,
        },
    });
    const definition: AutomationSessionLifecycleTrigger = {
        kind: "sessionLifecycle",
        subject: { kind: "session", serverId: sessionLifecycleTestServerId, sessionId: params.sessionId },
        events: params.events ?? ["parentTurnCompleted"],
        policy: params.policy ?? { kind: "currentTurn", sourceTurnId: params.turnId },
        ...(params.filter === undefined ? {} : { filter: params.filter }),
    };
    const lifecycle = encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(definition));
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    return await db.automationTrigger.create({
        data: {
            id: triggerId,
            automationId: automation.id,
            kind: "sessionLifecycle",
            revision: 1,
            definitionEnvelope: params.deleted ? null : JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: 1, triggerKind: "sessionLifecycle" },
                definition,
            })),
            ...(params.deleted
                ? {
                    enabled: false,
                    deletedAt: new Date(),
                    sessionLifecycleEventsJson: null,
                    sessionLifecyclePolicyKind: null,
                    sessionLifecycleMatchCount: null,
                    remainingOccurrences: null,
                    sourceSessionId: null,
                    sourceTurnId: null,
                }
                : {
                    enabled: params.triggerEnabled ?? true,
                    deletedAt: null,
                    ...lifecycle,
                }),
        },
        select: { id: true, automationId: true },
    });
}
