import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { act } from "react-test-renderer";
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowResultRecipientStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1,
    serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { admitWorkflowRun, pauseWorkflowRun } from "@/app/workflows/workflowRunService";
import { renderHook, waitForTestEvent } from "../../../../ui/sources/dev/testkit";
import { createRootLayoutFeaturesResponse } from "../../../../ui/sources/dev/testkit/fixtures/featureFixtures";
import { createPlainArtifactHomeFixture } from "../../../../ui/sources/dev/testkit/harness/artifactStoreBoundary";
import { useSessionWorkSourcesOwner } from "../../../../ui/sources/components/sessions/work/sessionWorkSources";
import { useSessionAgentActivity } from "../../../../ui/sources/hooks/session/useSessionAgentActivity";
import { getStorage } from "../../../../ui/sources/sync/domains/state/storage";
import { publishHomeAccountChange } from "../../../../ui/sources/sync/runtime/orchestration/homeAccountChange";
import { AutomationRunCauseSchema, EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol";
import { AutomationV3RunMutationResponseSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { deriveAutomationOccurrenceKeyV1 } from "@happier-dev/protocol/automations/automationOccurrenceV1";
import { ChangesResponseSchema } from "@happier-dev/protocol/changes";
import { decodeBase64 } from "privacy-kit";
import { buildAgentActivityEntryId } from "@happier-dev/protocol/sessions/work/agentActivity/agentActivityEntryId";
import { buildSessionAgentActivityHeadline } from "@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineBuild";
import { SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY } from "@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1";
import { WorkflowRunSummaryV1Schema } from "@happier-dev/protocol/workflows/workflowProgressV1";

import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { changesRoutes } from "@/app/api/routes/changes/changesRoutes";
import { registerSessionListingRoutes } from "@/app/api/routes/session/registerSessionListingRoutes";
import { registerSessionReadBatchRoute } from "@/app/api/routes/session/registerSessionReadBatchRoute";
import { auth } from "@/app/auth/auth";
import { putSessionAccessGrantInTx } from "@/app/session/access/sessionAccessGrantService";
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { createOrRejoinLayout1SessionByTag } from "@/app/session/create/createOrRejoinLayout1SessionByTag";
import { prepareLayout1SessionCreate } from "@/app/session/create/prepareLayout1SessionCreate";
import { createSessionFixture } from "../../../../ui/sources/dev/testkit/fixtures/sessionFixtures";
import { refreshSessionListProjection, type SessionReadInFlightEntry } from "../../../../ui/sources/sync/engine/sessions/listProjectionRead";
import { captureLazyActionAccountContext } from "../../../../ui/sources/sync/ops/actions/actionAccountContext";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { planSyncActionsFromChanges } from "../../../../ui/sources/sync/runtime/orchestration/changesPlanner";
import { mergeWorkflowRunBodies, workflowRunRowFromSummary } from "../../../../ui/sources/sync/store/domains/workflowRuns";
import { admitAutomationRunTx } from "./automationRunAdmissionService";
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from "./automationAccountCurrentness";
import { primeServerFeaturesSnapshot } from "../../../../ui/sources/sync/api/capabilities/serverFeaturesClient";

const WORKFLOW_STORAGE_PATH = "/v3/automations/runs/workflow-storage";

async function createSharedWorkFixture() {
    const createAccount = () => db.account.create({ data: {
        ...createSignedAccountContentBinding(), encryptionMode: "plain",
    }, select: { id: true } });
    const [{ id: accountId }, { id: colleagueId }] = await Promise.all([createAccount(), createAccount()]);
    const { id: machineId } = await db.machine.create({ data: {
        id: randomUUID(), accountId, installationId: randomUUID(), metadata: "{}",
    } });
    const createSession = () => db.session.create({ data: {
        tag: randomUUID(), accountId, metadata: JSON.stringify({ t: "plain", v: { v: 1 } }), encryptionMode: "plain",
    }, select: { id: true } });
    const [shared, successor] = await Promise.all([createSession(), createSession()]);
    await makeShareEligibleForTest(accountId, colleagueId);
    expect(await inTx(tx => putSessionAccessGrantInTx(tx, {
        authentication: createPresentUserSessionAccessAuthentication({
            authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
        }),
        actorAccountId: accountId, sessionId: shared.id,
        subject: { kind: "account", accountId: colleagueId },
        grant: { accessLevel: "view", canApprovePermissions: false },
    }))).toMatchObject({ ok: true, changed: true });

    const team = await db.team.create({ data: { name: "Workflow readers" } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId, role: "admin" },
        { teamId: team.id, accountId: colleagueId, role: "member" },
    ] });
    const artifact = await db.artifact.create({ data: {
        id: randomUUID(), accountId, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
    } });
    await db.artifactGrant.create({ data: {
        principalKind: "team", artifactId: artifact.id, teamId: team.id,
        accessLevel: "view", createdByAccountId: accountId,
    } });

    const origin = { kind: "direct" as const, originSessionId: shared.id };
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "human",
            document: { text: "Review", references: [], attachments: [] } }] },
        context: { source: { kind: "inline" }, inputs: {}, machineId, executionTarget: { kind: "session" },
            workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
            origin, resultDelivery: { kind: "originating_session", originSessionId: shared.id },
            authorization: { principal: { kind: "host" } } },
    });
    const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: automationAccountCurrentnessSelect });
    const accountCurrentness = deriveAutomationAccountCurrentnessWitness(account);
    if (!accountCurrentness) throw new Error("Expected a current Workflow Account");

    const published = { sourceArtifactId: artifact.id, visibleTeamId: team.id };
    const visibleId = randomUUID();
    const hiddenId = randomUUID();
    for (const { runId, visibility, snapshot } of [
        { runId: visibleId, visibility: published, snapshot: {
            ...acceptedSnapshot, source: { kind: "inline" as const, sourceArtifactId: artifact.id }, visibleTeamId: team.id,
        } },
        { runId: hiddenId, visibility: {}, snapshot: acceptedSnapshot },
    ]) {
        await admitWorkflowRun({
            accountId, accountCurrentness, runId, machineId, origin, ...visibility,
            resultDelivery: { kind: "originating_session" },
            ...sealWorkflowRunAcceptedEnvelopesV1({ mode: "plain", accountId, runId, acceptedSnapshot: snapshot }),
        });
        await pauseWorkflowRun({ accountId, runId, expectedRevision: 0 });
    }
    return { accountId, colleagueId, shared, successor, visibleId, hiddenId };
}

it("lists only visible Runs for a shared Work Session and refuses its private successor", async () => {
    const { accountId, colleagueId, shared, successor, visibleId, hiddenId } = await createSharedWorkFixture();
    const person = (id: string) => auth.createToken(id, undefined, { kind: "account", authority: "present_user", signIn: { none: "readiness" } });
    const [ownerToken, colleagueToken, agentToken] = await Promise.all([
        person(accountId), person(colleagueId),
        auth.createToken(accountId, undefined, { kind: "terminal", authority: "account_automation", signIn: { none: "readiness" } }),
    ]);
    await withAuthenticatedTestApp(registerWorkflowRunStorageRoutes, async app => {
        const storage = (token: string, payload: object, headers: Record<string, string> = {}) => app.inject({
            method: "POST", url: WORKFLOW_STORAGE_PATH, headers: { authorization: `Bearer ${token}`, ...headers }, payload,
        });
        const list = (token: string, request: { originSessionId: string } | { workSessionId: string }, headers?: Record<string, string>) =>
            storage(token, { operation: "list", request, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }, headers);
        const runs = (response: Awaited<ReturnType<typeof list>>) => {
            expect(response.statusCode, response.body).toBe(200);
            return response.json<{ runs: unknown[] }>().runs.map(value => WorkflowRunSummaryV1Schema.parse(value));
        };

        const origin = await list(colleagueToken, { originSessionId: shared.id });
        const visibleRuns = runs(origin);
        expect(visibleRuns.map(run => run.id)).toEqual([visibleId]);
        expect(visibleRuns[0]).not.toHaveProperty("resultRecipientSessionId");
        expect(visibleRuns[0]).not.toHaveProperty("resultOutstanding");
        expect(visibleRuns[0]?.attentionSeenFailureAt).toBeNull();

        const agent = { "x-happier-authority-ceiling": "account_automation" };
        const agentOrigin = await list(agentToken, { originSessionId: shared.id }, agent);
        const agentWork = await list(agentToken, { workSessionId: shared.id }, agent);
        expect(runs(agentWork).map(run => run.id).sort()).toEqual([visibleId, hiddenId].sort());
        expect(agentWork.json()).toEqual(agentOrigin.json());
        expect(runs(agentWork).find(run => run.id === visibleId)).toHaveProperty("resultRecipientSessionId", shared.id);

        const work = await list(colleagueToken, { workSessionId: shared.id });
        const moved = await storage(ownerToken, {
            operation: "delivery.handover", runId: visibleId, expectedRecipientSessionId: shared.id, recipientSessionId: successor.id,
            recipientEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowResultRecipientStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "result_recipient", accountId, runId: visibleId },
                recipientSessionId: successor.id,
            })),
        });
        expect(moved.statusCode, moved.body).toBe(200);
        expect(runs(await list(ownerToken, { workSessionId: successor.id })).map(run => run.id)).toEqual([visibleId]);
        const refused = await list(colleagueToken, { workSessionId: successor.id });
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toEqual({ error: "run_access_denied" });
        expect(work.statusCode, work.body).toBe(200);
        expect(work.json()).toEqual(origin.json());
    }, { authentication: "real" });
});

it("loads shared Session Work in the App from the Home Run list", async () => {
    const { colleagueId, shared, visibleId } = await createSharedWorkFixture();
    await withAuthenticatedTestApp(registerWorkflowRunStorageRoutes, async app => {
        const features = createRootLayoutFeaturesResponse();
        const home = await createPlainArtifactHomeFixture("https://shared-work-home.test", {
            accountId: colleagueId, serverFeatures: features,
            handleRequest: async (path, init) => {
                if (path !== WORKFLOW_STORAGE_PATH) return null;
                const response = await app.inject({
                    method: "POST", url: path,
                    headers: { ...Object.fromEntries(new Headers(init?.headers)), "x-test-user-id": colleagueId },
                    payload: String(init?.body),
                });
                return new Response(response.body, { status: response.statusCode, headers: { "content-type": "application/json" } });
            },
        });
        try {
            const serverId = home.home.id;
            const address = { sessionId: shared.id, serverId };
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: "ready", features } });
            getStorage().setState(state => ({
                settings: { ...state.settings, experiments: true, featureToggles: { automations: true } },
            }));
            const view = await renderHook(() => useSessionWorkSourcesOwner({
                ...address, ownerMetadata: null, agentActivity: useSessionAgentActivity(address),
            }));
            try {
                const phase = await waitForTestEvent(view.subscribe, () => view.getCurrent().managedRuns.phase,
                    current => current === "loaded" || current === "failed");
                expect(phase).toBe("loaded");
                expect(view.getCurrent().projection.workflows.map(run => run.key)).toEqual([`run:${visibleId}`]);
            } finally { await view.unmount(); }
        } finally { await home.dispose(); }
    });
});

it("moves a paused Run between two open App Work views from the Home handover feed", async () => {
    const { id: accountId } = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" } });
    const { id: machineId } = await db.machine.create({ data: {
        id: randomUUID(), accountId, installationId: randomUUID(), metadata: "{}",
    } });
    const createLead = () => db.session.create({ data: {
        tag: randomUUID(), accountId, metadata: "{}", encryptionMode: "plain",
    }, select: { id: true } });
    const [oldLead, newLead] = await Promise.all([createLead(), createLead()]);
    const runId = randomUUID();
    const origin = { kind: "direct" as const, originSessionId: oldLead.id };
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: "wait", id: "human",
            document: { text: "Review", references: [], attachments: [] } }] },
        context: { source: { kind: "inline" }, inputs: {}, machineId, executionTarget: { kind: "session" },
            workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
            origin, resultDelivery: { kind: "originating_session", originSessionId: oldLead.id },
            authorization: { principal: { kind: "host" } } },
    });
    const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: automationAccountCurrentnessSelect });
    const accountCurrentness = deriveAutomationAccountCurrentnessWitness(account);
    if (!accountCurrentness) throw new Error("Expected a current Workflow Account");
    await admitWorkflowRun({ accountId, accountCurrentness, runId, machineId, origin, resultDelivery: { kind: "originating_session" },
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId, runId }, acceptedSnapshot,
        })),
    });
    const prepared = prepareLayout1SessionCreate({
        accountId, tag: randomUUID(), metadata: JSON.stringify({ v: 1 }), ownerMetadata: { t: "plain", v: { v: 1 } },
        agentState: null, dataEncryptionKey: null, accountEncryptionMode: "plain", storagePolicy: "optional",
        defaultAccountMode: "e2ee", requestedEncryptionMode: undefined, requestedStorageState: undefined,
        organizationPlacement: undefined, originKind: "run_step", originRunId: runId,
        originSessionId: oldLead.id, manager: { sessionId: oldLead.id },
    });
    if (!prepared.ok) throw new Error("Expected an admitted step Session creation");
    const step = await createOrRejoinLayout1SessionByTag(prepared.prepared, createPresentUserSessionAccessAuthentication());
    if (step.kind !== "created") throw new Error("Expected a Workflow step Session: " + JSON.stringify(step));
    const { run } = await pauseWorkflowRun({ accountId, runId, expectedRevision: 0 });
    const updatedAt = new Date(run.updatedAt).getTime();
    const entryId = buildAgentActivityEntryId({ kind: "workflow_run", runId: run.id });
    const headline = buildSessionAgentActivityHeadline({ backendId: "claude", updatedAt, entries: [{
        entryId, runId: run.id, kind: "workflow_run", title: "Review", status: "waiting", updatedAt,
    }] });

    await withAuthenticatedTestApp(app => {
        registerWorkflowRunStorageRoutes(app);
        registerSessionListingRoutes(app);
        registerSessionReadBatchRoute(app);
        changesRoutes(app);
    }, async app => {
        const headers = { "x-test-user-id": accountId };
        const route = "/v3/automations/runs/workflow-storage";
        const home = await createPlainArtifactHomeFixture("https://handover-work-home.test", {
            accountId, serverFeatures: createRootLayoutFeaturesResponse(),
            handleRequest: async (path, init) => {
                if (!path.startsWith("/v2/sessions/") && path !== route) return null;
                const method = init?.method === "POST" ? "POST" : "GET";
                const response = await app.inject({ method, url: path,
                    headers: { ...Object.fromEntries(new Headers(init?.headers)), ...headers },
                    ...(method === "POST" ? { payload: String(init?.body) } : {}),
                });
                expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(200);
                return new Response(response.body, { status: response.statusCode, headers: { "content-type": "application/json" } });
            },
        });
        try {
            const serverId = home.home.id;
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: "ready", features: createRootLayoutFeaturesResponse() } });
            getStorage().setState(state => ({
                settings: { ...state.settings, experiments: true, featureToggles: { automations: true } },
            }));
            const accountContext = await captureLazyActionAccountContext(serverId);
            const pendingReads = new Map<string, SessionReadInFlightEntry>();
            const sessionDataKeys = new Map<string, Uint8Array>();
            const readSession = (sessionId: string) => refreshSessionListProjection({
                serverId, sessionId, accountId, pendingReads,
                read: { activeCredentials: accountContext.credentials, activeEncryption: null,
                    activeRequest: accountContext.request, sessionDataKeys,
                    applySessions: sessions => getStorage().getState().applySessions(sessions) },
                isScopeCurrent: accountContext.accountLifetime.isCurrent,
                retireSession: () => { throw new Error("Expected the step Session to remain visible"); },
                deferHydration: () => {},
            });
            const originSession = createSessionFixture({ id: oldLead.id, serverId, metadata: {
                path: "/repo", host: "worker", homeDir: "/home/test", machineId,
                [SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY]: headline,
            } });
            function useWork(sessionId: string) {
                const address = { sessionId, serverId };
                return useSessionWorkSourcesOwner({ ...address, ownerMetadata: null,
                    agentActivity: useSessionAgentActivity({ ...address, ...(sessionId === oldLead.id ? { session: originSession } : {}) }) });
            }
            try {
                await readSession(step.session.id);
                const views = await renderHook(() => ({ old: useWork(oldLead.id), next: useWork(newLead.id) }));
                try {
                    await waitForTestEvent(views.subscribe, () => {
                        expect(views.getCurrent().old.managedRuns.phase).toBe("loaded");
                        expect(views.getCurrent().next.managedRuns.phase).toBe("loaded");
                    });
                    const rows = () => ({
                        old: views.getCurrent().old.projection.workflows.map(row => row.key),
                        next: views.getCurrent().next.projection.workflows.map(row => row.key),
                    });
                    const stepRows = () => ({
                        old: views.getCurrent().old.projection.sessions.map(row => row.open),
                        next: views.getCurrent().next.projection.sessions.map(row => row.open),
                    });
                    const stepTarget = { kind: "session", sessionId: step.session.id };
                    expect(rows()).toEqual({ old: [`run:${runId}`], next: [] });
                    expect(stepRows()).toEqual({ old: [stepTarget], next: [] });
                    expect(views.getCurrent().old.agentActivity.entries.map(entry => entry.id)).toContain(entryId);
                    const cursor = await app.inject({ url: "/v2/cursor", headers });
                    expect(cursor.statusCode, cursor.body).toBe(200);
                    const moved = await app.inject({ method: "POST", url: route, headers, payload: {
                        operation: "delivery.handover", runId, expectedRecipientSessionId: oldLead.id, recipientSessionId: newLead.id,
                        recipientEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowResultRecipientStoredEnvelopeV1({
                            mode: "plain", binding: { v: 1, purpose: "result_recipient", accountId, runId },
                            recipientSessionId: newLead.id,
                        })),
                    } });
                    expect(moved.statusCode, moved.body).toBe(200);
                    const response = await app.inject({ url: `/v2/changes?after=${cursor.json().cursor}`, headers });
                    expect(response.statusCode, response.body).toBe(200);
                    const changes = ChangesResponseSchema.parse(response.json()).changes;
                    const plan = planSyncActionsFromChanges(changes, { isSessionListMember: id => id === step.session.id });
                    expect(plan.workflowRunIdsToRefresh).toContain(runId);
                    expect(plan.sessionRowRefreshIds).toContain(step.session.id);
                    await act(async () => {
                        await Promise.all(plan.sessionRowRefreshIds.map(readSession));
                        publishHomeAccountChange(serverId, changes.map(change => change.entityId), {
                            feedPageConsumed: true, changeKinds: changes.map(change => change.kind),
                        });
                    });
                    await vi.waitFor(() => expect(rows()).toEqual({ old: [], next: [`run:${runId}`] }));
                    expect(stepRows()).toEqual({ old: [], next: [stepTarget] });
                    expect(views.getCurrent().old.agentActivity.entries.map(entry => entry.id)).toContain(entryId);
                    expect(views.getCurrent().next.projection.workflows[0]?.workflowPause).toMatchObject({ action: "resume", runId });
                } finally { await views.unmount(); }
            } finally { accountContext.dispose(); }
        } finally { await home.dispose(); }
    });
});

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: "happier-scheduled-workflow-move-", initEncrypt: true, initAuth: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it("updates the computer for a moved date in open Workflow History from the Home change feed", async () => {
    const { id: accountId } = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "plain" } });
    const createMachine = () => db.machine.create({ data: {
        id: randomUUID(), accountId, installationId: randomUUID(),
        metadata: encodePlainMachineStoredContent({ host: "test", platform: "linux", happyCliVersion: "0.3.0",
            homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
    } });
    const { id: machineId } = await createMachine();
    const { id: destinationMachineId } = await createMachine();
    const automation = await db.automation.create({ data: {
        accountId, name: "Scheduled Workflow", enabled: true, workflowDefinitionId: "builtin:keep-going",
        templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Work" })),
        templateVersion: 1,
        assignments: { create: { machineId, enabled: true, priority: 0 } },
    } });
    const { id: triggerId } = await db.automationTrigger.create({ data: {
        automationId: automation.id, kind: "schedule", scheduleKind: "interval", everyMs: 60_000,
    } });
    const now = new Date();
    const evidence = { scheduledFor: now.getTime() };
    const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: automation.id, now, cause: AutomationRunCauseSchema.parse({
        kind: "trigger", triggerId, triggerRevision: 0, triggerKind: "schedule", occurredAt: now.getTime(),
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: "schedule", ...evidence } }), evidence,
    }) }));
    if (admitted.kind !== "admitted") throw new Error("Expected an admitted Workflow Run");
    const { id: runId } = admitted.run;

    await withAuthenticatedTestApp(app => {
        registerAutomationV3Routes(app);
        registerWorkflowRunStorageRoutes(app);
        changesRoutes(app);
    }, async app => {
        const headers = { "x-test-user-id": accountId };
        const storage = (payload: object) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", headers, payload });
        const read = async (id: string) => {
            const response = await storage({ operation: "list", request: { runId: id }, pageByteLimit: 64_000 });
            expect(response.statusCode, response.body).toBe(200);
            return WorkflowRunSummaryV1Schema.parse(response.json().runs[0]);
        };

        const before = await read(runId);
        expect(before).toMatchObject({ id: runId, machineId, state: "queued" });
        const openHistory = mergeWorkflowRunBodies({}, [workflowRunRowFromSummary(before, null)], null);

        const readCursor = async () => {
            const response = await app.inject({ url: "/v2/cursor", headers });
            expect(response.statusCode, response.body).toBe(200);
            return response.json().cursor as string;
        };
        const readChanges = async (after: string) => {
            const response = await app.inject({ url: `/v2/changes?after=${after}`, headers });
            expect(response.statusCode, response.body).toBe(200);
            return ChangesResponseSchema.parse(response.json()).changes;
        };
        const move = async () => {
            const response = await app.inject({ method: "POST", url: `/v3/automations/runs/${runId}/move`, headers,
                payload: { expectedRevision: before.revision, machineId: destinationMachineId } });
            expect(response.statusCode, response.body).toBe(200);
            return AutomationV3RunMutationResponseSchema.parse(response.json()).run;
        };

        const cursor = await readCursor();
        const moved = await move();
        expect(moved).toMatchObject({ id: runId, revision: before.revision + 1, state: "queued", dueAt: now.getTime() });

        const { workflowRunIdsToRefresh } = planSyncActionsFromChanges(await readChanges(cursor));
        const currentRows = await Promise.all(workflowRunIdsToRefresh.map(async id => workflowRunRowFromSummary(await read(id), null)));
        const updatedHistory = mergeWorkflowRunBodies(openHistory, currentRows, null);
        expect(updatedHistory[runId]?.summary).toMatchObject({
            id: runId, revision: moved.revision, state: "queued", origin: before.origin, machineId: destinationMachineId,
        });

        const movedCursor = await readCursor();
        expect(await move()).toEqual(moved);
        expect(planSyncActionsFromChanges(await readChanges(movedCursor)).workflowRunIdsToRefresh).toEqual([]);
    });
});
