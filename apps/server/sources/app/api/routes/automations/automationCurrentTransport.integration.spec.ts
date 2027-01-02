import { signExternalActionMachineRequestV1 } from "@happier-dev/protocol/actions/externalActionMachineSignature";
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createAccountWorkflowTriggerActions } from "@happier-dev/protocol/actions";
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from "@happier-dev/protocol/actions/workflowTriggerActionIds";
import {
    AUTOMATION_V3_CLAIM_SCHEDULE_ZONE_HEADER, AutomationDefinitionDetailSchema, AutomationDefinitionDetailsResponseSchema,
    AutomationV3RunDetailSchema, AutomationV3RunListResponseSchema, AutomationV3RunMutationResponseSchema, AutomationV3WorkerClaimResponseSchema,
} from "@happier-dev/protocol/automations/automationApiV3";
import { sealAutomationMissedIssueEvidenceEnvelopeV1 } from "@happier-dev/protocol/automations/automationEventTriggerEvidence";
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { type WorkflowScheduleSpendingUsageV1, WorkflowScheduleSpendingAmountV1Schema } from "@happier-dev/protocol/usage/workSpendingLimitV1";
import { WorkflowTriggerListResultV1Schema } from "@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1";
import { buildAutomationRunSummaryChangeEntityIdV1 } from "@happier-dev/protocol/changes";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import { resolveWorkflowRunAccessInTx } from "@/app/workflows/workflowRunAccess";
import { transitionWorkflowRun } from "@/app/workflows/workflowRunService";
import { sealWorkflowCheckpointStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { ensureOtherComputerSignInInTx, findOtherComputerSignInInTx } from "@/app/auth/accountSignIns";
import { endAccountSignIn } from "@/app/auth/endAccountSignIn";
import { removeMachineAccessGrantInTx } from "@/app/machines/machineAccess";
import { endSignInWithoutFullMachineAccess } from "@/app/machines/machineAccessCustody";
import { automationTriggerTombstoneUpdate } from "@/app/automations/automationCrudService";
import { admitDueAutomationScheduleTriggerTx } from "@/app/automations/automationRunQueueService";
import { subscribeAutomationScheduleWake } from "@/app/automations/automationScheduleWake";
import { runAutomationScheduleWorkerPass } from "@/app/automations/automationScheduleWorker";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { setEligibleMachineAccessGrantInTx } from "@/testkit/machineAccessGrant.testkit";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import {
    bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from "@happier-dev/protocol/actions/externalActionApi";
import {
    encodeExternalActionResolvedTargetV1,
} from "@happier-dev/protocol/actions/externalActionExecutionAuthorization";
import { homeViewCheckSubjectKey, homeViewCheckSubjectKind } from "@/app/automations/homeViewCheckTrigger";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { registerExternalActionRoutes } from "../actions/registerExternalActionRoutes";
import { automationRoutes } from "./automationRoutes";
import { createSharedChartCheckConsentFixture } from "@/app/automations/sharedChartCheckConsent.testkit";
import { AUTOMATION_TEMPLATE_V02_PLAIN } from "@happier-dev/protocol/testing/accountScopedCipherFixtures";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from "@happier-dev/protocol";
import { AUTHORITY_CEILING_HEADER_V1 } from "@happier-dev/protocol/actions/invocationAuthority";
import { AUTH_TOKEN_KIND_AUTHORITIES } from "@happier-dev/protocol/auth/authToken";
import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { auth } from "@/app/auth/auth";
import { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } from "@/testkit/pluginInstallationPublisherTestkit";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { encodeAutomationRunCause } from "@/app/automations/automationRunCauseCodec";
import { AutomationStoredWorkflowDefinitionRecipeV2Schema, AutomationStoredWorkflowDefinitionV2Schema } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { AUTOMATION_CHECK_NOW_SUBJECT_KIND } from "@happier-dev/protocol/automations/automationSubjectV1";

import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";

function workflowRecipe(kind: "session" | "detached_run") {
    return JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
        v: 2, templateVersion: 1, triggerEvidence: null,
        workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind } } },
    }));
}

describe("Automation current transport and retained 0.2 data", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-current-automation-transport-",
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1" },
        });
    }, 120_000);

    afterAll(async () => await harness.close());

    it.each(["plain", "e2ee"] as const)("reads only the schedule of the signed occurrence that the opener holds (%s)", async encryptionMode => {
        const now = new Date();
        const account = await db.account.create({ data: {
            encryptionMode,
            ...(encryptionMode === "e2ee" ? { ...createSignedAccountContentBinding(), accountScopedWriteV2At: now } : {}),
        } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = installationKeyPairFixture();
        await createTrustedMachineInstallation({ accountId: account.id, machineId, installationId, keyPair });
        const dueAt = new Date(now.getTime() - 1_000);
        const triggerId = randomUUID();
        const workflow = {
            workspace: { directory: "/repo" },
            executionTarget: { kind: "detached_run" },
            spendingLimits: { [triggerId]: { basis: "tokens", unit: "total_tokens", amount: "20", response: "pause",
                period: { kind: "month", timeZoneOffsetMinutes: 0 } } },
        };
        const definition = encryptionMode === "e2ee" ? { t: "encrypted", c: sealAccountScopedBlobCiphertext({
            kind: "automation_template_payload",
            material: { type: "contentRoot", contentRoot: randomBytes(32) },
            writePolicy: admitAccountWritePolicy({ mode: encryptionMode, accountScopedWriteV2At: now.getTime() }),
            payload: workflow,
            randomBytes,
        }) } : { t: "plain", v: workflow };
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: "Workflow Usage", enabled: true,
            templateVersion: 1, templateCiphertext: JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
                v: 2, templateVersion: 1, triggerEvidence: null, workflow: definition,
            })),
            assignments: { create: { machineId, enabled: true } },
            triggers: { create: [
                { id: triggerId, kind: "schedule", scheduleKind: "interval", enabled: true, everyMs: 60_000, nextRunAt: dueAt },
                { kind: "schedule", scheduleKind: "interval", enabled: true, everyMs: 60_000, nextRunAt: dueAt },
            ] },
        }, include: { triggers: true } });
        const trigger = automation.triggers.find(item => item.id === triggerId)!;
        const sibling = automation.triggers.find(item => item.id !== triggerId)!;
        const admit = async ({ id, revision }: typeof trigger) => {
            const result = await inTx(tx => admitDueAutomationScheduleTriggerTx({
                tx, triggerId: id, expectedRevision: revision, expectedNextRunAt: dueAt, now,
            }));
            if (result?.kind !== "admitted") throw new Error(`Fixture schedule did not admit: ${JSON.stringify(result)}`);
            return result.run.id;
        };
        const scheduled = await admit(trigger);
        const unrelated = await admit(sibling);
        const token = await createAccountTokenForTests(account.id, { kind: "terminal", authority: "account_automation", signIn: "new" });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const post = (path: string, body: Record<string, unknown>) => app.inject({
                method: "POST", url: path, payload: body, headers: {
                    authorization: `Bearer ${token}`,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        machineId, installationId, keyPair, path, body, nonce: randomUUID(),
                    }),
                },
            });
            const claim = await post("/v3/automations/runs/claim", { machineId, scope: "workflow", leaseDurationMs: 30_000 });
            expect(claim.statusCode, claim.body).toBe(200);
            const { run, accountCurrentness } = AutomationV3WorkerClaimResponseSchema.parse(claim.json());
            if (!run || run.automationId === null || !accountCurrentness || !run.executionInputEnvelope) {
                throw new Error("No scheduled Automation occurrence was claimed");
            }
            expect(accountCurrentness.mode).toBe(encryptionMode);
            expect(JSON.parse(run.executionInputEnvelope)).toEqual(definition);
            expect([scheduled, unrelated]).toContain(run.id);
            const request = {
                operation: "usage.spending", publisherMachineId: machineId, runId: run.id, parentAttempt: run.attempt,
                dateRange: { startMs: dueAt.getTime() - 1_000, endMs: Date.now() + 1_000 },
            };
            const answer = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, request);
            expect(answer.statusCode, answer.body).toBe(200);
            expect(answer.json()).toMatchObject({
                runIds: [run.id], reportedUsd: { amount: null, bound: "unknown" },
            });
            const unheld = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                ...request, runId: run.id === scheduled ? unrelated : scheduled,
            });
            expect(unheld.statusCode).toBe(403);
            const person = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user", signIn: "new" });
            const otherAccount = await db.account.create({ data: { encryptionMode: "plain" } });
            const otherPerson = await createAccountTokenForTests(otherAccount.id, { kind: "account", authority: "present_user", signIn: "new" });
            const get = (path: string, bearer = person) => app.inject({ method: "GET", url: path, headers: {
                authorization: `Bearer ${bearer}`,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            } });
            const detailPath = `/v3/automations/${automation.id}`;
            const detail = await get(detailPath);
            expect(detail.statusCode, detail.body).toBe(200);
            const usagePath = (selected: string, basis: string) => `${detailPath}/triggers/${selected}/spending-usage?basis=${basis}&timeZoneOffsetMinutes=840`;
            const readUsage = (selected: string, bearer = person, basis = "tokens") => get(usagePath(selected, basis), bearer);
            const expectUsage = async (selected: string, expected: WorkflowScheduleSpendingUsageV1["tokens"], basis = "tokens") => {
                const response = await readUsage(selected, person, basis);
                expect(response.statusCode, response.body).toBe(200);
                expect(WorkflowScheduleSpendingAmountV1Schema.parse(response.json())).toEqual(expected);
            };
            await expectUsage(trigger.id, { amount: null, bound: "unknown" });

            const shifted = new Date(now.getTime() + 14 * 3_600_000);
            const monthStart = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) - 14 * 3_600_000;
            const observation = {
                accountId: account.id, workflowRunId: scheduled, scope: "turn_delta", source: "provider", agentId: "claude",
                observedAt: new Date(monthStart), totalTokens: 5,
            };
            await db.usageEvent.createMany({ data: [
                { ...observation, reportedCostUsd: 0.125, currency: "USD" },
                { ...observation, totalTokens: 2 },
                { ...observation, observedAt: new Date(monthStart - 1), totalTokens: 101, reportedCostUsd: 91, currency: "USD" },
                { ...observation, workflowRunId: unrelated, totalTokens: 202 },
                { ...observation, accountId: otherAccount.id, totalTokens: 303 },
            ] });
            await expectUsage(trigger.id, { amount: { units: "7", scale: 0 }, bound: "at_least" });
            await expectUsage(sibling.id, { amount: { units: "202", scale: 0 }, bound: "at_least" });
            await expectUsage(trigger.id, { amount: { units: "125", scale: 3 }, bound: "at_least" }, "money_billed");
            await expectUsage(trigger.id, { amount: null, bound: "unknown" }, "value_at_api_prices");
            const refused = await readUsage(trigger.id, otherPerson);
            expect(refused.statusCode, refused.body).toBe(404);
            expect(refused.json()).toEqual({ error: "automation_schedule_not_found" });
            await db.automationTrigger.update({
                where: { id: trigger.id }, data: automationTriggerTombstoneUpdate(now, trigger.kind),
            });
            const deleted = await readUsage(trigger.id);
            expect(deleted.statusCode, deleted.body).toBe(404);
        }, { authentication: "real" });
    });

    it("selects only the live response to one Home Check in the requesting Account", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const makeCheck = async (name: string) => {
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const check = await db.automation.create({ data: {
                accountId: owner.id, name, enabled: true, templateVersion: 1,
                templateCiphertext: workflowRecipe("detached_run"),
                triggers: { create: { id: triggerId, kind: "schedule", scheduleKind: "interval", everyMs: 60_000 } },
            } });
            return { automationId: check.id, triggerId };
        };
        const first = await makeCheck("First Check");
        const second = await makeCheck("Second Check");
        const makeResponse = async (accountId: string, source: typeof first) => {
            const triggerId = randomUUID();
            const eventRef = HOME_VIEW_CHECK_REACHED_EVENT_REF_V1;
            const response = await db.automation.create({ data: {
                accountId, name: "Check response", enabled: true, templateVersion: 1,
                templateCiphertext: workflowRecipe("detached_run"),
                triggers: { create: {
                    id: triggerId, kind: "pluginEvent", eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId,
                    sourceSelectorId: triggerId, sourceContractVersion: 1, observationTransport: "checkpointedPull",
                    definitionEnvelope: JSON.stringify({ homeViewCheck: { ...source, viewId: randomUUID(), viewRevision: 1 } }),
                    subjectKind: homeViewCheckSubjectKind, subjectKey: homeViewCheckSubjectKey(source),
                } },
            } });
            return { automationId: response.id, triggerId };
        };
        const firstResponse = await makeResponse(owner.id, first);
        const secondResponse = await makeResponse(owner.id, second);
        const otherResponse = await makeResponse(other.id, first);
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const list = (accountId: string, payload: object) => app.inject({
                method: "POST", url: "/v3/automations/query", headers: { "x-test-user-id": accountId }, payload,
            });
            const expectSelection = async (accountId: string, source: typeof first, ids: string[]) => {
                const response = await list(accountId, { homeViewCheckSource: source, details: true });
                expect(response.statusCode, response.body).toBe(200);
                const page = AutomationDefinitionDetailsResponseSchema.parse(response.json());
                expect(page.automations.map(item => item.id)).toEqual(ids);
            };
            await expectSelection(owner.id, first, [firstResponse.automationId]);
            await expectSelection(owner.id, second, [secondResponse.automationId]);
            await expectSelection(other.id, first, [otherResponse.automationId]);

            await db.automationTrigger.update({ where: { id: firstResponse.triggerId }, data: {
                deletedAt: new Date(), enabled: false, definitionEnvelope: null, observationTransport: null,
                subjectKind: null, subjectKey: null,
            } });
            await expectSelection(owner.id, first, []);
            await expectSelection(other.id, first, [otherResponse.automationId]);
            const combined = await list(owner.id, { homeViewCheckSource: first, automationIds: [firstResponse.automationId], details: true });
            expect(combined.statusCode, combined.body).toBe(400);
        });
    });

    it("reads spending for the signed Home check crossing and its visible trigger only", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = installationKeyPairFixture();
        await createTrustedMachineInstallation({ accountId: account.id, machineId, installationId, keyPair });
        const now = new Date();
        const triggerId = randomUUID();
        const siblingId = randomUUID();
        const unrelatedTriggerId = randomUUID();
        const eventRef = HOME_VIEW_CHECK_REACHED_EVENT_REF_V1;
        const unrelatedEventRef = HOME_MONITOR_EVENT_REFS_V1.recovered;
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: "Home check Workflow", enabled: true,
            templateVersion: 1, templateCiphertext: JSON.stringify(workflowRecipe("detached_run")),
            assignments: { create: { machineId, enabled: true } },
            triggers: { create: [
                { id: triggerId, ref: eventRef }, { id: siblingId, ref: eventRef },
                { id: unrelatedTriggerId, ref: unrelatedEventRef },
            ].map(({ id, ref }) => ({
                id, kind: "pluginEvent", enabled: true, eventPluginId: ref.pluginId, eventLocalId: ref.localId,
                sourceSelectorId: id, sourceContractVersion: 1, observationTransport: "checkpointedPull", definitionEnvelope: "{}",
            })) },
        } });
        const ownedRunId = randomUUID();
        const siblingRunId = randomUUID();
        const unrelatedRunId = randomUUID();
        const checkPayload = {
            automationId: "saved-check", triggerId: "saved-trigger", viewId: "saved-view", viewRevision: 7,
            at: now.getTime(), reached: true,
        };
        await db.automationRun.createMany({ data: [
            { id: ownedRunId, selectedTriggerId: triggerId, ref: eventRef, payload: checkPayload },
            { id: siblingRunId, selectedTriggerId: siblingId, ref: eventRef, payload: checkPayload },
            // A past event at the same Trigger ID must not enter the Home check's usage total.
            { id: unrelatedRunId, selectedTriggerId: triggerId, ref: unrelatedEventRef,
                payload: { monitorKind: "daemon_offline", transition: "recovered" } },
        ].map(({ id, selectedTriggerId, ref, payload }) => {
            const held = id === ownedRunId;
            const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
                eventRef: ref, sourceSelectorId: selectedTriggerId, occurredAt: now.getTime(), occurrenceId: id, payload,
            });
            return {
                id, accountId: account.id, automationId: automation.id, triggerId: selectedTriggerId,
                state: held ? "claimed" : "queued", attempt: held ? 1 : 0, scheduledAt: now, dueAt: now,
                claimedByMachineId: held ? machineId : null,
                leaseExpiresAt: held ? new Date(now.getTime() + 30_000) : null,
                originKind: "automation", causeKind: "trigger", causeTriggerKind: "pluginEvent", causeTriggerRevision: 1,
                causeEventPluginId: ref.pluginId, causeEventLocalId: ref.localId, workflowCustodyState: "pending",
                causeOccurredAt: now, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: selectedTriggerId, evidence }),
                causeSourceSelectorId: selectedTriggerId,
                triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: evidence }),
            };
        }) });
        await db.automationRunAssignment.create({ data: {
            runId: ownedRunId, machineId, admittedMachineInstallationId: installationId, priority: 0,
        } });
        const observation = {
            accountId: account.id, scope: "turn_delta", source: "provider", agentId: "claude", observedAt: now,
        };
        await db.usageEvent.createMany({ data: [
            { ...observation, workflowRunId: ownedRunId, totalTokens: 7 },
            { ...observation, workflowRunId: siblingRunId, totalTokens: 11 },
            { ...observation, workflowRunId: unrelatedRunId, totalTokens: 13 },
        ] });
        const person = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user", signIn: "new" });
        const token = await createAccountTokenForTests(account.id, { kind: "terminal", authority: "account_automation", signIn: "new" });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const readUsage = (id: string) => app.inject({
                method: "GET",
                url: `/v3/automations/${automation.id}/triggers/${id}/spending-usage?basis=tokens&timeZoneOffsetMinutes=0`,
                headers: {
                    authorization: `Bearer ${person}`,
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                },
            });
            const post = (path: string, body: Record<string, unknown>) => app.inject({
                method: "POST", url: path, payload: body, headers: {
                    authorization: `Bearer ${token}`,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        machineId, installationId, keyPair, path, body, nonce: randomUUID(),
                    }),
                },
            });
            const request = {
                operation: "usage.spending", publisherMachineId: machineId, runId: ownedRunId, parentAttempt: 1,
                dateRange: { startMs: now.getTime() - 1_000, endMs: Date.now() + 1_000 },
            };
            const usage = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, request);
            expect(usage.statusCode, usage.body).toBe(200);
            expect(usage.json()).toMatchObject({ runIds: [ownedRunId] });
            const unheld = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, { ...request, runId: siblingRunId });
            expect(unheld.statusCode, unheld.body).toBe(401);
            const settled = await post(`/v3/automations/runs/${ownedRunId}/fail`, {
                machineId, attempt: 1, accountCurrentness: { mode: "plain", version: account.seq, contentKeyFingerprint: null },
                terminalState: "skipped", errorCode: "work_spending_limit_reached", errorDetailEnvelope: null,
                spendingLimitPausedUntil: Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
            });
            expect(settled.statusCode, settled.body).toBe(200);
            expect(settled.json()).toMatchObject({ run: { id: ownedRunId, state: "skipped", startedAt: null } });
            const visible = await readUsage(triggerId);
            expect(visible.statusCode, visible.body).toBe(200);
            expect(WorkflowScheduleSpendingAmountV1Schema.parse(visible.json())).toEqual({
                amount: { units: "7", scale: 0 }, bound: "at_least",
            });
            const unrelated = await readUsage(unrelatedTriggerId);
            expect(unrelated.statusCode, unrelated.body).toBe(404);
            expect(unrelated.json()).toEqual({ error: "automation_schedule_not_found" });
        }, { authentication: "real" });
    });

    it('shows the Chart owner only when that Account also owns the addressed Check', async () => {
        const [owner, setter, reader, stranger] = await Promise.all([
            db.account.create({ data: { encryptionMode: 'plain', name: 'Chart owner' } }),
            db.account.create({ data: { encryptionMode: 'plain', name: 'Private Check owner' } }),
            db.account.create({ data: { encryptionMode: 'plain' } }),
            db.account.create({ data: { encryptionMode: 'plain' } }),
        ]);
        const artifactId = randomUUID();
        const stored = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
        const header = { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'Orders' };
        await db.artifact.create({ data: {
            id: artifactId, accountId: owner.id, kind: deriveArtifactStoredKindV1(header), headerVersion: 1, bodyVersion: 1,
            header: stored(header),
            body: stored({ body: 'chart data' }), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        } });
        await db.artifactGrant.create({ data: { artifactId, principalKind: 'account', accountId: reader.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const [readerToken, strangerToken] = await Promise.all([reader, stranger].map(({ id }) =>
            createAccountTokenForTests(id, { kind: 'account', authority: 'present_user', signIn: 'new' }),
        ));
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const url = `/v3/automations/shared-chart-checks?artifactId=${encodeURIComponent(artifactId)}`;
            const request = (token?: string) => app.inject({ method: 'GET', url,
                headers: token ? { authorization: `Bearer ${token}` } : {} });
            const revision = { headerVersion: 1, bodyVersion: 1 };
            const makeCheck = async (accountId: string) => {
                const automation = await db.automation.create({ data: { accountId, name: 'Private title',
                    templateVersion: 1, templateCiphertext: workflowRecipe('session') } });
                const trigger = await db.automationTrigger.create({ data: { automationId: automation.id, kind: 'schedule', scheduleKind: 'interval', everyMs: 60_000,
                    chartArtifactId: artifactId, chartHeaderVersion: revision.headerVersion, chartBodyVersion: revision.bodyVersion } });
                return { automationId: automation.id, triggerId: trigger.id };
            };
            const [named, redacted] = await Promise.all([makeCheck(owner.id), makeCheck(setter.id)]);
            expect((await request()).statusCode).toBe(401);
            expect((await request(strangerToken)).json()).toEqual({ checks: [] });
            const response = await request(readerToken);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ checks: expect.arrayContaining([
                { checkRef: named, chartRef: { artifactId, revision }, checkOwner: { accountId: owner.id, displayName: 'Chart owner' } },
                { checkRef: redacted, chartRef: { artifactId, revision } },
            ]) });
            expect(response.json().checks).toHaveLength(2);
        }, { authentication: 'real' });
    });

    it("reopens a historical missed assignment with only its reason", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: "Assignment Workflow", enabled: true,
            templateVersion: 1, templateCiphertext: workflowRecipe("detached_run"),
        } });
        const history = await db.automationTriggerDisposition.create({ data: {
            automationId: automation.id, triggerId: randomUUID(), observedAt: new Date(),
            disposition: "source_unavailable", reasonCode: "noEnabledAssignment",
        } });
        const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user", signIn: "new" });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const response = await app.inject({
                method: "GET", url: `/v3/automations/${automation.id}/trigger-dispositions/${history.id}/issue-evidence`,
                headers: { authorization: `Bearer ${token}` },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ envelope: null });
        }, { authentication: "real" });
    });

    it("opens only the selected account's retained issue and keeps it out of the Run list after reopening", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const other = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: "Assignment Workflow", enabled: true,
            templateVersion: 1, templateCiphertext: workflowRecipe("detached_run"),
        } });
        const evidence = {
            entryRef: {
                source: { pluginId: "example.issues", localId: "issues" },
                kindId: "issue", collisionScope: "project", entryId: "42",
            },
            sourceInstanceId: "private-webhook-binding",
        };
        const envelope = sealAutomationMissedIssueEvidenceEnvelopeV1({
            evidence,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: 4 }),
            material: { type: "contentRoot", contentRoot: new Uint8Array(32).fill(17) },
            randomBytes: (length) => new Uint8Array(length).fill(19),
        });
        const history = await db.automationTriggerDisposition.create({ data: {
            automationId: automation.id, triggerId: randomUUID(), observedAt: new Date(),
            disposition: "source_unavailable", reasonCode: "noEnabledAssignment",
            missedIssueEvidenceEnvelope: JSON.stringify(envelope),
        } });
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: "account", authority: "present_user", signIn: "new" });
        const otherToken = await createAccountTokenForTests(other.id, { kind: "account", authority: "present_user", signIn: "new" });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const read = async (token: string, workflowId = automation.id) => {
                const response = await app.inject({
                    method: "GET", url: `/v3/automations/${workflowId}/trigger-dispositions/${history.id}/issue-evidence`,
                    headers: { authorization: `Bearer ${token}` },
                });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            expect(await read(ownerToken)).toEqual({ envelope });
            expect(await read(otherToken)).toEqual({ envelope: null });
            expect(await read(ownerToken, randomUUID())).toEqual({ envelope: null });
            const list = await app.inject({
                method: "GET", url: `/v3/automations/${automation.id}/runs`,
                headers: { authorization: `Bearer ${ownerToken}` },
            });
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json().dispositions).toEqual([
                expect.objectContaining({ reasonCode: "noEnabledAssignment" }),
            ]);
            expect(list.body).not.toContain(envelope.c);
            expect(list.body).not.toContain(evidence.sourceInstanceId);
            expect(await read(ownerToken)).toEqual({ envelope });
        }, { authentication: "real" });
    });

    it.each([
        { scheduleKind: "cron", timezone: "Europe/Amsterdam" },
        { scheduleKind: "once", timezone: null },
    ] as const)("freezes a saved $scheduleKind Run now at the signed Action's admission", async ({ scheduleKind, timezone }) => {
        const invokedAt = Date.parse("2027-01-01T00:30:00Z");
        vi.setSystemTime(invokedAt);
        try {
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const installationId = randomUUID();
            const installation = installationKeyPairFixture();
            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId: account.id, installationId, active: true,
                installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
                metadata: encodePlainMachineStoredContent({ host: "test-host", platform: "linux",
                    happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
                dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
            } });
            const automation = await db.automation.create({ data: {
                accountId: account.id, name: "Run saved Workflow", enabled: true,
                templateVersion: 1, templateCiphertext: workflowRecipe("detached_run"),
                assignments: { create: { machineId: machine.id, enabled: true } },
                triggers: { create: { kind: "schedule", enabled: true, revision: 1, scheduleKind, timezone,
                    ...(scheduleKind === "cron" ? { scheduleExpr: "0 9 1 * *" } : { scheduledAt: new Date(invokedAt + 86_400_000) }) } },
            } });
            const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user", signIn: "new" });
            const actionId = "workflow.trigger.run_now";
            const target = { kind: "machine" as const, machineId: machine.id };
            const input = { automationId: automation.id, idempotencyKey: randomUUID() };
            await withAuthenticatedTestApp(app => {
                registerExternalActionRoutes(app);
                automationRoutes(app);
            }, async app => {
                const minted = await app.inject({
                    method: "POST", url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                    headers: { authorization: `Bearer ${token}` },
                    payload: { v: 1, machineId: machine.id, envelope: {
                        v: 1, requestId: randomUUID(), target, input, idempotencyKey: input.idempotencyKey,
                    } },
                });
                expect(minted.statusCode, minted.body).toBe(200);
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
                expect(authorization.binding).toMatchObject({ accountId: account.id,
                    automationId: automation.id, idempotencyKey: input.idempotencyKey });
                const path = `/v3/automations/${automation.id}/run-now`;
                const request = {
                    method: "POST" as const, url: path,
                    headers: {
                        "idempotency-key": input.idempotencyKey,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                            authorizationToken: authorization.token, effectActionId: actionId, target, installationId,
                            requestId: authorization.binding.requestId, method: "POST", path,
                            idempotencyKey: input.idempotencyKey, privateKey: installation.secretKey,
                        }),
                    },
                };
                vi.stubEnv("HAPPIER_FEATURE_WORKFLOWS__ENABLED", "0");
                try {
                    const refused = await app.inject(request);
                    expect(refused.statusCode, refused.body).toBe(409);
                    expect(refused.json()).toEqual({ error: "feature_disabled" });
                } finally {
                    vi.unstubAllEnvs();
                }
                const first = await app.inject(request);
                expect(first.statusCode, first.body).toBe(200);
                const admitted = AutomationV3RunMutationResponseSchema.parse(first.json());
                await db.automationTrigger.updateMany({ where: { automationId: automation.id },
                    data: { scheduleKind: "cron", scheduleExpr: "0 12 1 * *", timezone: "UTC", scheduledAt: null, revision: 2 } });
                vi.setSystemTime(invokedAt + 1_000);
                vi.stubEnv("HAPPIER_FEATURE_WORKFLOWS__ENABLED", "0");
                try {
                    const replay = await app.inject(request);
                    expect(replay.statusCode, replay.body).toBe(200);
                    expect(AutomationV3RunMutationResponseSchema.parse(replay.json()).run.id).toBe(admitted.run.id);
                } finally {
                    vi.unstubAllEnvs();
                }
                const claimPath = "/v3/automations/runs/claim";
                const payload = { machineId: machine.id, scope: "workflow", leaseDurationMs: 30_000 };
                const proof = createSignedPluginInstallationPublisherHeader({
                    machineId: machine.id, installationId, keyPair: installation, path: claimPath, body: payload, nonce: randomUUID(),
                });
                const claim = (supportsZone: boolean) => app.inject({ method: "POST", url: claimPath, payload, headers: {
                    authorization: `Bearer ${token}`,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: proof,
                    ...(supportsZone ? { [AUTOMATION_V3_CLAIM_SCHEDULE_ZONE_HEADER]: "1" } : {}),
                } });
                const firstClaim = await claim(true);
                expect(firstClaim.statusCode, firstClaim.body).toBe(200);
                const claimed = AutomationV3WorkerClaimResponseSchema.parse(firstClaim.json());
                expect(claimed).toMatchObject({ admittedScheduleTimezone: timezone,
                    run: { id: admitted.run.id, triggerId: null, cause: { kind: "manual", invokedAt } } });
                const replayedClaim = await claim(true);
                expect(replayedClaim.statusCode, replayedClaim.body).toBe(200);
                expect(replayedClaim.json()).toMatchObject({ admittedScheduleTimezone: timezone, run: firstClaim.json().run });
                const legacyClaim = await claim(false);
                expect(legacyClaim.statusCode, legacyClaim.body).toBe(200);
                expect(legacyClaim.json()).not.toHaveProperty("admittedScheduleTimezone");
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
                // A signed Action may come from an Agent or a token, so it never counts as the person's press.
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.run.id } })).toMatchObject({ causeKind: "manual", causeInvokedByOwner: null });
            }, { authentication: "real" });
        } finally {
            vi.useRealTimers();
        }
    });

    it("does not enable an Account's pull request trigger from somebody else's Agent or an API token", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: "Repository suite", enabled: true,
            templateVersion: 1, templateCiphertext: workflowRecipe("detached_run"),
            triggers: { create: { kind: "pluginEvent", enabled: false, revision: 1,
                eventPluginId: "happier.scm.forge.github", eventLocalId: "automation/pull-request-lifecycle-v1",
                sourceSelectorId: randomUUID(), sourceContractVersion: 1, observationTransport: "checkpointedPull",
                definitionEnvelope: "{}" } },
        }, include: { triggers: true } });
        const trigger = automation.triggers[0]!;
        const outsiderAgent = await createAccountTokenForTests(outsider.id, {
            kind: "terminal", authority: "account_automation", signIn: "new",
        });
        const api = await auth.createApiToken({ accountId: owner.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(owner.id, "Repository suite"), grant: API_TOKEN_FULL_GRANT_V1 });
        await withAuthenticatedTestApp(automationRoutes, async server => {
            const enable = (bearer: string) => server.inject({
                method: "PATCH", url: `/v3/automations/${automation.id}/triggers`,
                headers: { authorization: `Bearer ${bearer}` },
                payload: { triggerId: trigger.id, expectedRevision: trigger.revision, enabled: true },
            });
            const foreign = await enable(outsiderAgent);
            expect(foreign.statusCode, foreign.body).toBe(404);
            expect(foreign.json()).toMatchObject({ error: "automation_not_found" });
            const token = await enable(api.token);
            expect(token.statusCode, token.body).toBe(403);
            expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: trigger.id } }))
                .toMatchObject({ enabled: false, revision: trigger.revision });
        }, { authentication: "real" });
    });

    it("tells the claiming computer that the person pressed Run now themselves, and nobody else", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const somebodyElse = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const keyPair = installationKeyPairFixture();
        await createTrustedMachineInstallation({ accountId: account.id, machineId, installationId, keyPair });
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: "Pressed Workflow", enabled: true,
            templateVersion: 1, templateCiphertext: workflowRecipe("detached_run"),
            assignments: { create: { machineId, enabled: true } },
            // Strangers can write to this event, so its trigger asks before its Runs change something.
            triggers: { create: { kind: "pluginEvent", enabled: true, revision: 1, eventPluginId: "test.plugin", eventLocalId: "event-1",
                sourceSelectorId: "a".repeat(43), sourceContractVersion: 1, observationTransport: "durablePush",
                webhookEndpointId: "endpoint-1", observationStartsAt: new Date(),
                definitionEnvelope: JSON.stringify({ t: "plain", v: { defaultApprovalProfileId: "builtin:external_restricted" } }) } },
        } });
        const signIn = (accountId: string, kind: "account" | "terminal") =>
            createAccountTokenForTests(accountId, { kind, authority: kind === "account" ? "present_user" : "account_automation", signIn: "new" });
        const [app, command, other] = [await signIn(account.id, "account"), await signIn(account.id, "terminal"), await signIn(somebodyElse.id, "account")];
        const elsewhere = await auth.createToken(account.id, { otherComputer: { v: 1, machineId: "another-persons-computer" } },
            { kind: "terminal", authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal, signIn: "new" });
        const token = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Nightly"), grant: API_TOKEN_FULL_GRANT_V1 });
        await withAuthenticatedTestApp(automationRoutes, async server => {
            const press = (bearer: string, headers: Record<string, string> = {}) => server.inject({
                method: "POST", url: `/v3/automations/${automation.id}/run-now`,
                headers: { authorization: `Bearer ${bearer}`, "idempotency-key": randomUUID(), ...headers },
            });
            const claim = async (keepClaimActive = false) => {
                const path = "/v3/automations/runs/claim";
                const payload = { machineId, scope: "workflow", leaseDurationMs: 30_000 };
                const answer = await server.inject({ method: "POST", url: path, payload, headers: { authorization: `Bearer ${command}`,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        machineId, installationId, keyPair, path, body: payload, nonce: randomUUID() }) } });
                expect(answer.statusCode, answer.body).toBe(200);
                const { run } = AutomationV3WorkerClaimResponseSchema.parse(answer.json());
                if (!run || !("cause" in run)) throw new Error("No Run was claimed");
                if (!keepClaimActive) {
                    await db.automationRun.update({ where: { id: run.id }, data: { state: "cancelled", finishedAt: new Date() } });
                }
                return run;
            };
            const automatic = { [AUTHORITY_CEILING_HEADER_V1]: "account_automation" };
            for (const [name, bearer, headers, own] of [
                ["the App", app, {}, true], ["a typed command", command, {}, true],
                ["a typed command on another person's computer", elsewhere, {}, false],
                ["an Agent in the App", app, automatic, false], ["an Agent on a computer", command, automatic, false],
            ] as const) {
                const pressed = await press(bearer, headers);
                expect(pressed.statusCode, `${name}: ${pressed.body}`).toBe(200);
                const { run } = AutomationV3RunMutationResponseSchema.parse(pressed.json());
                const claimed = await claim();
                expect(claimed.id, name).toBe(run.id);
                // No event started it: nothing a stranger wrote comes with it, and nothing of the trigger either.
                expect(claimed, name).toMatchObject({ triggerId: null, automationEvidenceEnvelope: null });
                expect(claimed.triggerDefinitionEnvelope ?? null, name).toBeNull();
                expect(JSON.stringify(claimed), name).not.toContain("external_restricted");
                expect(claimed.invokedByOwner, name).toBe(own ? true : undefined);
                // Lists and details go to older Apps too, so they never carry it.
                expect(claimed.cause, name).toEqual({ kind: "manual", invokedAt: expect.any(Number) });
                const detail = await server.inject({ method: "GET", url: `/v3/automations/${automation.id}/runs/${run.id}`, headers: { authorization: `Bearer ${app}` } });
                const list = await server.inject({ method: "GET", url: `/v3/automations/${automation.id}/runs`, headers: { authorization: `Bearer ${app}` } });
                expect(detail.statusCode, detail.body).toBe(200);
                expect(list.statusCode, list.body).toBe(200);
                expect(pressed.body + detail.body + list.body, name).not.toMatch(/invokedByOwner/i);
            }
            // The first press decides: a repeated request never turns an Agent's Run into the person's.
            const retry = { "idempotency-key": randomUUID() };
            const agentRun = AutomationV3RunMutationResponseSchema.parse((await press(app, { ...automatic, ...retry })).json()).run.id;
            expect(AutomationV3RunMutationResponseSchema.parse((await press(app, retry)).json()).run.id).toBe(agentRun);
            expect((await claim()).invokedByOwner).toBeUndefined();

            const before = await db.automationRun.count({ where: { automationId: automation.id } });
            expect((await press(other)).statusCode).toBe(404);
            expect((await press(token.token)).statusCode).toBe(403);
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(before);

            const open = AutomationV3RunMutationResponseSchema.parse((await press(app)).json()).run;
            expect((await claim(true)).id).toBe(open.id);
            const queued = AutomationV3RunMutationResponseSchema.parse((await press(app)).json()).run;
            const active = await db.automationRun.findUniqueOrThrow({
                where: { id: open.id }, select: { state: true, leaseExpiresAt: true },
            });
            expect(active).toEqual({ state: "claimed", leaseExpiresAt: expect.any(Date) });
            const detailPath = `/v3/automations/${automation.id}/runs/${open.id}`;
            const stopPath = `/v3/automations/runs/${open.id}/cancel`;
            const readOrStop = (bearer: string, method: "GET" | "POST", url: string) =>
                server.inject({ method, url, headers: { authorization: `Bearer ${bearer}` } });
            vi.stubEnv("HAPPIER_FEATURE_WORKFLOWS__ENABLED", "0");
            try {
                const refused = await press(app);
                expect(refused.statusCode, refused.body).toBe(409);
                expect(refused.json()).toEqual({ error: "feature_disabled" });
                const assignmentsPath = "/v3/automations/worker/assignments";
                const query = { machineId, automationId: automation.id };
                const inventory = await server.inject({ method: "GET", url: assignmentsPath, query,
                    headers: { authorization: `Bearer ${command}`,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            machineId, installationId, keyPair, path: assignmentsPath, method: "GET", nonce: randomUUID(),
                        }) } });
                expect(inventory.statusCode, inventory.body).toBe(200);
                expect(inventory.json()).toMatchObject({ assignments: [
                    { automationId: automation.id, machineId, nextClaimAt: expect.any(Number) },
                ] });
                expect(await claim()).toMatchObject({ id: queued.id, attempt: 1 });
                await db.automationRun.update({ where: { id: open.id }, data: { leaseExpiresAt: new Date(0) } });
                expect(await claim(true)).toMatchObject({ id: open.id, attempt: 2 });
                const outsideDetail = await readOrStop(other, "GET", detailPath);
                expect(outsideDetail.statusCode).toBe(404);
                expect(outsideDetail.json()).toEqual({ error: "automation_run_not_found" });
                const outsideStop = await readOrStop(other, "POST", stopPath);
                expect(outsideStop.statusCode).toBe(404);
                expect(outsideStop.json()).toEqual({ error: "automation_run_not_found" });
                expect((await readOrStop(app, "GET", detailPath)).statusCode).toBe(200);
                const stopped = await readOrStop(app, "POST", stopPath);
                expect(stopped.statusCode, stopped.body).toBe(200);
                expect(stopped.json()).toMatchObject({ run: { id: open.id, state: "cancelled" } });
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(before + 2);
            } finally {
                vi.unstubAllEnvs();
            }
        }, { authentication: "real" });
    });

    it("accepts PARITY's bodyless authenticated Run now and replays its admitted Run once", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: "test-host", platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
        } });
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: "PARITY bodyless", enabled: true,
            templateVersion: 1, templateCiphertext: workflowRecipe("detached_run"),
            assignments: { create: { machineId: machine.id, enabled: true } },
            triggers: { create: { kind: "schedule", scheduleKind: "interval", enabled: false, everyMs: 60_000 } },
        } });
        const token = await createAccountTokenForTests(account.id, {
            kind: "account", authority: "present_user", signIn: "new",
        });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const request = {
                method: "POST" as const, url: `/v3/automations/${automation.id}/run-now`,
                headers: { authorization: `Bearer ${token}`,
                    "idempotency-key": "parity-1216-disabled-trigger-native-diagnosis",
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
            };
            const response = await app.inject(request);
            expect(response.statusCode, response.body).toBe(200);
            const first = AutomationV3RunMutationResponseSchema.parse(response.json());
            expect(first.workflowRun?.workflowRunId).toBe(first.run.id);
            await db.automation.update({ where: { id: automation.id }, data: { enabled: false } });
            const replay = await app.inject(request);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(AutomationV3RunMutationResponseSchema.parse(replay.json())).toEqual(first);
            const fresh = await app.inject({ ...request, headers: { ...request.headers, "idempotency-key": randomUUID() } });
            expect(fresh.statusCode, fresh.body).toBe(409);
            expect(fresh.json()).toEqual({ error: "automation_disabled" });
            const invalid = await app.inject({ ...request, payload: { unrelated: true } });
            expect(invalid.statusCode, invalid.body).toBe(400);
            expect(invalid.json()).toEqual({ error: "invalid-params" });
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
        }, { authentication: "real" });
    });

    it("admits one current computer check look, refusing an offline or paused check", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const installationId = randomUUID();
        const installation = installationKeyPairFixture();
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId, active: true,
            installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
            metadata: encodePlainMachineStoredContent({ host: "test-host", platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
        } });
        const definitionEnvelope = workflowRecipe("detached_run");
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: "Current check", enabled: true,
            templateVersion: 1, templateCiphertext: definitionEnvelope,
            assignments: { create: { machineId: machine.id, enabled: true } },
            triggers: { create: { kind: "schedule", scheduleKind: "interval", enabled: true, everyMs: 60_000 } },
        }, include: { triggers: true } });
        const trigger = automation.triggers[0]!;
        const token = await createAccountTokenForTests(account.id, {
            kind: "account", authority: "present_user", signIn: "new",
        });
        const actionId = WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID;
        const target = { kind: "machine" as const, machineId: machine.id };
        const input = { automationId: automation.id, checkTriggerId: trigger.id, idempotencyKey: randomUUID() };
        let connected = false;
        await withAuthenticatedTestApp(app => {
            Object.assign(app, { machineDaemonPresence: {
                in: () => ({ fetchSockets: async () => connected ? [{ data: {
                    clientType: "machine-scoped", userId: account.id, machineId: machine.id,
                } }] : [] }),
            } });
            registerExternalActionRoutes(app);
            automationRoutes(app);
        }, async app => {
            const minted = await app.inject({
                method: "POST", url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: machine.id, envelope: {
                    v: 1, requestId: randomUUID(), target, input, idempotencyKey: input.idempotencyKey,
                } },
            });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            expect(authorization.binding).toMatchObject({ accountId: account.id, automationId: automation.id,
                idempotencyKey: input.idempotencyKey });
            const path = `/v3/automations/${automation.id}/run-now`;
            const checkNowPayload = { checkTriggerId: trigger.id };
            const press = () => app.inject({
                method: "POST", url: path,
                headers: {
                    "idempotency-key": input.idempotencyKey,
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, effectActionId: actionId, target, installationId,
                        requestId: authorization.binding.requestId, method: "POST", path,
                        idempotencyKey: input.idempotencyKey, body: checkNowPayload, privateKey: installation.secretKey,
                    }),
                },
                payload: checkNowPayload,
            });

            const offline = await press();
            expect(offline.statusCode, offline.body).toBe(409);
            expect(offline.json()).toEqual({ error: "machine_offline" });
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(0);

            connected = true;
            const first = await press();
            expect(first.statusCode, first.body).toBe(200);
            const firstRun = AutomationV3RunMutationResponseSchema.parse(first.json()).run;
            const repeated = await press();
            expect(repeated.statusCode, repeated.body).toBe(200);
            expect(AutomationV3RunMutationResponseSchema.parse(repeated.json()).run.id).toBe(firstRun.id);
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
            const stored = await db.automationRun.findUnique({ where: { id: firstRun.id }, select: {
                causeKind: true, triggerId: true, causeTriggerKind: true, causeTriggerRevision: true,
                causeScheduledFor: true, occurrenceKey: true, subjectKind: true, subjectKey: true,
                causeInvokedByOwner: true,
                executionInputEnvelope: true,
            } });
            expect(stored).toMatchObject({
                causeKind: "manual", triggerId: null, causeTriggerKind: null, causeTriggerRevision: null,
                causeScheduledFor: null, occurrenceKey: null,
                causeInvokedByOwner: null,
                subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND, subjectKey: trigger.id,
            });
            expect(JSON.parse(stored?.executionInputEnvelope ?? "")).toEqual({
                t: "plain",
                v: { executionTarget: { kind: "detached_run" }, workspace: { directory: "/repo" } },
            });

            const claimPath = "/v3/automations/runs/claim";
            const claimPayload = { machineId: machine.id, scope: "workflow" as const, leaseDurationMs: 30_000 };
            const claimProof = createSignedPluginInstallationPublisherHeader({
                machineId: machine.id, installationId, keyPair: installation, path: claimPath,
                body: claimPayload, nonce: randomUUID(),
            });
            const claim = () => app.inject({ method: "POST", url: claimPath, payload: claimPayload, headers: {
                authorization: `Bearer ${token}`,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: claimProof,
            } });
            const firstClaim = await claim();
            expect(firstClaim.statusCode, firstClaim.body).toBe(200);
            const firstClaimed = AutomationV3WorkerClaimResponseSchema.parse(firstClaim.json());
            expect(firstClaimed.run).toMatchObject({
                id: firstRun.id,
                subject: { subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND, subjectKey: trigger.id },
            });
            await db.automationRun.update({ where: { id: firstRun.id }, data: { subjectKey: randomUUID() } });
            const replayedClaim = await claim();
            expect(replayedClaim.statusCode, replayedClaim.body).toBe(200);
            expect(replayedClaim.json().run).toMatchObject({
                id: firstRun.id,
                subject: { subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND, subjectKey: trigger.id },
            });

            await db.automationRun.update({ where: { id: firstRun.id }, data: { state: "interrupted" } });
            const afterInterruption = await press();
            expect(afterInterruption.statusCode, afterInterruption.body).toBe(200);
            expect(AutomationV3RunMutationResponseSchema.parse(afterInterruption.json()).run.id).not.toBe(firstRun.id);
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(2);

            await db.automationTrigger.update({ where: { id: trigger.id }, data: {
                schedulePolicyEnvelope: JSON.stringify({ v: 1, overlapPolicy: null, pausedUntil: Date.now() + 60_000 }),
            } });
            const paused = await press();
            expect(paused.statusCode, paused.body).toBe(409);
            expect(paused.json()).toEqual({ error: "check_now_paused" });

            await db.automationTrigger.update({ where: { id: trigger.id }, data: {
                enabled: false, schedulePolicyEnvelope: null,
            } });
            const disabledTrigger = await press();
            expect(disabledTrigger.statusCode, disabledTrigger.body).toBe(409);
            expect(disabledTrigger.json()).toEqual({ error: "check_now_paused" });

            await db.automation.update({ where: { id: automation.id }, data: { enabled: false } });
            const stopped = await press();
            expect(stopped.statusCode, stopped.body).toBe(409);
            expect(stopped.json()).toEqual({ error: "check_now_paused" });
        }, { authentication: "real" });
    });

    it.each([
        { account: "e2ee", sourceKind: "analytics_view" },
        { account: "plain", sourceKind: "analytics_view" },
        { account: "plain", sourceKind: "broker_delivery" },
    ] as const)("refuses unsupported $account hosted $sourceKind checks before queueing", async ({ account: encryptionMode, sourceKind }) => {
        const account = await db.account.create({ data: {
            encryptionMode,
            ...(encryptionMode === "e2ee" ? createSignedAccountContentBinding() : {}),
        } });
        const view = await db.dataView.create({ data: {
            accountId: account.id,
            viewArtifactId: randomUUID(),
            sourceKind,
            sourceRef: sourceKind === "broker_delivery"
                ? { kind: "broker_delivery" }
                : { kind: "analytics_view", id: "checkout" },
            revision: 1,
            hostedSourceCiphertext: new Uint8Array(),
            rowLimit: 1_000,
            outputBytesLimit: 65_536,
        } });
        const automation = await db.automation.create({ data: {
            accountId: account.id,
            name: "Unsupported hosted check",
            enabled: true,
            templateVersion: 1,
            templateCiphertext: "opaque-view-definition",
            cloudJobKind: "data_view_run",
            cloudDataViewId: view.id,
            cloudDataViewRevision: view.revision,
            triggers: { create: { kind: "schedule", enabled: true, scheduleKind: "interval", everyMs: 900_000 } },
        }, include: { triggers: true } });
        const token = await createAccountTokenForTests(account.id, {
            kind: "account", authority: "present_user", signIn: "new",
        });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const response = await app.inject({
                method: "POST",
                url: `/v3/automations/${automation.id}/run-now`,
                headers: { authorization: `Bearer ${token}` },
                payload: { checkTriggerId: automation.triggers[0]!.id },
            });
            expect(response.statusCode, response.body).toBe(409);
            expect(response.json()).toEqual({ error: "check_now_unsupported" });
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(0);
        }, { authentication: "real" });
    });

    it.each(["session", "detached_run"] as const)("preserves the revoked Machine refusal for Workflow Run now with a %s target", async kind => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const guest = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: "test-host", platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
        } });
        const grant = { actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: "account" as const, accountId: guest.id } };
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: "view" })))
            .toMatchObject({ kind: "saved" });
        const definition = { accountId: guest.id, name: "Guest Workflow", enabled: true,
            templateVersion: 1, templateCiphertext: workflowRecipe(kind) };
        const automation = await db.automation.create({ data: {
            ...definition, assignments: { create: { machineId: machine.id, enabled: true } },
            triggers: { create: { kind: "schedule", scheduleKind: "interval", enabled: true, everyMs: 60_000 } },
        } });
        const unassigned = await db.automation.create({ data: definition });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const runNow = (id: string) => app.inject({ method: "POST", url: `/v3/automations/${id}/run-now`,
                headers: { "x-test-user-id": guest.id, "idempotency-key": randomUUID() } });
            const allowed = await runNow(automation.id);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: "removed" });
            const denied = await runNow(automation.id);
            const noAssignment = await runNow(unassigned.id);
            expect(await db.automationRun.count({ where: { accountId: guest.id } })).toBe(1);
            expect(noAssignment.statusCode).toBe(400);
            expect(noAssignment.json()).toEqual({ error: "Cannot admit manual Automation Run: noEnabledAssignment" });
            expect(denied.statusCode, denied.body).toBe(409);
            expect(denied.json()).toEqual({ error: "target_unavailable" });
        });
    });

    it("saves and edits a chat Repeat at the owner's existing Session Project on a granted computer", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const guest = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: "test-host", platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
        } });
        const id = randomUUID();
        await db.session.create({ data: {
            id, accountId: guest.id, tag: id, encryptionMode: "plain", active: true,
            projectKey: randomUUID(), workspaceId: randomUUID(),
            metadata: JSON.stringify({ machineId: machine.id, path: "/chat" }),
            runtimeMachineTarget: { homeId: "test-home", accountId: guest.id, sessionId: id,
                machineId: machine.id, installationId: machine.installationId },
        } });
        const grant = { actorAccountId: owner.id, machineId: machine.id,
            principal: { kind: "account" as const, accountId: guest.id } };
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: "view" }))).toMatchObject({ kind: "saved" });
        await inTx(tx => ensureOtherComputerSignInInTx(tx, guest.id, machine.id));

        const template = createAutomationWorkflowRecipeFixture({
            templateVersion: 1, directory: "/chat", prompt: "Write a report", conversation: { kind: "fresh" },
        });
        if (template.workflow.t !== "plain") throw new Error("Expected the plain Workflow recipe fixture");
        const recipe = { ...template, workflow: { t: "plain", v: {
            ...AutomationStoredWorkflowDefinitionV2Schema.parse(template.workflow.v), repeatResult: true, onComplete: { kind: "originating_session" },
        } } };
        const token = await createAccountTokenForTests(guest.id, { kind: "account", authority: "present_user", signIn: "new" });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const headers = { authorization: `Bearer ${token}` };
            const assignments = [{ machineId: machine.id }];
            const fields = { name: "Chat report", description: null, enabled: true };
            const saved = await app.inject({ method: "POST", url: "/v3/automations", headers, payload: {
                ...fields, automationId: randomUUID(), scopeSessionId: id, assignments, executionRecipe: recipe,
                triggers: [{ triggerId: randomUUID(), trigger: { kind: "schedule", enabled: true,
                    schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null } } }],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            const original = AutomationDefinitionDetailSchema.parse(saved.json());
            expect(original).toMatchObject({ scopeSessionId: id, assignments, executionRecipe: recipe });
            const edited = await app.inject({ method: "PUT", url: `/v3/automations/${original.id}`, headers, payload: {
                ...fields, name: "Renamed chat report", expectedTemplateVersion: original.templateVersion, assignments,
                removedTriggers: [], triggers: original.triggers.map(trigger => ({
                    kind: "existing", triggerId: trigger.id, expectedRevision: trigger.revision,
                })),
            } });
            expect(edited.statusCode, edited.body).toBe(200);
            expect(AutomationDefinitionDetailSchema.parse(edited.json())).toMatchObject({
                scopeSessionId: id, assignments, executionRecipe: { workflow: { t: "plain", v: { repeatResult: true } } },
            });
        }, { authentication: "real" });
    });

    it("keeps a shared-computer chat schedule and movable report in its guest Account", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const guest = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = (accountId: string) => db.machine.create({ data: {
            id: randomUUID(), accountId, installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: "test-host", platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
        } });
        const [shared, chatMachine, ownDestination] = [await machine(owner.id), await machine(guest.id), await machine(guest.id)];
        const unshared = await machine(owner.id);
        const chatId = randomUUID();
        const chat = await db.session.create({ data: {
            id: chatId, accountId: guest.id, tag: randomUUID(), encryptionMode: "plain",
            metadata: JSON.stringify({ machineId: chatMachine.id, path: "/chat" }),
            runtimeMachineTarget: { homeId: "test-home", accountId: guest.id, sessionId: chatId,
                machineId: chatMachine.id, installationId: chatMachine.installationId },
        } });
        const grant = { actorAccountId: owner.id, machineId: shared.id,
            principal: { kind: "account" as const, accountId: guest.id } };
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: "view" }))).toMatchObject({ kind: "saved" });
        await inTx(tx => ensureOtherComputerSignInInTx(tx, guest.id, shared.id));

        const template = createAutomationWorkflowRecipeFixture({
            templateVersion: 1, directory: "/repo", prompt: "Write a report", conversation: { kind: "fresh" },
        });
        if (template.workflow.t !== "plain") throw new Error("Expected the plain Workflow recipe fixture");
        const recipe = { ...template, reportOnly: true, workflow: { t: "plain", v: {
            ...AutomationStoredWorkflowDefinitionV2Schema.parse(template.workflow.v), reportOnly: true, onComplete: { kind: "originating_session" },
        } } };
        const token = await createAccountTokenForTests(guest.id, { kind: "account", authority: "present_user", signIn: "new" });
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: "account", authority: "present_user", signIn: "new" });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const headers = { authorization: `Bearer ${token}` };
            const ownerHeaders = { authorization: `Bearer ${ownerToken}` };
            const schedule = { kind: "schedule", enabled: true,
                schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null } };
            const fields = { name: "Report", description: null, enabled: true };
            const add = (automationId: string, machineId: string, as = headers) =>
                app.inject({ method: "POST", url: "/v3/automations", headers: as, payload: {
                    ...fields, automationId, scopeSessionId: chat.id, assignments: [{ machineId }], executionRecipe: recipe,
                    triggers: [{ triggerId: randomUUID(), trigger: schedule }],
                } });

            const foreignScopeId = randomUUID();
            const foreignScope = await add(foreignScopeId, shared.id, ownerHeaders);
            expect(foreignScope.statusCode, foreignScope.body).toBe(400);
            const ungrantedId = randomUUID();
            const ungranted = await add(ungrantedId, unshared.id);
            expect(ungranted.statusCode, ungranted.body).toBe(400);
            expect(await db.automation.count({ where: { id: { in: [foreignScopeId, ungrantedId] } } })).toBe(0);

            const saved = await add(randomUUID(), ownDestination.id);
            expect(saved.statusCode, saved.body).toBe(200);
            const original = AutomationDefinitionDetailSchema.parse(saved.json());
            const url = `/v3/automations/${original.id}`;
            const update = (machineId: string, as = headers) => app.inject({ method: "PUT", url, headers: as, payload: {
                ...fields, expectedTemplateVersion: original.templateVersion, assignments: [{ machineId }],
                removedTriggers: [], triggers: original.triggers.map(trigger => ({
                    kind: "existing", triggerId: trigger.id, expectedRevision: trigger.revision,
                })),
            } });
            const admitDate = async (triggerId: string, now: Date) => {
                const dueAt = new Date(now.getTime() - 1_000);
                const { revision } = await db.automationTrigger.update({ where: { id: triggerId }, data: { nextRunAt: dueAt } });
                return await inTx(tx => admitDueAutomationScheduleTriggerTx({
                    tx, triggerId, expectedRevision: revision, expectedNextRunAt: dueAt, now,
                }));
            };
            const now = new Date();
            const due = await admitDate(original.triggers[0]!.id, now);
            if (due?.kind !== "admitted") throw new Error("Expected an admitted report occurrence");

            const foreignRead = await app.inject({ method: "GET", url, headers: ownerHeaders });
            const foreignEdit = await update(shared.id, ownerHeaders);
            for (const refusal of [foreignRead, foreignEdit]) {
                expect(refusal.statusCode, refusal.body).toBe(404);
                expect(refusal.json()).toMatchObject({ error: "automation_not_found" });
            }
            const ungrantedEdit = await update(unshared.id);
            expect(ungrantedEdit.statusCode, ungrantedEdit.body).toBe(400);

            const edited = await update(shared.id);
            expect(edited.statusCode, edited.body).toBe(200);
            expect(AutomationDefinitionDetailSchema.parse(edited.json())).toMatchObject({
                scopeSessionId: chat.id, assignments: [{ machineId: shared.id }],
            });
            const move = (as = headers) => app.inject({ method: "POST",
                url: `/v3/automations/runs/${due.run.id}/move`, headers: as,
                payload: { machineId: shared.id, expectedRevision: due.run.revision },
            });
            const foreignMove = await move(ownerHeaders);
            expect(foreignMove.statusCode, foreignMove.body).toBe(404);
            expect(foreignMove.json()).toMatchObject({ error: "automation_run_not_found" });
            const moved = await move();
            expect(moved.statusCode, moved.body).toBe(200);
            expect(await db.automationRun.findUnique({ where: { id: due.run.id }, include: { assignments: true } })).toMatchObject({
                id: due.run.id, accountId: guest.id, automationScopeSessionId: chat.id, occurrenceKey: due.run.occurrenceKey,
                assignments: [{ machineId: shared.id }],
            });

            const sharedSchedule = await add(randomUUID(), shared.id);
            expect(sharedSchedule.statusCode, sharedSchedule.body).toBe(200);
            const { id: sharedScheduleId, triggers: [sharedTrigger] } = AutomationDefinitionDetailSchema.parse(sharedSchedule.json());
            expect(sharedTrigger).toBeDefined();
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: "removed" });
            expect(await admitDate(sharedTrigger!.id, now)).toMatchObject({ kind: "admitted", run: {
                state: "failed", errorCode: "permission_denied", startedAt: null, accountId: guest.id,
            } });
            const held = await app.inject({ method: "GET", url: `/v3/automations/${sharedScheduleId}`, headers });
            expect(held.statusCode, held.body).toBe(200);
            expect(AutomationDefinitionDetailSchema.parse(held.json()).scheduleHolds).toEqual([
                { triggerId: sharedTrigger!.id, reason: "machine_access_ended" },
            ]);
        }, { authentication: "real" });
    });

    it("says a schedule doesn't run because its owner's access to the computer ended", async () => {
        const [owner, guest] = [await db.account.create({ data: { encryptionMode: "plain" } }), await db.account.create({ data: { encryptionMode: "plain" } })];
        const machine = async (accountId: string) => db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: "test-host", platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64") } });
        const [shared, own] = [await machine(owner.id), await machine(guest.id)];
        const grant = { actorAccountId: owner.id, machineId: shared.id, principal: { kind: "account" as const, accountId: guest.id } };
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: "view" }))).toMatchObject({ kind: "saved" });
        await inTx(tx => ensureOtherComputerSignInInTx(tx, guest.id, shared.id));
        const automation = await db.automation.create({ data: { accountId: guest.id, name: "Guest Workflow", enabled: true,
            templateVersion: 1, templateCiphertext: workflowRecipe("detached_run"),
            assignments: { create: { machineId: shared.id, enabled: true } },
            triggers: { create: { kind: "schedule", scheduleKind: "interval", enabled: true, everyMs: 60_000 } },
        }, include: { triggers: true } });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const holds = async () => {
                const response = await app.inject({ method: "GET", url: `/v3/automations/${automation.id}`, headers: { "x-test-user-id": guest.id } });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionDetailSchema.parse(response.json()).scheduleHolds;
            };
            expect(await holds()).toBeUndefined();
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, grant))).toMatchObject({ kind: "removed" });
            expect(await holds()).toEqual([{ triggerId: automation.triggers[0]!.id, reason: "machine_access_ended" }]);
            // Another computer that may still run it keeps the schedule going.
            await db.automationAssignment.create({ data: { automationId: automation.id, machineId: own.id, enabled: true } });
            expect(await holds()).toBeUndefined();
            await db.automationAssignment.deleteMany({ where: { automationId: automation.id, machineId: own.id } });
            await db.automation.update({ where: { id: automation.id }, data: { enabled: false } });
            expect(await holds()).toBeUndefined();
        });
    });

    it("says why a schedule on another person's computer waits: Restricted access, a sign-in that ended with it, or one the person ended", async () => {
        const [owner, guest] = [await db.account.create({ data: { encryptionMode: "plain" } }), await db.account.create({ data: { encryptionMode: "plain" } })];
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(), active: true,
            metadata: encodePlainMachineStoredContent({ host: "test-host", platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64") } });
        const grant = { actorAccountId: owner.id, machineId: machine.id, principal: { kind: "account" as const, accountId: guest.id } };
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, level: "view" }))).toMatchObject({ kind: "saved" });
        const setClass = async (accessClass: "full" | "restricted") => {
            await db.machineGrant.updateMany({ where: { machineId: machine.id, accountId: guest.id }, data: { accessClass } });
            expect(await endSignInWithoutFullMachineAccess({ machineId: machine.id, subjectAccountId: guest.id })).toBe(true);
        };
        const signIn = async () => await inTx(tx => ensureOtherComputerSignInInTx(tx, guest.id, machine.id));
        const signOut = async () => expect(await endAccountSignIn(guest.id, tx => findOtherComputerSignInInTx(tx, guest.id, machine.id))).toBe(true);
        await signIn();
        const automation = await db.automation.create({ data: { accountId: guest.id, name: "Guest Workflow", enabled: true,
            templateVersion: 1, templateCiphertext: workflowRecipe("detached_run"),
            assignments: { create: { machineId: machine.id, enabled: true } },
            triggers: { create: { kind: "schedule", scheduleKind: "interval", enabled: true, everyMs: 60_000 } },
        }, include: { triggers: true } });
        const triggerId = automation.triggers[0]!.id;
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const headers = { "x-test-user-id": guest.id };
            const read = async () => {
                const response = await app.inject({ method: "GET", url: `/v3/automations/${automation.id}`, headers });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionDetailSchema.parse(response.json());
            };
            const hold = async () => (await read()).scheduleHolds?.map(({ triggerId: id, reason }) => [id, reason]);
            const notes = async () => await db.automationTriggerDisposition.count({ where: { triggerId } });
            const saveAsItIs = async () => {
                const row = await read();
                const response = await app.inject({ method: "PUT", url: `/v3/automations/${automation.id}`, headers, payload: {
                    expectedTemplateVersion: row.templateVersion, name: row.name, description: row.description, enabled: true, removedTriggers: [],
                    assignments: row.assignments.map(({ machineId, enabled, priority }) => ({ machineId, enabled, priority })),
                    triggers: row.triggers.map(trigger => ({ kind: "existing", triggerId: trigger.id, expectedRevision: trigger.revision })) } });
                expect(response.statusCode, response.body).toBe(200);
            };
            // What the queue does with it when it is due.
            const startsWhenDue = async () => {
                const dueAt = new Date(Date.now() - 1_000);
                const { revision } = await db.automationTrigger.update({ where: { id: triggerId }, data: { nextRunAt: dueAt } });
                const run = await inTx(tx => admitDueAutomationScheduleTriggerTx({ tx, triggerId, expectedRevision: revision, expectedNextRunAt: dueAt, now: new Date() }));
                if (run) await db.automationRun.deleteMany({ where: { accountId: guest.id } });
                return run !== null;
            };
            expect(await hold()).toBeUndefined();
            expect(await startsWhenDue()).toBe(true);
            await setClass("restricted");
            expect(await hold()).toEqual([[triggerId, "machine_restricted"]]);
            expect(await startsWhenDue()).toBe(false);
            // The History of the schedule keeps when that was.
            expect(await db.automationTriggerDisposition.findMany({ where: { triggerId } })).toMatchObject([{ automationId: automation.id,
                disposition: "source_unavailable", reasonCode: "machine_restricted", sourceMachineId: machine.id }]);
            await setClass("full");
            expect(await hold()).toEqual([[triggerId, "sign_in_ended"]]);
            // Other work there signs in again. The schedule still has no sign-in until it is saved with one.
            await signIn();
            expect(await hold()).toEqual([[triggerId, "sign_in_ended"]]);
            expect(await startsWhenDue()).toBe(false);
            const wokenPasses: ReturnType<typeof runAutomationScheduleWorkerPass>[] = [];
            const unsubscribe = subscribeAutomationScheduleWake(() => {
                wokenPasses.push(runAutomationScheduleWorkerPass({ now: new Date() }));
            });
            try {
                await saveAsItIs();
            } finally {
                unsubscribe();
                await Promise.all(wokenPasses);
            }
            expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
            await db.automationRun.deleteMany({ where: { automationId: automation.id } });
            expect(await hold()).toBeUndefined();
            const saved = await read();
            await saveAsItIs();
            expect((await read()).templateVersion).toBe(saved.templateVersion);
            // The person signs that computer out: no Restricted access later makes the schedule start again by itself.
            await signOut();
            expect(await hold()).toEqual([[triggerId, "signed_out"]]);
            const noted = await notes();
            await signIn();
            await setClass("restricted");
            expect(await hold()).toEqual([[triggerId, "machine_restricted"]]);
            await setClass("full");
            expect(await hold()).toEqual([[triggerId, "signed_out"]]);
            expect(await notes()).toBe(noted);
        });
    });

    it("projects recurring holds onto the authenticated Workflow trigger set with one batched holder read", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: "{}",
        } });
        const dueAt = new Date(Date.now() - 60_000);
        const schedule = { kind: "schedule" as const, scheduleKind: "interval" as const, everyMs: 60_000, nextRunAt: dueAt };
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: "Scheduled Workflow", enabled: true,
            templateVersion: 1, templateCiphertext: workflowRecipe("detached_run"),
            assignments: { create: { machineId: machine.id, enabled: true } },
            triggers: { create: [schedule, schedule, schedule, {
                ...schedule, nextRunAt: new Date(dueAt.getTime() - 60_000),
                schedulePolicyEnvelope: JSON.stringify({ v: 1, overlapPolicy: "allow_concurrent" }),
            }] },
        }, include: { triggers: true } });
        const [trigger, privateTrigger, unheldTrigger, concurrentTrigger] = automation.triggers;
        const admit = async (candidate: typeof trigger) => {
            const result = await inTx(tx => admitDueAutomationScheduleTriggerTx({
                tx, triggerId: candidate.id, expectedRevision: candidate.revision,
                expectedNextRunAt: candidate.nextRunAt!, now: candidate.nextRunAt!,
            }));
            if (result?.kind !== "admitted") throw new Error("Fixture schedule did not admit");
            return result.run.id;
        };
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const headers = { "x-test-user-id": account.id };
            const outsideFixture = () => { throw new Error("Unexpected host transport"); };
            const actions = createAccountWorkflowTriggerActions({
                resolveWorkflow: outsideFixture,
                resolveEncryption: async () => ({ kind: "available", witness: {
                    mode: "plain", version: 1, contentKeyFingerprint: null,
                } }),
                randomBytes: outsideFixture,
                newId: outsideFixture,
                automations: {
                    list: outsideFixture, create: outsideFixture, reconcile: outsideFixture, delete: outsideFixture,
                    listDetails: async selection => {
                        const response = await app.inject({ method: "POST", url: "/v3/automations/query",
                            headers, payload: { ...selection, details: true } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                    get: async automationId => {
                        const response = await app.inject({ method: "GET", url: `/v3/automations/${automationId}`, headers });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                },
            });
            const readSet = async (selection: Parameters<typeof actions.list>[0] = { scope: "account_all" }) => {
                const page = WorkflowTriggerListResultV1Schema.parse(await actions.list(selection));
                expect(page.sets).toHaveLength(1);
                return page.sets[0]!;
            };
            expect(await readSet()).not.toHaveProperty("scheduleHolds");
            vi.stubEnv("HAPPIER_FEATURE_WORKFLOWS__ENABLED", "0");
            try {
                const refused = await inTx(tx => admitDueAutomationScheduleTriggerTx({
                    tx, triggerId: trigger.id, expectedRevision: trigger.revision,
                    expectedNextRunAt: trigger.nextRunAt!, now: trigger.nextRunAt!,
                }));
                expect(refused).toEqual({ kind: "ineligible", reason: "featureDisabled" });
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(0);
            } finally {
                vi.unstubAllEnvs();
            }
            const runId = await admit(trigger);
            const privateRunId = await admit(privateTrigger);
            await admit(concurrentTrigger);
            // Set the second tick overdue while the previous occurrence remains open.
            await db.automationTrigger.update({ where: { id: concurrentTrigger.id }, data: { nextRunAt: dueAt } });
            const occurrenceChanges = await db.accountChange.findMany({
                where: { accountId: account.id, kind: "automation", entityId: { in: [runId, privateRunId].map(id =>
                    buildAutomationRunSummaryChangeEntityIdV1(automation.id, id)) } },
                select: { entityId: true },
            });
            expect(occurrenceChanges).toHaveLength(2);
            await db.automationRun.update({ where: { id: runId }, data: { state: "running" } });
            // Isolate the two permissions: this Account may read the definition, while the
            // saved incumbent on its second trigger is private to another Account.
            await db.automationRun.update({ where: { id: privateRunId }, data: {
                accountId: other.id, state: "waiting_for_review", visibleTeamId: null,
            } });
            expect(await inTx(tx => resolveWorkflowRunAccessInTx(tx, { actorAccountId: account.id, runId: privateRunId }))).toBeNull();
            let holderReads = 0;
            const stopObserving = observeSqliteRequests({ before: request => {
                if (request.model === "AutomationRun" && request.action === "findMany"
                    && JSON.stringify(request.args).includes('"notIn"')) holderReads++;
            } });
            try {
                const set = await readSet();
                expect(set).toHaveProperty("scheduleHolds", expect.arrayContaining([
                    { triggerId: trigger.id, reason: "open_occurrence", runId, runState: "running" },
                    { triggerId: privateTrigger.id, reason: "open_occurrence" },
                ]));
                expect(set.scheduleHolds).toHaveLength(2);
                expect(JSON.stringify(set)).not.toContain(privateRunId);
                expect(set.missedSchedules?.map(item => item.triggerId).sort())
                    .toEqual([unheldTrigger.id, concurrentTrigger.id].sort());
                expect(holderReads).toBe(1);
                const detail = await app.inject({ method: "GET", url: `/v3/automations/${automation.id}`, headers });
                expect(detail.statusCode).toBe(200);
                expect(AutomationDefinitionDetailSchema.parse(detail.json()).scheduleHolds?.map(item => item.triggerId).sort())
                    .toEqual([trigger.id, privateTrigger.id].sort());
            } finally {
                stopObserving();
            }
            const next = await db.automationTrigger.findUniqueOrThrow({ where: { id: concurrentTrigger.id } });
            await admit(next);
            expect(await db.automationRun.count({ where: { triggerId: concurrentTrigger.id, state: "queued" } })).toBe(2);
            const running = await db.automationRun.update({ where: { id: runId },
                data: { claimedByMachineId: machine.id, leaseExpiresAt: dueAt } });
            const readOccurrences = async () => {
                const response = await app.inject({ method: "GET", url: `/v3/automations/${automation.id}/runs`, headers });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationV3RunListResponseSchema.parse(response.json()).runs;
            };
            expect(await readOccurrences()).toContainEqual(expect.objectContaining({
                id: runId, state: "running", workflowRunState: "running", errorCode: null,
            }));
            // A cadence edit retains an open prior occurrence as the incumbent.
            await db.automationTrigger.update({ where: { id: trigger.id }, data: { revision: { increment: 1 } } });
            expect(await readSet({ automationId: automation.id })).toHaveProperty("scheduleHolds", expect.arrayContaining([
                { triggerId: trigger.id, reason: "open_occurrence", runId, runState: "running" },
            ]));
            await db.automationTrigger.update({ where: { id: trigger.id }, data: { revision: { decrement: 1 } } });
            const code = "credential_scope_denied";
            const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "checkpoint", accountId: account.id, runId },
                checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: randomUUID(), nextSequence: "1",
                    frontier: { nextBlockOrdinal: 0, paused: false } },
            }));
            const interruption = await transitionWorkflowRun({
                accountId: account.id, runId, machineId: machine.id, parentAttempt: running.attempt,
                expectedRevision: running.revision, state: "interrupted", errorCode: code, checkpointEnvelope,
                accountCurrentness: { mode: "plain", version: 1, contentKeyFingerprint: null },
            });
            expect(interruption).toMatchObject({ state: "interrupted", errorCode: code, finishedAt: null });
            expect(await readOccurrences()).toContainEqual(expect.objectContaining({
                id: runId, state: "failed", workflowRunState: "interrupted",
                cause: expect.objectContaining({ kind: "trigger" }), errorCode: code, finishedAt: null,
            }));
            const exact = await app.inject({ method: "GET", url: `/v3/automations/${automation.id}/runs/${runId}`, headers });
            expect(exact.statusCode, exact.body).toBe(200);
            expect(AutomationV3RunDetailSchema.parse(exact.json())).toMatchObject({
                id: runId, state: "failed", workflowRunState: "interrupted", errorCode: code,
            });
            // Nobody works on it any more: the schedule goes on with its next time.
            expect(await readSet({ automationId: automation.id })).toHaveProperty("scheduleHolds", [
                { triggerId: privateTrigger.id, reason: "open_occurrence" },
            ]);
            const cancelled = await app.inject({ method: "POST", url: `/v3/automations/runs/${runId}/cancel`, headers });
            expect(cancelled.statusCode, cancelled.body).toBe(200);
            expect(await readOccurrences()).toContainEqual(expect.objectContaining({
                id: runId, state: "cancelled", workflowRunState: "cancelled", errorCode: null,
            }));
            expect(await readSet()).toHaveProperty("scheduleHolds", [
                { triggerId: privateTrigger.id, reason: "open_occurrence" },
            ]);
        });
    });

    it('closes the retained Automation route when the canonical Workflow gate is disabled', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '0');
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        try {
            await withAuthenticatedTestApp(automationRoutes, async (app) => {
                const response = await app.inject({
                    method: 'GET', url: '/v3/automations', headers: { 'x-test-user-id': account.id },
                });
                expect(response.statusCode).toBe(404);
                expect(response.json()).toEqual({ error: 'not_found' });
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("returns the live deleted revision rather than an earlier displayed revision", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: "Delete receipt", targetType: "new_session",
            templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN, templateVersion: 10,
        } });
        await db.automation.update({ where: { id: automation.id }, data: { templateVersion: 11 } });
        await withAuthenticatedTestApp(automationRoutes, async (app) => {
            const foreign = await app.inject({ method: "DELETE", url: `/v3/automations/${automation.id}`,
                headers: { "x-test-user-id": other.id } });
            expect(foreign.statusCode).toBe(404);
            const deleted = await app.inject({ method: "DELETE", url: `/v3/automations/${automation.id}`,
                headers: { "x-test-user-id": account.id } });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(deleted.json()).toEqual({ ok: true, removedRevision: 11 });
            const repeated = await app.inject({ method: "DELETE", url: `/v3/automations/${automation.id}`,
                headers: { "x-test-user-id": account.id } });
            expect(repeated.statusCode).toBe(404);
        });
        expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id } }))
            .toMatchObject({ templateVersion: 11, deletedAt: expect.any(Date) });
    });

    it("reads the bounded latest occurrences across visible Account Automations in Run history order", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const newer = new Date("2026-10-03T00:00:00Z");
        const older = new Date("2026-10-02T00:00:00Z");
        const createAutomation = (accountId: string, name: string, deletedAt?: Date) => db.automation.create({ data: {
            accountId, name, deletedAt, targetType: "new_session", templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
        } });
        const [first, second, deleted, foreign] = await Promise.all([
            createAutomation(account.id, "First"), createAutomation(account.id, "Second"),
            createAutomation(account.id, "Deleted", newer), createAutomation(other.id, "Private"),
        ]);
        const data = { originKind: "automation", causeKind: "manual" as const, scheduledAt: older, dueAt: older };
        await db.automationRun.createMany({ data: [
            { ...data, id: "latest-z", accountId: account.id, automationId: first.id, createdAt: newer, causeOccurredAt: older, state: "skipped" },
            { ...data, id: "latest-a", accountId: account.id, automationId: second.id, createdAt: newer, causeOccurredAt: newer, state: "succeeded" },
            { ...data, id: "latest-old", accountId: account.id, automationId: first.id, createdAt: older, causeOccurredAt: newer, state: "succeeded" },
            { ...data, id: "latest-zz-deleted", accountId: account.id, automationId: deleted.id, createdAt: newer, causeOccurredAt: newer, state: "succeeded" },
            { ...data, id: "latest-zz-foreign", accountId: other.id, automationId: foreign.id, createdAt: newer, causeOccurredAt: newer, state: "succeeded" },
        ] });
        await withAuthenticatedTestApp(automationRoutes, async (app) => {
            const firstPage = await app.inject({ method: "GET", url: "/v3/automations/runs?limit=2",
                headers: { "x-test-user-id": account.id } });
            expect(firstPage.statusCode, firstPage.body).toBe(200);
            const page = AutomationV3RunListResponseSchema.parse(firstPage.json());
            expect(page.runs.map(run => run.id)).toEqual(["latest-z", "latest-a"]);
            expect(page.runs[0]?.state).toBe("skipped");
            expect(page.nextCursor).toBe("latest-a");
        });
    });

    it("pages Account attention including pre-session failures without per-run history reads, and clears settled attention", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const automation = await db.automation.create({ data: {
            accountId: account.id, name: "One shot", targetType: "new_session",
            templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
        } });
        const otherAutomation = await db.automation.create({ data: {
            accountId: other.id, name: "Private", targetType: "new_session",
            templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
        } });
        const now = new Date("2026-10-02T00:00:00Z");
        const data = { accountId: account.id, automationId: automation.id, originKind: "automation",
            causeKind: "manual" as const, causeOccurredAt: now, scheduledAt: now, dueAt: now, createdAt: now };
        await db.automationRun.createMany({ data: [
            { ...data, id: "attention-z", state: "failed", errorCode: "machine_unavailable" },
            { ...data, id: "attention-y", state: "dispatch_failed" },
            { ...data, id: "attention-x", state: "succeeded", causeKind: "conversation",
                occurrenceKey: createHash("sha256").update("conversation-attention").digest("base64url"), triggerEvidenceEnvelope: '{"t":"plain","v":{}}',
                replyHandoffState: "blocked", replyContextEnvelope: '{"t":"plain","v":{}}',
                replyHandoffActionPluginId: "example.reply", replyHandoffActionLocalId: "deliver",
                replyHandoffTargetMachineId: "machine", replyHandoffTargetMachineInstallationId: "installation",
                replyHandoffTargetMaterializationId: "materialization", replyHandoffId: "delivery" },
            { ...data, id: "attention-normal", state: "succeeded" },
            { ...data, id: "attention-managed", state: "failed", workflowAcceptedSnapshotEnvelope: "private", workflowCustodyState: "settled" },
            { ...data, id: "attention-foreign", accountId: other.id, automationId: otherAutomation.id, state: "failed" },
        ] });
        const events = vi.spyOn(db.automationRunEvent, "findMany");
        const exact = vi.spyOn(db.automationRun, "findFirst");
        // Prisma delegates expose generated functions; explicitly retain the real database read.
        const readPage = db.automationRun.findMany.bind(db.automationRun);
        const pages = vi.spyOn(db.automationRun, "findMany").mockImplementation(readPage);
        try {
            await withAuthenticatedTestApp(automationRoutes, async (app) => {
                const headers = { "x-test-user-id": account.id };
                const first = await app.inject({ method: "GET", url: "/v3/automations/runs?attention=required&limit=2", headers });
                expect(first.statusCode, first.body).toBe(200);
                expect(first.json().runs.map((run: { id: string }) => run.id)).toEqual(["attention-z", "attention-y"]);
                expect(first.json().runs[0]).toMatchObject({ producedSessionId: null, errorCode: "machine_unavailable" });
                expect(first.json().runs[0]).not.toHaveProperty("workflowAcceptedSnapshotEnvelope");
                // The cursor row can leave attention between pages without changing traversal order.
                await db.automationRun.update({ where: { id: "attention-y" }, data: { state: "cancelled", revision: { increment: 1 } } });
                const second = await app.inject({ method: "GET", url: `/v3/automations/runs?attention=required&limit=2&cursor=${encodeURIComponent(first.json().nextCursor)}`, headers });
                expect(second.statusCode, second.body).toBe(200);
                expect(second.json().runs.map((run: { id: string }) => run.id)).toEqual(["attention-x"]);
                expect(second.json().nextCursor).toBeNull();
                await db.automationRun.update({ where: { id: "attention-x" }, data: { replyHandoffState: "accepted", revision: { increment: 1 } } });
                const refreshed = await app.inject({ method: "GET", url: "/v3/automations/runs?attention=required&limit=2", headers });
                expect(refreshed.json().runs.map((run: { id: string }) => run.id)).toEqual(["attention-z"]);
            });
            expect(events).not.toHaveBeenCalled();
            expect(exact).not.toHaveBeenCalled();
            expect(pages).toHaveBeenCalledTimes(3);
        } finally {
            events.mockRestore(); exact.mockRestore(); pages.mockRestore();
        }
    });

    it("reads unchanged 0.2-created templates and schedules through V3 while V2 routes are absent", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        // The pinned bytes come from the actual 0.2 UI writer, not current types.
        const automation = await db.automation.create({ data: {
            accountId: account.id,
            name: "Retained release review",
            targetType: "new_session",
            templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
            templateVersion: 1,
            triggers: { create: {
                kind: "schedule", enabled: true, scheduleKind: "interval", everyMs: 60_000,
            } },
        } });
        await withAuthenticatedTestApp(automationRoutes, async (app) => {
            const headers = { "x-test-user-id": account.id };
            const list = await app.inject({ method: "GET", url: "/v3/automations", headers });
            expect(list.statusCode).toBe(200);
            expect(list.json().automations).toEqual([expect.objectContaining({ id: automation.id })]);
            const detail = await app.inject({ method: "GET", url: `/v3/automations/${automation.id}`, headers });
            expect(detail.statusCode).toBe(200);
            expect(detail.json()).toMatchObject({
                id: automation.id,
                templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
                triggers: [{ kind: "schedule", schedule: { kind: "interval", everyMs: 60_000 } }],
            });
            for (const [method, url] of [
                ["GET", "/v2/automations"], ["POST", "/v2/automations"],
                ["GET", `/v2/automations/${automation.id}`], ["PATCH", `/v2/automations/${automation.id}`],
                ["DELETE", `/v2/automations/${automation.id}`],
                ["POST", `/v2/automations/${automation.id}/pause`],
                ["POST", `/v2/automations/${automation.id}/resume`],
                ["POST", `/v2/automations/${automation.id}/run-now`],
                ["POST", `/v2/automations/${automation.id}/assignments`],
                ["GET", `/v2/automations/${automation.id}/runs`],
                ["GET", "/v2/automations/daemon/assignments"],
                ["POST", "/v2/automations/runs/claim"],
                ["POST", "/v2/automations/runs/run/heartbeat"],
                ["POST", "/v2/automations/runs/run/start"],
                ["POST", "/v2/automations/runs/run/succeed"],
                ["POST", "/v2/automations/runs/run/fail"],
                ["POST", "/v2/automations/runs/run/cancel"],
            ] as const) {
                const response = await app.inject({ method, url, headers });
                expect(response.statusCode, `${method} ${url}`).toBe(404);
            }
        });
        expect((await db.automation.findUniqueOrThrow({ where: { id: automation.id } })).templateCiphertext)
            .toBe(AUTOMATION_TEMPLATE_V02_PLAIN);
    });
    it.each([
        { reading: 'with a limit', limit: 5 },
        { reading: 'without a limit', limit: null },
    ])("relays the Chart crossing $reading only inside the signed active Run and for recipients who can open the Chart", async ({ limit }) => {
        const fixture = await createSharedChartCheckConsentFixture('plain', { harness });
        const { ownerId, automationId, triggerId, chartRef, viewerId } = fixture;
        const revokedViewer = await fixture.createViewer();
        const encryptedViewer = await fixture.createViewer('e2ee');
        for (const recipient of [viewerId, revokedViewer, encryptedViewer]) {
            await fixture.grant(recipient);
            const asked = await fixture.consent(recipient, { kind: 'ask' });
            if (asked.consent.kind !== 'viewer' || !asked.consent.myConsent) throw new Error('Expected an ask to accept');
            await fixture.consent(ownerId, {
                kind: 'answer', decision: 'accept', requestId: asked.consent.myConsent.requestId,
            });
        }
        const askedViewer = await fixture.createViewer();
        await fixture.grant(askedViewer);
        const pending = await fixture.consent(askedViewer, { kind: 'ask' });
        expect(pending.consent).toMatchObject({ kind: 'viewer', myConsent: { state: 'asked' } });
        await fixture.revoke(revokedViewer);
        const point = {
            value: 12, periodStart: Date.parse('2026-12-30T10:00:00Z'), periodEnd: Date.parse('2026-12-30T11:00:00Z'),
        };
        const chart = { points: [{ value: 3, periodStart: point.periodStart - 3_600_000, periodEnd: point.periodStart }, point],
            pointIndex: 1, ...(limit === null ? {} : { limit: { value: limit, side: 'above' as const } }) };
        const crossing = { period: { from: point.periodStart, to: point.periodEnd }, value: point.value, limit, chart };
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const install = async (accountId: string) => {
            const machineId = randomUUID();
            const installationId = randomUUID();
            const keyPair = installationKeyPairFixture();
            await createTrustedMachineInstallation({ accountId, machineId, installationId, keyPair });
            return { machineId, installationId, keyPair };
        };
        const machine = await install(ownerId);
        const otherMachine = await install(outsider.id);
        const token = (accountId: string) => createAccountTokenForTests(accountId, {
            kind: "terminal", authority: "account_automation", signIn: "new",
        });
        const ownerToken = await token(ownerId);
        const otherToken = await token(outsider.id);
        const now = new Date();
        const scheduledFor = now.getTime();
        const run = await db.automationRun.create({ data: {
            accountId: ownerId, linkedAccountId: ownerId, automationId,
            ...encodeAutomationRunCause({ kind: "trigger", triggerKind: "schedule", triggerId: AutomationTriggerIdSchema.parse(triggerId), triggerRevision: 0,
                occurredAt: scheduledFor, evidence: { scheduledFor }, occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId, evidence: { v: 1, kind: "schedule", scheduledFor },
                }) }),
            // The notice route proves claim custody without opening the workflow input.
            workflowAcceptedSnapshotEnvelope: "private",
            state: "running", workflowCustodyState: "pending", attempt: 2, claimedByMachineId: machine.machineId,
            leaseExpiresAt: new Date(now.getTime() + 60_000), scheduledAt: now, dueAt: now,
            assignments: { create: { machineId: machine.machineId, admittedMachineInstallationId: machine.installationId } },
        } });
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const notice = (params: { bearer?: string; installation?: typeof machine; runId?: string;
                attempt?: number; extra?: Record<string, unknown> } = {}) => {
                const installation = params.installation ?? machine;
                const path = `/v3/automations/runs/${params.runId ?? run.id}/shared-chart-check-notice`;
                const payload = { machineId: installation.machineId, attempt: params.attempt ?? 2, kind: "noticed", ...params.extra };
                return app.inject({ method: "POST", url: path, payload, headers: {
                    authorization: `Bearer ${params.bearer ?? ownerToken}`,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        ...installation, path, body: payload, nonce: randomUUID(),
                    }),
                } });
            };
            const injectedTrigger = await notice({ extra: { triggerId: randomUUID() } });
            expect(injectedTrigger.statusCode, injectedTrigger.body).toBe(400);
            const outsiderClaim = await notice({ bearer: otherToken, installation: otherMachine });
            expect(outsiderClaim.statusCode, outsiderClaim.body).toBe(401);
            const differentRun = await notice({ runId: randomUUID() });
            expect(differentRun.statusCode, differentRun.body).toBe(401);
            const unrelatedTrigger = await notice();
            expect(unrelatedTrigger.statusCode, unrelatedTrigger.body).toBe(404);
            await db.automationRun.update({ where: { id: run.id }, data: {
                admittedPresetPlacement: { kind: "none", chartCheckArtifactId: chartRef.artifactId },
            } });
            const priorAttempt = await notice({ attempt: 1 });
            expect(priorAttempt.json()).toEqual({ error: "automation_run_not_found_or_not_claimed" });
            const malformed = await notice({ extra: { crossing: { ...crossing, value: 3 } } });
            expect(malformed.statusCode, malformed.body).toBe(400);
            const foreignContent = await notice({ extra: { crossing: { ...crossing, report: 'private' } } });
            expect(foreignContent.statusCode, foreignContent.body).toBe(400);
            const currentClaim = await notice({ extra: { crossing } });
            expect(currentClaim.statusCode, currentClaim.body).toBe(200);
            const source = { kind: 'host', topic: 'shared_chart_check', event: 'noticed',
                chartRef: { artifactId: chartRef.artifactId }, occurredAtMs: point.periodEnd };
            const plain = await fixture.readNumberNotices(viewerId);
            expect(plain).toEqual([{ body: { v: 1, type: 'update', resolved: false, source, metricCurve: chart }, curve: chart }]);
            const headers = await fixture.readNotices(viewerId);
            const header = headers.find(({ source }) => source.kind === 'host' && source.topic === 'shared_chart_check');
            expect(header).toMatchObject({ title: 'shared_chart_check', source });
            expect(header).not.toHaveProperty('body');
            expect(JSON.stringify(header)).not.toMatch(/your alert|you wanted to know|back to normal/i);
            expect(await fixture.readNotices(askedViewer)).toEqual([]);
            expect(await fixture.readNumberNotices(revokedViewer)).toEqual([]);
            expect(await fixture.readNumberNotices(encryptedViewer)).toEqual([{
                body: { v: 1, type: 'update', resolved: false, source }, curve: undefined,
            }]);
            await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: now } });
            const expired = await notice();
            expect(expired.json()).toEqual({ error: "automation_run_not_found_or_not_claimed" });
        }, { authentication: "real" });
    });
});
