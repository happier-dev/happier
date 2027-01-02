import { REVIEW_AND_CONVERGE_BUILTIN_ID } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionTurnLifecycle } from "@happier-dev/agent-session-host/sessionTurnLifecycle";
import type { SessionTurnFactsV1 } from "@happier-dev/protocol/sessions/turns/sessionTurnMutationV1";
import { AgentSessionRuntimeEventV1Schema } from "@happier-dev/protocol/runtime/agentSessionV1";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { serializeAutomationStoredDefinitionExecutionRecipeV1 } from "@happier-dev/protocol";
import {
    AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1,
    type AutomationSessionLifecycleEvent,
    type AutomationSessionLifecycleFacts,
} from "@happier-dev/protocol/automations/automationSessionLifecycle";
import {
    projectAutomationSessionLifecycleStructuralTrigger,
    type AutomationSessionLifecycleTrigger,
} from "@happier-dev/protocol/automations/automationTriggerDefinition";
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from "@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent";

import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { sealWorkflowRunAcceptedEnvelopesV1 } from "@happier-dev/protocol/workflows";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";
import { expireSessionPublisherCandidates } from "@/app/presence/sessionPublisherPresence";
import { applySessionTurnMutation, updateSessionAgentState } from "@/app/session/sessionWriteService";
import { ingestNativeUsageEvents, ingestUsageEvent } from "@/app/usage/ingestUsageEvent";
import { seedCountedUsageEvents } from "@/app/usage/counted/usageCount.testkit";
import { settleUsageCount } from "@/app/usage/counted/usageCount";
import { queryUsageAnalytics } from "@/app/usage/usageQueryService";
import { UsageAnalyticsQueryRequestSchema } from "@happier-dev/protocol/usage/usageAnalyticsContracts";
import { projectUsagePageCost } from "@happier-dev/protocol/usage/usageCostFacts";
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from "@happier-dev/agents/agent-ids";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqliteTransactionModes, observeSqliteRequests, pauseSqliteRequest } from "@/testkit/observeSqliteRequests";

import { updateAutomationTrigger } from "./automationCrudService";

import { admitSessionLifecycleAutomationRunsTx } from "./automationSessionLifecycleAdmission";
import { encodeAutomationSessionLifecycleConfiguration } from "./automationSessionLifecycleConfigurationCodec";
import { decodeAutomationRunCause } from "./automationRunCauseCodec";
import { automationRunCauseSelect } from "./automationPersistenceSelect";

const serverId = "srv_00000000000000000000000000000000";
const authentication = createPresentUserSessionAccessAuthentication();

describe("Session lifecycle U2 additional events (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    let statements: string[] | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-u2-lifecycle-",
            onSqliteStatementAttempt: sql => statements?.push(sql),
        });
    });

    beforeEach(() => harness.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: serverId }));

    afterAll(async () => {
        await harness?.close();
    });

    async function createSourceSession(params: Readonly<{
        initiator?: "user" | "agent_session" | "workflow";
        originRunId?: string;
        accountId?: string;
        projectKey?: string;
        turnId?: string;
    }> = {}) {
        const suffix = randomUUID();
        const account = params.accountId ? { id: params.accountId } : await db.account.create({
            data: { publicKey: `key-${suffix}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: { accountId: account.id, tag: `u2-source-${suffix}`, encryptionMode: "plain", metadata: "{}", projectKey: params.projectKey },
            select: { id: true, accountId: true, projectKey: true, runtimeMachineTarget: true, launchProfileDigest: true },
        });
        const turnId = params.turnId ?? `turn-${suffix}`;
        await applySessionTurnMutation({
            actorUserId: account.id,
            authentication,
            mutation: {
                v: 1,
                sessionId: session.id,
                mutationId: `begin-${suffix}`,
                action: "begin",
                turnId,
                observedAt: Date.now() - 1_000,
                initiator: params.initiator ?? "user",
                workDepth: 2,
                ...(params.initiator === "workflow" ? {
                    workflowInvocation: {
                        runId: params.originRunId ?? `run-${suffix}`,
                        invocationRecordId: `inv-${suffix}`,
                    },
                } : {}),
            },
        });
        return { accountId: account.id, sessionId: session.id, sourceSession: session, turnId, suffix };
    }

    async function createLifecycleTrigger(params: Awaited<ReturnType<typeof createSourceSession>> & Readonly<{
        events: AutomationSessionLifecycleEvent[];
        workflowDefinitionId?: string;
        filter?: AutomationSessionLifecycleTrigger["filter"];
        subject?: AutomationSessionLifecycleTrigger["subject"] | null;
        policy?: AutomationSessionLifecycleTrigger["policy"];
    }>) {
        const recipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
            v: 1,
            templateVersion: 1,
            template: { t: "plain", v: { v: 1, prompt: "Handle U2 session signal" } },
            triggerEvidence: null,
            target: {
                kind: "newSession",
                spawn: {
                    executionTarget: { serverId: `server-${params.suffix}`, machineId: `machine-${params.suffix}` },
                    directory: { kind: "path", path: "/tmp/u2-signal" },
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                },
            },
        });
        if (recipe.kind !== "available") throw new Error("Recipe unavailable");
        const automation = await db.automation.create({
            data: {
                accountId: params.accountId,
                name: `U2 ${params.events.join(",")}`,
                enabled: true,
                targetType: "new_session",
                workflowDefinitionId: params.workflowDefinitionId,
                templateCiphertext: recipe.serialized,
                templateVersion: 1,
            },
            select: { id: true },
        });
        const executionMachineId = `exec-${randomUUID()}`;
        await db.machine.create({
            data: { id: executionMachineId, accountId: params.accountId, metadata: "{}" },
        });
        await db.automationAssignment.create({
            data: { automationId: automation.id, machineId: executionMachineId, enabled: true },
        });
        const definition: AutomationSessionLifecycleTrigger = {
            kind: "sessionLifecycle",
            ...(params.subject === null ? {} : {
                subject: params.subject ?? { kind: "session", serverId, sessionId: params.sessionId },
            }),
            events: params.events,
            policy: params.policy ?? { kind: "everyMatch" },
            ...(params.filter === undefined ? {} : { filter: params.filter }),
        };
        const lifecycle = encodeAutomationSessionLifecycleConfiguration(
            projectAutomationSessionLifecycleStructuralTrigger(definition),
        );
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        return await db.automationTrigger.create({
            data: {
                id: triggerId,
                automationId: automation.id,
                kind: "sessionLifecycle",
                revision: 1,
                enabled: true,
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: "plain",
                    binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: 1, triggerKind: "sessionLifecycle" },
                    definition,
                })),
                ...lifecycle,
            },
        });
    }

    it("admits content-free Runs for all session lifecycle signal events and decodes causes cleanly", async () => {
        const current = await createSourceSession();
        const triggersByEvent = new Map<AutomationSessionLifecycleEvent, Awaited<ReturnType<typeof createLifecycleTrigger>>>();
        for (const event of AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1) {
            triggersByEvent.set(event, await createLifecycleTrigger({
                ...current,
                events: [event],
                policy: { kind: "everyMatch" },
            }));
        }

        const baseOccurredAt = Date.now();
        for (let i = 0; i < AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1.length; i += 1) {
            const event = AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1[i]!;
            const expectedTrigger = triggersByEvent.get(event)!;
            const results = await inTx(async (tx) => admitSessionLifecycleAutomationRunsTx({
                tx,
                accountId: current.accountId,
                sourceSession: current.sourceSession,
                recipientAccountIds: [current.accountId],
                occurrence: {
                    v: 1,
                    kind: "sessionLifecycle",
                    event,
                    sourceSessionId: current.sessionId,
                    ...(event === "turnTestsFailed" || event === "planProposed" || event === "turnCommitted"
                        ? { sourceTurnId: current.turnId } : {}),
                    occurredAt: baseOccurredAt + i * 1_000,
                    signalId: `sig-${event}-1`,
                },
            }));

            expect(results).toHaveLength(1);
            expect(results[0]?.triggerId).toBe(expectedTrigger.id);
            expect(results[0]?.result.kind).toBe("admitted");

            const run = await db.automationRun.findFirstOrThrow({
                where: { triggerId: expectedTrigger.id },
                select: { ...automationRunCauseSelect, triggerEvidenceEnvelope: true },
            });
            const decoded = decodeAutomationRunCause(run);
            expect(decoded).toMatchObject({
                kind: "trigger",
                triggerId: expectedTrigger.id,
                triggerKind: "sessionLifecycle",
                evidence: {
                    event,
                    sourceSessionId: current.sessionId,
                    ...(event === "turnTestsFailed" || event === "planProposed" || event === "turnCommitted"
                        ? { sourceTurnId: current.turnId } : {}),
                    policy: { kind: "everyMatch" },
                },
            });
            // Content-free invariant: zero triggerEvidenceEnvelope persisted on server.
            expect(run.triggerEvidenceEnvelope).toBeNull();
        }
    });

    it("enforces numeric threshold filters for contextNearLimit and costThresholdReached without consuming budget on non-matches", async () => {
        const current = await createSourceSession();
        const ctxTrigger = await createLifecycleTrigger({
            ...current,
            events: ["contextNearLimit"],
            policy: { kind: "firstMatch" },
            filter: { v: 1, all: [{ field: "/contextUsagePercent", op: "gte", value: 80 }] },
        });
        const costTrigger = await createLifecycleTrigger({
            ...current,
            events: ["costThresholdReached"],
            policy: { kind: "firstMatch" },
            filter: { v: 1, all: [{ field: "/costUsd", op: "gte", value: 5 }] },
        });

        // Below threshold -> 0 admissions and remainingOccurrences stays 1
        const belowCtx = await inTx(async (tx) => admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId,
            sourceSession: current.sourceSession,
            recipientAccountIds: [current.accountId],
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "contextNearLimit",
                sourceSessionId: current.sessionId,
                occurredAt: Date.now(),
                facts: { contextUsagePercent: 62 },
            },
        }));
        expect(belowCtx).toHaveLength(0);
        const ctxAfterMiss = await db.automationTrigger.findUniqueOrThrow({
            where: { id: ctxTrigger.id },
            select: { remainingOccurrences: true },
        });
        expect(ctxAfterMiss.remainingOccurrences).toBe(1);

        // At/above threshold -> 1 admission and firstMatch budget decremented to 0
        const aboveCtx = await inTx(async (tx) => admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId,
            sourceSession: current.sourceSession,
            recipientAccountIds: [current.accountId],
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "contextNearLimit",
                sourceSessionId: current.sessionId,
                occurredAt: Date.now() + 1_000,
                signalId: "ctx-85",
                facts: { contextUsagePercent: 85 },
            },
        }));
        expect(aboveCtx).toHaveLength(1);
        expect(aboveCtx[0]?.result.kind).toBe("admitted");
        const ctxAfterHit = await db.automationTrigger.findUniqueOrThrow({
            where: { id: ctxTrigger.id },
            select: { remainingOccurrences: true },
        });
        expect(ctxAfterHit.remainingOccurrences).toBe(0);

        // Same for costThresholdReached
        const belowCost = await inTx(async (tx) => admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId,
            sourceSession: current.sourceSession,
            recipientAccountIds: [current.accountId],
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "costThresholdReached",
                sourceSessionId: current.sessionId,
                occurredAt: Date.now() + 2_000,
                facts: { costUsd: 3.75 },
            },
        }));
        expect(belowCost).toHaveLength(0);

        const aboveCost = await inTx(async (tx) => admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId,
            sourceSession: current.sourceSession,
            recipientAccountIds: [current.accountId],
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "costThresholdReached",
                sourceSessionId: current.sessionId,
                occurredAt: Date.now() + 3_000,
                signalId: "cost-6.20",
                facts: { costUsd: 6.2 },
            },
        }));
        expect(aboveCost).toHaveLength(1);
        expect(aboveCost[0]?.triggerId).toBe(costTrigger.id);
        expect(aboveCost[0]?.result.kind).toBe("admitted");
    });

    async function finishTurn(
        current: Awaited<ReturnType<typeof createSourceSession>>,
        turnId: string,
        automationLifecycleFacts: AutomationSessionLifecycleFacts,
    ) {
        if (turnId !== current.turnId) {
            await applySessionTurnMutation({
                actorUserId: current.accountId, authentication,
                mutation: { v: 1, sessionId: current.sessionId, mutationId: `begin-${turnId}`, action: "begin", turnId,
                    observedAt: Date.now(), initiator: "user", workDepth: 2 },
            });
        }
        await applySessionTurnMutation({
            actorUserId: current.accountId, authentication,
            mutation: { v: 1, sessionId: current.sessionId, mutationId: `complete-${turnId}`, action: "complete", turnId,
                observedAt: Date.now(), automationLifecycleFacts },
        });
        return turnId;
    }

    async function readFiredTurnIds(triggerId: string) {
        const runs = await db.automationRun.findMany({ where: { triggerId }, select: automationRunCauseSelect, orderBy: { createdAt: "asc" } });
        return runs.map(run => {
            const cause = decodeAutomationRunCause(run);
            return cause?.kind === "trigger" && cause.triggerKind === "sessionLifecycle" && "sourceTurnId" in cause.evidence
                ? cause.evidence.sourceTurnId : null;
        });
    }

    it("skips only the Improve Run Account's Review habit on the shared Session", async () => {
        const current = await createSourceSession();
        const starter = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
        });
        await db.sessionGrant.create({
            data: {
                principalKind: "account", sessionId: current.sessionId, accountId: starter.id,
                createdByAccountId: current.accountId, accessLevel: "edit",
            },
        });
        const colleagueHabit = await createLifecycleTrigger({
            ...current, events: ["turnCommitted"], workflowDefinitionId: REVIEW_AND_CONVERGE_BUILTIN_ID,
        });
        const starterHabit = await createLifecycleTrigger({
            ...current, accountId: starter.id, events: ["turnCommitted"], workflowDefinitionId: REVIEW_AND_CONVERGE_BUILTIN_ID,
        });
        const starterSubscriber = await createLifecycleTrigger({
            ...current, accountId: starter.id, events: ["turnCommitted"],
        });
        const { machineId } = await db.automationAssignment.findFirstOrThrow({
            where: { automationId: starterHabit.automationId },
            select: { machineId: true },
        });
        const runId = randomUUID();
        const origin = { kind: "direct", originSessionId: current.sessionId } as const;
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, inputs: [], defaults: {}, blocks: [
                { kind: "wait", id: "answer", document: { text: "Answer", references: [], attachments: [] }, result: { kind: "text" } },
            ] },
            context: {
                source: { kind: "inline" }, inputs: {}, machineId, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
                origin, authorization: { principal: { kind: "host" } },
            },
        });
        const { acceptedEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
            mode: "plain", accountId: starter.id, runId, acceptedSnapshot,
        });
        const now = new Date();
        await db.automationRun.create({
            data: {
                id: runId, accountId: starter.id, linkedAccountId: starter.id, originKind: origin.kind, causeKind: null, state: "running",
                originSessionId: current.sessionId, scheduledAt: now, dueAt: now, workflowCustodyState: "pending",
                workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
            },
        });
        await finishTurn(current, current.turnId, {});

        let facts: SessionTurnFactsV1 = { initiator: "user", workDepth: 2 };
        const lifecycle = createSessionTurnLifecycle({
            classifyTurnFailure: () => { throw new Error("Unexpected turn failure"); },
            readTurnFacts: () => facts,
            session: {
                sessionId: current.sessionId,
                enqueueSessionTurnMutation: async (mutation) => {
                    // The Session host adds the commit it found in the repository when the turn ends.
                    const result = await applySessionTurnMutation({
                        actorUserId: current.accountId, authentication,
                        mutation: mutation.action === "complete"
                            ? { ...mutation, automationLifecycleFacts: { ...mutation.automationLifecycleFacts, committed: true } }
                            : mutation,
                    });
                    expect(result).toMatchObject({ ok: true, didApply: true });
                },
            },
        });
        let sequence = 0;
        async function commitTurn(turnId: string, turnFacts: SessionTurnFactsV1) {
            facts = turnFacts;
            const observe = (event: Record<string, unknown>) => lifecycle.observeRuntimeEvent(AgentSessionRuntimeEventV1Schema.parse({
                sessionId: current.sessionId, turnId, sequence: ++sequence, emittedAtMs: Date.now(), ...event,
            }));
            observe({ kind: "turn-start", startedBy: "host" });
            observe({ kind: "turn-complete" });
            await lifecycle.drainAcceptedLifecycle();
        }

        try {
            await commitTurn("improve-commit", {
                initiator: "workflow", workDepth: 2,
                workflowInvocation: { runId, invocationRecordId: "inv-correction", turnPurpose: "improve_fix" },
            });
            expect(await readFiredTurnIds(colleagueHabit.id)).toEqual(["improve-commit"]);
            await vi.waitFor(async () => expect(await readFiredTurnIds(starterSubscriber.id)).toEqual(["improve-commit"]));
            expect(await readFiredTurnIds(starterHabit.id)).toEqual([]);

            await commitTurn("ordinary-workflow-commit", {
                initiator: "workflow", workDepth: 2,
                workflowInvocation: { runId, invocationRecordId: "inv-ordinary" },
            });
            await commitTurn("outside-commit", { initiator: "user", workDepth: 2 });
            const laterCommits = ["ordinary-workflow-commit", "outside-commit"];
            const allCommits = ["improve-commit", ...laterCommits];
            expect((await readFiredTurnIds(colleagueHabit.id)).sort()).toEqual(allCommits);
            await vi.waitFor(async () => {
                expect((await readFiredTurnIds(starterHabit.id)).sort()).toEqual(laterCommits);
                expect((await readFiredTurnIds(starterSubscriber.id)).sort()).toEqual(allCommits);
            });
        } finally {
            lifecycle.dispose();
        }
    });

    it("starts once each time a finished turn takes the context past the chosen share", async () => {
        const current = await createSourceSession();
        const trigger = await createLifecycleTrigger({
            ...current, events: ["contextNearLimit"],
            filter: { v: 1, all: [{ field: "/contextUsagePercent", op: "gte", value: 80 }] },
        });
        for (const [index, contextUsagePercent] of [70, 81, undefined, 90, null, 92, 30, 95].entries()) {
            await finishTurn(current, index === 0 ? current.turnId : `turn-${index}`,
                contextUsagePercent === undefined ? {} : { contextUsagePercent });
        }
        expect(await readFiredTurnIds(trigger.id)).toEqual(["turn-1", "turn-7"]);
    });

    it("requires the changed-files condition in the threshold-crossing turn", async () => {
        const current = await createSourceSession();
        const trigger = await createLifecycleTrigger({
            ...current, events: ["contextNearLimit"],
            filter: { v: 1, all: [
                { field: "/contextUsagePercent", op: "gte", value: 80 },
                { field: "/changedFiles", op: "eq", value: true },
            ] },
        });
        await finishTurn(current, current.turnId, { contextUsagePercent: 70, changedFiles: true });
        await finishTurn(current, "missed-crossing", { contextUsagePercent: 85, changedFiles: false });
        await finishTurn(current, "late-match", { contextUsagePercent: 88, changedFiles: true });
        expect(await readFiredTurnIds(trigger.id)).toEqual([]);
        await finishTurn(current, "reset-after-miss", { contextUsagePercent: 70, changedFiles: true });
        await finishTurn(current, "first-crossing", { contextUsagePercent: 85, changedFiles: true });
        for (const [index, changedFiles] of [false, true, false, true].entries()) {
            await finishTurn(current, `steady-${index}`, { contextUsagePercent: 85, changedFiles });
        }
        expect(await readFiredTurnIds(trigger.id)).toEqual(["first-crossing"]);
        await finishTurn(current, "below-level", { contextUsagePercent: 70, changedFiles: true });
        await finishTurn(current, "second-crossing", { contextUsagePercent: 85, changedFiles: true });
        expect(await readFiredTurnIds(trigger.id)).toEqual(["first-crossing", "second-crossing"]);
    });

    it("starts for what a finished turn did to a pull request", async () => {
        const current = await createSourceSession();
        const any = await createLifecycleTrigger({ ...current, events: ["sessionPrUpdated"] });
        const opened = await createLifecycleTrigger({
            ...current, events: ["sessionPrUpdated"],
            filter: { v: 1, all: [{ field: "/prAction", op: "eq", value: "opened" }] },
        });
        const merged = await createLifecycleTrigger({
            ...current, events: ["sessionPrUpdated"],
            filter: { v: 1, all: [{ field: "/prAction", op: "eq", value: "merged" }] },
        });
        const updated = await createLifecycleTrigger({
            ...current, events: ["sessionPrUpdated"],
            filter: { v: 1, all: [{ field: "/prAction", op: "eq", value: "updated" }] },
        });
        await finishTurn(current, current.turnId, { prAction: "opened" });
        await finishTurn(current, "turn-quiet", { contextUsagePercent: 20 });
        await finishTurn(current, "turn-merged", { prAction: "merged" });
        await finishTurn(current, "turn-opened-and-merged", { prAction: "merged", prActions: ["opened", "merged"] });

        const turnId = "turn-opened-a-updated-b";
        const lifecycle = createSessionTurnLifecycle({ classifyTurnFailure: () => { throw new Error("Unexpected turn failure"); }, session: {
            sessionId: current.sessionId,
            enqueueSessionTurnMutation: async (mutation) => {
                const result = await applySessionTurnMutation({ actorUserId: current.accountId, authentication, mutation });
                expect.soft(result.ok).toBe(true);
            },
        } });
        let sequence = 0;
        const observe = (event: Record<string, unknown>) => lifecycle.observeRuntimeEvent(AgentSessionRuntimeEventV1Schema.parse({
            sessionId: current.sessionId, turnId, sequence: ++sequence, emittedAtMs: Date.now(), ...event,
        }));
        try {
            observe({ kind: "turn-start", startedBy: "host" });
            observe({ kind: "tool-call", toolName: "Bash", toolCallId: "open-a", input: { command: "gh pr create --fill" } });
            observe({ kind: "tool-result", toolCallId: "open-a", output: { stdout: "https://github.com/team/repo/pull/41", exitCode: 0 } });
            observe({ kind: "tool-call", toolName: "Bash", toolCallId: "edit-b", input: {
                command: "gh pr edit https://github.com/team/repo/pull/42 --add-label ready",
            } });
            observe({ kind: "tool-result", toolCallId: "edit-b", output: { stdout: "", exitCode: 0 } });
            observe({ kind: "turn-complete" });
            await lifecycle.drainAcceptedLifecycle();
        } finally {
            lifecycle.dispose();
        }
        expect(await readFiredTurnIds(any.id)).toEqual([current.turnId, "turn-merged", "turn-opened-and-merged", turnId]);
        expect(await readFiredTurnIds(opened.id)).toEqual([current.turnId, "turn-opened-and-merged", turnId]);
        expect(await readFiredTurnIds(merged.id)).toEqual(["turn-merged", "turn-opened-and-merged"]);
        expect(await readFiredTurnIds(updated.id)).toEqual([turnId]);
    });

    it("admits a single Run when a committed-turn completion is retried", async () => {
        const current = await createSourceSession();
        const trigger = await createLifecycleTrigger({ ...current, events: ["turnCommitted"] });
        const turnId = current.turnId;
        const mutation = {
            v: 1, sessionId: current.sessionId, mutationId: `complete-${turnId}`, action: "complete", turnId,
            observedAt: Date.now(), automationLifecycleFacts: { committed: true },
        } as const;
        const complete = () => applySessionTurnMutation({ actorUserId: current.accountId, authentication, mutation });
        expect((await complete()).ok).toBe(true);
        expect((await complete()).ok).toBe(true);
        await finishTurn(current, "turn-without-commit", {});
        const runs = await db.automationRun.findMany({
            where: { triggerId: trigger.id },
            select: { ...automationRunCauseSelect, triggerEvidenceEnvelope: true },
        });
        expect(runs).toHaveLength(1);
        expect(decodeAutomationRunCause(runs[0]!)).toMatchObject({
            kind: "trigger", triggerKind: "sessionLifecycle",
            evidence: { event: "turnCommitted", sourceSessionId: current.sessionId, sourceTurnId: turnId },
        });
        expect(runs[0]?.triggerEvidenceEnvelope).toBeNull();
    });

    it.each(["user", "agent_session"] as const)("attempts no additional Home SQL for a %s turn with no commit subscriber", async (initiator) => {
        const quiet = await createSourceSession({ initiator });
        const committed = await createSourceSession({ accountId: quiet.accountId, initiator });
        const counts = [];
        for (const [current, facts] of [[quiet, {}], [committed, { committed: true }]] as const) {
            statements = [];
            try {
                await finishTurn(current, current.turnId, facts);
                counts.push(statements.length);
            } finally {
                statements = undefined;
            }
        }
        expect(counts[0]).toBeGreaterThan(0);
        expect(counts[1]).toBe(counts[0]);
    });

    it("starts for a finished turn whose tests failed", async () => {
        const current = await createSourceSession();
        const trigger = await createLifecycleTrigger({ ...current, events: ["turnTestsFailed"] });
        await finishTurn(current, current.turnId, { testsFailed: true });
        await finishTurn(current, "turn-passed", { contextUsagePercent: 20 });
        expect(await readFiredTurnIds(trigger.id)).toEqual([current.turnId]);
    });

    it("admits both test failure triggers only for failures outstanding at turn end", async () => {
        const current = await createSourceSession();
        const trigger = await createLifecycleTrigger({
            ...current,
            events: ["parentTurnCompleted"],
            filter: { v: 1, all: [{ field: "/testsFailed", op: "eq", value: true }] },
        });
        const testFailureTrigger = await createLifecycleTrigger({ ...current, events: ["turnTestsFailed"] });
        const directory = await mkdtemp(join(tmpdir(), "happier-test-signal-"));
        const lifecycle = createSessionTurnLifecycle({
            classifyTurnFailure: () => { throw new Error("Unexpected turn failure"); },
            session: {
                sessionId: current.sessionId,
                enqueueSessionTurnMutation: async (mutation) => {
                    // The fixture already opened the initial turn.
                    if (mutation.action === "begin" && mutation.turnId === current.turnId) return;
                    const result = await applySessionTurnMutation({ actorUserId: current.accountId, authentication, mutation });
                    expect.soft(result.ok).toBe(true);
                },
            },
        });
        let sequence = 0;
        function observe(turnId: string, event: Record<string, unknown>) {
            lifecycle.observeRuntimeEvent(AgentSessionRuntimeEventV1Schema.parse({
                sessionId: current.sessionId, turnId, sequence: ++sequence, emittedAtMs: Date.now(), ...event,
            }));
        }
        async function runTurn(turnId: string, commands: readonly (readonly [string, number, (() => Promise<void>)?])[]) {
            observe(turnId, { kind: "turn-start", startedBy: "host" });
            for (const [index, [command, expectedExitCode, beforeCommand]] of commands.entries()) {
                await beforeCommand?.();
                const toolCallId = `${turnId}-${index}`;
                observe(turnId, { kind: "tool-call", toolName: "Bash", toolCallId, input: { command, cwd: directory } });
                const result = spawnSync("bash", ["-c", command], { cwd: directory, encoding: "utf8" });
                if (result.error) throw result.error;
                expect(result.status).toBe(expectedExitCode);
                observe(turnId, {
                    kind: "tool-result", toolCallId, isError: result.status !== 0,
                    output: { stdout: result.stdout, stderr: result.stderr, exitCode: result.status },
                });
            }
            observe(turnId, { kind: "turn-complete" });
            await lifecycle.drainAcceptedLifecycle();
        }

        try {
            await writeFile(join(directory, "previous.txt"), "Tests  1 failed | 2 passed (3)\n");
            await writeFile(join(directory, "sample.test.cjs"), 'require("node:test")("sample", () => { throw new Error("failed check"); });\n');
            const runner = "node --test sample.test.cjs";
            await runTurn(current.turnId, [[`false && ${runner}; cat previous.txt`, 0]]);
            expect.soft(await readFiredTurnIds(trigger.id)).toEqual([]);

            const failedTurnId = "turn-failed-tests";
            await writeFile(join(directory, "build.cjs"), 'console.log("build complete");\n');
            await runTurn(failedTurnId, [[`echo lint-ok; ${runner}`, 1], [`false && ${runner}; echo done`, 0], ["node --version --test", 0], ["node build.cjs --test", 0]]);
            expect.soft(await readFiredTurnIds(trigger.id)).toEqual([failedTurnId]);

            await writeFile(join(directory, "passing.test.cjs"),
                'require("node:test")("sample", () => { console.log("1 failed"); });\n');
            await runTurn("turn-passing-other-tests", [[runner, 1], ["node --test passing.test.cjs", 0]]);
            const repairSample = () => writeFile(join(directory, "sample.test.cjs"),
                'require("node:test")("sample", () => {});');
            const breakSample = () => writeFile(join(directory, "sample.test.cjs"),
                'require("node:test")("sample", () => { throw new Error("failed check"); });');
            await runTurn("turn-repaired-tests", [[runner, 1], [`echo lint-ok; ${runner}`, 0, repairSample]]);
            await breakSample();
            await runTurn("turn-passing-diagnostic", [["node --test passing.test.cjs", 0]]);

            await writeFile(join(directory, "package.json"), JSON.stringify({ scripts: { build: "node build.cjs" } }));
            await runTurn("turn-test-before-build", [[`${runner}; npm run build`, 0]]);

            const gitSetup = spawnSync("git", ["-c", "init.templateDir=", "init", "--quiet"], {
                cwd: directory, encoding: "utf8",
            });
            if (gitSetup.error) throw gitSetup.error;
            expect(gitSetup.status, gitSetup.stderr).toBe(0);
            const commit = "GIT_AUTHOR_NAME=Happier GIT_AUTHOR_EMAIL=happier@example.test "
                + "GIT_COMMITTER_NAME=Happier GIT_COMMITTER_EMAIL=happier@example.test "
                + "git commit --no-gpg-sign --allow-empty --quiet -m probe";
            await runTurn("turn-test-before-commit", [[`${runner}; ${commit}`, 0]]);

            await writeFile(join(directory, "previous.txt"), "# pass 2\n# fail 1\n");
            await writeFile(join(directory, "build.cjs"), "process.exitCode = 1;\n");
            await runTurn("turn-skipped-after-replay", [[`cat previous.txt; npm run build && ${runner}`, 1]]);
            await runTurn("turn-skipped-in-chain", [[`cat previous.txt && npm run build && ${runner}`, 1]]);
            for (const [source, replay] of [
                ["absolute", "/bin/cat previous.txt"],
                ["wrapped", "env cat previous.txt"],
                ["copied", "tee /dev/null < previous.txt"],
            ] as const) {
                await runTurn(`turn-skipped-after-${source}`, [[`${replay} && false && ${runner}`, 1]]);
            }

            await runTurn("turn-repaired-before-build-fails", [
                [`${runner} && npm run build`, 1],
                [`${runner} && npm run build`, 1, repairSample],
            ]);
            await writeFile(join(directory, "quiet-reporter.cjs"), [
                'module.exports = async function* (events) {',
                '    for await (const event of events) {',
                '        if (event.type === "test:summary" && !event.data.file && event.data.counts.failed > 0) {',
                '            yield "# fail " + event.data.counts.failed + "\\n";',
                '        }',
                '    }',
                '};',
            ].join("\n"));
            const quietRunner = "node --test --test-reporter=./quiet-reporter.cjs quiet.test.cjs";
            const writeFailingTest = () => writeFile(join(directory, "quiet.test.cjs"),
                'require("node:test")("quiet", () => { throw new Error("failed check"); });\n');
            const repairTest = () => writeFile(join(directory, "quiet.test.cjs"),
                'require("node:test")("quiet", () => {});\n');
            await runTurn("turn-quiet-rerun", [[quietRunner, 1, writeFailingTest], [quietRunner, 0, repairTest]]);
            const conditional = `${quietRunner} && echo done`;
            await runTurn("turn-quiet-rerun-in-chain", [[conditional, 1, writeFailingTest], [conditional, 0, repairTest]]);
            const unrelatedStatus = `${quietRunner}; echo done`;
            await runTurn("turn-quiet-rerun-with-unrelated-status", [
                [unrelatedStatus, 0, writeFailingTest], [unrelatedStatus, 0, repairTest],
            ]);
            const expectedRuns = [
                failedTurnId, "turn-passing-other-tests", "turn-test-before-build", "turn-test-before-commit",
                "turn-quiet-rerun-with-unrelated-status",
            ];
            const consumers = [
                ["turnTestsFailed", testFailureTrigger.id],
                ["parentTurnCompleted /testsFailed", trigger.id],
            ] as const;
            async function expectStoredRuns() {
                for (const [consumer, triggerId] of consumers) {
                    expect.soft(await readFiredTurnIds(triggerId), consumer).toEqual(expectedRuns);
                }
            }
            await expectStoredRuns();

            const a = "node --test --test-reporter=tap a.test.cjs";
            const b = "node --test --test-reporter=tap b.test.cjs";
            const c = "node --test --test-reporter=tap c.test.cjs";
            const setFailures = (...failing: ("a" | "b" | "c")[]) => async () => {
                for (const name of ["a", "b", "c"] as const) {
                    const body = failing.includes(name) ? 'throw new Error("failed check");' : "";
                    await writeFile(join(directory, `${name}.test.cjs`),
                        `require("node:test")("${name}", () => { ${body} });\n`);
                }
            };
            const tail = " 2>&1 | tail -n 25";
            async function checkTurn(
                id: string, fails: boolean, commands: Parameters<typeof runTurn>[1],
            ) {
                await runTurn(id, commands);
                if (fails) expectedRuns.push(id);
                for (const [consumer, triggerId] of consumers) {
                    const runs = await readFiredTurnIds(triggerId);
                    expect.soft(runs.filter(turnId => turnId === id), `${consumer} in ${id}`).toEqual(fails ? [id] : []);
                }
            }
            for (const [mode, prefix, suffix, exit] of [
                ["tail", "", tail, 0],
                ["pipefail", "set -o pipefail; ", tail, 1],
                ["errexit", "set -e; ", tail, 0],
                ["direct", "", "", 1],
                ["direct-pipefail", "set -o pipefail; ", "", 1],
                ["direct-errexit", "set -e; ", "", 1],
            ] as const) {
                const pair = `${prefix}${a} && ${b}${suffix}`;
                await checkTurn(`${mode}-retry-b`, false, [[pair, exit, setFailures("b")], [b, 0, setFailures()]]);
                await checkTurn(`${mode}-retry-pair`, false, [[pair, exit, setFailures("b")], [pair, 0, setFailures()]]);
                await checkTurn(`${mode}-failure-after-pass`, true, [[pair, 0], [pair, exit, setFailures("b")]]);
                await checkTurn(`${mode}-outstanding-failure`, true, [[pair, exit]]);
            }
            const pair = `${a} && ${b}${tail}`;
            await checkTurn("tail-pass-in-next-turn", false, [[pair, 0, setFailures()]]);
            await checkTurn("tail-independent-failure", true, [[pair, 0, setFailures("b")], [a, 0]]);
            await checkTurn("tail-independent-pass", true, [[b, 1], [`${a}${tail}`, 0]]);
            await checkTurn("tail-skipped-b", true, [[pair, 1, setFailures("a")], [b, 0]]);
            await checkTurn("tail-all-tests-skipped", false, [[`false && ${pair}`, 1]]);
            const triple = `${a} && ${b} && ${c}${tail}`;
            await checkTurn("tail-three-runners", false, [
                [triple, 0, setFailures("c")], [triple, 0, setFailures()],
            ]);
            const truncated = `${b} 2>&1 | tail -n 1`;
            await checkTurn("tail-truncated-failure", false, [[truncated, 0, setFailures("b")]]);
            await checkTurn("tail-truncated-success", true, [[b, 1], [truncated, 0, setFailures()]]);
            await checkTurn("other-pipe-filter", false, [[`${a} && ${b} 2>&1 | cat`, 0, setFailures("b")]]);
            await checkTurn("tail-reading-file", false, [[`${a} && ${b} 2>&1 | tail -n 25 previous.txt`, 0]]);

            const plainPair = `${a} && ${b}`;
            await checkTurn("plain-retry-a", false, [[plainPair, 1, setFailures("a")], [a, 0, setFailures()]]);
            await checkTurn("plain-b-fails-alone", true, [[b, 1, setFailures("b")]]);
            await checkTurn("plain-retry-skipped-b", true, [[plainPair, 1, setFailures("a")], [b, 0]]);
            await checkTurn("plain-retry-b-in-triple", false, [
                [`${plainPair} && ${c}`, 1, setFailures("b")], [b, 0, setFailures()],
            ]);
            for (const [label, redirect] of [
                ["stdout", " > a.log"], ["append", ">>a.log"], ["both", "&>a.log"],
                ["explicit-stdout", " 1>a.log"], ["duplicate-stdout", " 2>a.log 1>&2"],
            ] as const) {
                const redirected = a + redirect;
                await checkTurn(`plain-hidden-${label}`, true, [
                    [`${redirected} && ${b}`, 1, setFailures("b")], [redirected, 0],
                ]);
            }
            await checkTurn("plain-skipped-stdout-redirect", false, [
                [`${plainPair}>b.log`, 1, setFailures("a")], [a, 0, setFailures()],
            ]);
            for (const [label, redirect] of [["stderr-file", " 2>a.err"], ["stderr-merged", " 2>&1"]] as const) {
                const redirected = a + redirect;
                await checkTurn(`plain-visible-${label}`, false, [
                    [`${redirected} && ${b}`, 1, setFailures("a")], [redirected, 0, setFailures()],
                ]);
            }
            const stderrA = a.replace("--test-reporter=tap", "--test-reporter=tap --test-reporter-destination=stderr");
            await checkTurn("plain-summary-on-stderr", false, [
                [`${stderrA} && ${b}`, 1, setFailures("a")], [stderrA, 0, setFailures()],
            ]);

            const silentA = `${a} > a.log`;
            const silentList = `${silentA}; ${b}`;
            const errexitList = `set -e; ${silentList}`;
            const silentChain = `${silentA} && ${b}`;
            await checkTurn("silent-errexit-full-retry", false, [
                [errexitList, 1, setFailures("b")], [errexitList, 0, setFailures()],
            ]);
            await checkTurn("silent-chain-a-only-retry", true, [[silentChain, 1, setFailures("b")], [silentA, 0]]);
            await checkTurn("silent-chain-full-retry", false, [
                [silentChain, 1], [silentA, 0], [silentChain, 0, setFailures()],
            ]);
            await checkTurn("silent-chain-outstanding-failure", true, [[silentChain, 1, setFailures("b")]]);
            await checkTurn("silent-list-does-not-prove-a-passed", true, [
                [silentList, 1, setFailures("a", "b")], [silentList, 0, setFailures("a")],
            ]);
            await expectStoredRuns();

            for (const [id, fails, commands] of [
                ["tail-repaired-short-circuit", false, [[pair, 1, setFailures("a")], [a, 0, setFailures()]]],
                ["tail-repaired-semicolon-list", false, [
                    [`${a}; ${b}${tail}`, 0, setFailures("b")], [`${a}; ${b}${tail}`, 0, setFailures()],
                ]],
                ["tail-short-circuit-retried-skipped-runner", true, [[pair, 1, setFailures("a")], [b, 0, setFailures()]]],
            ] as const) {
                await checkTurn(id, fails, commands);
                const stored = await db.sessionTurn.findFirstOrThrow({
                    where: { sessionId: current.sessionId, turnId: id },
                    select: { automationLifecycleFactsJson: true },
                });
                expect.soft(JSON.parse(stored.automationLifecycleFactsJson ?? "{}").testsFailed, id)
                    .toBe(fails ? true : undefined);
            }
        } finally {
            lifecycle.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it("admits Runs for foreground test and PR facts, and ignores Git tool text", async () => {
        const current = await createSourceSession();
        const test = await createLifecycleTrigger({ ...current, events: ["turnTestsFailed"] });
        const pr = await createLifecycleTrigger({ ...current, events: ["sessionPrUpdated"] });
        const commit = await createLifecycleTrigger({ ...current, events: ["turnCommitted"] });
        const lifecycle = createSessionTurnLifecycle({
            classifyTurnFailure: () => { throw new Error("Unexpected turn failure"); },
            session: {
                sessionId: current.sessionId,
                enqueueSessionTurnMutation: async (mutation) => {
                    if (mutation.action === "begin" && mutation.turnId === current.turnId) return;
                    const result = await applySessionTurnMutation({ actorUserId: current.accountId, authentication, mutation });
                    expect.soft(result.ok).toBe(true);
                },
            },
        });
        let sequence = 0;
        function observe(event: Record<string, unknown>) {
            lifecycle.observeRuntimeEvent(AgentSessionRuntimeEventV1Schema.parse({
                sessionId: current.sessionId, sequence: ++sequence, emittedAtMs: Date.now(), ...event,
            }));
        }
        function run(scope: { turnId: string } | { sidechainId: string }, command: string, stdout: string, exitCode: number) {
            const toolCallId = `tool-${sequence}`;
            observe({ ...scope, kind: "tool-call", toolName: "Bash", toolCallId, input: { command } });
            observe({ ...scope, kind: "tool-result", toolCallId, output: { stdout, exitCode }, isError: exitCode !== 0 });
        }

        try {
            const child = { sidechainId: "native-child" };
            observe({ kind: "turn-start", turnId: current.turnId, startedBy: "host" });
            run(child, "pytest", "1 failed in 0.02s", 1);
            run(child, "gh pr create --fill", "https://github.com/team/repo/pull/42", 0);
            run(child, "git commit -m work", "[main 456abcd] work", 0);
            observe({ kind: "turn-complete", turnId: current.turnId });

            const foreground = { turnId: "foreground-results" };
            observe({ ...foreground, kind: "turn-start", startedBy: "host" });
            run(foreground, "pytest", "1 failed in 0.02s", 1);
            run(child, "pytest", "1 passed in 0.02s", 0);
            run(foreground, "gh pr create --fill", "https://github.com/team/repo/pull/43", 0);
            run(foreground, "git commit -m work", "[main 234abcd] work", 0);
            observe({ ...foreground, kind: "turn-complete" });
            await lifecycle.drainAcceptedLifecycle();

            const joined = "vitest run a.test.ts && vitest run b.test.ts && pnpm typecheck";
            const passing = "Tests  1 passed (1)";
            const failing = "Tests  1 failed (1)";
            const typeError = "error TS2304: Cannot find name";
            const withMessage = "vitest run a.test.ts && vitest run b.test.ts; echo finished";
            for (const [turnId, calls] of [
                ["test-fails-before-build-and-push", [
                    ["vitest run a.test.ts && pnpm run build && git push", failing, 1],
                ]],
                ["retry-passes-before-type-error", [
                    [joined, `${passing}\n${failing}`, 1],
                    [joined, `${passing}\n${passing}\n${typeError}`, 1],
                ]],
                ["type-error-after-passing-tests", [
                    [joined, `${passing}\n${passing}\n${typeError}`, 1],
                ]],
                ["full-conditional-retry-passes", [
                    [joined, failing, 1],
                    [joined, `${passing}\n${passing}`, 0],
                ]],
                ["test-fails-with-shell-options", [
                    ["set -o pipefail; vitest run a.test.ts 2>&1 | tail -n 25", failing, 1],
                ]],
                ["retry-passes-with-final-message", [
                    [withMessage, `${passing}\n${failing}`, 0],
                    [withMessage, `${passing}\n${passing}`, 0],
                ]],
            ] as const) {
                const scope = { turnId };
                observe({ ...scope, kind: "turn-start", startedBy: "host" });
                for (const [command, stdout, exitCode] of calls) run(scope, command, stdout, exitCode);
                observe({ ...scope, kind: "turn-complete" });
                await lifecycle.drainAcceptedLifecycle();
            }

            expect.soft(await readFiredTurnIds(test.id)).toEqual([
                foreground.turnId, "test-fails-before-build-and-push", "test-fails-with-shell-options",
            ]);
            expect.soft(await readFiredTurnIds(pr.id)).toEqual([foreground.turnId]);
            expect.soft(await readFiredTurnIds(commit.id)).toEqual([]);
        } finally {
            lifecycle.dispose();
        }
    });

    it("starts for a proposed plan and leaves an ordinary permission request alone", async () => {
        const current = await createSourceSession();
        const plan = await createLifecycleTrigger({ ...current, events: ["planProposed"] });
        const needsYou = await createLifecycleTrigger({ ...current, events: ["userActionRequired"] });
        for (const [version, request] of ([
            { requestId: "write", requestKind: "permission" },
            { requestId: "plan", requestKind: "permission", planProposed: true },
        ] as const).entries()) {
            await expect(updateSessionAgentState({
                actorUserId: current.accountId, sessionId: current.sessionId, expectedVersion: version,
                agentStateCiphertext: JSON.stringify({ version }),
                userActionRequiredOccurrences: [{ ...request, sourceTurnId: current.turnId, occurredAt: Date.now() }],
            })).resolves.toMatchObject({ ok: true });
        }
        expect(await readFiredTurnIds(plan.id)).toEqual([current.turnId]);
        expect(await readFiredTurnIds(needsYou.id)).toEqual([current.turnId, current.turnId]);
    });

    it.each([
        { turnId: "turn-7", admitted: ["turn-7"] },
        { turnId: "turn-8", admitted: [] },
    ])("admits a Needs you trigger bound to turn 7 when the source is $turnId only if it matches", async ({ turnId, admitted }) => {
        const current = await createSourceSession({ turnId });
        const policy = { kind: "currentTurn", sourceTurnId: "turn-7" } as const;
        const events = ["userActionRequired"] as const;
        const exactTurn = await createLifecycleTrigger({
            ...current, events: turnId === policy.sourceTurnId ? ["parentTurnCompleted"] : [...events], policy,
        });
        if (turnId === policy.sourceTurnId) {
            const saved = await updateAutomationTrigger({
                accountId: current.accountId, automationId: exactTurn.automationId, triggerId: exactTurn.id,
                expectedRevision: exactTurn.revision,
                trigger: { kind: "sessionLifecycle", subject: { kind: "session", serverId, sessionId: current.sessionId },
                    events: [...events], policy },
            });
            expect(saved?.triggers[0]).toMatchObject({ sessionLifecyclePolicyKind: "currentTurn", sourceTurnId: "turn-7" });
        }
        const recurring = await createLifecycleTrigger({ ...current, events: ["userActionRequired"] });

        await expect(updateSessionAgentState({
            actorUserId: current.accountId, sessionId: current.sessionId, expectedVersion: 0,
            agentStateCiphertext: "{}",
            userActionRequiredOccurrences: [{ requestId: "write", requestKind: "permission", sourceTurnId: turnId, occurredAt: Date.now() }],
        })).resolves.toMatchObject({ ok: true });

        expect(await readFiredTurnIds(exactTurn.id)).toEqual(admitted);
        expect(await readFiredTurnIds(recurring.id)).toEqual([turnId]);
    });

    it("starts once when recorded usage takes a Session's cost to the chosen amount", async () => {
        const current = await createSourceSession();
        const other = await createSourceSession();
        const trigger = await createLifecycleTrigger({
            ...current, events: ["costThresholdReached"],
            filter: { v: 1, all: [{ field: "/costUsd", op: "gte", value: 5 }] },
        });
        let step = 0;
        const spend = async ({ sessionId, accountId, turnId }: typeof current, usd: number) => {
            step += 1;
            const outcome = await ingestUsageEvent(accountId, {
                sessionId, turnId, observedAt: Date.now(), agentId: "claude", modelId: "test-model", source: "provider", scope: "turn_delta",
                externalKey: `usage-${step}`, isCumulative: false,
                tokens: { input: 10, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 20 },
                cost: { reportedUsd: usd, estimatedUsd: null, currency: "USD", costSource: "provider_reported" },
            });
            expect(outcome).toMatchObject({ status: 200 });
        };
        const runs = () => db.automationRun.count({ where: { triggerId: trigger.id } });
        await spend(current, 3);
        await spend(other, 50);
        await spend(current, 1.5);
        // The amount is compared after the answer to the Agent's computer, so give a wrong start the time to appear.
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(await runs()).toBe(0);
        await spend(current, 1);
        await vi.waitFor(async () => expect(await runs()).toBe(1), { timeout: 10_000 });
        const row = await db.automationRun.findFirstOrThrow({ where: { triggerId: trigger.id }, select: automationRunCauseSelect });
        expect(decodeAutomationRunCause(row)).toMatchObject({ evidence: { sourceTurnId: current.turnId } });
        await spend(current, 20);
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(await runs()).toBe(1);
    });

    function createCostAlert(current: Awaited<ReturnType<typeof createSourceSession>>, costUsd: number) {
        return createLifecycleTrigger({
            ...current, events: ["costThresholdReached"],
            filter: { v: 1, all: [{ field: "/costUsd", op: "gte", value: costUsd }] },
        });
    }

    function costUsage(current: Awaited<ReturnType<typeof createSourceSession>>, externalKey: string) {
        return {
            sessionId: current.sessionId, turnId: current.turnId, observedAt: Date.now(), agentId: "claude",
            modelId: "test-model", source: "provider", scope: "turn_delta", externalKey, isCumulative: false,
            tokens: { input: 10, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 20 },
            cost: { reportedUsd: 6, estimatedUsd: null, currency: "USD", costSource: "provider_reported" },
        } as const;
    }

    it("starts the $5 and $10 alerts once each on two $6 usage steps", async () => {
        const current = await createSourceSession();
        const five = await createCostAlert(current, 5);
        const ten = await createCostAlert(current, 10);
        const runs = (triggerId: string) => db.automationRun.count({ where: { triggerId } });
        const firstReceipt = await ingestUsageEvent(current.accountId, costUsage(current, "step-one"));
        expect(firstReceipt.status).toBe(200);
        await vi.waitFor(async () => expect(await runs(five.id)).toBe(1), { timeout: 10_000 });
        expect(await runs(ten.id)).toBe(0);
        const secondReceipt = await ingestUsageEvent(current.accountId, costUsage(current, "step-two"));
        expect(secondReceipt.status).toBe(200);
        expect(secondReceipt).not.toEqual(firstReceipt);
        await settleUsageCount(current.accountId);
        const { amountUsd } = projectUsagePageCost(await queryUsageAnalytics(current.accountId, UsageAnalyticsQueryRequestSchema.parse({
            costMode: "auto", filters: { sessionIds: [current.sessionId] }, includeSeries: false,
        })), "auto");
        expect(amountUsd).toBe(12);
        await vi.waitFor(async () => expect(await runs(ten.id)).toBe(1), { timeout: 10_000 });
        expect(await runs(five.id)).toBe(1);
    });

    it("uses the edited amount for the same cost trigger without resetting first-match consumption", async () => {
        const current = await createSourceSession();
        const recurring = await createCostAlert(current, 5);
        const firstMatch = await createLifecycleTrigger({
            ...current, events: ["costThresholdReached"], policy: { kind: "firstMatch" },
            filter: { v: 1, all: [{ field: "/costUsd", op: "gte", value: 5 }] },
        });
        const runs = (triggerId: string) => db.automationRun.count({ where: { triggerId } });
        const spend = async (externalKey: string) => {
            expect((await ingestUsageEvent(current.accountId, costUsage(current, externalKey))).status).toBe(200);
        };
        const edit = async (
            trigger: Pick<typeof recurring, "automationId" | "id" | "revision">,
            policy: AutomationSessionLifecycleTrigger["policy"],
            op: "gt" | "gte",
        ) => {
            const edited = await updateAutomationTrigger({
                accountId: current.accountId, automationId: trigger.automationId, triggerId: trigger.id,
                expectedRevision: trigger.revision,
                enabled: true,
                trigger: {
                    kind: "sessionLifecycle",
                    subject: { kind: "session", serverId, sessionId: current.sessionId },
                    events: ["costThresholdReached"], policy,
                    filter: { v: 1, all: [{ field: "/costUsd", op, value: 10 }] },
                },
            });
            expect(edited?.triggers[0]).toMatchObject({ id: trigger.id, revision: trigger.revision + 1 });
            return { ...trigger, revision: trigger.revision + 1 };
        };

        await spend("before-edit");
        await vi.waitFor(async () => {
            expect(await runs(recurring.id)).toBe(1);
            expect(await runs(firstMatch.id)).toBe(1);
        }, { timeout: 10_000 });
        await db.automationRun.updateMany({
            where: { triggerId: { in: [recurring.id, firstMatch.id] } },
            data: { state: "succeeded", workflowCustodyState: "settled" },
        });

        const recurringAtTen = await edit(recurring, { kind: "everyMatch" }, "gte");
        await edit(firstMatch, { kind: "firstMatch" }, "gte");
        await spend("raised-amount");
        await vi.waitFor(async () => expect(await runs(recurring.id)).toBe(2), { timeout: 10_000 });
        expect(await runs(firstMatch.id)).toBe(1);

        await edit(recurringAtTen, { kind: "everyMatch" }, "gt");
        const fresh = await createCostAlert(current, 10);
        await spend("same-amount-already-above");
        await vi.waitFor(async () => expect(await runs(fresh.id)).toBe(1), { timeout: 10_000 });
        expect(await runs(recurring.id)).toBe(2);
        expect(await runs(firstMatch.id)).toBe(1);
    });

    it("does not start a newly enabled cost alert when recorded usage is replayed", async () => {
        const current = await createSourceSession();
        const control = await createCostAlert(current, 5);
        const newlyEnabled = await createCostAlert(current, 5);
        await db.automationTrigger.update({ where: { id: newlyEnabled.id }, data: { enabled: false } });
        const runs = (triggerId: string) => db.automationRun.count({ where: { triggerId } });
        const usage = costUsage(current, "first-spend");
        const receipt = await ingestUsageEvent(current.accountId, usage);
        expect(receipt.status).toBe(200);
        await vi.waitFor(async () => expect(await runs(control.id)).toBe(1), { timeout: 10_000 });
        const disabled = await updateAutomationTrigger({
            accountId: current.accountId, automationId: control.automationId, triggerId: control.id,
            expectedRevision: control.revision, enabled: false,
        });
        expect(disabled?.triggers[0]?.enabled).toBe(false);
        const updated = await updateAutomationTrigger({
            accountId: current.accountId, automationId: newlyEnabled.automationId, triggerId: newlyEnabled.id,
            expectedRevision: newlyEnabled.revision, enabled: true,
        });
        expect(updated?.triggers[0]?.enabled).toBe(true);
        expect(await ingestUsageEvent(current.accountId, usage)).toEqual(receipt);
        // The Agent's computer receives its receipt without waiting for cost admission.
        await new Promise(resolve => setTimeout(resolve, 500));
        expect(await runs(newlyEnabled.id)).toBe(0);
        expect((await ingestUsageEvent(current.accountId, costUsage(current, "fresh-spend"))).status).toBe(200);
        await vi.waitFor(async () => expect(await runs(newlyEnabled.id)).toBe(1), { timeout: 10_000 });
    });

    async function linkedNativeCostRows(source: Awaited<ReturnType<typeof createSourceSession>>, observedAt: number, prefix = "native") {
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: source.accountId, metadata: "{}" } });
        const subject = {
            kind: "native" as const, machineId: machine.id, agent: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude,
            sourceRootKey: "test-root", nativeSessionKey: source.suffix,
        };
        await seedCountedUsageEvents({
            data: { accountId: source.accountId, sessionId: source.sessionId, machineId: machine.id,
                agentId: "claude", source: "claude-runtime", scope: "turn_delta", isCumulative: false,
                observedAt: new Date(), metadata: { captureOrigin: "runtime", accountingSubject: subject } },
        });
        return [0, 1].map(index => ({
            subject: { ...subject, linkedSessionId: source.sessionId }, externalKey: `${prefix}-${index}`,
            observedAt, agentId: "claude", modelId: "test-model", source: "claude-native", scope: "turn_delta" as const,
            isCumulative: false,
            tokens: { input: 10, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 20 },
            cost: { reportedUsd: 3, estimatedUsd: null, currency: "USD" },
        }));
    }

    it.each(["batch", "linked single"] as const)("checks fresh committed %s cost for a proven native link without starting a Run from imported history", async (input) => {
        for (const history of [true, false]) {
            const source = await createSourceSession();
            const trigger = await createLifecycleTrigger({
                ...source, events: ["costThresholdReached"],
                filter: { v: 1, all: [{ field: "/costUsd", op: "gte", value: 5 }] },
            });
            const observedAt = Date.now() - (history ? 30 * 24 * 60 * 60_000 : 0);
            const rows = await linkedNativeCostRows(source, observedAt);
            if (input === "batch") {
                await expect(ingestNativeUsageEvents(source.accountId, rows, () => false)).resolves.toEqual({ acknowledgedCount: 2 });
            } else {
                for (const row of rows) await expect(ingestUsageEvent(source.accountId, row)).resolves.toMatchObject({ status: 200 });
            }
            expect(await db.usageEvent.count({ where: { sessionId: source.sessionId, source: "claude-native" } })).toBe(2);
            const runs = () => db.automationRun.count({ where: { triggerId: trigger.id } });
            if (history) {
                await new Promise(resolve => setTimeout(resolve, 500));
                expect(await runs()).toBe(0);
            } else {
                await vi.waitFor(async () => expect(await runs()).toBe(1), { timeout: 3_000 });
            }
        }
    });

    it("does not start the Workflow in a circle when its own turn in another Session reaches the cost limit", async () => {
        const projectKey = randomUUID();
        const source = await createSourceSession({ projectKey });
        const condition: Pick<Parameters<typeof createLifecycleTrigger>[0], "events" | "filter"> = {
            events: ["costThresholdReached"], filter: { v: 1, all: [{ field: "/costUsd", op: "gte", value: 5 }] },
        };
        const recurring = await createLifecycleTrigger({ ...source, ...condition, subject: { kind: "project", serverId, projectKey } });
        const initial = await linkedNativeCostRows(source, Date.now());
        await expect(ingestNativeUsageEvents(source.accountId, initial, () => false)).resolves.toEqual({ acknowledgedCount: 2 });
        const original = () => db.automationRun.findFirst({ where: { triggerId: recurring.id }, select: { id: true } });
        await vi.waitFor(async () => expect(await original()).not.toBeNull(), { timeout: 3_000 });
        const child = await createSourceSession({ accountId: source.accountId, projectKey, initiator: "workflow", originRunId: (await original())!.id });
        const independent = await createLifecycleTrigger({ ...child, ...condition, events: [...condition.events] });
        const rows = await linkedNativeCostRows(child, Date.now());
        await expect(ingestNativeUsageEvents(child.accountId, rows, () => false)).resolves.toEqual({ acknowledgedCount: 2 });
        const childRun = () => db.automationRun.findFirst({ where: { triggerId: independent.id }, select: automationRunCauseSelect });
        await vi.waitFor(async () => expect(await childRun()).not.toBeNull(), { timeout: 3_000 });
        expect(decodeAutomationRunCause((await childRun())!)).toMatchObject({ evidence: { sourceTurnId: child.turnId } });
        expect(await db.automationRun.count({ where: { triggerId: recurring.id } })).toBe(1);
    });

    it("admits sessionIdle only for the current publisher fence and deduplicates replay", async () => {
        const current = await createSourceSession();
        const trigger = await createLifecycleTrigger({
            ...current, events: ["sessionIdle"], filter: { v: 1, all: [{ field: "/idleMinutes", op: "gte", value: 10 }] },
        });
        const observedFence = new Date(Date.now() - 15 * 60_000);
        await db.session.update({
            where: { id: current.sessionId },
            data: { active: true, lastActiveAt: observedFence },
        });
        const expire = (fence: Date) => expireSessionPublisherCandidates({
            candidates: [{ sessionId: current.sessionId, observedFence: fence }],
        });
        await expect(expire(new Date(observedFence.getTime() - 1))).resolves.toMatchObject([{ status: "stale" }]);
        await expect(expire(observedFence)).resolves.toMatchObject([{ status: "expired" }]);
        await expire(observedFence);

        const runs = await db.automationRun.findMany({ where: { triggerId: trigger.id }, select: automationRunCauseSelect });
        expect(runs.map(decodeAutomationRunCause)).toMatchObject([{
            kind: "trigger", triggerId: trigger.id, triggerKind: "sessionLifecycle",
            evidence: { event: "sessionIdle", sourceSessionId: current.sessionId, sourceTurnId: current.turnId },
        }]);
    });

    it.each([
        { usePool: false, existingDemand: false, sharedRecipient: false },
        { usePool: true, existingDemand: false, sharedRecipient: false },
        { usePool: true, existingDemand: true, sharedRecipient: false },
        { usePool: true, existingDemand: true, sharedRecipient: true },
    ])("admits a Session idle trigger enabled after placement preflight and before expiry ($usePool, $existingDemand, $sharedRecipient)", async ({ usePool, existingDemand, sharedRecipient }) => {
        await db.automationTrigger.updateMany({
            where: { kind: "sessionLifecycle", sessionLifecycleEventsJson: { contains: JSON.stringify("sessionIdle") } },
            data: { enabled: false },
        });
        const source = await createSourceSession();
        const requester = sharedRecipient ? await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
        }) : { id: source.accountId };
        if (sharedRecipient) {
            await db.sessionGrant.create({
                data: { principalKind: "account", sessionId: source.sessionId, accountId: requester.id,
                    createdByAccountId: source.accountId, accessLevel: "view" },
            });
        }
        const trigger = await createLifecycleTrigger({
            ...source, accountId: requester.id, events: ["sessionIdle"], policy: { kind: "firstMatch" },
            ...(sharedRecipient ? { subject: null } : {}),
        });
        const existingTrigger = existingDemand ? await createLifecycleTrigger({ ...source, events: ["sessionIdle"] }) : undefined;
        const installedMachine = existingTrigger ? await db.automationAssignment.findFirstOrThrow({
            where: { automationId: existingTrigger.automationId },
            select: { machineId: true },
        }) : undefined;
        const installationId = randomUUID();
        if (sharedRecipient && installedMachine) {
            await db.machine.update({
                where: { id: installedMachine.machineId },
                data: { installationId },
            });
        }
        const machineId = randomUUID();
        if (usePool) {
            await db.machine.create({ data: { id: machineId, accountId: requester.id, installationId: randomUUID(),
                active: true, metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")) } });
            const pool = await db.machinePool.create({ data: { id: randomUUID(), accountId: requester.id, name: "Idle Pool",
                members: { create: { machineId, priorityTier: 0 } } } });
            const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                ...createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "~", prompt: "Check idle Session" }),
                poolTarget: { homeId: serverId, poolId: pool.id },
            });
            if (recipe.kind !== "available") throw new Error("Pool recipe unavailable");
            await db.automationAssignment.deleteMany({ where: { automationId: trigger.automationId } });
            await db.automation.update({ where: { id: trigger.automationId }, data: { targetType: null, templateCiphertext: recipe.serialized } });
        }
        await db.automationTrigger.update({ where: { id: trigger.id }, data: { enabled: false } });
        const observedFence = new Date(Date.now() - 15 * 60_000);
        await db.session.update({
            where: { id: source.sessionId },
            data: {
                active: true, lastActiveAt: observedFence,
                ...(sharedRecipient && installedMachine ? {
                    runtimeMachineTarget: { homeId: serverId, machineId: installedMachine.machineId, installationId },
                } : {}),
            },
        });

        const pause = pauseSqliteRequest(({ model, action }) => model === "AutomationTrigger"
            && action === (existingDemand ? "findMany" : "findFirst"), "after");
        const readMachinePresence = vi.fn(async ({ accountId }: { accountId: string }) => ({
            state: "known" as const,
            machineIds: new Set(accountId === requester.id ? [machineId] : []),
        }));
        const expiry = expireSessionPublisherCandidates({
            candidates: [{ sessionId: source.sessionId, observedFence }],
            poolTransport: { readMachinePresence },
        });
        try {
            await Promise.race([pause.reached, expiry.then(() => { throw new Error("Expiry skipped placement preflight"); })]);
            const updated = await updateAutomationTrigger({
                accountId: requester.id, automationId: trigger.automationId, triggerId: trigger.id,
                expectedRevision: trigger.revision, enabled: true,
            });
            expect(updated?.triggers[0]?.enabled).toBe(true);
        } finally {
            pause.restore();
            await expect(expiry).resolves.toMatchObject([{ status: "expired", sessionId: source.sessionId }]);
        }

        if (existingTrigger && installedMachine) {
            await expect(db.automationRun.findMany({
                where: { triggerId: existingTrigger.id },
                select: { accountId: true, state: true, errorCode: true, assignments: { select: { machineId: true } } },
            })).resolves.toEqual([{
                accountId: source.accountId, state: "queued", errorCode: null, assignments: [installedMachine],
            }]);
        }
        if (sharedRecipient) {
            await vi.waitFor(async () => expect(await db.automationRun.count({ where: { triggerId: trigger.id } })).toBe(1));
        }
        const runs = await db.automationRun.findMany({ where: { triggerId: trigger.id }, select: {
            ...automationRunCauseSelect, accountId: true, state: true, errorCode: true, assignments: { select: { machineId: true } },
        } });
        expect(runs.map(decodeAutomationRunCause)).toMatchObject([{
            kind: "trigger", triggerId: trigger.id, triggerKind: "sessionLifecycle",
            evidence: { event: "sessionIdle", sourceSessionId: source.sessionId, sourceTurnId: source.turnId },
        }]);
        expect(runs).toMatchObject([{ accountId: requester.id, state: "queued", errorCode: null }]);
        if (usePool) {
            expect(runs[0]?.assignments).toEqual([{ machineId }]);
            expect(readMachinePresence).toHaveBeenCalledExactlyOnceWith({ accountId: requester.id, machineIds: [machineId] });
        }
        expect(await db.automationTrigger.findUnique({ where: { id: trigger.id } }))
            .toMatchObject({ remainingOccurrences: 0 });
        if (existingTrigger) {
            await expect(expireSessionPublisherCandidates({ candidates: [{ sessionId: source.sessionId, observedFence }] }))
                .resolves.toMatchObject([{ status: "stale" }]);
            expect(await db.automationRun.count({ where: { triggerId: existingTrigger.id } })).toBe(1);
            expect(await db.automationRun.count({ where: { triggerId: trigger.id } })).toBe(1);
        }
    });

    it("FD3-4 reads idle demand once per publisher expiry transaction and skips candidate reads without demand", async () => {
        // Fixtures in this SQLite database can register idle triggers in other cases.
        await db.automationTrigger.updateMany({
            where: { kind: "sessionLifecycle", sessionLifecycleEventsJson: { contains: JSON.stringify("sessionIdle") } },
            data: { enabled: false },
        });
        const first = await createSourceSession();
        const second = await createSourceSession();
        const sessionIds = [first.sessionId, second.sessionId];
        const observedFence = new Date(Date.now() - 15 * 60_000);
        await db.session.updateMany({
            where: { id: { in: sessionIds } },
            data: { active: true, lastActiveAt: observedFence },
        });

        const automationRequests: string[] = [];
        const stop = observeSqliteRequests({ before: ({ model, action }) => {
            if (model === "AutomationTrigger" || model === "AutomationRun") {
                automationRequests.push(`${model}.${action}`);
            }
        } });
        try {
            const { result, readSnapshots, writeTransactions } = await captureSqliteTransactionModes("AutomationTrigger", () =>
                expireSessionPublisherCandidates({
                    candidates: sessionIds.map(sessionId => ({ sessionId, observedFence })),
                    poolTransport: { readMachinePresence: async () => ({ state: "known", machineIds: new Set<string>() }) },
                }));
            expect(result).toMatchObject([{ status: "expired" }, { status: "expired" }]);
            expect(readSnapshots).toBe(1);
            expect(writeTransactions).toBe(1);
        } finally {
            stop();
        }
        expect(automationRequests).toEqual(["AutomationTrigger.findFirst", "AutomationTrigger.findFirst"]);
    });

    it("suppresses recursive U2 signal admission on workflow-originated turns", async () => {
        const current = await createSourceSession();
        const testFailTrigger = await createLifecycleTrigger({
            ...current,
            events: ["turnTestsFailed"],
            policy: { kind: "everyMatch" },
        });
        const firstAdmit = await inTx(async (tx) => admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId,
            sourceSession: current.sourceSession,
            recipientAccountIds: [current.accountId],
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "turnTestsFailed",
                sourceSessionId: current.sessionId,
                sourceTurnId: current.turnId,
                occurredAt: Date.now(),
                signalId: "tests-fail-1",
            },
        }));
        expect(firstAdmit).toHaveLength(1);
        const firstRunId = firstAdmit[0]?.result.kind === "admitted" ? firstAdmit[0].result.run.id : null;
        expect(firstRunId).toBeTruthy();

        const childTurnId = `child-turn-${randomUUID()}`;
        await applySessionTurnMutation({
            actorUserId: current.accountId,
            authentication,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `begin-child-${randomUUID()}`,
                action: "begin",
                turnId: childTurnId,
                observedAt: Date.now() + 1_000,
                initiator: "workflow",
                workDepth: 1,
                workflowInvocation: {
                    runId: firstRunId!,
                    invocationRecordId: `inv-${randomUUID()}`,
                },
            },
        });

        const recursiveAdmit = await inTx(async (tx) => admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId,
            sourceSession: current.sourceSession,
            recipientAccountIds: [current.accountId],
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "turnTestsFailed",
                sourceSessionId: current.sessionId,
                sourceTurnId: childTurnId,
                occurredAt: Date.now() + 2_000,
                signalId: "tests-fail-child",
            },
        }));
        expect(recursiveAdmit).toHaveLength(0);
    });
});
