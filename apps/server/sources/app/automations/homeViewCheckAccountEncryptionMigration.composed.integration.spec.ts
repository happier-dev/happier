import { randomBytes, randomUUID } from "node:crypto";

import {
    AccountEncryptionMigrateAutomationsInventoryResponseSchema,
    admitAccountWritePolicy,
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    deriveAutomationOccurrenceKeyV1,
    parseAutomationObservationOnlyDefinitionV1,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
    SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
    type AccountEncryptionMigrateUnsignedRequest,
} from "@happier-dev/protocol";
import { buildHomeViewCheckReachedOccurrenceV1 } from "@happier-dev/protocol/automations/automationOccurrenceV1";
import { createBrokerSignerChangeSigningInputV1, type BrokerSignerChangeV1 } from "@happier-dev/protocol/broker/brokerJobV1";
import {
    ACCOUNT_RECOVERY_ROTATION_PATH_V1,
    AccountRecoveryRotationResponseV1Schema,
    computeAccountRecoveryHistoryDigestV1,
    createAccountRecoveryRotationContinuationV1,
    createAccountRecoveryRotationPossessionSigningInputV1,
    type AccountRecoveryRotationFactsV1,
} from "@happier-dev/protocol/auth/accountRecoveryRotation";
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema } from "@happier-dev/protocol/auth/keyChallenge";
import { sealAccountRecoveryHistoryV1 } from "@happier-dev/protocol/auth/recoveryHistoryV1";
import { deriveAccountXWingSeedV1 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol";
import { AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { RPC_METHODS } from "@happier-dev/protocol/rpc/methods";
import { SOCKET_RPC_EVENTS } from "@happier-dev/protocol/socketRpc";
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

import { registerHostedDataViewRoutes } from "@/app/api/routes/automations/registerHostedDataViewRoutes";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { auth } from "@/app/auth/auth";
import { resolveMachineAdmissionsInTx } from "@/app/machines/machineAccess";
import { admitDueAutomationScheduleTriggerTx } from "./automationRunQueueService";
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, AccountSignInForOtherComputerOutputSchema } from "@happier-dev/protocol/auth/accountSignIns";
import { AccountSettingsSchema } from "@happier-dev/protocol";
import { prepareAutomationKeptStartGrantV1 } from "@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1";
import { registerAccountSignInRoutes } from "@/app/api/routes/auth/registerAccountSignInRoutes";
import { registerKeyChallengeAuthRoute } from "@/app/api/routes/auth/registerKeyChallengeAuthRoute";
import { readWorkflowRunRecipientCensusInTx } from "@/app/workflows/workflowRunAccess";
import { registerAccountProfileRoute } from "@/app/api/routes/account/registerAccountProfileRoute";
import { setEligibleMachineAccessGrantInTx } from "@/testkit/machineAccessGrant.testkit";
import { readHeldStartRenewalV1 } from "@happier-dev/protocol/workflows/armedWorkflowCopyV1";
import { registerProjectAccountRowRoutes } from "@/app/api/routes/projects/registerProjectAccountRowRoutes";
import { registerConnectedAccountConfigurationRowsRoutes } from "@/app/account/connectedAccounts/registerConfigurationRowsRoutes";
import { registerAuthoringMemoryRoutes } from "@/app/api/routes/account/registerAuthoringMemoryRoutes";
import { registerAccountSettingsRoutes } from "@/app/api/routes/account/registerAccountSettingsRoutes";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { registerAutomationActionIndexRoutes } from "@/app/api/routes/automations/registerAutomationActionIndexRoutes";
import { accountEncryptionCurrentnessSelect, projectAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountEncryptionCurrentness";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { registerAccountEncryptionMigrateRoutes } from "@/app/api/routes/account/registerAccountEncryptionMigrateRoutes";
import { createArtifact, updateArtifact } from "@/app/artifacts/artifactWriteService";
import { publishHostedDataView } from "@/app/dataViews/hostedDataViewPublication";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { serializeMachineKeyBasis } from "@/app/machines/machineSerialization";
import { recordWorkflowRequesterCustodyUnavailable, resolveAutomationWorkflowAcceptedSnapshot } from "@/app/workflows/workflowRunService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createAccountPqMigrationRecipient, signAccountPqModeConversion } from "@/testkit/accountEncryption";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";

import type { AuthCredentials } from "../../../../ui/sources/auth/storage/tokenStorage";
import type { ServerAccountScopeLifetime } from "../../../../ui/sources/sync/domains/scope/serverAccountScope";
import { installRealActionExecutorModuleLoader } from "../../../../ui/sources/dev/testkit/harness/actionHomesHttpHarness";
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } from "../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness";
import { buildAccountEncryptionMigrationAutomations } from "../../../../ui/sources/sync/ops/account/buildAccountEncryptionMigrationAutomations";
import { runAutomationScheduleWorkerPass } from "./automationScheduleWorker";
import { claimNextCloudAutomationRun, readHostedDataViewDeliveryForClaim, settleCloudAutomationRun, startCloudAutomationRun } from "./automationCloudClaimService";
import { claimAutomationRun } from "./automationClaimService";
import { startHomeViewCheckResponse } from "./automationEventAdmissionService";
import { createAutomation, createAutomationTrigger, reconcileAutomationDefinition } from "./automationCrudService";
import { prepareAutomationKeptStartGrantInTx } from "./automationKeptStart";
import { failAutomationRunWithoutContentInTx } from "./automationRunSucceeded";

// Native App dependencies use the same test boundaries as the composed Home journey.
vi.mock("socket.io-client", async importOriginal =>
    (await import("../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness")).createSocketIoClientBoundary(importOriginal));
vi.mock("react-native", async () => (await import("../../../../ui/sources/dev/testkit/mocks/reactNative")).createReactNativeWebMock());
vi.mock("../../../../ui/sources/modal", async () => (await import("../../../../ui/sources/dev/testkit/mocks/modal")).createModalModuleMock().module);
vi.mock("expo-router", async () => (await import("../../../../ui/sources/dev/testkit/mocks/router")).createExpoRouterMock().module);
vi.mock("expo-updates", async () => (await import("../../../../ui/sources/dev/testkit/mocks/expoUpdates")).createExpoUpdatesMock());
vi.mock("react-native-unistyles", async () => (await import("../../../../ui/sources/dev/testkit/mocks/unistyles")).createUnistylesMock());
vi.mock("@shopify/react-native-skia", async () => (await import("../../../../ui/sources/dev/testkit/mocks/reactNativeSkia")).createReactNativeSkiaMock());

it.each([
    { name: "admits one Home Workflow Run for a replayed crossing", replay: true, encryptedLateStart: false, recovery: false },
    { name: "switches Account encryption both ways while preserving the Home check link and requiring a reviewed save", replay: false, encryptedLateStart: false, recovery: false },
    { name: "opens the encrypted crossing after rebinding a refused Home response", replay: false, encryptedLateStart: true, recovery: false },
    { name: "rotates the recovery key with a kept check and a paused check on the same View", replay: false, encryptedLateStart: false, recovery: true },
])("$name", async ({ replay, encryptedLateStart, recovery }) => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-home-check-migration-", initAuth: recovery, initEncrypt: true,
        env: {
            HAPPIER_PUBLIC_SERVER_URL: "https://home.happier.example",
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            ...(recovery ? { HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "1", AUTH_REQUIRED_LOGIN_PROVIDERS: "" } : {}),
        },
    });
    const app = createAuthenticatedTestApp({ bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    registerAccountEncryptionMigrateRoutes(app);
    registerAutomationV3Routes(app);
    const rotationApp = recovery ? createAuthenticatedTestApp({ authentication: "real" }) : undefined;
    if (rotationApp) {
        registerAccountEncryptionRoutes(rotationApp);
        registerAccountSignInRoutes(rotationApp);
        registerAccountSettingsRoutes(rotationApp);
        registerProjectAccountRowRoutes(rotationApp);
        registerAuthoringMemoryRoutes(rotationApp);
        registerConnectedAccountConfigurationRowsRoutes(rotationApp);
        registerWorkflowRunStorageRoutes(rotationApp);
        registerAutomationActionIndexRoutes(rotationApp);
        machinesRoutes(rotationApp);
        featuresRoutes(rotationApp);
        registerKeyChallengeAuthRoute(rotationApp);
        registerAccountProfileRoute(rotationApp);
        registerAutomationV3Routes(rotationApp);
    }
    registerHostedDataViewRoutes(app);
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

        const artifactHeader = { kind: "data-view.v1", title: "Product Analytics" };
        const artifactBody = { body: { operation: "trend", input: { metric: "pageviews" } } };
        const plainHeader = encodePlainArtifactStoredContent(artifactHeader);
        const plainBody = encodePlainArtifactStoredContent(artifactBody);
        const artifact = await createArtifact({
            actorUserId: accountId, artifactId: randomUUID(),
            header: decodeBase64(plainHeader), body: decodeBase64(plainBody),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!artifact.ok) throw new Error(artifact.error);
        const publication = await publishHostedDataView({
            actorAccountId: accountId, id: randomUUID(), viewArtifactId: artifact.artifact.id,
            viewRevision: artifact.artifact.bodyVersion, source: { kind: "broker_delivery" },
        });
        if (!publication.ok) throw new Error(publication.code);
        const view = await db.dataView.findUniqueOrThrow({ where: { id: publication.id } });
        const artifactDataKey = randomBytes(32);
        const artifactKey = await sealAccountRecipientDataKey({
            purpose: "artifact", recipient: { kind: "other", recipient }, dataKey: artifactDataKey, randomBytes,
        });
        const checkId = randomUUID();
        const checkTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const schedule = { kind: "interval", scheduleExpr: null, everyMs: 900_000, timezone: null } as const;
        const cloudDataView = { dataViewId: view.id, revision: view.revision };
        const answerKey = randomBytes(32);
        const keptId = randomUUID();
        const keptTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
        function reviewBrokerDelivery(encrypted = false, triggerRevision = 0, keep = false) {
            const brokerDelivery = {
                brokerId: "schedule-broker",
                permission: { permissionId: randomUUID(), permissionDigest: encodeBase64(new Uint8Array(32).fill(keep ? 18 : 17), "base64url") },
                input: { sealedOperand: { keyId: "broker-key", ciphertext: "YQ" } },
            };
            const payload = {
                automationId: keep ? keptId : checkId, triggerId: keep ? keptTriggerId : checkTriggerId, artifactId: view.viewArtifactId, permission: brokerDelivery.permission,
                readingGrants: { [brokerDelivery.permission.permissionId]: {
                    answerKey: encodeBase64(answerKey, "base64url"), brokerId: brokerDelivery.brokerId, homeId, triggerRevision,
                } },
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

        const machineMetadata = { host: "worker", platform: "linux", happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" };
        const machineId = randomUUID();
        const machineWhere = { accountId_id: { accountId, id: machineId } };
        await db.machine.create({ data: {
            id: machineId, accountId, active: true, metadata: encodePlainMachineStoredContent(machineMetadata),
            dataEncryptionKey: Buffer.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
        } });
        const keptObservation = { kind: "observationOnly", templateVersion: 1, ...reviewBrokerDelivery(false, 0, true) } as const;
        await createAutomation({ accountId, authentication, input: {
            automationId: keptId, name: "Kept Home check", enabled: true, cloudDataView, assignments: [], observationOnly: keptObservation,
            triggers: [{ triggerId: keptTriggerId, trigger: { kind: "schedule", enabled: true, schedule } }],
        } });
        const keptPermission = keptObservation.brokerDelivery.permission;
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
        const plainSignerSeed = new Uint8Array(32).fill(60);
        const plainSigningKey = encodeBase64(await deriveAccountMlDsa65PublicKey(plainSignerSeed), "base64url");
        const encryptedSignerSeed = deriveAccountSigningSeedV2(fixture.recoverySecret);
        const encryptedSigningKey = encodeBase64(await deriveAccountMlDsa65PublicKey(encryptedSignerSeed), "base64url");
        const readReview = () => app.inject({ method: "GET", headers, url: `/v3/automations/${checkId}?dataViewReview=1` });
        for (const [ordinal, toMode] of ([[2, "e2ee"], [3, "plain"]] as const).slice(0, encryptedLateStart || recovery ? 1 : 2)) {
            const active = await db.automation.findUniqueOrThrow({ where: { id: checkId } });
            const dueTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: checkTriggerId } });
            expect(active.enabled).toBe(true);
            expect(dueTrigger.enabled).toBe(true);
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
            const artifactHead = await db.artifact.findUniqueOrThrow({ where: { id: view.viewArtifactId } });
            const statement: BrokerSignerChangeV1 = {
                v: 1, brokerId: observationOnly.brokerDelivery.brokerId, homeId, accountId,
                signingPublicKey: toMode === "e2ee" ? plainSigningKey : encryptedSigningKey,
                nextSigningPublicKey: toMode === "e2ee" ? encryptedSigningKey : plainSigningKey,
                confirmed: [keptPermission.permissionDigest,
                    ...(recovery ? [observationOnly.brokerDelivery.permission.permissionDigest] : [])], issuedAt: Date.now(),
            };
            const unsigned = {
                brokerSignerChange: { statement, confirmations: [], signature: encodeBase64(await signAccountMlDsa65(
                    createBrokerSignerChangeSigningInputV1(statement),
                    toMode === "e2ee" ? plainSignerSeed : encryptedSignerSeed, randomBytes,
                ), "base64url") },
                toMode, expectedAccountVersion: source.seq, expectedSettingsVersion: source.settingsVersion,
                expectedSigningKeyFingerprint: signingKeyFingerprint, expectedContentKeyFingerprint: contentKeyFingerprint,
                settingsContent: null, sessions: empty, connectedServices: empty, todos: empty,
                artifacts: { action: "migrate", items: [{
                    artifactId: artifactHead.id, expectedHeaderVersion: artifactHead.headerVersion,
                    expectedBodyVersion: artifactHead.bodyVersion, expectedDataEncryptionKey: encodeBase64(artifactHead.dataEncryptionKey),
                    dataEncryptionKey: toMode === "plain" ? ARTIFACT_PLAIN_DATA_KEY_MARKER : artifactKey.encryptedDataKey,
                    header: toMode === "plain" ? plainHeader : encodeBase64(await sealSessionDataKeyBundleV0(artifactHeader, artifactDataKey)),
                    body: toMode === "plain" ? plainBody : encodeBase64(await sealSessionDataKeyBundleV0(artifactBody, artifactDataKey)),
                    recipientKeyEnvelopes: [], revisions: [], blobs: [],
                }] },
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
            if (rotationApp) {
                expect((await readReview()).json()).toMatchObject({ enabled: true });
                const ed25519Pk = fixture.enrollment.binding.ed25519Pk;
                const locator = decodeBase64(ed25519Pk, "base64url");
                const signIn = async (signingSeed: Uint8Array): Promise<string> => {
                    const issue = await rotationApp.inject({ method: "POST", url: "/v1/auth/challenge", payload: { expectedAccountId: accountId } });
                    expect(issue.statusCode, issue.body).toBe(200);
                    const loginChallenge = KeyChallengeV2IssueResponseSchema.parse(issue.json());
                    const login = await rotationApp.inject({ method: "POST", url: "/v1/auth", payload: {
                        publicKey: encodeBase64(locator), challengeId: loginChallenge.challengeId, proofSuite: "ml-dsa-65",
                        expectedAccountId: accountId, requireExistingAccount: true,
                        signature: encodeBase64(await signAccountMlDsa65(createKeyChallengeProofSigningInputV3({
                            proofSuite: "ml-dsa-65", purpose: "account", credentialKind: "account", locator,
                            challenge: { ...loginChallenge, expectedAccountId: accountId, requireExistingAccount: true },
                        }), signingSeed, randomBytes)),
                    } });
                    expect(login.statusCode, login.body).toBe(200);
                    return AccountSignInForOtherComputerOutputSchema.parse({ token: login.json().token }).token;
                };
                const token = await signIn(encryptedSignerSeed);
                const rotate = (payload: object) => rotationApp.inject({ method: "POST", headers: { authorization: `Bearer ${token}` },
                    url: ACCOUNT_RECOVERY_ROTATION_PATH_V1, payload });
                const other = await db.account.create({ data: { encryptionMode: "plain" } });
                const createHost = (installationId: string) => db.machine.create({ data: {
                    id: randomUUID(), accountId: other.id, installationId, active: true,
                    metadata: encodePlainMachineStoredContent(machineMetadata),
                    dataEncryptionKey: Buffer.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
                } });
                const fullHost = await createHost(randomUUID());
                await db.machine.update({ where: { accountId_id: { accountId: other.id, id: fullHost.id } }, data: {
                    lastActiveAt: new Date(),
                    installationMlDsa65PublicKey: Uint8Array.from(await deriveAccountMlDsa65PublicKey(randomBytes(32))),
                    installationXWingPublicKey: Uint8Array.from((await createXWingDraft11Recipient(randomBytes(32))).publicKey),
                } });
                const restrictedInstallationId = randomUUID();
                const restrictedHost = await createHost(restrictedInstallationId);
                const grant = { actorAccountId: other.id, principal: { kind: "account" as const, accountId }, level: "view" as const };
                expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { ...grant, machineId: fullHost.id }))).toMatchObject({ kind: "saved" });
                expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                    ...grant, machineId: restrictedHost.id, accessClass: "restricted",
                }))).toMatchObject({ kind: "saved" });
                const readAdmission = (target: string) => inTx(async tx => (await resolveMachineAdmissionsInTx(tx, {
                    actorAccountId: accountId, purpose: "workflow", requesterStart: { kind: "kept_workflow" }, machineIds: [target],
                })).get(target));
                expect(await readAdmission(fullHost.id)).toMatchObject({ kind: "admitted", effectiveAccessClass: "full" });
                const mintKeptSignIn = async (bearer: string) => {
                    const response = await rotationApp.inject({ method: "POST", url: ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
                        headers: { authorization: `Bearer ${bearer}` }, payload: { machineId: fullHost.id } });
                    expect(response.statusCode, response.body).toBe(200);
                    return AccountSignInForOtherComputerOutputSchema.parse(response.json()).token;
                };
                const custodyMethod = `${fullHost.id}:${RPC_METHODS.DAEMON_WORKFLOW_REQUESTER_CUSTODY}`;
                type AppEvents = { methods: string[]; saves: string[]; issuedSignIns: string[] };
                const withGuestApp = async <T>(credentials: AuthCredentials,
                    use: (lifetime: ServerAccountScopeLifetime, events: AppEvents) => Promise<T>,
                ): Promise<T> => {
                    const currentness = projectAccountEncryptionCurrentnessFromRow(await db.account.findUniqueOrThrow({
                        where: { id: accountId }, select: accountEncryptionCurrentnessSelect,
                    }));
                    setSocketInitialCurrentnessBoundary(() => currentness);
                    const events: AppEvents = { methods: [], saves: [], issuedSignIns: [] };
                    const restoreLoader = await installRealActionExecutorModuleLoader();
                    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
                    try {
                        connection = await restoreServerAccountForTest({ serverUrl: "https://home.happier.example",
                            serverIdentityId: homeId, accountId, credentials,
                            configureSocket(socket) {
                                configureConnectedServerSocketBoundary(socket);
                                socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, packet) => {
                                    if (event !== SOCKET_RPC_EVENTS.CALL) return {};
                                    expect(packet).toMatchObject({ method: custodyMethod });
                                    events.methods.push(custodyMethod);
                                    return { ok: true, result: { ok: true } };
                                });
                            },
                            request: async (url, init) => {
                                const parsed = new URL(String(url));
                                const method = (init?.method ?? "GET") as "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
                                const response = await rotationApp.inject({ method, url: parsed.pathname + parsed.search,
                                    headers: Object.fromEntries(new Headers(init?.headers)),
                                    ...(init?.body ? { payload: String(init.body) } : {}) });
                                if (["POST", "PUT"].includes(method) && /^\/v3\/automations(?:\/[^/]+)?$/.test(parsed.pathname)
                                    && parsed.pathname !== "/v3/automations/query" && response.statusCode < 300) {
                                    events.saves.push(`${method} ${parsed.pathname}`);
                                }
                                if (method === "POST" && parsed.pathname === ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 && response.statusCode === 200) {
                                    events.issuedSignIns.push(AccountSignInForOtherComputerOutputSchema.parse(response.json()).token);
                                }
                                return new Response([204, 304].includes(response.statusCode) ? null : response.body,
                                    { status: response.statusCode, headers: { "Content-Type": "application/json" } });
                            },
                        });
                        const { captureActiveServerAccountScopeLifetime } = await import("../../../../ui/sources/sync/domains/scope/activeServerAccountScope");
                        const { sync } = await import("../../../../ui/sources/sync/syncEngine");
                        const lifetime = captureActiveServerAccountScopeLifetime();
                        if (!lifetime || lifetime.scope.accountId !== accountId) throw new Error("Missing the guest's App account");
                        const { refreshAuthenticatedServerFeaturesSnapshot } = await import("../../../../ui/sources/sync/api/capabilities/serverFeaturesClient");
                        const features = await refreshAuthenticatedServerFeaturesSnapshot({
                            credentials: connection.credentials, serverId: lifetime.scope.serverId, force: true,
                        });
                        expect(features).toMatchObject({ status: "ready", features: { features: { workflows: { enabled: true } } } });
                        await sync.refreshMachines({ serverId: lifetime.scope.serverId });
                        return await use(lifetime, events);
                    } finally {
                        await connection?.dispose();
                        restoreLoader();
                        setSocketInitialCurrentnessBoundary(() => null);
                    }
                };
                const saved = await withGuestApp({ ...targetCredentials, token }, async (accountLifetime, events) => {
                    const { addWorkflowTrigger } = await import("../../../../ui/sources/sync/domains/workflows/workflowTriggerActions");
                    const { createWorkflowDefinitionFixture } = await import("../../../../ui/sources/dev/testkit/fixtures/workflowRunFixtures");
                    const { set } = await addWorkflowTrigger({
                        target: { kind: "inline", definition: createWorkflowDefinitionFixture({
                            defaults: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.claude", localId: "claude" } } },
                            blocks: [{ kind: "step", id: "check", document: { text: "Check the project", references: [], attachments: [] },
                                input: [], result: { kind: "text" }, execution: { conversation: { kind: "fresh" }, profileId: null } }],
                        }) },
                        project: { machineId: fullHost.id, directory: "/repo" },
                        trigger: { kind: "schedule", enabled: true, schedule },
                    }, { accountLifetime, confirmed: true });
                    expect(events.methods).toEqual([custodyMethod]);
                    expect(events.saves).toEqual(["POST /v3/automations"]);
                    expect(events.issuedSignIns).toHaveLength(1);
                    return { id: set.automationId, keptToken: events.issuedSignIns[0]! };
                });
                const { keptToken } = saved;
                const otherGuest = await db.account.create({ data: { encryptionMode: "plain" } });
                expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
                    ...grant, principal: { kind: "account", accountId: otherGuest.id }, machineId: fullHost.id,
                }))).toMatchObject({ kind: "saved" });
                const otherToken = await auth.createToken(otherGuest.id, undefined, { kind: "account", authority: "present_user", signIn: "new" });
                const otherKeptToken = await mintKeptSignIn(otherToken);
                const otherSchedule = await db.automation.create({ data: {
                    accountId: otherGuest.id, name: "Another guest's saved schedule", enabled: true, templateVersion: 1,
                    templateCiphertext: recipe.serialized,
                    assignments: { create: { machineId: fullHost.id, enabled: true } },
                    triggers: { create: { kind: "schedule", scheduleKind: "interval", enabled: true, everyMs: 60_000 } },
                }, include: { triggers: true } });
                const profile = (bearer: string) => rotationApp.inject({ url: "/v1/account/profile", headers: { authorization: `Bearer ${bearer}` } });
                expect((await profile(keptToken)).statusCode).toBe(200);
                const stored = await db.automation.findUniqueOrThrow({ where: { id: workflow.id } });
                const restrictedAutomationId = randomUUID();
                const restrictedRecipient = await createXWingDraft11Recipient(randomBytes(32));
                const restrictedArm = await prepareAutomationKeptStartGrantV1({
                    mode: "e2ee", computer: { homeId, accountId, machineId: restrictedHost.id, installationId: restrictedInstallationId,
                        installationXWingPublicKey: encodeBase64(restrictedRecipient.publicKey, "base64url") },
                    contentRoot: material.contentRoot, randomBytes,
                    runKeyCensus: await inTx(tx => readWorkflowRunRecipientCensusInTx(tx, { actorAccountId: accountId, runId: randomUUID() })),
                    armingGrantId: randomUUID(), keepStartContent: false, settings: AccountSettingsSchema.parse({}),
                    start: { automationId: restrictedAutomationId, templateVersion: stored.templateVersion, content: definition,
                        workflowCopy: { children: {} } },
                });
                const storedRestrictedArm = await inTx(tx => prepareAutomationKeptStartGrantInTx(tx, {
                    accountId, automationId: restrictedAutomationId, enabled: true, scopeSessionId: null,
                    templateCiphertext: stored.templateCiphertext, templateVersion: stored.templateVersion,
                    assignments: [{ machineId: restrictedHost.id }], grant: restrictedArm,
                }));
                const saveSchedule = async (targets: readonly string[], restricted = false) => db.automation.create({ data: {
                    accountId, name: "Saved schedule", enabled: true, templateVersion: stored.templateVersion,
                    templateCiphertext: stored.templateCiphertext,
                    assignments: { create: targets.map(machineId => ({ machineId, enabled: true })) },
                    ...(restricted ? { id: restrictedAutomationId, armedWorkflowGrant: { ...storedRestrictedArm } } : {}),
                    triggers: { create: { kind: "schedule", scheduleKind: "interval", enabled: true, everyMs: 60_000 } },
                }, include: { triggers: true } });
                const sharedSchedule = await db.automation.findUniqueOrThrow({ where: { id: saved.id }, include: { triggers: true } });
                const ownSchedule = await saveSchedule([machineId]);
                const mixedSchedule = await saveSchedule([fullHost.id, machineId]);
                const restrictedSchedule = await saveSchedule([restrictedHost.id], true);
                const readSchedule = async (id: string, bearer: string) => {
                    const response = await rotationApp.inject({ url: `/v3/automations/${id}`, headers: { authorization: `Bearer ${bearer}` } });
                    expect(response.statusCode, response.body).toBe(200);
                    return AutomationDefinitionDetailSchema.parse(response.json());
                };
                expect(readHeldStartRenewalV1(await readSchedule(sharedSchedule.id, token))).toBeNull();
                expect(readHeldStartRenewalV1(await readSchedule(otherSchedule.id, otherToken))).toBeNull();
                const due = async (schedule: typeof sharedSchedule) => {
                    const dueAt = new Date(Date.now() - 1_000);
                    const { id, revision } = await db.automationTrigger.update({
                        where: { id: schedule.triggers[0]!.id }, data: { nextRunAt: dueAt },
                    });
                    return inTx(tx => admitDueAutomationScheduleTriggerTx({
                        tx, triggerId: id, expectedRevision: revision, expectedNextRunAt: dueAt, now: new Date(),
                    }));
                };
                expect(await readAdmission(restrictedHost.id)).toMatchObject({ kind: "admitted", effectiveAccessClass: "restricted" });
                expect((await readSchedule(restrictedSchedule.id, token)).scheduleHolds).toBeUndefined();
                const waiting = await due(sharedSchedule);
                const mixedWaiting = await due(mixedSchedule);
                if (mixedWaiting?.kind !== "admitted" || mixedWaiting.run.state !== "queued") throw new Error("Missing queued mixed schedule");
                if (waiting?.kind !== "admitted" || waiting.run.state !== "queued") {
                    throw new Error("The shared schedule should queue with the saved sign-in");
                }
                const prepared = await rotate({ operation: "read" });
                expect(prepared.statusCode, prepared.body).toBe(200);
                const ready = AccountRecoveryRotationResponseV1Schema.parse(prepared.json());
                if (ready.status !== "ready") throw new Error("Expected recovery-key rotation to be ready");
                const replacement = randomBytes(32);
                const nextSeed = deriveAccountSigningSeedV2(replacement);
                const nextSigningKey = encodeBase64(await deriveAccountMlDsa65PublicKey(nextSeed), "base64url");
                const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(replacement)));
                const history = sealAccountRecoveryHistoryV1({
                    scope: { homeId, accountId, locator }, recoverySecret: replacement, legacyContentKey: material.machineKey,
                    legacySecretboxKey: fixture.recoverySecret, predecessorContentRoots: [material.contentRoot], randomBytes,
                });
                const facts: AccountRecoveryRotationFactsV1 = { v: 2, homeId, accountId, ed25519Pk,
                    mlDsa65Pk: nextSigningKey, xWingDraft11Pk: encodeBase64(recipient.publicKey, "base64url"),
                    previousBindingDigest: ready.bindingDigest, historyDigest: computeAccountRecoveryHistoryDigestV1(history),
                    expectedPasswordRevision: null, passwordEnvelopeDigest: null };
                const issued = await rotate({ operation: "challenge", facts });
                expect(issued.statusCode, issued.body).toBe(200);
                const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.json().challenge);
                const continuation = createAccountRecoveryRotationContinuationV1(facts);
                const handedOver: BrokerSignerChangeV1 = { ...statement, signingPublicKey: encryptedSigningKey,
                    nextSigningPublicKey: nextSigningKey, confirmed: [keptPermission.permissionDigest],
                    issuedAt: Math.max(Date.now(), statement.issuedAt + 1) };
                const sign = async (seed: Uint8Array, input: Uint8Array) =>
                    encodeBase64(await signAccountMlDsa65(input, seed, randomBytes), "base64url");
                const rotation = await rotate({ operation: "commit", binding: facts, challengeId: challenge.challengeId,
                    historyCapsule: encodeBase64(history, "base64url"), passwordEnvelope: null,
                    brokerSignerChange: { statement: handedOver, confirmations: [],
                        signature: await sign(encryptedSignerSeed, createBrokerSignerChangeSigningInputV1(handedOver)) },
                    signature: await sign(encryptedSignerSeed, createKeyChallengeProofSigningInputV3({
                        proofSuite: "ml-dsa-65", purpose: continuation.kind, credentialKind: "account", locator,
                        continuation: continuation.digest, challenge: { ...challenge, expectedAccountId: accountId },
                    })),
                    possessionSignature: await sign(nextSeed, createAccountRecoveryRotationPossessionSigningInputV1(facts)),
                });
                expect(rotation.statusCode, rotation.statusCode === 200 ? "" : rotation.json().error).toBe(200);
                expect(rotation.json()).toMatchObject({ status: "rotated" });
                const refused = await profile(keptToken);
                expect(refused.statusCode, refused.body).toBe(401);
                expect(refused.json()).toMatchObject({ error: "invalid_token" });
                const signedIn = await signIn(nextSeed);
                expect((await profile(otherKeptToken)).statusCode).toBe(200);
                expect(await readAdmission(fullHost.id)).toMatchObject({ kind: "admitted", effectiveAccessClass: "full" });
                const held = await readSchedule(sharedSchedule.id, signedIn);
                expect.soft(held.scheduleHolds).toEqual([{ triggerId: held.triggers[0]?.id, reason: "sign_in_ended" }]);
                expect.soft(readHeldStartRenewalV1(held)).toBe("again");
                expect((await readSchedule(ownSchedule.id, signedIn)).scheduleHolds).toBeUndefined();
                expect((await readSchedule(mixedSchedule.id, signedIn)).scheduleHolds).toEqual([
                    expect.objectContaining({ reason: "open_occurrence", runId: mixedWaiting.run.id }),
                ]);
                expect(await due(ownSchedule)).toMatchObject({ kind: "admitted", run: { state: "queued" } });
                await recordWorkflowRequesterCustodyUnavailable({
                    runId: mixedWaiting.run.id, machineId: fullHost.id, installationId: fullHost.installationId!,
                });
                expect.soft(await db.automationRun.findUniqueOrThrow({ where: { id: mixedWaiting.run.id } })).toMatchObject({ state: "queued" });
                const restricted = await readSchedule(restrictedSchedule.id, signedIn);
                expect(restricted.scheduleHolds).toEqual([{ triggerId: restricted.triggers[0]?.id, reason: "machine_restricted" }]);
                expect(readHeldStartRenewalV1(restricted)).toBe("never");
                expect(await db.automation.findUniqueOrThrow({ where: { id: restrictedSchedule.id } })).toMatchObject({ armedWorkflowGrant: null });
                expect.soft(await db.automationRun.findUniqueOrThrow({ where: { id: waiting.run.id } })).toMatchObject({
                    state: "failed", errorCode: "automation_rearm_required", workflowCustodyState: "settled",
                });
                expect.soft(await due(sharedSchedule)).toMatchObject({
                    kind: "admitted", run: { state: "failed", errorCode: "automation_rearm_required" },
                });

                const { Modal } = await import("../../../../ui/sources/modal");
                const question = vi.spyOn(Modal, "alertAsync");
                try {
                    const renewedSignIn = await withGuestApp({ token: signedIn,
                        secret: encodeBase64(replacement, "base64url"),
                        recoveryLocator: fixture.enrollment.binding.ed25519Pk,
                        legacyContentKey: encodeBase64(material.machineKey, "base64url"),
                    }, async (lifetime, events) => {
                        const { observeAccountsKeptElsewhere } = await import("../../../../ui/sources/sync/domains/workflows/renewTriggersAfterKeyChange");
                        const stopRenewing = observeAccountsKeptElsewhere(lifetime);
                        try {
                            await vi.waitFor(() => {
                                expect(events.methods).toEqual([custodyMethod]);
                                expect(events.saves).toEqual([`PUT /v3/automations/${held.id}`]);
                                expect(events.issuedSignIns).toHaveLength(1);
                            });
                            return events.issuedSignIns[0]!;
                        } finally {
                            stopRenewing();
                        }
                    });
                    expect((await profile(renewedSignIn)).statusCode).toBe(200);
                    expect(question).not.toHaveBeenCalled();
                } finally {
                    question.mockRestore();
                }
                expect((await readSchedule(sharedSchedule.id, signedIn)).scheduleHolds).toBeUndefined();
                expect(await due(sharedSchedule)).toMatchObject({ kind: "admitted", run: { state: "queued" } });
                await expect(db.automation.findUniqueOrThrow({ where: { id: otherSchedule.id }, include: { triggers: true } }))
                    .resolves.toEqual(otherSchedule);
                expect((await readSchedule(otherSchedule.id, otherToken)).scheduleHolds).toBeUndefined();
            }
            const storedView = await db.dataView.findUniqueOrThrow({ where: { id: view.id } });
            expect.soft(storedView.invalidatedAt, `Publication after switching to ${toMode}`).toBeNull();
            expect.soft(storedView.invalidatedForViewRevision).toBeNull();
            await expect(db.artifact.findUniqueOrThrow({ where: { id: view.viewArtifactId } }))
                .resolves.toMatchObject({ bodyVersion: view.revision });
            const review = await readReview();
            expect(review.statusCode).toBe(200);
            const detail = AutomationDefinitionDetailSchema.parse(review.json());
            expect(detail.enabled).toBe(false);
            expect(detail.observationOnly?.brokerDelivery?.input).toBeDefined();
            expect.soft(detail.hostedDataViewDeliveryReview).toMatchObject({
                kind: "broker_delivery", brokerDelivery: { permission: detail.observationOnly?.brokerDelivery?.permission },
            });
            expect(JSON.parse(detail.observationOnly!.brokerDeliveryReview!).t).toBe(toMode === "plain" ? "plain" : "encrypted");
            const keptReview = await app.inject({ method: "GET", headers, url: `/v3/automations/${keptId}?dataViewReview=1` });
            expect(keptReview.statusCode).toBe(200);
            expect.soft(keptReview.json()).toMatchObject({ enabled: true,
                hostedDataViewDeliveryReview: { kind: "broker_delivery", brokerDelivery: { permission: keptPermission } } });
            const bareEnable = await app.inject({ method: "PATCH", headers, url: `/v3/automations/${checkId}`,
                payload: { enabled: true, expectedTemplateVersion: detail.templateVersion } });
            expect.soft(bareEnable.json()).toMatchObject({ error: "Cloud schedules require an atomic trigger reconciliation" });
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
            const keptTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: keptTriggerId } });
            if (!keptTrigger.nextRunAt || !dueTrigger.nextRunAt) throw new Error("Missing the schedule occurrence");
            await runAutomationScheduleWorkerPass({ now: keptTrigger.nextRunAt });
            expect(await db.automationRun.count({ where: { automationId: checkId, state: "queued" } })).toBe(0);
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(keptTrigger.nextRunAt);
            try {
                const workerId = randomUUID();
                const claim = await claimNextCloudAutomationRun({ workerId });
                expect(claim).toMatchObject({ jobKind: "data_view_run", automationId: keptId, dataViewId: view.id, dataViewRevision: view.revision });
                if (claim?.jobKind !== "data_view_run") throw new Error("Expected the kept Look");
                expect(await startCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt })).toBe(true);
                expect(await readHostedDataViewDeliveryForClaim({ claim, workerId })).toMatchObject({ kind: "broker",
                    pin: { permission: keptPermission } });
                expect(await settleCloudAutomationRun({ runId: claim.runId, workerId, attempt: claim.attempt,
                    outcome: { kind: "succeeded" } })).toBe(true);
            } finally {
                vi.useRealTimers();
            }
            expect(await db.automationRun.count({ where: { automationId: checkId, state: "queued" } })).toBe(0);
            expect(await db.automation.findUniqueOrThrow({ where: { id: checkId } })).toMatchObject({ enabled: false });
            let expectedTemplateVersion = detail.templateVersion;
            if (toMode === "e2ee") {
                const anchor = dueTrigger.nextRunAt.getTime();
                vi.useFakeTimers({ toFake: ["Date"] });
                vi.setSystemTime(anchor + 123);
                try {
                    const enabled = await app.inject({ method: "PUT", headers, url: `/v3/automations/${checkId}`, payload: {
                        expectedTemplateVersion, name: detail.name, description: detail.description, enabled: true,
                        cloudDataView, assignments: [], removedTriggers: [],
                        triggers: [{ kind: "existing", triggerId: checkTriggerId, expectedRevision: dueTrigger.revision,
                            enabled: true, intervalStartsAt: anchor }],
                    } });
                    expect(enabled.statusCode, enabled.body).toBe(200);
                    const resumed = AutomationDefinitionDetailSchema.parse(enabled.json());
                    expect(resumed).toMatchObject({ enabled: true, observationOnly: { brokerDelivery: detail.observationOnly?.brokerDelivery },
                        triggers: [{ revision: dueTrigger.revision, nextRunAt: anchor + schedule.everyMs }] });
                    expectedTemplateVersion = resumed.templateVersion;
                } finally {
                    vi.useRealTimers();
                }
            }
            const { revision: triggerRevision } = await db.automationTrigger.findUniqueOrThrow({ where: { id: checkTriggerId } });
            const saved = await app.inject({ method: "PUT", headers, url: `/v3/automations/${checkId}`, payload: {
                expectedTemplateVersion, name: detail.name, description: detail.description, enabled: true,
                cloudDataView, assignments: [], removedTriggers: [],
                observationOnly: { ...observationOnly, ...reviewBrokerDelivery(toMode === "e2ee", triggerRevision + 1), templateVersion: expectedTemplateVersion + 1 },
                triggers: [{ kind: "existing", triggerId: checkTriggerId, expectedRevision: triggerRevision,
                    enabled: true, trigger: { kind: "schedule", schedule, advanceRevision: true } }],
            } });
            expect(saved.statusCode, "The same schedule can save its new approval").toBe(200);
            expect(saved.json()).toMatchObject({ id: checkId, enabled: true, triggers: [{ id: checkTriggerId, enabled: true }] });
            await db.machine.update({ where: machineWhere, data: { active: false } });
        }

        await db.machine.update({ where: machineWhere, data: { active: true } });
        const saved = await db.automation.findUniqueOrThrow({ where: { id: checkId } });
        const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: checkTriggerId } });
        const reviewed = reviewBrokerDelivery(encryptedLateStart, trigger.revision + 1);
        await reconcileAutomationDefinition({ accountId, authentication, automationId: checkId, input: {
            expectedTemplateVersion: saved.templateVersion, name: "Home check", description: null, enabled: true,
            cloudDataView, assignments: [], removedTriggers: [],
            observationOnly: { ...observationOnly, ...reviewed, templateVersion: saved.templateVersion + 1 },
            triggers: [{ kind: "existing", triggerId: checkTriggerId, expectedRevision: trigger.revision,
                enabled: true, trigger: { kind: "schedule", schedule, advanceRevision: true } }],
        } });
        if (encryptedLateStart) {
            const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
            const newId = randomUUID();
            const newTriggerId = randomUUID();
            const { statusCode, body } = await app.inject({
                method: "POST", url: "/v3/automations", headers: { "x-test-user-id": accountId },
                payload: {
                    automationId: newId, name: "Look into the Home check after switching", enabled: false,
                    workflowDefinitionId: workflow.workflowDefinitionId, assignments: [],
                    executionRecipe: { ...workflowRecipe, workflow: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                        kind: "automation_template_payload", material, payload: definition, randomBytes,
                        writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null }),
                    }) } },
                    triggers: [{ triggerId: newTriggerId, trigger: { kind: "pluginEvent", enabled: false,
                        eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, sourceContractVersion: 1,
                        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(randomUUID()), observationTransport: { kind: "checkpointedPull" },
                        homeViewCheck } }],
                },
            });
            expect(statusCode, body).toBe(200);
            await expect(db.automationTrigger.findUniqueOrThrow({ where: { id: newTriggerId } }))
                .resolves.toMatchObject({ automationId: newId, definitionEnvelope: locator });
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
            const changedBody = { ...artifactBody, body: { ...artifactBody.body, input: { metric: "visitors" } } };
            const head = await db.artifact.findUniqueOrThrow({ where: { id: view.viewArtifactId } });
            const updatedView = await updateArtifact({ actorUserId: accountId, artifactId: view.viewArtifactId,
                expectedHeaderVersion: head.headerVersion, body: {
                    bytes: await sealSessionDataKeyBundleV0(changedBody, artifactDataKey), expectedVersion: view.revision,
                },
            });
            expect(updatedView.ok, updatedView.ok ? undefined : updatedView.error).toBe(true);
            const invalidated = await db.dataView.findUniqueOrThrow({ where: { id: view.id } });
            expect(invalidated.invalidatedAt).not.toBeNull();
            expect(invalidated.invalidatedForViewRevision).toBe(view.revision + 1);
            expect((await readReview()).json()).toMatchObject({ hostedDataViewDeliveryReview: { kind: "view_changed" } });
            expect(await publishHostedDataView({ actorAccountId: accountId, id: view.id, viewArtifactId: view.viewArtifactId,
                viewRevision: view.revision + 1, expectedRevision: view.revision, source: { kind: "broker_delivery" },
            })).toMatchObject({ ok: true });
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
        try {
            await rotationApp?.close();
        } finally {
            await app.close();
        }
        await harness.close();
    }
}, 120_000);
