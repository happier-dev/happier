import { randomBytes, randomUUID } from "node:crypto";

import {
    AccountEncryptionMigrateAutomationsInventoryResponseSchema,
    admitAccountWritePolicy,
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    deriveAutomationOccurrenceKeyV1,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
    SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
    type AccountEncryptionMigrateUnsignedRequest,
} from "@happier-dev/protocol";
import { buildHomeViewCheckReachedOccurrenceV1 } from "@happier-dev/protocol/automations/automationOccurrenceV1";
import { openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { AutomationDefinitionCreateRequestSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { sealSessionDataKeyBundleV0 } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, HOSTED_DATA_VIEW_BROKER_REVIEW_CONTENT_KIND,
    HomeViewCheckReachedEvidenceV1Schema, openHomeViewCheckInvestigationV1, sealHomeViewCheckInvestigationV1, startHomeViewCheckResponsePathV1 } from "@happier-dev/protocol/dataViews/homeViewCheckV1";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { ASSIGNMENT_FIX_STARTER_KEY_V1 } from "@happier-dev/protocol/workflows/builtins/examples";
import { formatWorkflowDefinitionRefV1 } from "@happier-dev/protocol/workflows/workflowDefinitionRefV1";
import { sealWorkflowRunAcceptedEnvelopesV1 } from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import tweetnacl from "tweetnacl";
import { expect, it, vi } from "vitest";

import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { registerAccountEncryptionMigrateRoutes } from "@/app/api/routes/account/registerAccountEncryptionMigrateRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { serializeMachineKeyBasis } from "@/app/machines/machineSerialization";
import { resolveAutomationWorkflowAcceptedSnapshot } from "@/app/workflows/workflowRunService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createAccountPqMigrationRecipient, signAccountPqModeConversion } from "@/testkit/accountEncryption";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";

import { buildAccountEncryptionMigrationAutomations } from "../../../../ui/sources/sync/ops/account/buildAccountEncryptionMigrationAutomations";
import { claimAutomationRun } from "./automationClaimService";
import { startHomeViewCheckResponse } from "./automationEventAdmissionService";
import { settleCloudAutomationRun } from "./automationCloudClaimService";
import { createAutomation, createAutomationTrigger, reconcileAutomationDefinition } from "./automationCrudService";
import { failAutomationRunWithoutContentInTx } from "./automationRunSucceeded";

// Native App dependencies use the same test boundaries as the composed Home journey.
vi.mock("expo-router", async () => (await import("../../../../ui/sources/dev/testkit/mocks/router")).createExpoRouterMock().module);
vi.mock("expo-updates", async () => (await import("../../../../ui/sources/dev/testkit/mocks/expoUpdates")).createExpoUpdatesMock());
vi.mock("react-native-unistyles", async () => (await import("../../../../ui/sources/dev/testkit/mocks/unistyles")).createUnistylesMock());
vi.mock("@shopify/react-native-skia", async () => (await import("../../../../ui/sources/dev/testkit/mocks/reactNativeSkia")).createReactNativeSkiaMock());

it.each([
    { name: "admits one Home Workflow Run for a replayed crossing", replay: true, encryptedLateStart: false },
    { name: "switches Account encryption both ways while preserving the Home check link and requiring a reviewed save", replay: false, encryptedLateStart: false },
    { name: "opens the encrypted crossing after rebinding a refused Home response", replay: false, encryptedLateStart: true },
])("$name", async ({ replay, encryptedLateStart }) => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-home-check-migration-", initAuth: false, initEncrypt: true,
        env: {
            HAPPIER_PUBLIC_SERVER_URL: "https://home.happier.example",
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        },
    });
    const app = createAuthenticatedTestApp({ bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    registerAccountEncryptionMigrateRoutes(app);
    registerAutomationV3Routes(app);
    try {
        const fixture = await createAccountPqMigrationRecipient("plain", 61);
        const accountId = fixture.id;
        const homeId = fixture.enrollment.binding.homeId;
        const recipient = projectVerifiedOtherResourceRecipientV1(fixture.enrollment.binding);
        const contentKey = tweetnacl.box.keyPair();
        const identity = { contentPublicKey: contentKey.publicKey, contentPublicKeySig: signAccountContentKeyBindingV1({
            accountSigningSecretKey: fixture.signing.secretKey, contentPublicKey: contentKey.publicKey,
        }) };
        const owner = { ...fixture, identity };
        await db.account.update({ where: { id: accountId }, data: identity });
        const material = { type: "dataKey" as const, machineKey: contentKey.secretKey, contentRoot: deriveAccountContentRootV2(fixture.recoverySecret) };
        const targetCredentials = { token: "test-token", encryption: { machineKey: encodeBase64(material.machineKey),
            publicKey: encodeBase64(contentKey.publicKey), contentRoot: encodeBase64(material.contentRoot) } };
        const authentication = { authenticationAuthority: "present_user" } as const;

        const view = await db.dataView.create({ data: {
            accountId, viewArtifactId: randomUUID(), sourceKind: "broker_delivery", sourceRef: {}, revision: 1,
            hostedSourceCiphertext: Buffer.alloc(0), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const checkId = randomUUID();
        const checkTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const schedule = { kind: "interval", scheduleExpr: null, everyMs: 900_000, timezone: null } as const;
        const cloudDataView = { dataViewId: view.id, revision: view.revision };
        const answerKey = randomBytes(32);
        function reviewBrokerDelivery(encrypted = false) {
            const brokerDelivery = {
                brokerId: "schedule-broker",
                permission: { permissionId: randomUUID(), permissionDigest: encodeBase64(new Uint8Array(32).fill(17), "base64url") },
                input: { sealedOperand: { keyId: "broker-key", ciphertext: "YQ" } },
            };
            const payload = {
                automationId: checkId, triggerId: checkTriggerId, artifactId: view.viewArtifactId, permission: brokerDelivery.permission,
                readingGrants: encrypted ? { [brokerDelivery.permission.permissionId]: {
                    answerKey: encodeBase64(answerKey, "base64url"), brokerId: brokerDelivery.brokerId, homeId, triggerRevision: 3,
                } } : {},
            };
            const brokerDeliveryReview = JSON.stringify(encrypted ? { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                kind: HOSTED_DATA_VIEW_BROKER_REVIEW_CONTENT_KIND, material, payload, randomBytes,
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
            }) } : { t: "plain", v: payload });
            return { brokerDelivery, brokerDeliveryReview };
        }
        const observationOnly = { kind: "observationOnly", templateVersion: 1, ...reviewBrokerDelivery() } as const;
        await createAutomation({ accountId, authentication, input: AutomationDefinitionCreateRequestSchema.parse({
            automationId: checkId, name: "Home check", enabled: true, cloudDataView, assignments: [], observationOnly,
            triggers: [{ triggerId: checkTriggerId, trigger: { kind: "schedule", enabled: true, schedule } }],
        }) });

        const machineMetadata = { host: "worker", platform: "linux", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" };
        const machineId = randomUUID();
        const machineWhere = { accountId_id: { accountId, id: machineId } };
        await db.machine.create({ data: {
            id: machineId, accountId, active: true, metadata: encodePlainMachineStoredContent(machineMetadata),
            dataEncryptionKey: Buffer.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
        } });
        const homeViewCheck = { automationId: checkId, triggerId: checkTriggerId, viewId: view.viewArtifactId, viewRevision: view.revision };
        const workflowRecipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Look into the Home check" });
        if (workflowRecipe.workflow.t !== "plain") throw new Error("Missing Workflow definition");
        const definition = { ...workflowRecipe.workflow.v, inlineDefinition: {
            ...workflowRecipe.workflow.v.inlineDefinition, homeViewCheck: {
                automationId: checkId, triggerId: checkTriggerId, granularity: "day",
                viewRef: { artifactId: view.viewArtifactId, revision: { headerVersion: 1, bodyVersion: view.revision } },
            },
        } };
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ ...workflowRecipe, workflow: { t: "plain", v: definition } });
        if (recipe.kind !== "available") throw new Error("Missing Workflow recipe");
        const workflow = await db.automation.create({ data: {
            accountId, name: "Look into the Home check", templateCiphertext: recipe.serialized, templateVersion: 1,
            workflowDefinitionId: formatWorkflowDefinitionRefV1({ kind: "builtin", id: ASSIGNMENT_FIX_STARTER_KEY_V1 }),
            assignments: { create: { machineId, enabled: true } },
        } });
        const companionTriggerId = randomUUID();
        await createAutomationTrigger({ accountId, authentication, automationId: workflow.id, triggerId: companionTriggerId,
            trigger: { kind: "pluginEvent", enabled: true, eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, sourceContractVersion: 1,
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(randomUUID()), observationTransport: { kind: "checkpointedPull" },
                homeViewCheck },
        });
        const companionWhere = { id: companionTriggerId };
        const locator = JSON.stringify({ homeViewCheck });
        expect(await db.automationTrigger.findUniqueOrThrow({ where: companionWhere })).toMatchObject({ definitionEnvelope: locator });

        const workerId = randomUUID();
        const due = Date.now() - 10_000;
        async function deliverCrossing(ordinal: number, at = due - 1000 + ordinal, reviewed?: ReturnType<typeof reviewBrokerDelivery>) {
            const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: checkTriggerId } });
            const scheduledAt = new Date(due + ordinal);
            const { id } = await db.automationRun.create({ data: {
                accountId, linkedAccountId: accountId, automationId: checkId, cloudJobKind: "data_view_run",
                cloudDataViewId: view.id, cloudDataViewRevision: view.revision, triggerId: checkTriggerId,
                causeTriggerRevision: trigger.revision, causeKind: "trigger", causeTriggerKind: "schedule",
                causeOccurredAt: scheduledAt, causeScheduledFor: scheduledAt, scheduledAt, dueAt: scheduledAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: checkTriggerId,
                    evidence: { v: 1, kind: "schedule", scheduledFor: scheduledAt.getTime() } }),
                state: "running", startedAt: scheduledAt, claimedByWorkerId: workerId, attempt: 1,
                leaseExpiresAt: new Date(Date.now() + 60_000),
            } });
            const plain = { at: at, evidence: { t: 'plain' as const, v: { period: { from: at - 1000, to: at }, value: 4, limit: 5, chart: { points: [{ periodStart: at - 1000, periodEnd: at, value: 4 }], pointIndex: 0 } } } };
            const current = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { encryptionMode: true } });
            const scope = { ...homeViewCheck, at, reached: true };
            const permissionId = reviewed?.brokerDelivery.permission.permissionId;
            const brokerAnswer = permissionId && sealHomeViewCheckInvestigationV1(plain.evidence.v, permissionId, scope.viewRevision, answerKey, randomBytes);
            const investigation = reviewed && permissionId && brokerAnswer ? {
                ...brokerAnswer, evidence: { ...brokerAnswer.evidence, key: { kind: 'broker_review' as const, permissionId,
                    reviewCiphertext: JSON.parse(reviewed.brokerDeliveryReview).c } },
            } : current.encryptionMode === 'plain' ? plain : { at, evidence: {
                t: 'encrypted' as const, key: { kind: 'account' as const },
                c: sealAccountScopedBlobCiphertext({ kind: 'automation_trigger_evidence', material,
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    payload: { scope, crossing: plain.evidence.v }, randomBytes }),
            } };
            expect(await settleCloudAutomationRun({ runId: id, workerId, attempt: 1, investigation,
                outcome: { kind: "succeeded", alertObservation: { conditionFingerprint: "alert-condition",
                    signal: "active", lastDeliveredAt: null, lastObservedPeriodTo: at } },
            })).toBe(true);
        }
        const readLinkedRuns = () => db.automationRun.findMany({ where: { automationId: workflow.id },
            select: { id: true, state: true, triggerEvidenceEnvelope: true }, orderBy: { createdAt: "asc" } });

        await deliverCrossing(1);
        const { run, accountCurrentness } = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent" });
        if (!run?.executionInputEnvelope || !run.triggerEvidenceEnvelope || !accountCurrentness) throw new Error("Missing admitted Home Workflow Run");
        const [linked] = await readLinkedRuns();
        expect(linked).toMatchObject({ id: run.id, state: "claimed" });
        if (replay) {
            await deliverCrossing(2, due - 1000 + 1);
            expect(await readLinkedRuns()).toEqual([linked]);
            return;
        }
        const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: definition.inlineDefinition,
            context: { source: { kind: "automation", automationId: workflow.id }, inputs: {},
                machineId, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
                authorization: { principal: { kind: "host" } } },
        });
        await resolveAutomationWorkflowAcceptedSnapshot({
            accountId, runId: run.id, automationId: workflow.id, machineId,
            expectedAttempt: run.attempt, expectedRevision: run.revision, accountCurrentness,
            definitionEnvelope: run.executionInputEnvelope,
            ...sealWorkflowRunAcceptedEnvelopesV1({ mode: "plain", accountId, runId: run.id, acceptedSnapshot }),
        });
        await expect(inTx(tx => failAutomationRunWithoutContentInTx({
            tx, accountId, runId: run.id, previousState: "claimed", where: {},
            settleWorkflowCustody: true, errorCode: "fixture_run_failed", now: new Date(),
        }))).resolves.toMatchObject({ changed: true });
        let finished = { id: run.id, state: "failed", triggerEvidenceEnvelope: run.triggerEvidenceEnvelope };

        await db.machine.update({ where: machineWhere, data: { active: false } });
        const machineDataKey = tweetnacl.randomBytes(32);
        const machineKey = await sealAccountRecipientDataKey({
            purpose: "machine", recipient: { kind: "other", recipient }, dataKey: machineDataKey, randomBytes: tweetnacl.randomBytes,
        });
        const encryptedMetadata = encodeBase64(await sealSessionDataKeyBundleV0(machineMetadata, machineDataKey));
        const headers = { "x-test-user-id": accountId,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1({ v: 1, protocolVersion: 4 }) };
        const refusedAt = due - 1000;
        const companion = await db.automationTrigger.findUniqueOrThrow({ where: companionWhere });
        const responseRef = { automationId: workflow.id, triggerId: AutomationTriggerIdSchema.parse(companion.id) };
        const { occurrenceKey } = buildHomeViewCheckReachedOccurrenceV1({
            source: homeViewCheck, at: refusedAt, triggerId: responseRef.triggerId, sourceSelectorId: companion.sourceSelectorId!,
        });
        const startRefusedCrossing = () => app.inject({ method: "POST", headers,
            url: startHomeViewCheckResponsePathV1(responseRef), payload: { at: refusedAt, occurrenceKey } });
        if (!encryptedLateStart) {
            const where = { automationId: workflow.id, machineId };
            await db.automationAssignment.updateMany({ where, data: { enabled: false } });
            await deliverCrossing(0, refusedAt);
            await db.automationAssignment.updateMany({ where, data: { enabled: true } });
            const refused = await db.automationTriggerDisposition.findFirstOrThrow({
                where: { triggerId: responseRef.triggerId, reasonCode: "noEnabledAssignment" },
            });
            expect(refused.missedIssueEvidenceEnvelope).toBeTruthy();
            await db.automationTriggerDisposition.update({ where: { id: refused.id },
                data: { missedIssueEvidenceEnvelope: "unreadable" } });
            expect.soft((await startRefusedCrossing()).statusCode, "Unreadable crossing").toBe(404);
            await db.automationTriggerDisposition.update({ where: { id: refused.id },
                data: { missedIssueEvidenceEnvelope: refused.missedIssueEvidenceEnvelope } });
        }
        for (const [ordinal, toMode] of ([[2, "e2ee"], [3, "plain"]] as const).slice(0, encryptedLateStart ? 1 : 2)) {
            const response = await app.inject({ method: "GET", headers,
                url: `/v1/account/encryption/migrate/automations/inventory?toMode=${toMode}` });
            expect(response.statusCode, response.body).toBe(200);
            const inventory = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(response.json());
            expect(inventory.templates.find(item => item.automationId === workflow.id)).toMatchObject({ triggerDefinitionEnvelopes: [] });
            const retained = inventory.finishedRuns?.items ?? [];
            expect([...inventory.runs, ...retained]).toEqual(expect.arrayContaining([
                expect.objectContaining({ runId: run.id, triggerEvidenceEnvelope: finished.triggerEvidenceEnvelope }),
            ]));
            const source = await db.account.findUniqueOrThrow({ where: { id: accountId } });
            const encryptedWritePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: source.accountScopedWriteV2At?.getTime() ?? null });
            const converted = await buildAccountEncryptionMigrationAutomations({
                accountId, fromMode: toMode === "e2ee" ? "plain" : "e2ee", toMode,
                sourceStorage: toMode === "e2ee" ? { mode: "plain", material: null, writePolicy: admitAccountWritePolicy({ mode: "plain" }) }
                    : { mode: "e2ee", material, writePolicy: encryptedWritePolicy },
                sourceCredentials: targetCredentials, targetCredentials: toMode === "e2ee" ? targetCredentials : null,
                targetWritePolicy: encryptedWritePolicy, targetAccountRecipient: toMode === "e2ee" ? recipient : undefined,
                targetRecipientHomeId: homeId,
                plainBrokerReviewAuthority: { accountId, homeId, credentials: targetCredentials, isCurrent: () => true },
                inventory: { ...inventory, runs: [...inventory.runs, ...retained] },
            });
            if (converted.action !== "migrate") throw new Error("Missing App migration directive");
            expect(converted.templates.find(item => item.automationId === workflow.id)).toMatchObject({ triggerDefinitionEnvelopes: [] });
            const machineBasis = serializeMachineKeyBasis(await db.machine.findUniqueOrThrow({ where: machineWhere }));
            const { signingKeyFingerprint, contentKeyFingerprint } = deriveAccountEncryptionMigrationKeyFingerprints(source);
            const empty = { action: "assert_empty" } as const;
            const unsigned = {
                toMode, expectedAccountVersion: source.seq, expectedSettingsVersion: source.settingsVersion,
                expectedSigningKeyFingerprint: signingKeyFingerprint, expectedContentKeyFingerprint: contentKeyFingerprint,
                settingsContent: null, artifacts: empty, sessions: empty, connectedServices: empty, todos: empty,
                reviewComments: empty, sessionOrganization: empty, pets: empty,
                automations: { ...converted, retainedFinishedRuns: { afterRunId: retained.at(-1)?.runId ?? null, count: 0 } },
                machines: { action: "migrate", items: [{
                    machineId, expectedDataEncryptionKey: machineBasis.dataEncryptionKey, expectedMetadataVersion: machineBasis.metadataVersion,
                    expectedDaemonStateVersion: machineBasis.daemonStateVersion, daemonState: null,
                    metadata: toMode === "plain" ? encodePlainMachineStoredContent(machineMetadata) : encryptedMetadata,
                    dataEncryptionKey: toMode === "plain" ? MACHINE_PLAIN_DATA_KEY_MARKER : machineKey.encryptedDataKey,
                    contentPublicKeyFingerprint: toMode === "plain" ? null : machineKey.recipientContentPublicKeyFingerprint,
                }] },
            } satisfies AccountEncryptionMigrateUnsignedRequest;
            if (toMode === "plain") {
                const modified = structuredClone(unsigned);
                const row = modified.automations.runs.find(item => item.runId === run.id);
                if (!row?.triggerEvidenceEnvelope) throw new Error("Missing converted crossing");
                const envelope = JSON.parse(row.triggerEvidenceEnvelope);
                envelope.v.payload.viewRevision += 1;
                row.triggerEvidenceEnvelope = JSON.stringify(envelope);
                const rejected = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate", headers, payload: modified });
                expect(rejected.statusCode, rejected.body).toBe(400);
                expect(rejected.json()).toMatchObject({ error: "invalid-params" });
            }
            const payload = toMode === "e2ee" ? await signAccountPqModeConversion(unsigned, owner) : unsigned;
            const migrated = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate", headers, payload });
            expect(migrated.statusCode, `Switch to ${toMode}: ${migrated.body}`).toBe(200);
            if (!encryptedLateStart && toMode === "e2ee") {
                expect.soft((await startRefusedCrossing()).statusCode, "Crossing cleared by the Account switch").toBe(404);
            }
            await expect(db.account.findUniqueOrThrow({ where: { id: accountId } })).resolves.toMatchObject({ encryptionMode: toMode });
            await expect(db.automationTrigger.findUniqueOrThrow({ where: companionWhere })).resolves.toMatchObject({ definitionEnvelope: locator });

            const convertedRun = (await readLinkedRuns())[0]!;
            const evidence = JSON.parse(convertedRun.triggerEvidenceEnvelope!);
            expect(evidence.v.homeViewCheck.evidence.t).toBe(toMode === 'e2ee' ? 'encrypted' : 'plain');
            if (toMode === 'plain') expect(evidence.v.homeViewCheck.evidence.v).toMatchObject({ value: 4, limit: 5 });
            expect(convertedRun).toEqual({ ...finished, triggerEvidenceEnvelope: convertedRun.triggerEvidenceEnvelope });
            finished = convertedRun;
            await db.machine.update({ where: machineWhere, data: { active: true } });
            await deliverCrossing(ordinal);
            expect(await readLinkedRuns()).toEqual([finished]);
            await db.machine.update({ where: machineWhere, data: { active: false } });
        }

        await db.machine.update({ where: machineWhere, data: { active: true } });
        const saved = await db.automation.findUniqueOrThrow({ where: { id: checkId } });
        const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: checkTriggerId } });
        const reviewed = reviewBrokerDelivery(encryptedLateStart);
        await reconcileAutomationDefinition({ accountId, authentication, automationId: checkId, input: {
            expectedTemplateVersion: saved.templateVersion, name: "Home check", description: null, enabled: true,
            cloudDataView, assignments: [], removedTriggers: [],
            observationOnly: { ...observationOnly, ...reviewed, templateVersion: saved.templateVersion + 1 },
            triggers: [{ kind: "existing", triggerId: checkTriggerId, expectedRevision: trigger.revision,
                enabled: true, trigger: { kind: "schedule", schedule, advanceRevision: true } }],
        } });
        if (encryptedLateStart) {
            await db.artifact.create({ data: { id: view.viewArtifactId, accountId, header: Buffer.alloc(0),
                body: Buffer.alloc(0), dataEncryptionKey: Buffer.alloc(0), headerVersion: 1, bodyVersion: 2 } });
            const at = due - 1000 + 4;
            const companion = await db.automationTrigger.findUniqueOrThrow({ where: companionWhere });
            const triggerId = AutomationTriggerIdSchema.parse(companion.id);
            const { occurrenceKey } = buildHomeViewCheckReachedOccurrenceV1({ source: homeViewCheck, at,
                triggerId, sourceSelectorId: companion.sourceSelectorId! });
            const where = { automationId: workflow.id, machineId };
            await db.automationAssignment.updateMany({ where, data: { enabled: false } });
            await deliverCrossing(4, at, reviewed);
            expect(await readLinkedRuns()).toEqual([finished]);
            await expect(db.automationTriggerDisposition.findFirst({ where: { triggerId, reasonCode: "noEnabledAssignment" } }))
                .resolves.toMatchObject({ runId: null });
            await db.automationAssignment.updateMany({ where, data: { enabled: true } });
            await db.dataView.update({ where: { id: view.id }, data: { revision: 2 } });
            await db.automationTrigger.update({ where: companionWhere, data: {
                definitionEnvelope: JSON.stringify({ homeViewCheck: { ...homeViewCheck, viewRevision: 2 } }),
            } });
            const result = await startHomeViewCheckResponse({ accountId,
                authentication: { authority: "present_user", env: {}, authenticationEvidence: undefined }, trigger: { automationId: workflow.id, triggerId },
                input: { at, occurrenceKey } });
            if (result?.kind !== "run") throw new Error(JSON.stringify(result));
            const reopened = await db.automationRun.findUniqueOrThrow({ where: { id: result.runId } });
            const retained = JSON.parse(reopened.triggerEvidenceEnvelope!).v;
            const scope = HomeViewCheckReachedEvidenceV1Schema.parse(retained.payload);
            const crossing = await openHomeViewCheckInvestigationV1(retained.homeViewCheck, { ...scope, homeId }, async (kind, ciphertext) => {
                const opened = openAccountScopedBlobCiphertext({ kind, ciphertext, material });
                return opened?.value ?? null;
            });
            expect(crossing).toMatchObject({ period: { from: at - 1000, to: at }, value: 4, limit: 5 });
            expect(scope.viewRevision).toBe(view.revision);
            return;
        }
        await deliverCrossing(4);
        expect(await readLinkedRuns()).toEqual([finished, expect.objectContaining({ state: "queued" })]);
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);
