import axios from "axios";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { accountSettingsParse, ApprovalProfileV1Schema, createActionExecutor, FeaturesResponseSchema } from "@happier-dev/protocol";
import { admitAccountWritePolicy } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { readSessionMessageProvenance } from "@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1";
import { readSessionInputRequest, settleSessionInputRequest, SessionInputAdmissionReceiptV1Schema } from "@happier-dev/protocol/sessions/messages/sessionInputAdmission";
import { buildSessionTurnsProjectionV1 } from "@happier-dev/protocol/sessions/turns/sessionTurnV1";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { AgentStateSchema } from "@happier-dev/session-core/state";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { enqueuePendingMessageByAuthenticatedMachine } from "@/app/session/pending/pendingMessageService";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { updateSessionAgentState } from "@/app/session/sessionWriteService";
import { deriveActivitySummaryFromAgentState } from "../../../../cli/src/api/session/deriveActivitySummaryFromAgentState";
import type { RpcHandlerContext } from "../../../../cli/src/api/rpc/types";
import type { AgentState } from "../../../../cli/src/api/types";
import type { ApiSessionClient } from "../../../../cli/src/api/session/sessionClient";
import { BasePermissionHandler } from "../../../../cli/src/agent/permissions/BasePermissionHandler";
import type { AgentStateRequestStore } from "../../../../cli/src/agent/permissions/agentStateRequestStore";
import { registerSessionQuestionAnswerDelivery } from "../../../../cli/src/agent/permissions/sessionQuestionAnswerDelivery";
import { ServerBoundPermissionRpcHandlerManager } from "../../../../cli/src/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager";
import { stampTurnFacts } from "../../../../cli/src/agent/runtime/session/turn/stampTurnFacts";
import { workflowInvocationKey } from "../../../../cli/src/daemon/workflows/coordinator";
import { buildWorkflowActionContext } from "../../../../cli/src/daemon/workflows/workflowActionContext";
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from "../../../../cli/src/daemon/workflows/workflowCoordinator.testkit";
import { createCliActionDeps } from "../../../../cli/src/session/actions/createCliActionDeps";
import { buildSessionMetadataEnvelopeFields } from "../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields";
import * as replyDelivery from "../../../../cli/src/session/services/sessionMessageReply";
import type { callSessionRpc } from "../../../../cli/src/session/transport/rpc/sessionRpc";
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from "../../../../cli/src/settings/accountSettings/activeAccountSettingsSnapshot";
import { createUnavailableActionTransportDeps } from "../../../../cli/src/testkit/actionTransportDeps";
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture, createSessionRecordFixture } from "../../../../cli/src/testkit/backends/sessionFixtures";
import { createTestMetadata } from "../../../../cli/src/testkit/backends/sessionMetadata";
import { applySessionTurnMutation, createSessionLifecycleTrigger, createSourceSession,
    sessionLifecycleTestServerId } from "./automationSessionLifecycleAdmission.testkit";
import { decodeAutomationRunCause } from "./automationRunCauseCodec";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("../../../../cli/src/session/transport/rpc/sessionRpc", () => ({ callSessionRpc: rpc }));
vi.mock("socket.io-client", () => ({ io: () => { throw new Error("Use the HTTP Session snapshot"); } }));

class QuestionHandler extends BasePermissionHandler {
    protected getLogPrefix() { return "[Workflow answer]"; }
}

function openQuestionHost(sessionId: string, accountId: string, state: AgentState = { requests: {}, completedRequests: {} }) {
    const rpcHandlerManager = new ServerBoundPermissionRpcHandlerManager(sessionId);
    let requestStore!: AgentStateRequestStore;
    const updateAgentState = (update: (current: AgentState) => AgentState) => { state = update(state); };
    const handler = new QuestionHandler({
        sessionId, rpcHandlerManager, updateAgentState,
        updateAgentStateRequestSettlement: async (update: (current: AgentState) => AgentState) => updateAgentState(update),
        getAgentStateSnapshot: () => state,
        getMetadataSnapshot: () => null,
        getAuthenticatedAccountId: async () => accountId,
        bindAgentStateRequestStore: (store: AgentStateRequestStore) => { requestStore = store; },
        prepareQuestionTurnYield: () => async () => true,
        getServerFeaturesSnapshot: () => ({ status: "ready", features: FeaturesResponseSchema.parse({
            features: {}, capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                currentProtocolVersion: 4, declarationTransport: "http-header-and-socket-auth-v1" } },
        }) }),
    } as unknown as ApiSessionClient);
    return { handler, rpcHandlerManager, requestStore, readState: () => state };
}

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: "happier-workflow-answer-", initAuth: true,
        initEncrypt: false, initFiles: false });
    harness.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: sessionLifecycleTestServerId,
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" });
}, 120_000);
afterAll(async () => await harness?.close());
afterEach(() => {
    vi.restoreAllMocks();
    rpc.mockReset();
    resetActiveAccountSettingsSnapshotForTests();
});

it.each(["workflow", "reconnected workflow", "person"] as const)("%s answers a yielded question and the next question reaches attention admission", async answerer => {
    const current = await createSourceSession();
    const { accountId, sessionId, turnId } = current;
    const trigger = await createSessionLifecycleTrigger({ ...current, workflow: true, events: ["userActionRequired"],
        policy: { kind: "everyMatch" } });
    const machine = await db.automationAssignment.findFirstOrThrow({ where: { automationId: trigger.automationId },
        select: { machineId: true } });
    const machineId = machine.machineId;
    const installationId = `installation-${current.suffix}`;
    await db.machine.update({ where: { id: machineId }, data: { installationId,
        metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
        operationProtocolCapabilities: {
        sessionInputAdmission: { protocolVersions: [1] },
    }, operationProtocolCapabilitiesRevision: 1 } });
    await db.session.update({ where: { id: sessionId }, data: { active: true, runtimeMachineTarget: {
        homeId: await getOrCreateServerIdentityId(), accountId, sessionId, machineId, installationId,
    } } });
    await db.accessKey.create({ data: { accountId, sessionId, machineId, data: "fixture-access" } });
    const credentials = { token: "fixture-token", encryption: null } as const;
    const serverHttpBaseUrl = "https://answer.test";
    const metadata = createTestMetadata({ path: "/repo", machineId });
    const host = openQuestionHost(sessionId, accountId);
    const signal = new AbortController().signal;
    const person: RpcHandlerContext = { signal, authorization: { kind: "session.permission.respond", sessionId,
        actor: { kind: "accountUser", accountId, relationship: "owner" } } };
    setActiveAccountSettingsSnapshot({ scopeKey: accountId, source: "network", settingsVersion: 1,
        settings: accountSettingsParse({}), rawSettings: {}, settingsSecretsReadKeys: [], loadedAtMs: 1,
        promptLibraryCatalog: { status: "ready", rows: [], tombstones: [], diagnostics: [] } });
    vi.spyOn(axios, "get").mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === "/v1/account/encryption/currentness") return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (path.endsWith("/delivery-mutes")) return { status: 200, data: { scopes: [] } };
        if (path === `/v1/sessions/${sessionId}/turns`) return { status: 200, data: buildSessionTurnsProjectionV1({
            sessionId, updatedAt: Date.now(), turns: [{ turnId, status: "in_progress", startedAt: 1, updatedAt: Date.now() }],
        }) };
        if (path === `/v2/sessions/${sessionId}`) {
            const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: "plain", accountScopedWriteV2At: null }),
                credentials, accountEncryptionMode: "plain", storedContentMode: "plain", metadata, agentState: host.readState() });
            return { status: 200, data: { session: createSessionRecordFixture({ ...createSessionNotificationContextFixture(sessionId), share: null, active: true,
                encryptionMode: "plain", machineId, metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext,
                ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, latestTurnId: turnId, latestTurnStatus: "in_progress" }) } };
        }
        throw new Error(`Unexpected Home read ${path}`);
    });
    let wireActionRequestId: string | undefined;
    rpc.mockImplementation(async ({ method, request, localActionContext, authorityCeiling }: Parameters<typeof callSessionRpc>[0]) => {
        wireActionRequestId = localActionContext?.actionRequestId;
        return await host.rpcHandlerManager.handlers.get(method.slice(sessionId.length + 1))!(request, {
            ...person, localActionContext, callerAuthority: authorityCeiling,
        });
    });

    const ask = async (target: ReturnType<typeof openQuestionHost>, sourceTurnId: string, requestId: string) => {
        const previous = target.readState();
        await expect(target.rpcHandlerManager.handlers.get("session.needs_you.raise")!({
            type: "decision", mode: "wait", questionKind: "wording",
            questions: [{ id: "heading", type: "text", prompt: "What heading should the summary use?" }],
        }, { signal, sessionActionOrigin: { v: 1,
            caller: { kind: "session", sessionId, starterDepth: 0, turnDepth: 0 },
            sourceTurnId, sourceInputId: `input-${requestId}`, callerPermissionMode: "default", requestId,
        } } satisfies RpcHandlerContext)).resolves.toMatchObject({ ok: true, requestId });
        const state = target.readState();
        const userActionRequiredOccurrences = deriveActivitySummaryFromAgentState(state, previous).newUserActionRequiredOccurrences;
        expect(userActionRequiredOccurrences).toMatchObject([{ requestId, sourceTurnId }]);
        const { agentStateVersion } = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { agentStateVersion: true } });
        await expect(updateSessionAgentState({ actorUserId: accountId, sessionId, expectedVersion: agentStateVersion,
            agentStateCiphertext: JSON.stringify(state), userActionRequiredOccurrences })).resolves.toMatchObject({ ok: true });
    };
    await ask(host, turnId, "first-question");
    const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: trigger.id } });
    const cause = decodeAutomationRunCause(run);
    expect(cause).toMatchObject({ kind: "trigger", triggerKind: "sessionLifecycle" });
    if (!cause) throw new Error("Expected initial attention Run");

    const registerDelivery = (target: ReturnType<typeof openQuestionHost>) => registerSessionQuestionAnswerDelivery({
        store: target.requestStore, sessionId, signal, serverUrl: serverHttpBaseUrl, targetMachineId: machineId,
        readCredentials: async () => credentials, readAdmittedCause: async () => undefined,
        machineAdmissionTransport: async request => {
            if (request.v !== 1) throw new Error("Expected the primary Session input");
            return await enqueuePendingMessageByAuthenticatedMachine({ ...request, accountId, sourceMachineId: machineId });
        },
    });
    const deliveries = vi.spyOn(replyDelivery, "deliverSessionMessageReply");
    let resumedHost = host;
    let stop = answerer === "reconnected workflow" ? undefined : registerDelivery(host);
    try {
        if (answerer === "person") {
            await host.rpcHandlerManager.handlers.get("session.user_action.answer")!({
                id: "first-question", turnId, approved: true, answers: { heading: ["Summary"] },
            }, person);
        } else {
            const cli = createCliActionDeps({ credentials, token: credentials.token, sessionId, mode: "plain", ctx: null,
                serverId: sessionLifecycleTestServerId, serverHttpBaseUrl });
            const profile = ApprovalProfileV1Schema.parse({ id: "attention", name: "Attention", actions: {
                "session.user_action.answer": { sessionAttention: { allowedAttentionKinds: ["decision"], allowDanger: false } },
            } });
            const store = createInMemoryWorkflowCoordinatorStore();
            const blockId = "answer";
            for (const attempt of [0, 1, 2]) {
                await store.ensureIntent({ blockKind: "action",
                    key: workflowInvocationKey({ runId: run.id, blockId, scope: [], attempt }),
                    recordId: `answer-attempt-${attempt}`, logicalInvocationRecordId: "answer-attempt-0", runId: run.id,
                    blockId, memberOrdinal: "0", path: { blockId, scope: [] }, attempt, acceptedAtMs: attempt + 1,
                    ...(attempt === 2 ? { lifecycle: "pending" } : { lifecycle: "failed", reason: "connection_lost" }),
                });
            }
            const coordinator = createTestWorkflowCoordinator({ store,
                executeStep: async () => { throw new Error("This Workflow has only one Action"); },
                resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: "/repo", checkoutRootPath: "/repo" } }),
                action: { executor: createActionExecutor({ ...createUnavailableActionTransportDeps(),
                    sessionStatusGet: cli.sessionStatusGet, sessionUserActionAnswer: cli.sessionUserActionAnswer }),
                    observeRun: async () => { throw new Error("Unexpected child Run"); },
                    buildContext: async execution => ({ ...buildWorkflowActionContext(execution),
                        runtimeAccountId: accountId, expectedAccountId: accountId, defaultSessionId: sessionId,
                        approvalProfileId: profile.id, approvalProfile: { profile, resolution: { status: "available", requestedId: profile.id } } }),
                },
            });
            const outcome = await coordinator.run({ runId: run.id,
                definition: { version: 1, inputs: [], blocks: [{ kind: "action", id: blockId, actionId: "session.user_action.answer",
                    input: { sessionId: { kind: "literal", value: sessionId }, turnId: { kind: "literal", value: turnId },
                        requestId: { kind: "literal", value: "first-question" },
                        answers: { kind: "literal", value: [{ question: "heading", values: ["Summary"] }] } } }] },
                inputs: {}, automationCause: cause, executionTarget: { kind: "detached_run" },
                authorization: { principal: { kind: "host" }, admittedPermissionCeiling: "default" },
            });
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ state: "succeeded" });
            expect(wireActionRequestId).toBe(`${run.id}/answer-attempt-0/2`);
        }
        expect(host.readState().completedRequests?.["first-question"]).toMatchObject({ status: "approved" });
        if (answerer === "reconnected workflow") {
            await expect(db.sessionPendingMessage.count({ where: { sessionId } })).resolves.toBe(0);
            const { agentStateVersion } = await db.session.findUniqueOrThrow({
                where: { id: sessionId }, select: { agentStateVersion: true },
            });
            await expect(updateSessionAgentState({ actorUserId: accountId, sessionId, expectedVersion: agentStateVersion,
                agentStateCiphertext: JSON.stringify(host.readState()), userActionRequiredOccurrences: [],
            })).resolves.toMatchObject({ ok: true });
            const { agentState } = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { agentState: true } });
            resumedHost = openQuestionHost(sessionId, accountId, AgentStateSchema.parse(agentState));
            stop = registerDelivery(resumedHost);
        }
        await vi.waitFor(() => expect(deliveries).toHaveBeenCalledOnce());
        const delivery = await deliveries.mock.results[0]!.value;
        expect(delivery.ok, JSON.stringify(delivery)).toBe(true);
        const pending = await db.sessionPendingMessage.findFirstOrThrow({ where: { sessionId } });
        const content = pending.content;
        if (content.t !== "plain") throw new Error("Expected the plain Session message");
        const message = content.v as { meta: Record<string, unknown> };
        const request = readSessionInputRequest(message.meta, "stored");
        if (!request) throw new Error("Expected the admitted input request");
        const authority = settleSessionInputRequest({ request, currentSessionPermissionCeiling: "default",
            inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse(pending.inputAdmissionReceipt) });
        const stampInput = { sessionWorkDepth: 0,
            provenance: readSessionMessageProvenance(message.meta, "stored") ?? undefined,
            returnedAnswer: authority.v === 1 ? authority.returnedAnswer : undefined };
        const facts = stampTurnFacts(stampInput);
        const nextTurn = "turn-after-answer";
        await expect(applySessionTurnMutation({ actorUserId: accountId, mutation: { v: 1, sessionId, action: "begin", turnId: nextTurn,
            mutationId: "begin-after-answer", observedAt: Date.now(), ...facts } })).resolves.toMatchObject({ ok: true, didApply: true });
        await ask(resumedHost, nextTurn, "second-question");
        await expect(db.automationRun.count({ where: { triggerId: trigger.id } })).resolves.toBe(answerer === "person" ? 2 : 1);
        if (answerer !== "person") expect(facts.workflowInvocation).toEqual({ runId: run.id, invocationRecordId: "answer-attempt-0" });
    } finally {
        stop?.();
        await resumedHost.handler.abortPendingRequestsAndFlush("Test cleanup");
        if (resumedHost !== host) await host.handler.abortPendingRequestsAndFlush("Test cleanup");
    }
}, 30_000);
