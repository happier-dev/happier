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
import { AutomationDefinitionCreateRequestSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { sealSessionDataKeyBundleV0 } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1 } from "@happier-dev/protocol/dataViews/homeViewCheckV1";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { ASSIGNMENT_FIX_STARTER_KEY_V1 } from "@happier-dev/protocol/workflows/builtins/examples";
import { formatWorkflowDefinitionRefV1 } from "@happier-dev/protocol/workflows/workflowDefinitionRefV1";
import { sealWorkflowRunAcceptedEnvelopesV1 } from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import tweetnacl from "tweetnacl";
import { expect, it, vi } from "vitest";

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
import { settleCloudAutomationRun } from "./automationCloudClaimService";
import { createAutomation, createAutomationTrigger, reconcileAutomationDefinition } from "./automationCrudService";
import { failAutomationRunWithoutContentInTx } from "./automationRunSucceeded";

// Native App dependencies use the same test boundaries as the composed Home journey.
vi.mock("expo-router", async () => (await import("../../../../ui/sources/dev/testkit/mocks/router")).createExpoRouterMock().module);
vi.mock("expo-updates", async () => (await import("../../../../ui/sources/dev/testkit/mocks/expoUpdates")).createExpoUpdatesMock());
vi.mock("react-native-unistyles", async () => (await import("../../../../ui/sources/dev/testkit/mocks/unistyles")).createUnistylesMock());
vi.mock("@shopify/react-native-skia", async () => (await import("../../../../ui/sources/dev/testkit/mocks/reactNativeSkia")).createReactNativeSkiaMock());

it.each([
    { name: "admits one Home Workflow Run for a replayed crossing", replay: true },
    { name: "switches Account encryption both ways while preserving the Home check link and requiring a reviewed save", replay: false },
])("$name", async ({ replay }) => {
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
        function reviewBrokerDelivery() {
            const brokerDelivery = {
                brokerId: "schedule-broker",
                permission: { permissionId: randomUUID(), permissionDigest: encodeBase64(new Uint8Array(32).fill(17), "base64url") },
                input: { sealedOperand: { keyId: "broker-key", ciphertext: "YQ" } },
            };
            const brokerDeliveryReview = JSON.stringify({ t: "plain", v: {
                automationId: checkId, triggerId: checkTriggerId, artifactId: view.viewArtifactId, permission: brokerDelivery.permission,
                readingGrants: {},
            } });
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
        async function deliverCrossing(ordinal: number, at = due - 1000 + ordinal) {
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
            const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
            const scope = { ...homeViewCheck, at, reached: true };
            const investigation = current.encryptionMode === 'plain' ? plain : { at, evidence: {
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
        for (const [ordinal, toMode] of ([[2, "e2ee"], [3, "plain"]] as const)) {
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
        await reconcileAutomationDefinition({ accountId, authentication, automationId: checkId, input: {
            expectedTemplateVersion: saved.templateVersion, name: "Home check", description: null, enabled: true,
            cloudDataView, assignments: [], removedTriggers: [],
            observationOnly: { ...observationOnly, ...reviewBrokerDelivery(), templateVersion: saved.templateVersion + 1 },
            triggers: [{ kind: "existing", triggerId: checkTriggerId, expectedRevision: trigger.revision,
                enabled: true, trigger: { kind: "schedule", schedule, advanceRevision: true } }],
        } });
        await deliverCrossing(4);
        expect(await readLinkedRuns()).toEqual([finished, expect.objectContaining({ state: "queued" })]);
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);
