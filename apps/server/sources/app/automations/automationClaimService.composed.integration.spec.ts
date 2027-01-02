import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import tweetnacl from 'tweetnacl';
import type { Socket } from 'socket.io';
import {
    AutomationRunCauseSchema,
    admitAgentStartV1,
    DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
    deriveSessionCreationTagV1,
    materializeWorkflowAcceptedSnapshotV1,
    parseWorkflowStoredContentEnvelopeV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    serializeAutomationRunExecutionRecipeV1,
    AutomationRunExecutionInputV1Schema,
    AutomationV3WorkerClaimResponseSchema,
    AutomationKeptStartGrantV1Schema,
    AutomationStoredWorkflowDefinitionV2Schema,
    deriveAccountMachineKeyFromRecoverySecret,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    AccountSettingsSchema,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
} from "@happier-dev/protocol";
import { decodeBase64 } from 'privacy-kit';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AUTOMATION_TEMPLATE_V02_EXISTING_PLAIN, AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
    AUTOMATION_TEMPLATE_V02_PLAIN, AUTOMATION_TEMPLATE_V02_ENCRYPTED } from '../../../../../packages/protocol/src/automations/automationTemplateV02.testFixtures';

import { eventRouter, type ClientConnection, type UpdatePayload } from "@/app/events/eventRouter";
import { getDbProviderFromEnv } from "@/config/databaseProvider";
import { createProjectSourceInTx, readProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { setTeamPolicyInTx } from '@/app/teams/policy';
import { resolveLeveledSettingV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { HELPER_QUIET_REPORT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { writeFile } from 'node:fs/promises';
import { configuration } from '../../../../cli/src/configuration';
import { writeStoredCredentialsForServerId } from '../../../../cli/src/persistence';
import { withConfiguredDaemonTestHome } from '../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { ApiClient } from '../../../../cli/src/api/api';
import { createDaemonMachineBootstrapRuntime } from '../../../../cli/src/daemon/startup/createDaemonMachineBootstrapRuntime';
import { resolveAutomationWorkerAccountEncryption } from '../../../../cli/src/plugins/runtime/automations/automationAccountCurrentness';
import { createAutomationClaimClient } from '../../../../cli/src/daemon/automation/automationClaimClient';
import { executeClaimedRun } from '../../../../cli/src/daemon/automation/automationRunExecutor';
import { createProductionWorkflowRunCoordinator } from '../../../../cli/src/daemon/workflows/production';
import { createAdmittedPluginRuntimeFixture } from '../../../../cli/src/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '../../../../cli/src/plugins/runtime/reload/singleton';
import { createWorkflowRunStorageClient } from '../../../../cli/src/daemon/workflows/workflowRunStorageClient';
import { installAxiosFastifyAdapter } from '../../../../cli/src/testkit/http/axiosAdapter';
import { applyAccountEncryptionTransitionInTx } from "@/app/encryption/accountEncryptionTransition";
import { verifyAccountContentKeyBindingForAccountPublicKey } from "@/app/encryption/accountContentKeyAdmission";
import { setAutomationHostedEscrowSetting } from "./automationSettingsService";
import { inTx } from "@/storage/inTx";
import { removeTeamMemberForActorInTx } from '@/app/teams/memberships/memberAdministration';
import { cancelWorkflowRunTx, failUninitializedWorkflowRunForPrivateRefusal } from '@/app/workflows/workflowRunService';
import { readWorkflowRunRecipientCensusInTx } from '@/app/workflows/workflowRunAccess';
import { resolveInstallationIdentityUpdate, updateMachineInstallationIdentityInTx } from '@/app/machines/installationIdentityUpdate';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { startSocket } from '@/app/api/socket';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { readKeptAccountsStateV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { createMachineTerminalTokenForTests } from '@/testkit/machineTerminal.testkit';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { AUTOMATION_WORKER_CLAIM_HTTP_PATH } from '@/app/api/routes/automations/automationWorkerPublisher';
import {
    AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY,
    AutomationDefinitionCreateRequestSchema,
    AutomationDefinitionDetailSchema,
    AutomationDefinitionReconcileRequestSchema,
    AutomationV3RunMutationResponseSchema,
    AutomationV3WorkerExactAssignmentsResponseSchema,
    AutomationV3WorkerHeartbeatResponseSchema,
} from '@happier-dev/protocol/automations/automationApiV3';
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { AutomationValidationError } from "./automationValidation";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createAccountTokenForTests } from "@/testkit/lightSqliteHarness";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { createSignedPluginInstallationPublisherHeader } from '@/testkit/pluginInstallationPublisherTestkit';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { mutateProjectAccountRows } from '@/app/projects/projectAccountRowService';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1, WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { admitAutomationRunTx } from './automationRunAdmissionService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { writeSessionRuntimeMachineTargetInTx } from '@/app/session/messages/sessionInputAdmission';
import { openAutomationKeptStartMaterialV1, prepareAutomationKeptStartGrantV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { projectNativeJsonValueForTransport } from "@happier-dev/protocol/json/strictJsonValue";
import { sameAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { admitWorkflowRun, transitionWorkflowRun } from '@/app/workflows/workflowRunService';
import { sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { WORK_SPENDING_LIMIT_REACHED_V1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationSourceSelectorIdV1Schema, buildAutomationPluginEventOccurrenceEvidenceV1,
    deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';

import {
    claimAutomationRun,
    heartbeatAutomationRun,
    toAutomationV3WorkerClaimResponse,
} from "./automationClaimService";
import { listDaemonAssignments, replaceAutomationAssignmentsTx } from "./automationAssignmentService";
import { runAutomationScheduleWorkerPass } from "./automationScheduleWorker";
import { encodeAutomationRunCause } from "./automationRunCauseCodec";
import {
    automationAccountCurrentnessSelect,
    deriveAutomationAccountCurrentnessWitness,
} from "./automationAccountCurrentness";
import {
    AutomationTemplateMutationConflictError,
    createAutomation,
    deleteAutomation,
    deleteAutomationTrigger,
    setAutomationEnabled,
    updateAutomation,
    updateAutomationTrigger,
} from "./automationCrudService";
import {
    cancelAutomationRun,
    failAutomationRun,
    startAutomationRun,
    succeedAutomationRun,
} from "./automationRunService";

const TEST_TEMPLATE_ENVELOPE = JSON.stringify({
    kind: "happier_automation_template_encrypted_v1",
    payloadCiphertext: "ciphertext-base64",
});

function strictE2eeRecipeForAssignments(assignmentMachineIds: readonly string[]): string {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        assignmentMachineIds: [...assignmentMachineIds],
        template: { t: "encrypted", c: "test-frozen-template" },
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server", machineId: "machine" },
                directory: { kind: "path", path: "/tmp/automation-claim-test" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
    });
    if (serialized.kind !== "available") {
        throw new Error("Failed to construct strict Automation Run test recipe");
    }
    return serialized.serialized;
}

function strictPlainRecipeForAssignments(assignmentMachineIds: readonly string[]): string {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        assignmentMachineIds: [...assignmentMachineIds],
        template: { t: "plain", v: { v: 1, prompt: "Run the frozen task." } },
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server", machineId: "machine" },
                directory: { kind: "path", path: "/tmp/automation-claim-test" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
    });
    if (serialized.kind !== "available") {
        throw new Error("Failed to construct strict plain Automation Run test recipe");
    }
    return serialized.serialized;
}

async function createAccountWithMachine(
    machineId: string,
    encryptionMode: "plain" | "e2ee" = "e2ee",
): Promise<{ accountId: string }> {
    const account = await db.account.create({
        data: {
            ...createSignedAccountContentBinding(),
            encryptionMode,
        },
        select: { id: true },
    });
    await db.machine.create({
        data: {
            id: machineId,
            accountId: account.id,
            metadata: "{}",
        },
    });
    return { accountId: account.id };
}

async function createAutomationWithAssignments(params: {
    accountId: string;
    machineIds: string[];
    name: string;
}) {
    const automation = await db.automation.create({
        data: {
            accountId: params.accountId,
            name: params.name,
            enabled: true,
            targetType: "new_session",
            templateCiphertext: TEST_TEMPLATE_ENVELOPE,
            templateVersion: 1,
            triggers: {
                create: {
                    kind: "schedule",
                    scheduleKind: "interval",
                    everyMs: 60_000,
                },
            },
            assignments: {
                create: params.machineIds.map((machineId) => ({
                    machineId,
                    enabled: true,
                    priority: 0,
                })),
            },
        },
        select: { id: true, triggers: { select: { id: true } } },
    });
    return { id: automation.id, triggerId: automation.triggers[0]!.id };
}

async function publishInstalledTestMachine(machineId: string) {
    const machine = await db.machine.findUniqueOrThrow({ where: { id: machineId },
        select: { account: { select: { encryptionMode: true } } } });
    await db.machine.update({ where: { id: machineId }, data: { installationId: randomUUID(),
        ...(machine.account.encryptionMode === 'plain' ? {
            metadata: encodePlainMachineStoredContent({ host: 'test', platform: 'linux', happyCliVersion: '0.3.0',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } : { metadata: 'encrypted-machine-metadata', dataEncryptionKey: null }),
    } });
}

function scheduleRunCause(triggerId: string) {
    const occurredAt = new Date();
    return {
        triggerId,
        causeKind: "trigger" as const,
        causeTriggerKind: "schedule" as const,
        causeTriggerRevision: 0,
        causeOccurredAt: occurredAt,
        causeScheduledFor: occurredAt,
        occurrenceKey: createHash("sha256")
            .update(`test-schedule:${randomUUID()}`, "utf8")
            .digest("base64url"),
    };
}

function frozenRunAssignments(machineIds: readonly string[]) {
    return {
        create: machineIds.map((machineId) => ({ machineId, priority: 0 })),
    };
}

/** The size of every answer the claim reads from the list of due Runs, in order. */
function observeWaitingRunReads() {
    const reads: number[] = [];
    const stopObserving = observePrismaRequests(db, { after(request, result) {
        if (request.model !== 'AutomationRun' || request.action !== 'findMany' || !Array.isArray(result)) return;
        if (JSON.stringify((request.args as { where?: unknown }).where).includes('"dueAt"')) reads.push(result.length);
    } });
    return { reads, stopObserving };
}

async function sealAutomationClaimSnapshotFixture(params: {
    accountId: string; machineId: string; runId: string; text: string; mode?: "plain";
}): Promise<string> {
    const { accountId, machineId, runId, text } = params;
    const binding = { v: 1, purpose: "accepted_snapshot", accountId, runId } as const;
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: "wait", id: "answer", document: { text, references: [], attachments: [] }, result: { kind: "text" } },
        ] },
        context: { source: { kind: "inline" }, inputs: {}, machineId, executionTarget: { kind: "session" },
            workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
            authorization: { principal: { kind: "host" } } },
    });
    return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1(params.mode === "plain"
        ? { mode: "plain", binding, acceptedSnapshot }
        : { mode: "e2ee", runDataKey: new Uint8Array(32).fill(7), randomBytes: tweetnacl.randomBytes, binding, acceptedSnapshot },
    ));
}

/**
 * A signed receipt persists exactly its ownership/proof facts, expiry, and the
 * strict claim result. The claimed Run identity, its attempt, and the
 * currentness projection all live inside that strict result, so a shadow
 * column would be a second, divergable owner of the same committed fact.
 */
const AUTOMATION_CLAIM_RECEIPT_PERSISTED_COLUMNS = [
    "accountId",
    "claimResultJson",
    "createdAt",
    "expiresAt",
    "id",
    "machineId",
    "machineInstallationId",
] as const;

async function readSignedClaimReceiptRow(params: Readonly<{
    accountId: string;
    machineId: string;
}>) {
    const row = await db.automationWorkerClaimReceipt.findFirstOrThrow({
        where: { accountId: params.accountId, machineId: params.machineId },
    });
    expect(Object.keys(row).sort())
        .toEqual([...AUTOMATION_CLAIM_RECEIPT_PERSISTED_COLUMNS]);
    return row;
}

async function claimAtReceiptLookupDeadline(params: Parameters<typeof claimAutomationRun>[0] & {
    claimRequest: NonNullable<Parameters<typeof claimAutomationRun>[0]["claimRequest"]>;
}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(params.claimRequest.expiresAt.getTime() - 1));
    const stop = observePrismaRequests(db, {
        after: ({ model, action }, result) => {
            if (model === "AutomationWorkerClaimReceipt" && action === "findUnique" && !result) {
                vi.setSystemTime(params.claimRequest.expiresAt);
            }
        },
    });
    try {
        const result = await claimAutomationRun(params);
        expect(new Date()).toEqual(params.claimRequest.expiresAt);
        return result;
    } finally {
        stop();
        vi.useRealTimers();
    }
}

describe("automationClaimService (integration)", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    it("does not give a foreign Restricted computer a manual Workflow without an admitted kept start", async () => {
        const machineId = randomUUID();
        const { accountId: custodianAccountId } = await createAccountWithMachine(machineId, "plain");
        const { accountId } = await createAccountWithMachine(randomUUID(), "plain");
        await publishInstalledTestMachine(machineId);
        await db.machineGrant.create({ data: { machineId, accountId, principalKind: "account", accessLevel: "view", accessClass: "restricted",
            createdByAccountId: custodianAccountId } });
        const rule = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: "Private Workflow" });
        await db.automation.update({ where: { id: rule.id }, data: {
            targetType: null, workflowDefinitionId: "builtin:keep-going",
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Work" })),
        } });
        const now = new Date();
        await expect(inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: rule.id, now,
            cause: { kind: "manual", invokedAt: now.getTime() } }))).resolves.toMatchObject({ kind: "ineligible" });
        expect(await db.automationRun.count({ where: { automationId: rule.id } })).toBe(0);
    });

    it("refuses supplied Workflow inputs on a kept assignment before admitting a manual Run", async () => {
        const machineId = randomUUID();
        const { accountId: custodianAccountId } = await createAccountWithMachine(machineId, "plain");
        const ordinaryMachineId = randomUUID();
        const { accountId } = await createAccountWithMachine(ordinaryMachineId, "plain");
        await publishInstalledTestMachine(ordinaryMachineId);
        const homeId = await getOrCreateServerIdentityId(process.env);
        await publishInstalledTestMachine(machineId);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
        if (!installationId) throw new Error("Expected an installed computer");

        const keyPair = installationKeyPairFixture();
        const signIn = await db.accountSignIn.create({ data: { accountId: custodianAccountId, kind: "terminal" } });
        await db.machine.update({ where: { id: machineId }, data: {
            signInId: signIn.id, accessClass: "restricted", installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodianAccountId, machineId,
            principal: { kind: "account", accountId }, level: "view", accessClass: "restricted",
        }))).toMatchObject({ kind: "saved" });

        const automationId = randomUUID();
        const fixture = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/reports", prompt: "Prepare a report" });
        if (fixture.workflow.t !== "plain" || !fixture.workflow.v.inlineDefinition) {
            throw new Error("Expected an inline plain Workflow recipe fixture");
        }
        const content = { ...fixture.workflow.v, inlineDefinition: {
            ...fixture.workflow.v.inlineDefinition, inputs: [{ name: "observed", valueType: "number" as const, required: false }],
        } };
        const grant = await prepareAutomationKeptStartGrantV1({
            mode: "plain", computer: { homeId, accountId, machineId, installationId },
            armingGrantId: randomUUID(), keepStartContent: false, settings: AccountSettingsSchema.parse({}),
            start: { automationId, templateVersion: 1, content, workflowCopy: { children: {} } },
        });
        await createAutomation({ accountId, input: {
            automationId, name: "Restricted start", enabled: true, workflowDefinitionId: "builtin:keep-going",
            executionRecipe: { ...fixture, workflow: { t: "plain", v: content } }, assignments: [{ machineId }], triggers: [], restrictedArmingGrant: grant,
        } });
        const workflowDefinition = { templateVersion: 1,
            envelope: { t: "plain", v: { ...content, inputs: { observed: 7 } } } };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const url = `/v3/automations/${automationId}/run-now`;
            const press = (payload?: object) => app.inject({ method: "POST", url, ...(payload ? { payload } : {}), headers: {
                "x-test-user-id": accountId, "idempotency-key": randomUUID(),
            } });
            const restricted = await press({ workflowDefinition });
            expect(restricted.statusCode, restricted.body).toBe(409);
            expect(restricted.json()).toEqual({ error: "target_unavailable" });
            expect(await db.automationRun.count({ where: { automationId } })).toBe(0);

            // Keep the stored restricted assignment and give ordinary manual Run now an eligible computer.
            await db.automationAssignment.create({ data: { automationId, machineId: ordinaryMachineId, enabled: true, priority: 1 } });
            const mixed = await press({ workflowDefinition });
            expect(mixed.statusCode, mixed.body).toBe(409);
            expect(mixed.json()).toEqual({ error: "target_unavailable" });
            expect(await db.automationRun.count({ where: { automationId } })).toBe(0);

            const ordinary = await press();
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            const { run } = AutomationV3RunMutationResponseSchema.parse(ordinary.json());
            const row = await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, include: { assignments: true } });
            expect(row.assignments.map(assignment => assignment.machineId)).toEqual([ordinaryMachineId]);
        });
    });

    it("starts a waiting schedule the ordinary way once the person's Restricted computer became Full", async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId, "plain");
        const homeId = await getOrCreateServerIdentityId(process.env);
        await publishInstalledTestMachine(machineId);
        const signIn = await db.accountSignIn.create({ data: { accountId, kind: "terminal" } });
        const restricted = await db.machine.update({ where: { id: machineId }, data: {
            signInId: signIn.id, accessClass: "restricted", installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
        } });
        const { installationId, installationMlDsa65PublicKey } = restricted;
        if (!installationId || !installationMlDsa65PublicKey) throw new Error("Expected an installed computer");
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const fixture = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/reports", prompt: "Prepare a report" });
        if (fixture.workflow.t !== "plain") throw new Error("Expected a plain Workflow recipe fixture");
        await createAutomation({ accountId, input: {
            automationId, name: "Own schedule", enabled: true, workflowDefinitionId: "builtin:keep-going",
            executionRecipe: fixture, assignments: [{ machineId }],
            restrictedArmingGrant: await prepareAutomationKeptStartGrantV1({
                mode: "plain", computer: { homeId, accountId, machineId, installationId },
                armingGrantId: randomUUID(), keepStartContent: false, settings: AccountSettingsSchema.parse({}),
                start: { automationId, templateVersion: 1, content: fixture.workflow.v, workflowCopy: { children: {} } },
            }),
            triggers: [{ triggerId, trigger: { kind: "schedule", enabled: true,
                schedule: { kind: "cron", everyMs: null, scheduleExpr: "* * * * *", timezone: "UTC" } } }],
        } });
        const { nextRunAt } = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { nextRunAt: true } });
        if (!nextRunAt) throw new Error("Expected a due time");
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(nextRunAt);
            await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: nextRunAt } });
            await runAutomationScheduleWorkerPass({ now: nextRunAt });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId, triggerId }, include: { assignments: true } });
            expect(run.assignments[0]?.restrictedRunGrant).not.toBeNull();

            const paired = resolveInstallationIdentityUpdate(restricted, { installationId, installationMlDsa65PublicKey,
                installationXWingPublicKey: restricted.installationXWingPublicKey, installationPublicKey: null,
                contentPublicKeyFingerprint: null, replacesMachineId: null }, null, true);
            if (!paired.ok) throw new Error(paired.reason);
            await inTx(tx => updateMachineInstallationIdentityInTx(tx, restricted, paired.data));

            expect((await db.automation.findUniqueOrThrow({ where: { id: automationId } })).armedWorkflowGrant).toBeNull();
            const claimed = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, scope: "workflow" });
            expect(claimed.run).toMatchObject({ id: run.id, state: "claimed", attempt: 1 });
            expect(claimed).not.toHaveProperty("keptStart");
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(["queued", "claimed"] as const)("handles an encrypted %s scheduled start after the owner's computer becomes Full", async state => {
        const { id: accountId, homeId, cliEncryption } = await createEnrolledE2eeFixtureAccount();
        const machineId = randomUUID();
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const keyPair = installationKeyPairFixture();
        const recipient = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
        const installationXWingPublicKey = encodeBase64(recipient.publicKey, "base64url");
        recipient.secretKey.fill(0);
        await db.machine.create({ data: { id: machineId, accountId, metadata: "{}" } });
        await publishInstalledTestMachine(machineId);
        const token = await createMachineTerminalTokenForTests({ accountId, machineId });
        const restricted = await db.machine.update({ where: { id: machineId }, data: {
            accessClass: "restricted", installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
            installationXWingPublicKey: new Uint8Array(recipient.publicKey),
        } });
        const { installationId, installationMlDsa65PublicKey } = restricted;
        if (!installationId || !installationMlDsa65PublicKey) throw new Error("Expected an installed computer");
        const credentials = { token, encryption: cliEncryption };
        const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { accountScopedWriteV2At: true } });
        const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null });
        const app = createAuthenticatedTestApp({ authentication: "real" });
        registerAutomationV3Routes(app);
        registerWorkflowRunStorageRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerAccountProfileRoute(app);
        registerAccountSettingsRoutes(app);
        featuresRoutes(app);
        changesRoutes(app);
        let observeResponse: ((url: string, body: unknown, status: number, payload: unknown) => void) | undefined;
        app.addHook("onSend", async (request, reply, payload) => {
            observeResponse?.(request.url, request.body, reply.statusCode, payload);
            return payload;
        });
        const closeSocket = startSocket(app);
        try {
            const origin = await app.listen({ port: 0, host: "127.0.0.1" });
            await withConfiguredDaemonTestHome({ prefix: "encrypted-kept-start-", machineId,
                env: { HAPPIER_SERVER_URL: origin, HAPPIER_ACTIVE_SERVER_ID: undefined },
            }, async ({ homeDir }) => {
                await writeFile(configuration.installationIdentityFile, JSON.stringify({
                    version: 1, createdAt: Date.now(), installationId,
                    publicKey: encodeBase64(keyPair.secretKey.slice(32), "base64url"),
                    privateKey: encodeBase64(keyPair.secretKey, "base64url"),
                }), { mode: 0o600 });
                await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);
                if (state === "queued") {
                    const plugins = await createAdmittedPluginRuntimeFixture({ happyHomeDir: homeDir,
                        controller: pluginReloadController, runtimeOptions: { pluginIds: ["happier.scm.git"] } });
                    onTestFinished(() => plugins.dispose());
                }
                const fixture = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: homeDir, prompt: "Encrypted schedule" });
                if (fixture.workflow.t !== "plain") throw new Error("Expected the Workflow recipe before sealing it");
                const code = "return { outcome: 'continue' };";
                const plainDefinition = AutomationStoredWorkflowDefinitionV2Schema.parse(fixture.workflow.v);
                const ref = { service: { pluginId: "happier.agent.codex", localId: "openai" }, accountId: "workflow-sign-in" };
                const credentialRevision = "csr_abcdefghijklmnopqrstuvwxyz";
                const definition = AutomationStoredWorkflowDefinitionV2Schema.parse({
                    ...plainDefinition,
                    inlineDefinition: { ...plainDefinition.inlineDefinition, blocks: [{ kind: "code", id: "step", input: [], code }] },
                    armedWorkflow: {
                        bodyVersions: {}, holder: { kind: "computer", accountId, machineId, installationId },
                        accounts: [{ account: ref, credentialRevision }],
                    },
                });
                const recipe = { ...fixture, workflow: { t: "encrypted" as const, c: sealAccountScopedBlobCiphertext({
                    kind: "automation_template_payload", material: cliEncryption, payload: definition, writePolicy,
                    randomBytes: tweetnacl.randomBytes,
                }) } };
                const grant = await prepareAutomationKeptStartGrantV1({
                    mode: "e2ee", computer: { homeId, accountId, machineId, installationId, installationXWingPublicKey },
                    contentRoot: cliEncryption.contentRoot, randomBytes: tweetnacl.randomBytes,
                    runKeyCensus: await inTx(tx => readWorkflowRunRecipientCensusInTx(tx, { actorAccountId: accountId, runId: randomUUID() })),
                    armingGrantId: randomUUID(), keepStartContent: false, settings: AccountSettingsSchema.parse({}),
                    start: { automationId, templateVersion: 1, content: definition, workflowCopy: { children: {} } },
                });
                await createAutomation({ accountId, input: {
                    automationId, name: "Encrypted schedule", enabled: true,
                    executionRecipe: recipe, assignments: [{ machineId }], restrictedArmingGrant: grant,
                    triggers: [{ triggerId, trigger: { kind: "schedule", enabled: true,
                        schedule: { kind: "cron", everyMs: null, scheduleExpr: "* * * * *", timezone: "UTC" } } }],
                } });
                const { nextRunAt } = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { nextRunAt: true } });
                if (!nextRunAt) throw new Error("Expected a due time");
                vi.useFakeTimers({ toFake: ["Date"] });
                try {
                    vi.setSystemTime(nextRunAt);
                    await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: nextRunAt } });
                    await runAutomationScheduleWorkerPass({ now: nextRunAt });
                    const run = await db.automationRun.findFirstOrThrow({ where: { automationId, triggerId }, include: { assignments: true } });
                    expect(run.assignments[0]?.restrictedRunGrant).not.toBeNull();

                    const claimed = Promise.withResolvers<ReturnType<typeof AutomationV3WorkerClaimResponseSchema.parse>>();
                    const outcome = Promise.withResolvers<{ kind: "initialized"; status: number; response: unknown } | { kind: "failed"; status: number }>();
                    const client = runWithServerHttpBaseUrl(origin, () => createAutomationClaimClient({ token }));
                    const claim = () => client.claimRun({ machineId, scope: "execution", leaseDurationMs: 30_000 });
                    const held = state === "claimed" ? await claim() : null;
                    if (held) {
                        expect(held).toMatchObject({ run: { id: run.id, attempt: 1 }, keptStart: {
                            armingGrantId: grant.armingGrantId, keptMaterial: { mode: "e2ee" },
                        } });
                        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ state: "claimed", startedAt: null });
                    }

                    const paired = resolveInstallationIdentityUpdate(restricted, { installationId, installationMlDsa65PublicKey,
                        installationXWingPublicKey: restricted.installationXWingPublicKey ?? undefined, installationPublicKey: null,
                        contentPublicKeyFingerprint: null, replacesMachineId: null }, null, true);
                    if (!paired.ok) throw new Error(paired.reason);
                    await inTx(tx => updateMachineInstallationIdentityInTx(tx, restricted, paired.data));
                    expect(await db.machine.findUniqueOrThrow({ where: { id: machineId } })).toMatchObject({ accessClass: "full" });
                    expect(await db.automation.findUniqueOrThrow({ where: { id: automationId } })).toMatchObject({ armedWorkflowGrant: null });
                    const ownerToken = await createAccountTokenForTests(accountId, { kind: "account", authority: "present_user", signIn: "new" });
                    const headers = { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${ownerToken}` };
                    const definitionDetail = await app.inject({ method: "GET", url: `/v3/automations/${automationId}`, headers });
                    expect(definitionDetail.statusCode).toBe(200);
                    const saved = AutomationDefinitionDetailSchema.parse(definitionDetail.json());
                    const savedRecipe = saved.executionRecipe;
                    if (savedRecipe?.v !== 2 || savedRecipe.workflow.t !== "encrypted") throw new Error("Missing sealed schedule");
                    const opened = AutomationStoredWorkflowDefinitionV2Schema.parse(openAccountScopedBlobCiphertext({
                        kind: "automation_template_payload", material: cliEncryption, ciphertext: savedRecipe.workflow.c,
                        source: "trusted_stored_field",
                    })?.value);
                    const triggerSet = { enabled: saved.enabled, arming: saved.arming, placements: saved.assignments,
                        context: { armedWorkflow: opened.armedWorkflow } };
                    // Releasing the grant leaves the sealed holder hint in the schedule readback.
                    expect(readKeptAccountsStateV1(triggerSet, [{ ref, credentialRevision }])).toBe("current");
                    expect(readKeptAccountsStateV1(triggerSet, [{ ref, credentialRevision: "csr_bcdefghijklmnopqrstuvwxyza" }])).toBe("outdated");
                    if (held?.run) {
                        await expect(claim()).resolves.toMatchObject({ run: null });
                        vi.setSystemTime(new Date(held.run.leaseExpiresAt + 1));
                    }
                    observeResponse = (url, body, status, payload) => {
                        if (url === AUTOMATION_WORKER_CLAIM_HTTP_PATH && status === 200 && typeof payload === "string") {
                            const response = AutomationV3WorkerClaimResponseSchema.parse(JSON.parse(payload));
                            if (response.run) claimed.resolve(response);
                        }
                        if (url === WORKFLOW_RUN_STORAGE_HTTP_PATH && body && typeof body === "object"
                            && "operation" in body && body.operation === "initialize" && "runId" in body && body.runId === run.id
                            && typeof payload === "string") {
                            outcome.resolve({ kind: "initialized", status, response: JSON.parse(payload) });
                        }
                        if (url.endsWith(`/runs/${run.id}/fail`)) outcome.resolve({ kind: "failed", status });
                    };

                    const context = { surface: "cli", authority: "account_automation", callerPermissionMode: "yolo" } as const;
                    const unexpectedSession = async (): Promise<never> => { throw new Error("Unexpected Session for the Code Workflow"); };
                    const api = await runWithServerHttpBaseUrl(origin, () => ApiClient.create(credentials));
                    const bootstrap = runWithServerHttpBaseUrl(origin, () => createDaemonMachineBootstrapRuntime({
                        api, credentials, requesterServerId: configuration.activeServerId, resolveCurrentServerIdentityId: () => homeId,
                        controlPort: 43129, runtimeId: "encrypted-kept-start", publicReleaseChannel: "dev", startupSource: "manual",
                        serviceLabel: undefined, transferRuntimeStatePublisher: null, spawnSessionForInternalResume: unexpectedSession,
                        spawnSession: unexpectedSession, stopSession: unexpectedSession, awaitAgentSessionOpen: unexpectedSession,
                        isSessionAlreadyRunning: async () => false, loadLocalSessionMetadataForHandoff: async () => null,
                        beforeShutdown: async () => {}, requestShutdown() {},
                        agentIsolation: { read: () => ({ enabled: false, status: { kind: "disabled" }, workspaceRoots: [] }) },
                        directPeerServerLifecycle: null, directTransferRegistryHost: {} as never, daemonServerWorkScheduler: {} as never,
                        setDaemonServerWorkOnline() {}, onMachineConnectionOnline: async () => {},
                        reconcileConnectedServicesProjection: async () => {}, isShuttingDown: () => false,
                        async createWorkflowRunCoordinatorForMachine(input) {
                            const selected = input.runCredentials?.credentials;
                            const coordinate = createProductionWorkflowRunCoordinator({
                                token, accountId, machineId, storage: createWorkflowRunStorageClient({ token, serverHttpBaseUrl: origin, machineId }),
                                resolveAccountEncryption: async signal => {
                                    if (!selected) throw new Error("Missing Run credentials");
                                    const encryption = await resolveAutomationWorkerAccountEncryption({
                                        token: selected.token, credentials: selected, serverBaseUrl: origin, signal,
                                    });
                                    if (encryption.kind !== "available") throw new Error(`Fixture sign-in encryption is ${encryption.kind}`);
                                    return encryption;
                                },
                                resolveControllerContext: async () => context, isAcceptedAuthorizationCurrent: async () => true,
                                prepareAcceptedWorkspaceTarget: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
                                    machineId, directory: projectTarget.directory!, checkoutRootPath: projectTarget.directory!,
                                } } }),
                                resolveMaterializationHost: async ({ directory, workDepth }) => ({
                                    effects: { resolveTargetAvailability: async () => true, resolveSessionTarget: unexpectedSession },
                                    admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
                                        { kind: "workflow_run_leaf", leaf }, { caller: { kind: "originless", runId: run.id, runDepth: workDepth },
                                            baseline: { machineId, directory }, ledSubtreeSessionIds: [], roles: {},
                                            workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling }),
                                }),
                                execution: { credentials, serverId: homeId, machineAdmissionTransport: unexpectedSession,
                                    resolveExistingSessionConversation: async () => null,
                                    detachedRun: { actionExecutor: { execute: unexpectedSession }, buildActionContext: () => context },
                                },
                            });
                            return async (start: Parameters<typeof coordinate>[0]) => {
                                try {
                                    expect(input.runCredentials?.kind).toBe("installed");
                                    expect(selected).toBe(credentials);
                                    expect(start).toMatchObject({ runId: run.id, attempt: 1 });
                                    return await coordinate(start);
                                } catch (error) {
                                    outcome.reject(error);
                                    throw error;
                                }
                            };
                        },
                    }));
                    const machine = await runWithServerHttpBaseUrl(origin, () => bootstrap.createConnectedApiMachine({
                        id: machineId, encryptionMode: "e2ee", encryptionVariant: "dataKey", encryptionKey: tweetnacl.randomBytes(32),
                        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
                    }));
                    try {
                        const worker = await runWithServerHttpBaseUrl(origin, () => bootstrap.startAutomationWorkerForMachine(machineId));
                        if (!worker) throw new Error("Expected Full worker");
                        try {
                            const settledClaim = Promise.all([claimed.promise, outcome.promise]);
                            await runWithServerHttpBaseUrl(origin, () => worker.resume());
                            const [response, outcomeResult] = await settledClaim;
                            expect(response).toMatchObject({ run: { id: run.id, attempt: state === "claimed" ? 2 : 1,
                                executionInputEnvelope: run.executionInputEnvelope }, accountCurrentness: { mode: "e2ee" } });
                            expect(typeof run.executionInputEnvelope).toBe("string");
                            expect(Boolean(response.pressedWorkflowStart)).toBe(false);
                            const settled = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                            if (state === "claimed") {
                                if (!held || !("keptStart" in held) || !held.keptStart) throw new Error("Missing the original kept claim");
                                expect(response.keptStart).toEqual(held.keptStart);
                                expect(outcomeResult).toEqual({ kind: "failed", status: 204 });
                                expect(settled).toMatchObject({ state: "failed", errorCode: "automation_rearm_required", startedAt: null });
                                const runDetail = await app.inject({ method: "GET", url: `/v3/automations/${automationId}/runs/${run.id}`, headers });
                                expect(runDetail.statusCode).toBe(200);
                                expect(runDetail.json()).toMatchObject({ state: "failed", errorCode: "automation_rearm_required" });
                            } else {
                                expect(Boolean(response.keptStart)).toBe(false);
                                expect(outcomeResult).toMatchObject({
                                    kind: "initialized", status: 200,
                                    response: { initialization: "created", run: { id: run.id, state: "running" } },
                                });
                                expect(settled.startedAt).toBeInstanceOf(Date);
                                expect(parseWorkflowStoredContentEnvelopeV1(settled.workflowAcceptedSnapshotEnvelope))
                                    .toMatchObject({ t: "encrypted" });
                            }
                        } finally {
                            await worker.stop();
                        }
                    } finally {
                        await machine.shutdown();
                    }
                } finally {
                    vi.useRealTimers();
                }
            });
        } finally {
            try {
                await closeSocket();
            } finally {
                eventRouter.clearIo();
                await app.close();
            }
        }
    });

    it("settles a kept scheduled spending skip and closes the Restricted computer's lease", async () => {
        const machineId = randomUUID();
        const { accountId: custodianAccountId } = await createAccountWithMachine(machineId, "plain");
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        const homeId = await getOrCreateServerIdentityId(process.env);
        await publishInstalledTestMachine(machineId);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
        if (!installationId) throw new Error("Expected an installed computer");

        const keyPair = installationKeyPairFixture();
        const signIn = await db.accountSignIn.create({ data: { accountId: custodianAccountId, kind: "terminal" } });
        await db.machine.update({ where: { id: machineId }, data: {
            signInId: signIn.id, accessClass: "restricted", installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodianAccountId, machineId,
            principal: { kind: "account", accountId }, level: "view", accessClass: "restricted",
        }))).toMatchObject({ kind: "saved" });

        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const fixture = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/reports", prompt: "Prepare a report" });
        if (fixture.workflow.t !== "plain") throw new Error("Expected a plain Workflow recipe fixture");
        const limit = { basis: "tokens", unit: "total_tokens", amount: "1000", response: "pause",
            period: { kind: "month", timeZoneOffsetMinutes: 0 } } as const;
        const definition = { ...fixture.workflow.v, spendingLimits: { [triggerId]: limit } };
        const grant = await prepareAutomationKeptStartGrantV1({
            mode: "plain", computer: { homeId, accountId, machineId, installationId },
            armingGrantId: randomUUID(), keepStartContent: false, settings: AccountSettingsSchema.parse({}),
            start: { automationId, templateVersion: 1, content: definition, workflowCopy: { children: {} } },
        });
        await createAutomation({ accountId, input: {
            automationId, name: "Restricted schedule", enabled: true, workflowDefinitionId: "builtin:keep-going",
            executionRecipe: { ...fixture, workflow: { t: "plain", v: definition } },
            assignments: [{ machineId }], restrictedArmingGrant: grant,
            triggers: [{ triggerId, trigger: { kind: "schedule", enabled: true,
                schedule: { kind: "cron", everyMs: null, scheduleExpr: "* * * * *", timezone: "UTC" } } }],
        } });
        const { nextRunAt } = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { nextRunAt: true } });
        if (!nextRunAt) throw new Error("Expected a due time for the Restricted schedule");
        const monthEnd = Date.UTC(nextRunAt.getUTCFullYear(), nextRunAt.getUTCMonth() + 1, 1);

        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(nextRunAt);
            await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: nextRunAt } });
            await runAutomationScheduleWorkerPass({ now: nextRunAt });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId, triggerId } });
            expect(run).toMatchObject({ state: "queued", workflowCustodyState: "pending" });

            await auth.init();
            const token = await auth.createToken(custodianAccountId, {
                restrictedMachine: { v: 1, homeId, machineId, installationId },
            }, { kind: "restricted_machine", authority: "account_automation", signIn: { existing: signIn.id } });
            await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
                const signedPost = (path: string, body: Record<string, unknown>) => app.inject({
                    method: "POST", url: path, payload: body, headers: {
                        authorization: `Bearer ${token}`,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            keyPair, machineId, installationId, path, body, nonce: randomUUID(),
                        }),
                    },
                });
                const claim = await signedPost(AUTOMATION_WORKER_CLAIM_HTTP_PATH, {
                    machineId, scope: "workflow", leaseDurationMs: 30_000,
                });
                expect(claim.statusCode, claim.body).toBe(200);
                const claimed = AutomationV3WorkerClaimResponseSchema.parse(claim.json());
                expect(claimed).toMatchObject({
                    run: { id: run.id, attempt: 1, machineAdmission: { actorAccountId: accountId, custodianAccountId } },
                    keptStart: { armingGrantId: grant.armingGrantId },
                });
                if (!claimed.run || !claimed.accountCurrentness) throw new Error("Missing the active kept claim");

                const attempt = claimed.run.attempt;
                const heartbeat = () => signedPost(`/v3/automations/runs/${run.id}/heartbeat`, { machineId, attempt });
                const active = await heartbeat();
                expect(active.statusCode, active.body).toBe(200);
                expect(AutomationV3WorkerHeartbeatResponseSchema.parse(active.json()).leaseExpiresAt).toBeGreaterThan(Date.now());

                const skipped = await signedPost(`/v3/automations/runs/${run.id}/fail`, {
                    machineId, attempt, accountCurrentness: claimed.accountCurrentness, errorCode: WORK_SPENDING_LIMIT_REACHED_V1,
                    terminalState: "skipped", errorDetailEnvelope: null, spendingLimitPausedUntil: monthEnd,
                });
                expect(skipped.statusCode, skipped.body).toBe(204);
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
                    state: "skipped", workflowCustodyState: "settled", startedAt: null, errorCode: WORK_SPENDING_LIMIT_REACHED_V1,
                });
                expect((await heartbeat()).statusCode).toBe(403);
                const resumed = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { nextRunAt: true } });
                expect(resumed.nextRunAt).toEqual(new Date(monthEnd));
            }, { authentication: "real" });
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ["plain", false, "claim and reclaim"], ["e2ee", false, "claim and reclaim"],
        ["plain", true, "claim and reclaim"], ["e2ee", true, "claim and reclaim"],
        ["plain", false, "enable encryption"], ["e2ee", false, "sign out everywhere"],
    ] as const)("handles %s saved Workflows (guest removed: %s, %s)", async (mode, removeGuest, journey) => {
        const machineId = randomUUID();
        const { accountId: custodianAccountId } = await createAccountWithMachine(machineId, "plain");
        const encrypted = mode === "e2ee" ? await createEnrolledE2eeFixtureAccount() : null;
        const { id: accountId } = encrypted ?? await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const homeId = await getOrCreateServerIdentityId(process.env);
        await publishInstalledTestMachine(machineId);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
        if (!installationId) throw new Error("Expected an installed computer");
        const keyPair = installationKeyPairFixture();
        const installationXWingSeed = tweetnacl.randomBytes(32);
        const recipient = await createXWingDraft11Recipient(installationXWingSeed);
        recipient.secretKey.fill(0);
        await db.machine.update({ where: { id: machineId }, data: {
            installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
            installationXWingPublicKey: new Uint8Array(recipient.publicKey),
            active: false,
        } });
        const team = await db.team.create({ data: { name: "Schedule access", memberships: {
            create: [{ accountId: custodianAccountId, role: "owner" }],
        } } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId, role: "guest" } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel("Schedule operators") } });
        await db.teamGroupMembership.create({ data: {
            teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true,
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: custodianAccountId, machineId,
            principal: { kind: "group", teamId: team.id, groupId: group.id }, level: "view", accessClass: "restricted",
        }))).toMatchObject({ kind: "saved" });

        const projectTeam = await db.team.create({ data: { name: "Workflow Project Team", memberships: { create: [
            { accountId: custodianAccountId, role: "owner" }, { accountId, role: "member" },
        ] } } });
        const source = await inTx(tx => createProjectSourceInTx(tx, custodianAccountId, {
            serverId: homeId, requestKey: randomUUID(), name: "Shared Workflow Project", owner: { kind: "team", teamId: projectTeam.id },
        }));
        if (!source.ok) throw new Error(source.error);
        const sharedProjectId = source.source.id;
        const savedWorkSettings = { member: { [HELPER_QUIET_REPORT_SETTING_ID]: { afterMinutes: null } } };
        const setFixed = (fixed: boolean, expectedRevision: number) => inTx(tx => setTeamPolicyInTx(tx, {
            actorAccountId: custodianAccountId, teamId: projectTeam.id,
            managedFixedSetting: fixed
                ? { settingId: HELPER_QUIET_REPORT_SETTING_ID, mode: "fixed", value: { afterMinutes: 9 }, expectedRevision }
                : { settingId: HELPER_QUIET_REPORT_SETTING_ID, mode: "member_choice", expectedRevision },
        }));
        const automationId = randomUUID();
        const computer = { homeId, accountId, machineId, installationId };
        const firstTrigger = AutomationTriggerIdSchema.parse(randomUUID());
        const secondTrigger = AutomationTriggerIdSchema.parse(randomUUID());
        const disabledTrigger = AutomationTriggerIdSchema.parse(randomUUID());
        const retainedPrompt = "Private content prepared at Save";
        const writePolicy = encrypted ? admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At:
            (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { accountScopedWriteV2At: true } }))
                .accountScopedWriteV2At?.getTime() ?? null,
        }) : null;
        const settings = AccountSettingsSchema.parse({});
        const runKeyCensus = encrypted ? await inTx(tx => readWorkflowRunRecipientCensusInTx(tx, {
            actorAccountId: accountId, runId: randomUUID(),
        })) : null;
        let material = encrypted && writePolicy && runKeyCensus ? { encryption: encrypted.cliEncryption, writePolicy, runKeyCensus } : null;
        const prepareSave = async (templateVersion: number, keepStartContent: boolean, prompt: string, startPrompt: string) => {
            const source = createAutomationWorkflowRecipeFixture({ templateVersion, directory: "/repo", prompt });
            if (source.workflow.t !== "plain") throw new Error("Expected the Save source definition");
            const definition = source.workflow.v;
            const startContent = { kind: "workflow" as const,
                steps: [{ leafPath: ["step"], content: { prompts: { inheritedBlocks: [startPrompt], sessionBlocks: [] } } }],
            };
            const input = {
                armingGrantId: randomUUID(), keepStartContent, settings,
                start: { automationId, templateVersion, content: definition, workflowCopy: { children: {} },
                    ...(!removeGuest ? { savedWorkSettings: { savedAt: 1, sharedProjectId, privateSettings: savedWorkSettings } } : {}),
                    signIns: { accounts: [], defaultsByAgentTargetKey: {}, startContent },
                },
            };
            const grant = material
                ? await prepareAutomationKeptStartGrantV1({ ...input, mode: "e2ee",
                    computer: { ...computer, installationXWingPublicKey: encodeBase64(recipient.publicKey, "base64url") },
                    contentRoot: material.encryption.contentRoot, runKeyCensus: material.runKeyCensus, randomBytes: tweetnacl.randomBytes,
                })
                : await prepareAutomationKeptStartGrantV1({ ...input, mode: "plain", computer });
            const recipe = material ? { ...source, workflow: { t: "encrypted" as const, c: sealAccountScopedBlobCiphertext({
                kind: "automation_template_payload", writePolicy: material.writePolicy,
                material: material.encryption, payload: definition, randomBytes: tweetnacl.randomBytes,
            }) } } : source;
            return { grant, recipe, definition, startContent };
        };
        const prompt = "Private Workflow definition";
        const initial = await prepareSave(1, false, prompt, retainedPrompt);
        const saveInput = AutomationDefinitionCreateRequestSchema.parse({ automationId, name: "Guest Workflow", enabled: true,
            workflowDefinitionId: "builtin:keep-going", executionRecipe: initial.recipe, maxConcurrentRuns: 2,
            assignments: [{ machineId }], restrictedArmingGrant: initial.grant,
            triggers: [{ triggerId: firstTrigger, trigger: { kind: "schedule", enabled: true,
                schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null } } },
            { triggerId: disabledTrigger, trigger: { kind: "schedule", enabled: true,
                schedule: { kind: "interval", everyMs: 65_000, scheduleExpr: null, timezone: null } } },
            { triggerId: secondTrigger, trigger: { kind: "schedule", enabled: true,
                schedule: { kind: "interval", everyMs: 70_000, scheduleExpr: null, timezone: null } } }],
        });
        const token = await createAccountTokenForTests(accountId, { kind: "account", authority: "present_user", signIn: "new" });
        const saveHeaders = {
            authorization: `Bearer ${token}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        };
        const hostedSite = `?${AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY}=1`;
        const selfRunHome = "https://home.example.test";
        const cloudHome = "https://api.happier.dev";
        const setHome = (url: string) => harness.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: url });
        const checkCloudRefusal = !removeGuest && mode === "plain";
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const save = () => app.inject({ method: "POST", url: `/v3/automations${hostedSite}`, headers: saveHeaders, payload: saveInput });
            if (checkCloudRefusal) {
                setHome(cloudHome);
                const denied = await save();
                expect.soft(denied.statusCode).toBe(400);
                expect.soft(denied.json()).toMatchObject({ error: "broker_operation_unavailable" });
                expect(await db.automation.count({ where: { id: automationId } })).toBe(0);
            }
            setHome(!removeGuest && mode === "e2ee" ? cloudHome : selfRunHome);
            const accepted = await save();
            expect(accepted.statusCode, accepted.body).toBe(200);
        }, { authentication: "real" });
        const readSavedGrant = async () => AutomationKeptStartGrantV1Schema.parse(
            (await db.automation.findUniqueOrThrow({ where: { id: automationId }, select: { armedWorkflowGrant: true } })).armedWorkflowGrant,
        );
        const saved = await readSavedGrant();
        expect(saved.keptMaterial).toMatchObject({ mode, partA: expect.any(String), partB: expect.any(String) });
        expect(JSON.stringify(saved.keptMaterial)).not.toContain(retainedPrompt);
        if (!removeGuest) {
            expect(saved.sharedProjectId).toBe(sharedProjectId);
            expect(JSON.stringify(saved)).not.toContain("Shared Workflow Project");
        }

        const wake = () => db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
        const queue = async (triggerId: string) => {
            const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { nextRunAt: true } });
            if (!trigger.nextRunAt) throw new Error("Expected an active schedule");
            vi.setSystemTime(trigger.nextRunAt);
            await runAutomationScheduleWorkerPass({ now: trigger.nextRunAt });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId, triggerId, state: "queued" } });
            expect(run).toMatchObject({ state: "queued", attempt: 0 });
            return run;
        };

        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
                const path = AUTOMATION_WORKER_CLAIM_HTTP_PATH;
                const body = { machineId, scope: "execution", leaseDurationMs: 30_000 };
                const claim = (signedInstallationId = installationId, supportsSettings = true) => app.inject({ method: "POST", url: path, payload: body, headers: {
                    "x-test-user-id": custodianAccountId, "x-test-auth-token-kind": "terminal", "x-test-auth-machine-id": machineId,
                    ...(supportsSettings ? { "x-happier-kept-work-settings": "1" } : {}),
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair, machineId, installationId: signedInstallationId, path, body, nonce: randomUUID(),
                    }),
                } });

                const admitted = await queue(firstTrigger);
                if (journey !== "claim and reclaim") {
                    const readRecipient = () => app.inject({
                        method: "GET", url: `/v3/automations/${automationId}/trigger-recipient-context`,
                        headers: { "x-test-user-id": accountId },
                    });
                    if (mode === "e2ee") {
                        expect(saved.conversationRecipient).toBeDefined();
                        const before = await readRecipient();
                        expect(before.statusCode, before.body).toBe(200);
                        expect(before.json()).toMatchObject({ conversationRecipient: saved.conversationRecipient });
                    }
                    expect(await setAutomationHostedEscrowSetting(accountId, true)).toBe(true);
                    expect(await setAutomationHostedEscrowSetting(accountId, false)).toBe(true);
                    expect(await readSavedGrant()).toEqual(saved);
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.id } }))
                        .toMatchObject({ state: "queued" });

                    const recoverySecret = tweetnacl.randomBytes(32);
                    const content = tweetnacl.box.keyPair();
                    if (journey === "enable encryption") {
                        const next = createSignedAccountContentBinding(content.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret));
                        const binding = verifyAccountContentKeyBindingForAccountPublicKey({
                            accountPublicKeyHex: next.publicKey, contentPublicKey: next.contentPublicKey,
                            contentPublicKeySignature: next.contentPublicKeySig,
                        });
                        if (!binding) throw new Error("Expected an Account content-key binding");
                        await inTx(async tx => {
                            const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } });
                            await applyAccountEncryptionTransitionInTx(tx, {
                                accountId, expectedVersion: account.seq, toMode: "e2ee", accountPublicKeyHex: next.publicKey,
                                contentKey: { kind: "migration_replace", binding },
                            });
                        });
                    } else {
                        await auth.signOutEverywhere(accountId);
                    }

                    const afterWithdrawal = await db.automation.findUniqueOrThrow({ where: { id: automationId }, select: { armedWorkflowGrant: true } });
                    expect(afterWithdrawal.armedWorkflowGrant === null).toBe(true);
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.id }, select: { state: true, errorCode: true } }))
                        .toEqual({ state: "failed", errorCode: "automation_rearm_required" });
                    const after = await readRecipient();
                    expect(after.statusCode, after.body).toBe(404);
                    expect(after.json()).toEqual({ error: "automation_trigger_recipient_unavailable" });

                    const readHolds = async () => {
                        const detail = await app.inject({
                            method: "GET", url: `/v3/automations/${automationId}`, headers: { "x-test-user-id": accountId },
                        });
                        expect(detail.statusCode, detail.body).toBe(200);
                        return (detail.json() as { scheduleHolds?: readonly { reason: string }[] }).scheduleHolds?.map(hold => hold.reason) ?? [];
                    };
                    // A Home that switches encryption converts the stored Workflow with it; only the start is gone here.
                    if (journey === "sign out everywhere") expect(new Set(await readHolds())).toEqual(new Set(["machine_restricted"]));
                    if (journey === "enable encryption") {
                        await enrollE2eeFixtureAccount(accountId, recoverySecret);
                        const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { accountScopedWriteV2At: true } });
                        material = {
                            encryption: { type: "dataKey", publicKey: content.publicKey, machineKey: content.secretKey,
                                contentRoot: deriveAccountContentRootV2(recoverySecret) },
                            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
                            runKeyCensus: await inTx(tx => readWorkflowRunRecipientCensusInTx(tx, { actorAccountId: accountId, runId: randomUUID() })),
                        };
                    }
                    // Saved again with the sign-in and the encryption the person has now, it runs again.
                    const fresh = await prepareSave(2, false, "New Workflow definition", "New saved start");
                    await updateAutomation({ accountId, automationId, expectedTemplateVersion: 1,
                        input: { restrictedArmingGrant: fresh.grant, executionRecipe: fresh.recipe } });
                    expect(await readSavedGrant()).toMatchObject({ armingGrantId: fresh.grant.armingGrantId,
                        keptMaterial: { mode: "e2ee" } });
                    const restored = await readRecipient();
                    expect(restored.statusCode, restored.body).toBe(200);
                    expect(restored.json()).toMatchObject({ armingGrantId: fresh.grant.armingGrantId });
                    expect(await readHolds()).not.toContain("machine_restricted");
                    await queue(secondTrigger);
                    await wake();
                    const claimed = await claim();
                    expect(claimed.statusCode, claimed.body).toBe(200);
                    expect(claimed.json()).toMatchObject({ run: { attempt: 1 }, keptStart: { armingGrantId: fresh.grant.armingGrantId } });
                    return;
                }
                const move = await app.inject({
                    method: "POST", url: `/v3/automations/runs/${admitted.id}/move`,
                    headers: { "x-test-user-id": accountId }, payload: { machineId: randomUUID(), expectedRevision: 0 },
                });
                expect(move.statusCode, move.body).toBe(409);
                expect(move.json()).toMatchObject({ error: "automation_rearm_required" });
                const renewed = await prepareSave(2, true, prompt, "Unreviewed prompt");
                if (checkCloudRefusal) {
                    const payload = AutomationDefinitionReconcileRequestSchema.parse({
                        expectedTemplateVersion: 1, name: saveInput.name, description: null, enabled: true,
                        workflowDefinitionId: saveInput.workflowDefinitionId, maxConcurrentRuns: 2,
                        assignments: [{ machineId }], restrictedArmingGrant: renewed.grant,
                        triggers: [firstTrigger, disabledTrigger, secondTrigger].map(triggerId => ({
                            kind: "existing", triggerId, expectedRevision: 0,
                        })),
                        removedTriggers: [],
                    });
                    setHome(cloudHome);
                    try {
                        await withAuthenticatedTestApp(registerAutomationV3Routes, async saveApp => {
                            const denied = await saveApp.inject({
                                method: "PUT", url: `/v3/automations/${automationId}${hostedSite}`, headers: saveHeaders, payload,
                            });
                            expect(denied.statusCode, denied.body).toBe(400);
                            expect(denied.json()).toEqual({ error: "broker_operation_unavailable" });
                        }, { authentication: "real" });
                        expect(await readSavedGrant()).toEqual(saved);
                    } finally {
                        setHome(selfRunHome);
                    }
                }
                const renew = () => updateAutomation({ accountId, automationId, expectedTemplateVersion: 1,
                    input: { restrictedArmingGrant: renewed.grant } });
                await renew();
                await expect(renew()).rejects.toBeInstanceOf(AutomationTemplateMutationConflictError);
                expect(await readSavedGrant()).toMatchObject({ templateVersion: 2, keptMaterial: { partB: saved.keptMaterial.partB } });
                const withdrawn = await queue(disabledTrigger);
                await updateAutomationTrigger({ accountId, automationId, triggerId: disabledTrigger, expectedRevision: 0, enabled: false });
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: withdrawn.id }, select: { state: true, errorCode: true } }))
                    .toEqual({ state: "failed", errorCode: "automation_rearm_required" });

                if (!removeGuest) expect(await setFixed(true, 0)).toMatchObject({ ok: true });
                await wake();
                expect((await claim(randomUUID())).statusCode).toBe(401);
                await db.machine.update({ where: { id: machineId }, data: {
                    operationProtocolCapabilities: { ownerShareAdmission: { protocolVersions: [1] } },
                } });
                const response = await claim();
                expect(response.statusCode, response.body).toBe(200);
                const first = AutomationV3WorkerClaimResponseSchema.parse(response.json());
                expect(first).toMatchObject({
                    run: { id: admitted.id, triggerId: firstTrigger, attempt: 1,
                        // The computer compares the Team with its owner's own share record before it starts anything.
                        machineAdmission: { actorAccountId: accountId, custodianAccountId, admittedTeamIds: [team.id] } },
                    keptStart: { encryptionMode: mode, templateVersion: 2, armingGrantId: renewed.grant.armingGrantId },
                });
                if (!first.keptStart) throw new Error("Expected the installed computer's kept start");
                const open = (claim: NonNullable<typeof first.keptStart>) => openAutomationKeptStartMaterialV1({
                    keptMaterial: claim.keptMaterial, sharedProjectId: claim.sharedProjectId,
                    holder: { ...computer, automationId }, installationXWingSeed,
                });
                const firstMaterial = await open(first.keptStart);
                expect(firstMaterial).toMatchObject({ mode, material: {
                    scope: { homeId, accountId, automationId, templateVersion: 2, armingGrantId: renewed.grant.armingGrantId },
                    definition: initial.definition,
                    signIns: { startContent: initial.startContent },
                } });
                if (!removeGuest) {
                    expect(first.keptStart.sharedProjectId).toBe(sharedProjectId);
                    expect(firstMaterial?.savedWorkSettings).toEqual(savedWorkSettings);
                    expect(resolveLeveledSettingV1({ ...first.keptStart.sharedWorkSettings, id: HELPER_QUIET_REPORT_SETTING_ID,
                        memberDefaults: { settings: firstMaterial?.savedWorkSettings?.member } })).toMatchObject({
                        status: "available", source: "team", value: { afterMinutes: 9 },
                    });
                    await expect(open({ ...first.keptStart, sharedProjectId: randomUUID() })).resolves.toBeNull();
                } else {
                    expect(first.keptStart).not.toHaveProperty("sharedProjectId");
                    expect(first.keptStart).not.toHaveProperty("sharedWorkSettings");
                    expect(first.keptStart.keptMaterial).not.toHaveProperty("workSettings");
                }
                const assignment = await db.automationRunAssignment.findFirstOrThrow({ where: { runId: admitted.id } });
                expect(JSON.stringify(assignment.restrictedRunGrant)).not.toContain(retainedPrompt);
                expect(JSON.stringify(assignment.restrictedRunGrant)).not.toContain("sharedWorkSettings");
                if (encrypted) expect(response.body).not.toContain(prompt);

                await db.machine.update({ where: { id: machineId }, data: { active: false } });
                const waiting = await queue(secondTrigger);
                const { templateVersion } = await db.automation.findUniqueOrThrow({
                    where: { id: automationId }, select: { templateVersion: true },
                });
                const edited = await prepareSave(templateVersion + 1, false, "Edited Workflow definition", "Edited saved prompt");
                await updateAutomation({ accountId, automationId, expectedTemplateVersion: templateVersion,
                    input: { restrictedArmingGrant: edited.grant, executionRecipe: edited.recipe } });
                const editedGrant = await readSavedGrant();
                expect(editedGrant.templateVersion).toBe(templateVersion + 1);
                expect(editedGrant.keptMaterial.partB).not.toEqual(saved.keptMaterial.partB);
                if (removeGuest) {
                    expect(await inTx(tx => removeTeamMemberForActorInTx(tx, {
                        teamId: team.id, actorAccountId: custodianAccountId, membershipId: membership.id,
                        authentication: { authenticationAuthority: "present_user" },
                    }))).toEqual({ ok: true, value: { status: "removed", membershipId: membership.id } });
                    await wake();
                    const denied = await claim();
                    expect(denied.statusCode, denied.body).toBe(200);
                    expect(AutomationV3WorkerClaimResponseSchema.parse(denied.json())).toMatchObject({ run: null });
                    const beforeRecovery = await db.automationRun.findUniqueOrThrow({ where: { id: admitted.id },
                        select: { state: true, attempt: true, workflowCheckpointEnvelope: true },
                    });
                    expect(beforeRecovery).toEqual({ state: "claimed", attempt: 1, workflowCheckpointEnvelope: null });
                    await db.automationRun.update({ where: { id: admitted.id }, data: { leaseExpiresAt: new Date(Date.now() - 1) } });
                    const recovery = await claim();
                    expect(recovery.statusCode, recovery.body).toBe(200);
                    expect(AutomationV3WorkerClaimResponseSchema.parse(recovery.json()).run?.attempt ?? null).toBeNull();

                    const refusals = await db.automationRun.findMany({ where: { id: { in: [waiting.id, admitted.id] } },
                        orderBy: { attempt: "asc" }, select: { id: true, state: true, attempt: true, errorCode: true },
                    });
                    expect(refusals).toEqual([
                        { id: waiting.id, state: "failed", attempt: 0, errorCode: "target_unavailable" },
                        { id: admitted.id, state: "failed", attempt: 1, errorCode: "target_unavailable" },
                    ]);
                    return;
                } else {
                    expect(await setFixed(false, 1)).toMatchObject({ ok: true });
                    await wake();
                    const nextResponse = await claim();
                    expect(nextResponse.statusCode, nextResponse.body).toBe(200);
                    const next = AutomationV3WorkerClaimResponseSchema.parse(nextResponse.json());
                    expect(next.run?.id).toBe(waiting.id);
                    if (!next.keptStart) throw new Error("Missing edited kept start");
                    const nextMaterial = await open(next.keptStart);
                    expect(resolveLeveledSettingV1({ ...next.keptStart.sharedWorkSettings, id: HELPER_QUIET_REPORT_SETTING_ID,
                        memberDefaults: { settings: nextMaterial?.savedWorkSettings?.member } })).toMatchObject({
                        status: "available", source: "member", value: { afterMinutes: null },
                    });
                    expect(nextMaterial).toMatchObject({ mode, material: {
                        scope: { templateVersion: editedGrant.templateVersion, armingGrantId: editedGrant.armingGrantId },
                        definition: edited.definition,
                        signIns: { startContent: edited.startContent },
                    } });
                    const refusal = { restrictedMachine: true, keptStart: true, errorCode: "invalid_input", accountId,
                        runId: waiting.id, machineId, installationId, attempt: next.run!.attempt,
                        accountCurrentness: next.accountCurrentness!,
                    } as const;
                    expect(await failUninitializedWorkflowRunForPrivateRefusal(refusal)).toBe(true);
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: waiting.id },
                        select: { state: true, errorCode: true, workflowCustodyState: true },
                    })).toEqual({ state: "failed", errorCode: "invalid_input", workflowCustodyState: "settled" });
                }

                await db.automationRun.update({ where: { id: admitted.id }, data: { leaseExpiresAt: new Date(Date.now() - 1) } });
                const recovered = await claim(installationId, false);
                expect(recovered.statusCode, recovered.body).toBe(200);
                const reclaimed = AutomationV3WorkerClaimResponseSchema.parse(recovered.json());
                expect(reclaimed).toMatchObject({ run: { id: admitted.id, attempt: 2 },
                    keptStart: { armingGrantId: first.keptStart.armingGrantId } });
                expect(reclaimed.keptStart).not.toHaveProperty("sharedProjectId");
                expect(reclaimed.keptStart).not.toHaveProperty("sharedWorkSettings");
                expect(reclaimed.keptStart?.keptMaterial).not.toHaveProperty("workSettings");
                if (!reclaimed.keptStart) throw new Error("Missing legacy compatible kept start");
                await expect(open(reclaimed.keptStart)).resolves.toMatchObject({ mode });
                const projectMembership = await db.teamMembership.findFirstOrThrow({ where: { accountId, teamId: projectTeam.id } });
                expect(await inTx(tx => removeTeamMemberForActorInTx(tx, {
                    teamId: projectTeam.id, actorAccountId: custodianAccountId, membershipId: projectMembership.id,
                    authentication: { authenticationAuthority: "present_user" },
                }))).toMatchObject({ ok: true });
                const plainRead = await inTx(tx => readProjectSourceInTx(tx, accountId, { serverId: homeId, sourceId: sharedProjectId }));
                expect(plainRead).toMatchObject({ ok: false, error: "source_unavailable" });

                await inTx(tx => cancelWorkflowRunTx(tx, { accountId, runId: admitted.id, expectedRevision: 0,
                    accountEncryptionMode: mode }));
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.id },
                    select: { state: true, workflowCustodyState: true } })).toEqual({ state: "cancelled", workflowCustodyState: "settled" });
                const settled = await db.automationRunAssignment.findUniqueOrThrow({ where: { runId_machineId: { runId: admitted.id, machineId } } });
                expect(settled.restrictedRunGrant).toMatchObject({ keptStart: { v: 1, machineId, installationId, automationId } });
                expect(settled.restrictedRunGrant).not.toHaveProperty("keptStart.frozen");

                await db.machine.update({ where: { id: machineId }, data: { active: false } });
                const afterLeaving = await queue(firstTrigger);
                await wake();
                const afterLeavingResponse = await claim();
                expect(afterLeavingResponse.statusCode, afterLeavingResponse.body).toBe(200);
                const afterLeavingClaim = AutomationV3WorkerClaimResponseSchema.parse(afterLeavingResponse.json());
                expect(afterLeavingClaim.run?.id).toBe(afterLeaving.id);
                expect(afterLeavingClaim.keptStart?.sharedWorkSettings).toMatchObject({
                    projectDefaults: null,
                    readFailures: { project: { errorCode: plainRead.ok ? "unexpected_success" : plainRead.error } },
                });
                expect(afterLeavingClaim.keptStart?.sharedWorkSettings).not.toHaveProperty("teamDefaults");
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(["available", "archived", "deleted", "owned by another Account"] as const)(
        "routes the scheduled occurrence to the selected Session at due time (%s)", async targetState => {
        const originMachineId = randomUUID();
        const selectedMachineId = randomUUID();
        const { accountId } = await createAccountWithMachine(originMachineId, "plain");
        const selectedAccountId = targetState === "owned by another Account"
            ? (await createAccountWithMachine(selectedMachineId, "plain")).accountId
            : accountId;
        if (selectedAccountId === accountId) {
            await db.machine.create({ data: { id: selectedMachineId, accountId, metadata: "{}" } });
        }
        await Promise.all([publishInstalledTestMachine(originMachineId), publishInstalledTestMachine(selectedMachineId)]);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: selectedMachineId } });
        if (!installationId) throw new Error("Expected an installed computer");
        const origin = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" } });
        const selected = await db.session.create({
            data: { accountId: selectedAccountId, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" },
        });
        const rule = await createAutomationWithAssignments({ accountId, machineIds: [originMachineId], name: "Repeat in another Session" });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/saved-project", prompt: "Work",
            conversation: { kind: "existing_session", sessionId: selected.id, machineId: originMachineId } });
        if (recipe.workflow.t !== "plain") throw new Error("Expected plain recipe fixture");
        await db.automation.update({ where: { id: rule.id }, data: {
            targetType: null, workflowDefinitionId: null, scopeSessionId: origin.id,
            templateCiphertext: JSON.stringify({ ...recipe, selectedSessionId: selected.id, workflow: {
                t: "plain", v: { ...recipe.workflow.v, scopeSessionId: origin.id, selectedSessionId: selected.id },
            } }),
        } });
        if (targetState === "deleted") {
            await db.session.delete({ where: { id: selected.id } });
        } else {
            const homeId = await getOrCreateServerIdentityId(process.env);
            await db.accessKey.create({ data: { accountId: selectedAccountId, sessionId: selected.id, machineId: selectedMachineId, data: "{}" } });
            await inTx(tx => writeSessionRuntimeMachineTargetInTx(tx, { id: selected.id }, {
                homeId, accountId: selectedAccountId, sessionId: selected.id, machineId: selectedMachineId, installationId,
            }));
            if (targetState === "archived") {
                await db.session.update({ where: { id: selected.id }, data: { archivedAt: new Date() } });
            }
        }

        const now = new Date();
        await db.automationTrigger.update({ where: { id: rule.triggerId }, data: { nextRunAt: now } });
        await runAutomationScheduleWorkerPass({ now });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: rule.id },
            select: { id: true, state: true, errorCode: true, automationScopeSessionId: true,
                assignments: { select: { machineId: true, admittedMachineInstallationId: true } } },
        });
        if (targetState !== "available") {
            expect(run).toMatchObject({ state: "failed", errorCode: "workflow_conversation_unavailable", assignments: [] });
            return;
        }

        expect(run).toMatchObject({ state: "queued", errorCode: null, automationScopeSessionId: origin.id,
            assignments: [{ machineId: selectedMachineId, admittedMachineInstallationId: installationId }] });
        const claim = (machineId: string) => claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, scope: "workflow" });
        await expect(claim(originMachineId)).resolves.toMatchObject({ run: null });
        const claimRequest = { machineInstallationId: installationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 300_000) };
        const claimSelected = () => claimAutomationRun({ accountId, machineId: selectedMachineId, leaseDurationMs: 30_000,
            scope: "workflow", claimRequest });
        const response = toAutomationV3WorkerClaimResponse(await claimSelected());
        expect(response.run).toMatchObject({ id: run.id, admittedSelectedSessionId: selected.id });
        const replay = toAutomationV3WorkerClaimResponse(await claimSelected());
        expect(replay.run).toMatchObject({ id: run.id, attempt: response.run?.attempt,
            admittedSelectedSessionId: selected.id });
    });

    it.each(["portable", "chat-write", "report-only", "encrypted-report-only", "encrypted-chat-with-report-hints"] as const)("moves one scheduled occurrence when its admitted scope permits it (%s)", async binding => {
        const firstMachine = randomUUID();
        const newMachine = randomUUID();
        const mismatchedReportHint = binding === "encrypted-chat-with-report-hints";
        const encrypted = binding === "encrypted-report-only" || mismatchedReportHint ? await createEnrolledE2eeFixtureAccount() : null;
        const accountId = encrypted?.id ?? (await createAccountWithMachine(firstMachine, "plain")).accountId;
        if (encrypted) await db.machine.create({ data: { id: firstMachine, accountId, metadata: "{}" } });
        const otherMachine = randomUUID();
        const { accountId: otherAccount } = await createAccountWithMachine(otherMachine, "plain");
        const session = binding !== "portable"
            ? await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: encrypted ? 'e2ee' : 'plain' } })
            : null;
        await db.machine.create({ data: { id: newMachine, accountId, metadata: "{}" } });
        await Promise.all([publishInstalledTestMachine(firstMachine), publishInstalledTestMachine(newMachine)]);
        const rule = await createAutomationWithAssignments({ accountId, machineIds: [firstMachine], name: "One movable occurrence" });
        const sealedReportOnly = binding === "report-only" || binding === "encrypted-report-only";
        const reportOnlyHint = sealedReportOnly || mismatchedReportHint;
        const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: encrypted
            ? (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { accountScopedWriteV2At: true } }))
                .accountScopedWriteV2At?.getTime() ?? null
            : null });
        const source = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/chosen-project", prompt: "Work",
            conversation: { kind: binding === "chat-write" || mismatchedReportHint ? "origin_session" : "fresh" } });
        if (source.workflow.t !== "plain") throw new Error("Expected plain recipe fixture");
        const definition = { ...source.workflow.v,
            ...(session ? { scopeSessionId: session.id } : {}), ...(sealedReportOnly ? { reportOnly: true } : {}),
        };
        const workflow = encrypted ? { t: "encrypted", c: sealAccountScopedBlobCiphertext({
            kind: "automation_template_payload", material: encrypted.cliEncryption, payload: definition,
            writePolicy, randomBytes: tweetnacl.randomBytes,
        }) } : { t: "plain", v: definition };
        const templateCiphertext = JSON.stringify({ ...source, ...(reportOnlyHint ? { reportOnly: true } : {}), workflow });
        await db.automation.update({ where: { id: rule.id }, data: {
            targetType: null, workflowDefinitionId: mismatchedReportHint ? null : "builtin:keep-going",
            scopeSessionId: session?.id ?? null, templateCiphertext,
        } });
        const now = new Date();
        const latestCause = scheduleRunCause(rule.triggerId);
        const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: rule.id, now,
            cause: AutomationRunCauseSchema.parse({
                kind: "trigger", triggerId: rule.triggerId, triggerRevision: 0, triggerKind: "schedule",
                occurredAt: now.getTime(), occurrenceKey: latestCause.occurrenceKey, evidence: { scheduledFor: now.getTime() },
            }),
        }));
        if (admitted.kind !== "admitted") throw new Error("Expected admitted Workflow Run");
        const runId = admitted.run.id;
        const before = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
        const token = 'workflow-move-fixture';
        await withAuthenticatedTestApp(app => {
            if (mismatchedReportHint) app.addHook('onRequest', async request => {
                if (request.headers.authorization === `Bearer ${token}`) request.headers['x-test-user-id'] = accountId;
            });
            registerAutomationV3Routes(app);
            registerWorkflowRunStorageRoutes(app);
        }, async app => {
            const read = async () => {
                const response = await app.inject({
                    method: "POST", url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": accountId },
                    payload: { operation: "list", request: { runId }, pageByteLimit: 64_000 },
                });
                expect(response.statusCode, response.body).toBe(200);
                return WorkflowRunSummaryV1Schema.parse(response.json().runs[0]);
            };
            const move = (machineId: string, expectedRevision = before.revision, userId = accountId) => app.inject({
                method: "POST", url: `/v3/automations/runs/${runId}/move`,
                headers: { "x-test-user-id": userId }, payload: { machineId, expectedRevision },
            });
            if (binding === "chat-write") {
                const bound = await move(newMachine);
                expect(bound.statusCode, bound.body).toBe(409);
                expect(bound.json()).toMatchObject({ error: "ineligible_state" });
                expect(await read()).toMatchObject({ id: runId, moveScopeEligible: false, machineId: firstMachine });
                return;
            }
            const foreign = await move(newMachine, before.revision, otherAccount);
            expect.soft(foreign.statusCode).toBe(404);
            expect.soft(foreign.json()).toMatchObject({ error: "automation_run_not_found" });
            const unavailable = await move(otherMachine);
            expect.soft(unavailable.json()).toMatchObject({ error: "target_unavailable" });
            const stale = await move(newMachine, before.revision + 1);
            expect.soft(stale.json()).toMatchObject({ error: "currentness_conflict" });
            const waiting = await read();
            const moved = await move(newMachine);
            expect(moved.statusCode, moved.body).toBe(200);
            expect(waiting).toMatchObject({ id: runId, moveScopeEligible: true,
                origin: { kind: "automation", cause: { triggerId: rule.triggerId, evidence: { scheduledFor: now.getTime() } } },
                automationScopeSessionId: session?.id ?? null, machineId: firstMachine,
            });
            const replayed = await move(newMachine);
            expect(replayed.statusCode, replayed.body).toBe(200);
            expect(replayed.json()).toEqual(moved.json());
            const after = await db.automationRun.findUniqueOrThrow({ where: { id: runId }, include: { assignments: true } });
            expect(after).toMatchObject({ id: runId, automationId: before.automationId, dueAt: before.dueAt,
                occurrenceKey: before.occurrenceKey, executionInputEnvelope: before.executionInputEnvelope, revision: before.revision + 1, assignments: [{ machineId: newMachine }],
            });
            expect(after).toMatchObject({ scheduledAt: before.scheduledAt, triggerId: before.triggerId,
                originSessionId: before.originSessionId, automationScopeSessionId: before.automationScopeSessionId,
                admittedPresetPlacement: before.admittedPresetPlacement,
            });
            expect(await read()).toMatchObject({ id: runId, moveScopeEligible: true, machineId: newMachine,
                origin: waiting.origin, automationScopeSessionId: waiting.automationScopeSessionId,
            });
            expect(await db.automation.findUniqueOrThrow({ where: { id: rule.id },
                select: { templateCiphertext: true, assignments: { select: { machineId: true } } },
            })).toEqual({ templateCiphertext, assignments: [{ machineId: firstMachine }] });
            const claim = (machineId: string) => claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, scope: "workflow" });
            await expect(claim(firstMachine)).resolves.toMatchObject({ run: null });
            if (mismatchedReportHint) {
                if (!encrypted || !session) throw new Error('Expected the encrypted origin Session fixture');
                expect(JSON.parse(templateCiphertext)).toMatchObject({ reportOnly: true, workflow: { t: 'encrypted' } });
                expect(after.admittedPresetPlacement).toMatchObject({ reportOnly: true });
                expect(definition).not.toHaveProperty('reportOnly');
                expect(definition.inlineDefinition?.defaults.conversation).toEqual({ kind: 'origin_session' });

                const keyPair = installationKeyPairFixture();
                const { installationId } = await db.machine.update({ where: { id: newMachine },
                    data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) }, select: { installationId: true },
                });
                if (!installationId) throw new Error('Expected the moved Run to have an enrolled computer');
                const origin = 'http://workflow-move.test';
                const restore = installAxiosFastifyAdapter({ app, origin, restoreSignedRequests: true });
                try {
                    const createPublisherHeader = async (request: Readonly<{ method: 'GET' | 'POST'; path: string; body: unknown }>) =>
                        createSignedPluginInstallationPublisherHeader({ ...request, keyPair, machineId: newMachine, installationId, nonce: randomUUID() });
                    const client = runWithServerHttpBaseUrl(origin, () => createAutomationClaimClient({ token, createPublisherHeader }));
                    const claimed = await client.claimRun({ machineId: newMachine, leaseDurationMs: 30_000, scope: 'workflow' });
                    if (claimed.run === null || claimed.accountCurrentness.mode !== 'e2ee') throw new Error('Expected the encrypted Workflow claim');
                    expect(claimed.run).toMatchObject({ id: runId, executionInputEnvelope: after.executionInputEnvelope });
                    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
                        material: encrypted.cliEncryption, dataKeyPublicKey: encrypted.cliEncryption.publicKey });
                    if (!material?.contentPublicKeyFingerprint) throw new Error('Expected the enrolled Account content key');
                    const resolveAccountEncryption = async () => ({ kind: 'available' as const, witness: claimed.accountCurrentness,
                        material, writePolicy });
                    const context = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' } as const;
                    const transport = vi.fn(async (): Promise<never> => { throw new Error('A refused Run cannot start a step'); });
                    const storage = createWorkflowRunStorageClient({ token, serverHttpBaseUrl: origin, machineId: newMachine, createPublisherHeader });
                    const coordinate = createProductionWorkflowRunCoordinator({ token, accountId, machineId: newMachine, storage,
                        resolveAccountEncryption, resolveControllerContext: async () => context, isAcceptedAuthorizationCurrent: async () => true,
                        prepareAcceptedWorkspaceTarget: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
                            machineId: newMachine, directory: projectTarget.directory!, checkoutRootPath: projectTarget.directory!,
                        } } }),
                        resolveMaterializationHost: async ({ directory, workDepth }) => ({
                            effects: { resolveTargetAvailability: async () => true, resolveSessionTarget: async () => ({
                                address: { serverId: 'home', sessionId: session.id }, machineId: firstMachine,
                            }) },
                            admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
                                { kind: 'workflow_run_leaf', leaf }, { caller: { kind: 'originless', runId, runDepth: workDepth },
                                    baseline: { machineId: newMachine, directory }, ledSubtreeSessionIds: [], roles: {},
                                    workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling }),
                        }),
                        execution: { credentials: { token, encryption: encrypted.cliEncryption }, serverId: 'home',
                            machineAdmissionTransport: transport, resolveExistingSessionConversation: async () => null,
                            detachedRun: { actionExecutor: { execute: transport }, buildActionContext: () => context },
                        },
                    });
                    let startResult: Awaited<ReturnType<typeof coordinate>> | undefined;
                    await runWithServerHttpBaseUrl(origin, () => executeClaimedRun({
                        machineId: newMachine, claimClient: client, claimed, heartbeatMs: 5_000, leaseDurationMs: 30_000,
                        resolveAutomationAccountEncryption: resolveAccountEncryption,
                        coordinateWorkflowRun: async claim => (startResult = await coordinate(claim)),
                    }));
                    expect(startResult).toMatchObject({ state: 'failed', reason: 'session_trigger_project_mismatch', admission: 'refused' });
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
                        state: 'failed', errorCode: 'session_trigger_project_mismatch', startedAt: null, producedSessionId: null,
                        workflowAcceptedSnapshotEnvelope: null, workflowCheckpointEnvelope: null,
                    });
                    expect(await db.workflowRunInvocation.count({ where: { runId } })).toBe(0);
                    expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(0);
                    expect(transport).not.toHaveBeenCalled();
                } finally {
                    restore();
                }
                return;
            }
            const claimResult = await claim(newMachine);
            expect(claimResult).toMatchObject({ run: { id: runId, state: "claimed" } });
            const claimedReplay = await move(newMachine);
            expect.soft(claimedReplay.statusCode, claimedReplay.body).toBe(200);
            expect.soft(claimedReplay.json()).toMatchObject({ run: { id: runId, state: "claimed",
                revision: claimResult.run!.revision } });
            const claimed = await move(firstMachine, claimResult.run!.revision);
            expect(claimed.json()).toMatchObject({ error: "ineligible_state" });
        });
    });

    it.each(["original", "removed destination"] as const)("undoes an untaken Skip only with a usable frozen target (%s)", async target => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId, "plain");
        const { accountId: otherAccount } = await createAccountWithMachine(randomUUID(), "plain");
        const destination = target === "removed destination" ? randomUUID() : null;
        if (destination) {
            await db.machine.create({ data: { id: destination, accountId, metadata: "{}" } });
        }
        await Promise.all([machineId, ...(destination ? [destination] : [])].map(publishInstalledTestMachine));
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: "One skipped date" });
        await db.automation.update({ where: { id: automation.id }, data: {
            targetType: null, workflowDefinitionId: "builtin:keep-going",
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Work" })),
        } });
        const now = new Date();
        const cause = AutomationRunCauseSchema.parse({ kind: "trigger", triggerId: automation.triggerId, triggerRevision: 0,
            triggerKind: "schedule", occurredAt: now.getTime(), occurrenceKey: scheduleRunCause(automation.triggerId).occurrenceKey,
            evidence: { scheduledFor: now.getTime() } });
        const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: automation.id, now, cause }));
        if (admitted.kind !== "admitted") throw new Error("Expected admitted Workflow Run");
        const { id: runId, revision } = admitted.run;
        await withAuthenticatedTestApp(app => {
            registerAutomationV3Routes(app);
            registerWorkflowRunStorageRoutes(app);
            if (destination) machinesRoutes(app);
        }, async app => {
            const headers = { "x-test-user-id": accountId };
            const storage = (payload: object) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", headers, payload });
            const stop = (expectedRevision: number) => storage({ operation: "cancel", runId, expectedRevision });
            const read = async () => {
                const response = await storage({ operation: "list", request: { runId }, pageByteLimit: 64_000 });
                expect(response.statusCode, response.body).toBe(200);
                return WorkflowRunSummaryV1Schema.parse(response.json().runs[0]);
            };
            const undo = (expectedRevision: number, userId = accountId) => app.inject({
                method: "POST", url: `/v3/automations/runs/${runId}/undo-skip`,
                headers: { "x-test-user-id": userId }, payload: { expectedRevision },
            });
            const claim = (computer = machineId) => claimAutomationRun({
                accountId, machineId: computer, leaseDurationMs: 30_000, scope: "workflow",
            });
            const before = await read();
            expect(before).toMatchObject({ id: runId, revision, state: "queued", machineId });
            if (destination) {
                const moved = await app.inject({ method: "POST", url: `/v3/automations/runs/${runId}/move`, headers,
                    payload: { expectedRevision: revision, machineId: destination } });
                expect(moved.statusCode, moved.body).toBe(200);
                expect(await read()).toMatchObject({ state: "queued", machineId: destination });
            }
            const stopped = await stop((await read()).revision);
            expect(stopped.statusCode, stopped.body).toBe(200);
            const skipped = await read();
            expect(skipped).toMatchObject({ id: runId, state: "cancelled", origin: before.origin });
            expect.soft(skipped).toMatchObject({ wasTaken: false });
            await expect(claim()).resolves.toMatchObject({ run: null });
            if (destination) {
                const revoke = await app.inject({ method: "POST", url: `/v1/machines/${destination}/revoke`,
                    headers: { ...headers, ...currentAccountStoredContentCompatibilityHeaders } });
                expect(revoke.statusCode, revoke.body).toBe(200);
                expect(revoke.json()).toMatchObject({ machine: { id: destination, revokedAt: expect.any(Number) } });
                expect(await read()).toMatchObject({ revision: skipped.revision, state: "cancelled", machineId: destination });
                const refused = await undo(skipped.revision);
                expect.soft(refused.statusCode, refused.body).toBe(409);
                expect.soft(refused.json()).toEqual({ error: "target_unavailable" });
                expect.soft(await read()).toMatchObject({ revision: skipped.revision, state: "cancelled", machineId: destination });
                await expect(claim()).resolves.toMatchObject({ run: null });
                await expect(claim(destination)).resolves.toMatchObject({ run: null });
                return;
            }
            expect.soft((await undo(skipped.revision, otherAccount)).json()).toEqual({ error: "automation_run_not_found" });
            expect.soft((await undo(revision)).json()).toEqual({ error: "currentness_conflict" });
            const restored = await undo(skipped.revision);
            expect(restored.statusCode, restored.body).toBe(200);
            expect(AutomationV3RunMutationResponseSchema.parse(restored.json()).run).toMatchObject({
                id: runId, revision: skipped.revision + 1, state: "queued", dueAt: now.getTime(), finishedAt: null,
            });
            expect((await undo(skipped.revision)).json()).toEqual({ error: "currentness_conflict" });
            expect(await read()).toMatchObject({ id: runId, state: "queued", origin: before.origin, machineId, finishedAt: null });
            const claimed = await claim();
            expect(claimed).toMatchObject({ run: { id: runId, state: "claimed", attempt: 1, claimedByMachineId: machineId } });
            const stoppedAfterClaim = await stop(claimed.run!.revision);
            expect(stoppedAfterClaim.statusCode, stoppedAfterClaim.body).toBe(200);
            const cancelled = await read();
            expect(cancelled).toMatchObject({ state: "cancelled", wasTaken: true });
            expect((await undo(cancelled.revision)).json()).toEqual({ error: "ineligible_state" });
        });
    });

    it("refuses Undo after the same schedule's later date was taken and leaves the skipped date closed", async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId, "plain");
        await publishInstalledTestMachine(machineId);
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: "Repeating dates" });
        await db.automation.update({ where: { id: automation.id }, data: {
            targetType: null, workflowDefinitionId: "builtin:keep-going",
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Work" })),
        } });
        const otherTrigger = await db.automationTrigger.create({ data: {
            automationId: automation.id, kind: "schedule", scheduleKind: "interval", everyMs: 60_000,
        } });
        const firstDate = Date.now() - 5 * 60_000;
        const admitDate = async (trigger: string, minutesAfterFirst: number) => {
            const triggerId = AutomationTriggerIdSchema.parse(trigger);
            const scheduledFor = firstDate + minutesAfterFirst * 60_000;
            const cause = AutomationRunCauseSchema.parse({
                kind: "trigger", triggerId, triggerRevision: 0, triggerKind: "schedule",
                occurredAt: scheduledFor, evidence: { scheduledFor },
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: "schedule", scheduledFor } }),
            });
            const outcome = await inTx(tx => admitAutomationRunTx({
                tx, accountId, automationId: automation.id, now: new Date(scheduledFor), cause,
            }));
            if (outcome.kind !== "admitted") throw new Error(`Fixture admission returned ${outcome.kind}`);
            return outcome.run;
        };

        await withAuthenticatedTestApp(app => {
            registerAutomationV3Routes(app);
            registerWorkflowRunStorageRoutes(app);
        }, async app => {
            const headers = { "x-test-user-id": accountId };
            const storage = (payload: object) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", headers, payload });
            const stop = async (run: { id: string; revision: number }) => {
                const response = await storage({ operation: "cancel", runId: run.id, expectedRevision: run.revision });
                expect(response.statusCode, response.body).toBe(200);
                const stored = await storage({ operation: "list", request: { runId: run.id }, pageByteLimit: 64_000 });
                expect(stored.statusCode, stored.body).toBe(200);
                return WorkflowRunSummaryV1Schema.parse(stored.json().runs[0]);
            };
            const undo = (run: { id: string; revision: number }) => app.inject({
                method: "POST", url: `/v3/automations/runs/${run.id}/undo-skip`,
                headers, payload: { expectedRevision: run.revision },
            });
            const takeThenStop = async (runId: string) => {
                const claimed = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, scope: "workflow" });
                expect(claimed).toMatchObject({ run: { id: runId, state: "claimed", attempt: 1 } });
                expect(await stop(claimed.run!)).toMatchObject({ id: runId, state: "cancelled", wasTaken: true });
            };

            const earlier = await stop(await admitDate(automation.triggerId, 0));
            const differentSchedule = await admitDate(otherTrigger.id, 1);
            await takeThenStop(differentSchedule.id);
            const restored = await undo(earlier);
            expect(restored.statusCode, restored.body).toBe(200);
            await takeThenStop(earlier.id);

            const skipped = await stop(await admitDate(automation.triggerId, 2));
            const later = await admitDate(automation.triggerId, 3);
            await takeThenStop(later.id);
            const refused = await undo(skipped);
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ error: "automation_later_occurrence_taken" });
            const stored = await storage({ operation: "list", request: { runId: skipped.id }, pageByteLimit: 64_000 });
            expect(stored.statusCode, stored.body).toBe(200);
            expect(WorkflowRunSummaryV1Schema.parse(stored.json().runs[0])).toMatchObject({
                id: skipped.id, state: "cancelled", revision: skipped.revision, wasTaken: false,
            });
            await expect(claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, scope: "workflow" }))
                .resolves.toMatchObject({ run: null });
            const occurrences = await db.automationRun.findMany({ where: { automationId: automation.id },
                select: { triggerId: true, causeScheduledFor: true } });
            const occurrenceKeys = occurrences.map(run => `${run.triggerId}:${run.causeScheduledFor?.getTime() ?? 'none'}`);
            expect(occurrences).toHaveLength(4);
            expect(new Set(occurrenceKeys).size).toBe(occurrences.length);
        });
    });

    it("returns the current Run when a Move is repeated after the chosen computer starts", async () => {
        const original = randomUUID();
        const destination = randomUUID();
        const { accountId } = await createAccountWithMachine(original, "plain");
        await db.machine.create({ data: { id: destination, accountId, metadata: "{}" } });
        await Promise.all([publishInstalledTestMachine(original), publishInstalledTestMachine(destination)]);
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [original], name: "One scheduled Session" });
        const cause = scheduleRunCause(automation.triggerId);
        const before = await db.automationRun.create({ data: {
            accountId, automationId: automation.id, ...cause, state: "queued",
            scheduledAt: cause.causeScheduledFor, dueAt: cause.causeScheduledFor,
            automationScopeCaptured: true, executionInputEnvelope: strictPlainRecipeForAssignments([original]),
            assignments: frozenRunAssignments([original]),
        } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const move = () => app.inject({
                method: "POST", url: `/v3/automations/runs/${before.id}/move`,
                headers: { "x-test-user-id": accountId }, payload: { machineId: destination, expectedRevision: before.revision },
            });
            const moved = await move();
            expect(moved.statusCode, moved.body).toBe(200);
            const claim = await claimAutomationRun({ accountId, machineId: destination, leaseDurationMs: 30_000 });
            expect(claim.run?.id).toBe(before.id);
            expect(claim.accountCurrentness).not.toBeNull();
            const started = await startAutomationRun({ accountId, runId: before.id, machineId: destination,
                attempt: claim.run!.attempt, accountCurrentness: claim.accountCurrentness!,
            });
            expect(started?.run.state).toBe("running");

            const repeated = await move();
            expect(repeated.statusCode, repeated.body).toBe(200);
            expect(repeated.json()).toMatchObject({ run: { id: before.id, state: "running", revision: started!.run.revision } });
        });
    });

    it.each([
        { mode: "plain", kind: "repository" },
        { mode: "e2ee", kind: "repository" },
        { mode: "plain", kind: "inline" },
        { mode: "e2ee", kind: "inline" },
    ] as const)("moves and claims a Project occurrence with a recoverable missing checkout ($mode $kind)", async ({ mode, kind }) => {
        const original = randomUUID();
        const destination = randomUUID();
        const secondDestination = randomUUID();
        const encrypted = mode === "e2ee" ? await createEnrolledE2eeFixtureAccount() : null;
        const accountId = encrypted?.id ?? (await createAccountWithMachine(original, "plain")).accountId;
        if (encrypted) await db.machine.create({ data: { id: original, accountId, metadata: "{}" } });
        await db.machine.create({ data: { id: destination, accountId, metadata: "{}" } });
        if (encrypted) await db.machine.create({ data: { id: secondDestination, accountId, metadata: "{}" } });
        await Promise.all([publishInstalledTestMachine(original), publishInstalledTestMachine(destination),
            ...(encrypted ? [publishInstalledTestMachine(secondDestination)] : [])]);
        const homeId = await getOrCreateServerIdentityId(process.env);
        const workflow = 'repo:.happier/workflows/nightly.yaml';
        const rule = await createAutomationWithAssignments({ accountId, machineIds: [original], name: "Project occurrence" });
        const template = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/source", prompt: "Work" });
        if (template.workflow.t !== "plain") throw new Error("Expected plain fixture");
        const workspace = { directory: "/source", workspaceRefId: "source" };
        const definition = kind === "repository" ? { workspace, executionTarget: { kind: "session" },
            workflowTarget: { workflowDefinitionId: workflow, owner: null } } : { ...template.workflow.v, workspace };
        const content = encrypted ? { t: "encrypted", c: sealAccountScopedBlobCiphertext({
            kind: "automation_template_payload", material: encrypted.cliEncryption, payload: definition,
            writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At:
                (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { accountScopedWriteV2At: true } }))
                    .accountScopedWriteV2At?.getTime() ?? null,
            }), randomBytes: tweetnacl.randomBytes,
        }) } : { t: "plain", v: definition };
        await db.automation.update({ where: { id: rule.id }, data: {
            targetType: null, workflowDefinitionId: kind === "inline" ? null : encrypted ? PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1 : workflow,
            templateCiphertext: JSON.stringify({ ...template, workflow: content }),
        } });
        const now = new Date();
        const cause = AutomationRunCauseSchema.parse({
            kind: "trigger", triggerId: rule.triggerId, triggerRevision: 0, triggerKind: "schedule",
            occurredAt: now.getTime(), occurrenceKey: scheduleRunCause(rule.triggerId).occurrenceKey, evidence: { scheduledFor: now.getTime() },
        });
        const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: rule.id, now, cause }));
        if (admitted.kind !== "admitted") throw new Error("Expected admitted Workflow Run");
        const runId = admitted.run.id;
        const before = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
        const graph = { kind: "relationship-graph" } as const;
        let graphRevision: 'absent' | number = 'absent';
        const addCheckout = async (id: string, machineId: string, rootPath: string, projectKey: string) => {
            const key = { kind: "workspace-ref", serverId: homeId, id } as const;
            const result = await mutateProjectAccountRows({ accountId, request: { topologyChange: true, expectedRefs: [], mutations: [{
                key, expectedRevision: "absent", content: { t: "plain", v: {
                    key, value: { id, serverId: homeId, machineId, rootPath, projectKey, createdAtMs: 1 },
                } },
            }, { key: graph, expectedRevision: graphRevision, content: {
                t: "plain", v: { key: graph, value: { relationships: [] } },
            } }] } });
            expect(result).toMatchObject({ status: "updated" });
            if (result.status === "updated") graphRevision = result.rows.find(row => row.key.kind === "relationship-graph")!.revision;
        };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const move = (machineId = destination, expectedRevision = before.revision) => app.inject({
                method: "POST", url: `/v3/automations/runs/${runId}/move`,
                headers: { "x-test-user-id": accountId }, payload: { machineId, expectedRevision },
            });
            if (!encrypted) {
                await addCheckout("source", original, "/source", "nightly");
                await addCheckout("unrelated", destination, "/source", "other-project");
                const refused = await move();
                expect(refused.statusCode, refused.body).toBe(422);
                expect(refused.json()).toMatchObject({ error: "target_unavailable",
                    details: { reason: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } });
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId }, include: { assignments: true } }))
                    .toMatchObject({ revision: before.revision, assignments: [{ machineId: original }] });
                await addCheckout("destination", destination, "/destination", "nightly");
            }
            const moved = await move();
            expect(moved.statusCode, moved.body).toBe(200);
            expect((await move()).json()).toEqual(moved.json());
            const claim = (machineId: string) => claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, scope: "workflow" });
            await expect(claim(original)).resolves.toMatchObject({ run: null });
            const claimed = await claim(destination);
            expect(claimed).toMatchObject({ run: { id: runId, executionInputEnvelope: before.executionInputEnvelope } });
            if (encrypted) {
                const failed = await failAutomationRun({ accountId, runId, machineId: destination, attempt: claimed.run!.attempt,
                    accountCurrentness: claimed.accountCurrentness!, errorCode: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 });
                expect(failed).toMatchObject({ state: "failed", errorCode: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 });
                const retry = await move(original, failed!.revision);
                expect(retry.statusCode, retry.body).toBe(200);
                expect((await move(original, failed!.revision)).json()).toEqual(retry.json());

                const retryRevision = retry.json().run.revision;
                const movedAgain = await move(secondDestination, retryRevision);
                expect(movedAgain.statusCode, movedAgain.body).toBe(200);
                expect(movedAgain.json()).toMatchObject({ run: { id: runId, dueAt: before.dueAt.getTime(), state: "queued" } });
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId }, include: { assignments: true } }))
                    .toMatchObject({ occurrenceKey: before.occurrenceKey, assignments: [{ machineId: secondDestination }] });
                await expect(claim(destination)).resolves.toMatchObject({ run: null });
                await expect(claim(original)).resolves.toMatchObject({ run: null });
                const recovered = await claim(secondDestination);
                expect(recovered).toMatchObject({ run: {
                    id: runId, attempt: claimed.run!.attempt + 1, executionInputEnvelope: before.executionInputEnvelope,
                } });
                const claimedReplay = await move(secondDestination, retryRevision);
                expect.soft(claimedReplay.statusCode, claimedReplay.body).toBe(200);
                expect.soft(claimedReplay.json()).toMatchObject({ run: { id: runId, state: "claimed",
                    revision: recovered.run!.revision } });
                const different = await move(destination, recovered.run!.revision);
                expect(different.statusCode, different.body).toBe(409);
                expect(different.json()).toMatchObject({ error: "ineligible_state" });
            }
        });
    });

    it("claims High before older Normal runs and releases a capped rule's queued work after settlement", async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId, "plain");
        await publishInstalledTestMachine(machineId);
        const createRule = async (name: string) => {
            const rule = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name });
            await db.automation.update({ where: { id: rule.id }, data: {
                targetType: null, workflowDefinitionId: "builtin:keep-going",
                templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Work" })),
            } });
            return rule;
        };
        const normal = await createRule("Normal");
        const urgent = await createRule("Urgent");
        await updateAutomation({ accountId, automationId: urgent.id, expectedTemplateVersion: 1,
            input: { priority: "high", maxConcurrentRuns: 1 } });
        const admit = async (rule: typeof normal, now: Date) => {
            const result = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: rule.id, now,
                cause: AutomationRunCauseSchema.parse({ kind: "trigger", triggerId: rule.triggerId, triggerRevision: 0,
                    triggerKind: "schedule", occurredAt: now.getTime(),
                    occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                    evidence: { scheduledFor: now.getTime() } }),
            }));
            if (result.kind !== "admitted") throw new Error("Expected admitted Workflow Run");
            return result.run.id;
        };
        const recent = new Date();
        const older = new Date(recent.getTime() - 2_000);
        const normalFirst = await admit(normal, older);
        const normalSecond = await admit(normal, older);
        const urgentFirst = await admit(urgent, new Date(recent.getTime() - 1_000));
        const urgentSecond = await admit(urgent, recent);
        const claim = () => claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000,
            scope: "workflow" });
        await expect(claim()).resolves.toMatchObject({ run: { id: urgentFirst } });
        const normalClaims = await Promise.all([claim(), claim()]);
        expect(normalClaims.map(result => result.run?.id)).toEqual(expect.arrayContaining([normalFirst, normalSecond]));
        await expect(claim()).resolves.toMatchObject({ run: null });
        await expect(cancelAutomationRun({ accountId, runId: urgentFirst })).resolves.toMatchObject({ state: "cancelled" });
        await expect(claim()).resolves.toMatchObject({ run: { id: urgentSecond } });
    });

    it.each(["cancel", "park", "raise", "clear"] as const)("wakes the queued Run's disjoint target after a capped rule can claim again (%s)", async release => {
        const firstMachine = randomUUID();
        const waitingMachine = randomUUID();
        const { accountId } = await createAccountWithMachine(firstMachine, "plain");
        await db.machine.create({ data: { id: waitingMachine, accountId, metadata: "{}" } });
        await Promise.all([publishInstalledTestMachine(firstMachine), publishInstalledTestMachine(waitingMachine)]);
        const rule = await createAutomationWithAssignments({ accountId, machineIds: [firstMachine], name: "Capped fleet rule" });
        await db.automation.update({ where: { id: rule.id }, data: {
            targetType: null, workflowDefinitionId: "builtin:keep-going",
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Work" })),
        } });
        await updateAutomation({ accountId, automationId: rule.id, expectedTemplateVersion: 1, input: { maxConcurrentRuns: 1 } });
        const admit = async () => {
            const now = new Date();
            const result = await inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: rule.id, now,
                cause: AutomationRunCauseSchema.parse({ kind: "trigger", triggerId: rule.triggerId, triggerRevision: 0,
                    triggerKind: "schedule", occurredAt: now.getTime(),
                    occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                    evidence: { scheduledFor: now.getTime() } }),
            }));
            if (result.kind !== "admitted") throw new Error("Expected admitted Workflow Run");
            return result.run.id;
        };
        const claim = (machineId: string) => claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000,
            scope: "workflow" });
        const active = await admit();
        await expect(claim(firstMachine)).resolves.toMatchObject({ run: { id: active } });
        await db.automationAssignment.update({ where: { automationId_machineId: { automationId: rule.id, machineId: firstMachine } },
            data: { machineId: waitingMachine } });
        const queued = await admit();
        await expect(claim(waitingMachine)).resolves.toMatchObject({ run: null });
        const updates: UpdatePayload[] = [];
        const observer: ClientConnection = {
            connectionType: "machine-scoped", userId: accountId, machineId: waitingMachine,
            socket: { emit(event: string, payload: UpdatePayload) { if (event === "update") updates.push(payload); } } as unknown as Socket,
        };
        eventRouter.addConnection(accountId, observer);
        try {
            if (release === "cancel") {
                await expect(cancelAutomationRun({ accountId, runId: active })).resolves.toMatchObject({ state: "cancelled" });
            } else if (release === "park") {
                const rootId = randomUUID();
                const invocationId = randomUUID();
                await db.workflowRunInvocation.create({ data: {
                    id: invocationId, runId: active, sequence: 1n, memberOrdinal: 0n, parentRecordId: rootId, lifecycle: "waiting_for_review",
                    contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                        mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId, runId: active, recordId: invocationId,
                            sequence: "1", parentRecordId: rootId, memberOrdinal: "0", attempt: "0" },
                        progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "wait", scope: [] },
                            blockKind: "wait", attempt: "0", logicalInvocationRecordId: invocationId },
                    })),
                } });
                const parent = await db.automationRun.findUniqueOrThrow({ where: { id: active }, select: { attempt: true, revision: true } });
                const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: automationAccountCurrentnessSelect });
                const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                    mode: "plain", binding: { v: 1, purpose: "checkpoint", accountId, runId: active },
                    checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "2",
                        frontier: { nextBlockOrdinal: 1, paused: false } },
                }));
                await transitionWorkflowRun({ accountId, runId: active, machineId: firstMachine, parentAttempt: parent.attempt,
                    expectedRevision: parent.revision, state: "waiting_for_review", checkpointEnvelope,
                    accountCurrentness: deriveAutomationAccountCurrentnessWitness(account) });
                await expect(db.automationRun.findUniqueOrThrow({ where: { id: active }, select: { state: true, claimedByMachineId: true } }))
                    .resolves.toEqual({ state: "waiting_for_review", claimedByMachineId: null });
            } else {
                await updateAutomation({ accountId, automationId: rule.id, expectedTemplateVersion: 2,
                    input: { maxConcurrentRuns: release === "raise" ? 2 : null } });
            }
            expect(updates.filter(({ body }) => body.t === "automation-run-updated" && body.state === "queued")).toEqual([
                expect.objectContaining({ body: expect.objectContaining({ runId: queued, targetMachineId: waitingMachine }) }),
            ]);
            await expect(claim(waitingMachine)).resolves.toMatchObject({ run: { id: queued } });
        } finally { eventRouter.removeConnection(accountId, observer); }
    });

    it('returns only the requested Automation wake and keeps frozen Run assignments', async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId);
        await publishInstalledTestMachine(machineId);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
        if (!installationId) throw new Error('Expected installed Machine');
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: 'Exact claim wake' });
        const activeAssignment = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: 'Active assignment with no Runs' });
        const dueAt = new Date();
        const run = await db.automationRun.create({
            data: {
                accountId, linkedAccountId: accountId, automationId: automation.id, state: 'queued', dueAt, scheduledAt: dueAt,
                executionInputEnvelope: strictPlainRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
                ...scheduleRunCause(automation.triggerId),
            },
        });
        await db.automation.update({ where: { id: automation.id }, data: { enabled: false } });

        await withAuthenticatedTestApp(
            app => registerAutomationV3Routes(app, {
                verifyPublisher: async () => ({
                    machineId, installationId, requestNonce: randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000),
                }),
            }),
            async app => {
                const readExactWake = async (automationId = automation.id, includeAssignmentResidency = false) => {
                    const response = await app.inject({
                        method: 'GET', url: '/v3/automations/worker/assignments',
                        query: { machineId, automationId, ...(includeAssignmentResidency ? { includeAssignmentResidency: 'true' } : {}) },
                        headers: { 'x-test-user-id': accountId },
                    });
                    expect(response.statusCode).toBe(200);
                    return response.json();
                };
                const payload = await readExactWake();
                expect(payload).toMatchObject({ assignments: [
                    { automationId: automation.id, machineId, nextClaimAt: dueAt.getTime(), executionRecipeVersion: null },
                ] });
                expect(payload.assignments[0]).not.toHaveProperty('keepsMachineInUse');
                AutomationV3WorkerExactAssignmentsResponseSchema.parse(payload);

                expect.soft(await readExactWake(activeAssignment.id, true)).toMatchObject({ assignments: [
                    { automationId: activeAssignment.id, machineId, nextClaimAt: null, executionRecipeVersion: null, hasBackupFreshnessTrigger: false, keepsMachineInUse: true },
                ] });
                expect(await readExactWake(automation.id, true)).toMatchObject({ assignments: [
                    { automationId: automation.id, machineId, nextClaimAt: dueAt.getTime(), executionRecipeVersion: null, hasBackupFreshnessTrigger: false, keepsMachineInUse: false },
                ] });

                await cancelAutomationRun({ accountId, runId: run.id });
                expect(await readExactWake()).toEqual({ assignments: [] });
            },
        );
    });

    it('advertises only an admitted claim deadline and parks scoped queued work until its active Run releases', async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId, 'plain');
        await publishInstalledTestMachine(machineId);
        const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: 'Exact claim wake' });
        await db.automation.update({ where: { id: automation.id }, data: {
            scopeSessionId: session.id, targetType: null, workflowDefinitionId: 'builtin:keep-going',
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Work' })),
        } });
        const now = new Date();
        await db.automationTrigger.update({ where: { id: automation.triggerId }, data: { nextRunAt: now } });
        expect.soft((await listDaemonAssignments({ accountId, machineId }))[0]?.nextClaimAt).toBeNull();
        const admit = () => inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: automation.id, now,
            cause: AutomationRunCauseSchema.parse({
                kind: 'trigger', triggerId: automation.triggerId, triggerRevision: 0, triggerKind: 'schedule',
                occurredAt: now.getTime(), occurrenceKey: createHash('sha256').update(randomUUID()).digest('base64url'),
                evidence: { scheduledFor: now.getTime() },
            }) }));
        expect((await admit()).kind).toBe('admitted');
        const first = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000,
            scope: 'workflow' });
        if (!first.run?.leaseExpiresAt) throw new Error('Expected real Workflow claim');
        const pending = await admit();
        if (pending.kind !== 'admitted') throw new Error('Expected scoped pending occurrence');
        expect((await listDaemonAssignments({ accountId, machineId }))[0]?.nextClaimAt)
            .toEqual(first.run.leaseExpiresAt);
        await db.automationRun.update({ where: { id: first.run.id }, data: { state: 'pause_requested' } });
        expect((await listDaemonAssignments({ accountId, machineId }))[0]?.nextClaimAt).toEqual(first.run.leaseExpiresAt);
        await expect(claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000,
            scope: 'workflow' }))
            .resolves.toMatchObject({ run: null });
        await db.automationRun.update({ where: { id: first.run.id }, data: { state: 'claimed' } });
        await expect(cancelAutomationRun({ accountId, runId: first.run.id })).resolves.toMatchObject({ state: 'cancelled' });
        expect((await listDaemonAssignments({ accountId, machineId }))[0]?.nextClaimAt).toEqual(now);
        await expect(claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000,
            scope: 'workflow' }))
            .resolves.toMatchObject({ run: { id: pending.run.id } });
    });

    it("derives occurrence depth from the firing turn rather than the trigger owner", async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId, "plain");
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: "Depth" });
        const session = await db.session.create({ data: {
            accountId, tag: randomUUID(), metadata: "{}", agentState: "{}", workDepth: 8,
        } });
        for (const [initiator, workDepth] of [["user", 0], ["agent_session", 3]] as const) {
            const turnId = randomUUID();
            await db.sessionTurn.create({ data: {
                sessionId: session.id, turnId, initiator, workDepth,
                status: "completed", startedAt: 1n, updatedAt: 2n,
            } });
            const now = new Date();
            const run = await db.automationRun.create({ data: {
                accountId, linkedAccountId: accountId, automationId: automation.id, state: "queued", dueAt: now, scheduledAt: now,
                executionInputEnvelope: strictPlainRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
                ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                    kind: "trigger", triggerKind: "sessionLifecycle", triggerId: automation.triggerId,
                    triggerRevision: 0, occurredAt: now.getTime(),
                    occurrenceKey: createHash("sha256").update(turnId).digest("base64url"),
                    evidence: { event: "parentTurnCompleted", sourceSessionId: session.id, sourceTurnId: turnId,
                        policy: { kind: "everyMatch" } },
                })),
            } });
            const result = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000 });
            expect(toAutomationV3WorkerClaimResponse(result).run).toMatchObject({ id: run.id, causeWorkDepth: workDepth });
            await db.automationRun.update({ where: { id: run.id }, data: { state: "succeeded" } });
        }
        const now = new Date();
        const scheduled = await db.automationRun.create({ data: {
            accountId, linkedAccountId: accountId, automationId: automation.id, state: "queued", dueAt: now, scheduledAt: now,
            executionInputEnvelope: strictPlainRecipeForAssignments([machineId]),
            assignments: frozenRunAssignments([machineId]), ...scheduleRunCause(automation.triggerId),
        } });
        const result = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000 });
        expect(toAutomationV3WorkerClaimResponse(result).run).toMatchObject({ id: scheduled.id, causeWorkDepth: 0 });
        await db.automationRun.update({ where: { id: scheduled.id }, data: { state: "succeeded" } });
        const missingSource = await db.automationRun.create({ data: {
            accountId, linkedAccountId: accountId, automationId: automation.id, state: "queued", dueAt: now, scheduledAt: now,
            // A previous dispatch refusal created no native run; its queued
            // retry is still pre-effect work when the firing turn disappears.
            executionInputEnvelope: strictPlainRecipeForAssignments([machineId]),
            executionDispatchState: "retryWaiting", executionAttempt: 1, attempt: 1,
            assignments: frozenRunAssignments([machineId]),
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                kind: "trigger", triggerKind: "sessionLifecycle", triggerId: automation.triggerId,
                triggerRevision: 0, occurredAt: now.getTime(),
                occurrenceKey: createHash("sha256").update("missing-turn").digest("base64url"),
                evidence: { event: "parentTurnCompleted", sourceSessionId: session.id,
                    sourceTurnId: randomUUID(), policy: { kind: "everyMatch" } },
            })),
        } });
        await expect(claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000 })).resolves.toMatchObject({ run: null });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: missingSource.id },
            select: { state: true, attempt: true, errorCode: true, startedAt: true, producedSessionId: true } }))
            .toEqual({ state: "failed", attempt: 1, errorCode: "source_unavailable", startedAt: null, producedSessionId: null });
    });

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-automation-claim-service-", initEncrypt: true, initAuth: true });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationWorkerClaimReceipt.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.team.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it.each([
        ['existing_session', AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED],
        ['new_session', AUTOMATION_TEMPLATE_V02_ENCRYPTED],
    ] as const)('settles a due Run whose retained 0.2 %s template is still encrypted in a Plain Account, and claims the next one', async (targetType, templateCiphertext) => {
        const machineId = 'legacy-assigned-machine';
        const { accountId } = await createAccountWithMachine(machineId, 'plain');
        const locked = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: 'Scheduled message' });
        const readable = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: 'Readable' });
        await db.automation.update({ where: { id: locked.id }, data: { targetType, templateVersion: 1, templateCiphertext } });
        await db.automation.update({ where: { id: readable.id }, data: {
            targetType: 'new_session', templateVersion: 1, templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN } });
        const definition = await db.automation.findUniqueOrThrow({ where: { id: locked.id } });
        const due = (automation: typeof locked, at: number) => db.automationRun.create({ data: {
            accountId, linkedAccountId: accountId, automationId: automation.id, state: 'queued',
            scheduledAt: new Date(at), dueAt: new Date(at), executionInputEnvelope: null,
            assignments: frozenRunAssignments([machineId]), ...scheduleRunCause(automation.triggerId),
        } });
        const lockedRun = await due(locked, Date.now() - 2_000);
        const readableRun = await due(readable, Date.now() - 1_000);

        await expect(claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000,
            scope: 'workflow' })).resolves.toMatchObject({ run: { id: readableRun.id } });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: lockedRun.id },
            select: { state: true, errorCode: true, attempt: true, startedAt: true, finishedAt: true, executionInputEnvelope: true } }))
            .toEqual({ state: 'failed', errorCode: 'automation_rearm_required', attempt: 0, startedAt: null,
                finishedAt: expect.any(Date), executionInputEnvelope: null });
        // The schedule and its template wait for the person's own review.
        expect(await db.automation.findUniqueOrThrow({ where: { id: locked.id } }))
            .toMatchObject({ enabled: definition.enabled, targetType, templateVersion: 1, templateCiphertext });
    });

    it.each([
        { mode: 'plain', causeKind: 'manual' }, { mode: 'plain', causeKind: 'schedule' },
        { mode: 'e2ee', causeKind: 'manual' }, { mode: 'e2ee', causeKind: 'schedule' },
    ] as const)('first-freezes a retained 0.2 null-input $mode $causeKind Run under the current write policy and preserves it on reclaim', async ({ mode, causeKind }) => {
        const machineId = 'legacy-assigned-machine';
        const otherMachineId = 'legacy-definition-machine';
        const recoverySecret = tweetnacl.randomBytes(32);
        const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
        const identity = mode === 'e2ee'
            ? createSignedAccountContentBinding(tweetnacl.box.keyPair.fromSecretKey(
                deriveAccountMachineKeyFromRecoverySecret(recoverySecret),
            ).publicKey, signing)
            : { publicKey: Buffer.from(signing.publicKey).toString('hex') };
        const { id: accountId } = await db.account.create({ data: {
            encryptionMode: mode, ...identity,
        } });
        if (mode === 'e2ee') {
            await enrollE2eeFixtureAccount(accountId, recoverySecret);
            expect((await db.account.findUniqueOrThrow({ where: { id: accountId },
                select: { accountScopedWriteV2At: true } })).accountScopedWriteV2At).toEqual(expect.any(Date));
        }
        await db.machine.createMany({ data: [machineId, otherMachineId].map(id => ({ id, accountId, metadata: '{}' })) });
        const automation = await createAutomationWithAssignments({ accountId,
            machineIds: [machineId, otherMachineId], name: 'Retained predecessor' });
        const templateCiphertext = mode === 'plain' ? AUTOMATION_TEMPLATE_V02_EXISTING_PLAIN : AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED;
        await db.automation.update({ where: { id: automation.id }, data: {
            targetType: 'existing_session', templateVersion: 3, templateCiphertext,
        } });
        const definitionSelect = { targetType: true, templateVersion: true, templateCiphertext: true,
            assignments: { orderBy: { machineId: 'asc' as const }, select: { machineId: true, enabled: true, priority: true } } };
        const originalDefinition = await db.automation.findUniqueOrThrow({ where: { id: automation.id }, select: definitionSelect });
        const now = Date.now() - 1_000;
        const cause = AutomationRunCauseSchema.parse(causeKind === 'manual'
            ? { kind: 'manual', invokedAt: now }
            : { kind: 'trigger', triggerId: automation.triggerId, triggerKind: 'schedule', triggerRevision: 0,
                occurredAt: now, occurrenceKey: createHash('sha256').update('retained-first-freeze').digest('base64url'),
                evidence: { scheduledFor: now } });
        const run = await db.automationRun.create({ data: {
            accountId, linkedAccountId: accountId, automationId: automation.id, ...encodeAutomationRunCause(cause), state: 'queued',
            scheduledAt: new Date(now), dueAt: new Date(now), executionInputEnvelope: null,
            assignments: frozenRunAssignments([machineId]),
        } });
        const claim = async (claimant = machineId) => AutomationV3WorkerClaimResponseSchema.parse(toAutomationV3WorkerClaimResponse(
            await claimAutomationRun({ accountId, machineId: claimant, leaseDurationMs: 30_000,
                scope: 'workflow' }),
        ));
        expect((await claim(otherMachineId)).run).toBeNull();
        const first = await claim();
        expect(first.run).toMatchObject({ id: run.id, recipeKind: 'legacy', attempt: 1, cause });
        if (first.run?.recipeKind !== 'legacy') throw new Error('Expected a retained legacy Workflow claim');
        const frozen = first.run.executionInputEnvelope;
        if (!frozen) throw new Error('Expected the retained input to freeze on its first Workflow claim');
        expect(AutomationRunExecutionInputV1Schema.parse(JSON.parse(frozen))).toEqual({
            kind: 'happier_automation_run_execution_input_v1', targetType: 'existing_session',
            templateVersion: 3, templateCiphertext,
            origin: causeKind === 'manual' ? { kind: 'manual', invokedAt: now } : { kind: 'scheduled', scheduledFor: now },
        });
        expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id }, select: definitionSelect })).toEqual(originalDefinition);
        await db.automation.update({ where: { id: automation.id }, data: {
            targetType: 'new_session', templateVersion: 9,
            templateCiphertext: mode === 'plain' ? AUTOMATION_TEMPLATE_V02_PLAIN : AUTOMATION_TEMPLATE_V02_ENCRYPTED,
        } });
        await db.automationAssignment.deleteMany({ where: { automationId: automation.id, machineId } });
        await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(Date.now() - 1) } });
        expect((await claim(otherMachineId)).run).toBeNull();
        expect((await claim()).run).toMatchObject({ id: run.id, attempt: 2, recipeKind: 'legacy', executionInputEnvelope: frozen, cause });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: {
            executionInputEnvelope: true, assignments: { select: { machineId: true, priority: true } },
        } })).toEqual({ executionInputEnvelope: frozen, assignments: [{ machineId, priority: 0 }] });
    });

    it.each(['queued by 0.2', 'created by this Home'] as const)("tells the Account's own computer that a retained 0.2 new-Session schedule Run %s is its own work", async origin => {
        const machineId = `retained-own-${randomUUID()}`;
        const foreignMachineId = `retained-foreign-${randomUUID()}`;
        const recoverySecret = tweetnacl.randomBytes(32);
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(
            tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret)).publicKey,
            tweetnacl.sign.keyPair.fromSeed(recoverySecret)) } });
        await enrollE2eeFixtureAccount(accountId, recoverySecret);
        await db.machine.create({ data: { id: machineId, accountId, metadata: '{}' } });
        const { accountId: foreignAccountId } = await createAccountWithMachine(foreignMachineId);
        await publishInstalledTestMachine(machineId);
        await publishInstalledTestMachine(foreignMachineId);
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId, foreignMachineId],
            name: 'Retained new Session schedule' });
        if (origin === 'queued by 0.2') {
            await db.automationRun.create({ data: { accountId, linkedAccountId: accountId, automationId: automation.id,
                ...scheduleRunCause(automation.triggerId), state: 'queued', scheduledAt: new Date(), dueAt: new Date(),
                executionInputEnvelope: null, assignments: frozenRunAssignments([machineId, foreignMachineId]) } });
        } else {
            await db.automationTrigger.update({ where: { id: automation.triggerId }, data: { nextRunAt: new Date(Date.now() - 1_000) } });
            await runAutomationScheduleWorkerPass({ now: new Date() });
        }
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id },
            select: { id: true, assignments: { select: { admittedMachineInstallationId: true, admittedMachineRole: true } } } });
        expect(run.assignments.every(row => row.admittedMachineInstallationId === null && row.admittedMachineRole === null)).toBe(true);
        const claim = async (claimant: string) => {
            const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: claimant }, select: { installationId: true } });
            return AutomationV3WorkerClaimResponseSchema.parse(toAutomationV3WorkerClaimResponse(await claimAutomationRun({
                accountId, machineId: claimant, leaseDurationMs: 30_000, scope: 'workflow',
                claimRequest: { machineInstallationId: installationId!, nonce: randomUUID(), expiresAt: new Date(Date.now() + 300_000) },
            })));
        };

        expect(foreignAccountId).not.toBe(accountId);
        expect((await claim(foreignMachineId)).run).toBeNull();
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { installationId: true } });
        expect((await claim(machineId)).run).toMatchObject({ id: run.id, recipeKind: 'legacy', machineAdmission: {
            actorAccountId: accountId, custodianAccountId: accountId, machineId, installationId, role: 'manage', encryptionMode: 'e2ee' } });
    });

    it("claims an admitted opaque definition from a current worker even with Workflows off", async () => {
        const machineId = "machine-workflow-definition-claim";
        const { accountId } = await createAccountWithMachine(machineId, "plain");
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Workflow definition claim",
        });
        const definitionEnvelope = JSON.stringify({
            t: "plain",
            v: {
                definition: {
                    version: 1,
                    inputs: [],
                    defaults: {},
                    blocks: [{
                        kind: "step",
                        id: "step-1",
                        document: { text: "Do it", references: [], attachments: [] },
                        input: [],
                        result: { kind: "text" },
                    }],
                },
            },
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 1_000),
                dueAt: new Date(Date.now() - 1_000),
                executionInputEnvelope: definitionEnvelope,
                workflowCustodyState: "pending",
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });
        vi.stubEnv("HAPPIER_FEATURE_WORKFLOWS__ENABLED", "0");
        try {
            await expect(claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000 })).resolves.toMatchObject({
                run: { id: run.id, recipeKind: "workflow-v2", executionInputEnvelope: definitionEnvelope },
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("uses the queued Workflow trigger definition after an edit and on receipt replay after retirement", async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId, 'plain');
        await publishInstalledTestMachine(machineId);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { installationId: true } });
        if (!installationId) throw new Error('Expected installed Machine');
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: 'Frozen trigger' });
        await db.automation.update({ where: { id: automation.id }, data: {
            targetType: null, workflowDefinitionId: 'builtin:keep-going',
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Work' })),
        } });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const eventRef = { pluginId: 'happier.scm.github', localId: 'repository-pushed' };
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
        const definition = (revision: number, profileId: string) => JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: revision,
                triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
            definition: { v: 1, sourceInstanceId: 'repo-one', sourceConfig: {}, displayLabel: 'Repo one', filter: null,
                maximumObservationAgeMs: null, defaultApprovalProfileId: profileId },
        }));
        const original = definition(0, 'original-approval-profile');
        await db.automationTrigger.create({ data: {
            id: triggerId, automationId: automation.id, kind: 'pluginEvent', enabled: true,
            eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId,
            sourceContractVersion: 1, observationTransport: 'checkpointedPull', watcherMachineId: machineId,
            watcherMachineInstallationId: installationId, watcherPluginId: eventRef.pluginId,
            watcherMaterializationId: 'fixture-watcher', definitionEnvelope: original,
        } });
        const admitOccurrence = (terminalSkippedReason?: 'overlap_coalesced') => {
            const now = new Date();
            const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
                eventRef, sourceSelectorId, occurrenceId: randomUUID(), occurredAt: now.getTime(), payload: {},
            });
            return inTx(tx => admitAutomationRunTx({ tx, accountId, automationId: automation.id, now,
                triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
                terminalSkippedReason,
                cause: AutomationRunCauseSchema.parse({
                    kind: 'trigger', triggerId, triggerRevision: 0, triggerKind: 'pluginEvent',
                    occurredAt: now.getTime(), occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
                    evidence: { eventRef, sourceSelectorId },
                }) }));
        };
        const admitted = await admitOccurrence();
        if (admitted.kind !== 'admitted') throw new Error(`Fixture admission returned ${admitted.kind}`);
        const skipped = await admitOccurrence('overlap_coalesced');
        expect(skipped).toMatchObject({ kind: 'admitted', run: { state: 'skipped' } });
        await db.automationTrigger.update({ where: { id: triggerId }, data: {
            revision: 1, definitionEnvelope: definition(1, 'replacement-approval-profile'),
        } });
        const request = {
            accountId, machineId, leaseDurationMs: 30_000, scope: 'workflow' as const,
            claimRequest: { machineInstallationId: installationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 300_000) },
        };
        expect.soft(toAutomationV3WorkerClaimResponse(await claimAutomationRun(request))).toMatchObject({ run: {
            id: admitted.run.id, triggerDefinitionEnvelope: original,
        } });
        await expect(deleteAutomationTrigger({ accountId, automationId: automation.id, triggerId, expectedRevision: 1 }))
            .resolves.not.toBeNull();
        expect(toAutomationV3WorkerClaimResponse(await claimAutomationRun(request))).toMatchObject({ run: {
            id: admitted.run.id, attempt: 1, triggerDefinitionEnvelope: original,
        } });
        expect((await readSignedClaimReceiptRow({ accountId, machineId })).claimResultJson).not.toContain('original-approval-profile');
    });

    it("rejoins an admitted Automation snapshot without copying private bytes into the claim receipt", async () => {
        const machineId = "machine-workflow-reclaim";
        const machineInstallationId = "installation-workflow-reclaim";
        const { accountId } = await createAccountWithMachine(machineId, "e2ee");
        await db.machine.update({ where: { id: machineId }, data: { installationId: machineInstallationId } });
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: "Reclaim" });
        const definitionEnvelope = JSON.stringify({ t: "encrypted", c: "frozen-definition" });
        const runId = randomUUID();
        const acceptedEnvelope = await sealAutomationClaimSnapshotFixture({ accountId, machineId, runId, text: "Admitted snapshot" });
        const run = await db.automationRun.create({ data: {
            id: runId, automationId: automation.id, ...scheduleRunCause(automation.triggerId), accountId, linkedAccountId: accountId,
            state: "queued", scheduledAt: new Date(Date.now() - 1_000), dueAt: new Date(Date.now() - 1_000),
            executionInputEnvelope: definitionEnvelope, workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
            workflowCheckpointEnvelope: JSON.stringify({ t: "encrypted", c: "root-checkpoint" }),
            workflowCustodyState: "pending", assignments: frozenRunAssignments([machineId]),
        } });
        const claimRequest = { machineInstallationId, nonce: "workflow-reclaim-nonce", expiresAt: new Date(Date.now() + 300_000) };
        const claim = () => claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, claimRequest });
        expect(toAutomationV3WorkerClaimResponse(await claim())).toMatchObject({ run: {
            id: run.id, workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
        } });
        const receipt = await readSignedClaimReceiptRow({ accountId, machineId });
        expect(receipt.claimResultJson).not.toContain(JSON.stringify(acceptedEnvelope));
        // Receipt replay reads the canonical sidecar, not a private receipt copy.
        const currentEnvelope = await sealAutomationClaimSnapshotFixture({ accountId, machineId, runId, text: "Current admitted snapshot" });
        await db.automationRun.update({ where: { id: run.id }, data: { workflowAcceptedSnapshotEnvelope: currentEnvelope } });
        vi.stubEnv("HAPPIER_FEATURE_WORKFLOWS__ENABLED", "0");
        try {
            expect(toAutomationV3WorkerClaimResponse(await claim())).toMatchObject({ run: {
                id: run.id, attempt: 1, workflowAcceptedSnapshotEnvelope: currentEnvelope,
            } });
            await db.automationRun.update({ where: { id: run.id }, data: {
                state: "queued", claimedAt: null, claimedByMachineId: null, leaseExpiresAt: null,
            } });
            expect(toAutomationV3WorkerClaimResponse(await claimAutomationRun({ accountId, machineId,
                leaseDurationMs: 30_000,
                claimRequest: { ...claimRequest, nonce: "workflow-reclaim-nonce-2" },
            }))).toMatchObject({ run: { id: run.id, attempt: 2, workflowAcceptedSnapshotEnvelope: currentEnvelope } });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it.each([
        { machineKind: "current", hasFrozenInstallation: true },
        { machineKind: "paired on 0.2", hasFrozenInstallation: false },
    ])("reclaims a running retained Automation Workflow on a Machine $machineKind", async ({ hasFrozenInstallation }) => {
        const machineId = "machine-retained-workflow-reclaim";
        const machineInstallationId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId);
        await db.machine.update({ where: { id: machineId }, data: {
            installationId: machineInstallationId,
            signInId: hasFrozenInstallation ? randomUUID() : null,
        } });
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: "Retained Workflow reclaim" });
        const cause = scheduleRunCause(automation.triggerId);
        const executionInputEnvelope = JSON.stringify(AutomationRunExecutionInputV1Schema.parse({
            kind: "happier_automation_run_execution_input_v1",
            targetType: "existing_session",
            templateVersion: 1,
            templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
            origin: { kind: "scheduled", scheduledFor: cause.causeScheduledFor.getTime() },
        }));
        const runId = randomUUID();
        const acceptedEnvelope = await sealAutomationClaimSnapshotFixture({ accountId, machineId, runId, text: "Resume the adopted Workflow" });
        const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
            mode: "e2ee", runDataKey: new Uint8Array(32).fill(7), randomBytes: tweetnacl.randomBytes,
            binding: { v: 1, purpose: "checkpoint", accountId, runId },
            checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: "root", nextSequence: "2",
                frontier: { nextBlockOrdinal: 1, paused: false } },
        }));
        const leaseExpiresAt = new Date(cause.causeScheduledFor.getTime() + 30_000);
        // The adopted predecessor keeps its original input alongside Workflow custody.
        await db.automationRun.create({ data: {
            id: runId, accountId, linkedAccountId: accountId, automationId: automation.id, ...cause,
            state: "running", scheduledAt: cause.causeScheduledFor, dueAt: cause.causeScheduledFor,
            attempt: 1, revision: 3, claimedByMachineId: machineId, claimedAt: cause.causeScheduledFor,
            startedAt: cause.causeScheduledFor, leaseExpiresAt, executionInputEnvelope,
            workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
            workflowCheckpointEnvelope: checkpointEnvelope,
            assignments: { create: {
                machineId, priority: 0,
                admittedMachineInstallationId: hasFrozenInstallation ? machineInstallationId : null,
                admittedMachineRole: hasFrozenInstallation ? "manage" : null,
            } },
        } });
        const claim = async (nonce = randomUUID()) => AutomationV3WorkerClaimResponseSchema.parse(toAutomationV3WorkerClaimResponse(
            await claimAutomationRun({ accountId, machineId, scope: "workflow", leaseDurationMs: 30_000,
                claimRequest: { machineInstallationId, nonce, expiresAt: new Date(Date.now() + 300_000) } }),
        ));
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(leaseExpiresAt.getTime() - 1);
            await expect(claim()).resolves.toMatchObject({ run: null });
            vi.setSystemTime(leaseExpiresAt);
            const nonce = randomUUID();
            const reclaimed = await claim(nonce);
            const machineAdmission = { actorAccountId: accountId, custodianAccountId: accountId, machineId,
                installationId: machineInstallationId, role: "manage", encryptionMode: "e2ee" };
            expect(reclaimed.run).toMatchObject({ id: runId, attempt: 2, revision: 4, recipeKind: "workflow-v2",
                workflowAcceptedSnapshotEnvelope: acceptedEnvelope, machineAdmission });
            await expect(claim(nonce)).resolves.toMatchObject({ run: {
                id: runId, attempt: 2, revision: 4, workflowAcceptedSnapshotEnvelope: acceptedEnvelope, machineAdmission,
            } });
            await expect(db.automationRun.findUniqueOrThrow({ where: { id: runId }, select: {
                workflowCheckpointEnvelope: true, executionInputEnvelope: true,
            } })).resolves.toEqual({ workflowCheckpointEnvelope: checkpointEnvelope, executionInputEnvelope });
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['workflow', 'execution'] as const)("claims and replays admitted direct Workflow custody through %s scope", async scope => {
        const machineId = "machine-direct-workflow-claim";
        const { accountId } = await createAccountWithMachine(machineId, "plain");
        await publishInstalledTestMachine(machineId);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { installationId: true } });
        if (!installationId) throw new Error('Missing installed Workflow Machine');
        const runId = randomUUID();
        const materialized = await materializeWorkflowAcceptedSnapshotV1({
            definition: {
                version: 1,
                inputs: [],
                defaults: {
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                },
                blocks: [{
                    kind: "step",
                    id: "step-1",
                    document: { text: "Do it", references: [], attachments: [] },
                    input: [],
                    result: { kind: "text" },
                }],
            },
            context: {
                source: { kind: "inline" },
                inputs: {},
                machineId,
                executionTarget: { kind: "session" },
                workspaceTarget: {
                    project: { machineId, directory: "/repo", checkoutRootPath: "/repo" },
                },
                origin: { kind: "direct" },
                authorization: { principal: { kind: "host" } },
            },
            admission: { kind: "user" },
            // Installed-target availability is the Machine boundary; materialization stays real.
            effects: { resolveTargetAvailability: async () => true },
        });
        if (!materialized.ok) throw new Error(`Workflow fixture admission failed: ${materialized.error.code}`);
        const acceptedSnapshotEnvelope = JSON.stringify(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "accepted_snapshot", accountId, runId },
            acceptedSnapshot: materialized.snapshot,
        }));
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: automationAccountCurrentnessSelect });
        await admitWorkflowRun({ accountId, machineId, runId, origin: { kind: 'direct' },
            accountCurrentness: deriveAutomationAccountCurrentnessWitness(account), acceptedEnvelope: acceptedSnapshotEnvelope });

        await expect(listDaemonAssignments({ accountId, machineId })).resolves.toEqual([]);

        const claimRequest = { machineInstallationId: installationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 300_000) };
        const claim = () => claimAutomationRun({
            accountId,
            machineId,
            scope,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        const claimed = toAutomationV3WorkerClaimResponse(await claim());
        expect(claimed).toMatchObject({
            run: {
                id: runId,
                automationId: null,
                origin: { kind: "direct" },
                workflowAcceptedSnapshotEnvelope: acceptedSnapshotEnvelope,
                attempt: 1,
                revision: 1,
                machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
                    installationId, role: 'manage', encryptionMode: 'plain' },
            },
            automation: null,
        });
        const initialLease = await db.automationRun.findUniqueOrThrow({ where: { id: runId }, select: { leaseExpiresAt: true } });
        expect(claimed.run).toHaveProperty("leaseExpiresAt", initialLease.leaseExpiresAt!.getTime());
        const replayed = toAutomationV3WorkerClaimResponse(await claim());
        expect(replayed.run).toEqual(claimed.run);
        expect(replayed.automation).toBeNull();

        // A daemon/storage interruption keeps this direct Run claimable at
        // the lease boundary even without an Automation assignment row.
        const reclaim = async () => toAutomationV3WorkerClaimResponse(await claimAutomationRun({
            accountId, machineId, scope, leaseDurationMs: 30_000,
            claimRequest: { ...claimRequest, nonce: randomUUID() },
        }));
        const leaseExpiresAt = initialLease.leaseExpiresAt!;
        vi.useFakeTimers({ toFake: ["Date"] });
        const reclaimed = await (async () => {
            try {
                vi.setSystemTime(new Date(leaseExpiresAt.getTime() - 1));
                await expect(reclaim()).resolves.toMatchObject({ run: null });
                vi.setSystemTime(leaseExpiresAt);
                return await reclaim();
            } finally {
                vi.useRealTimers();
            }
        })();
        expect(reclaimed).toMatchObject({
            run: {
                id: runId,
                automationId: null,
                origin: { kind: "direct" },
                workflowAcceptedSnapshotEnvelope: acceptedSnapshotEnvelope,
                attempt: 2,
                revision: 2,
                machineAdmission: claimed.run!.machineAdmission,
            },
            automation: null,
        });
        const reclaimedLease = await db.automationRun.findUniqueOrThrow({ where: { id: runId }, select: { leaseExpiresAt: true } });
        expect(reclaimed.run).toHaveProperty("leaseExpiresAt", reclaimedLease.leaseExpiresAt!.getTime());
    });

    async function createLeasedRetirementRun(params: Readonly<{
        machineId: string;
        name: string;
        state: "claimed" | "running";
        leaseExpiresAt: Date;
    }>) {
        const { accountId } = await createAccountWithMachine(params.machineId);
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [params.machineId],
            name: params.name,
        });
        const now = Date.now();
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: params.state,
                scheduledAt: new Date(now - 60_000),
                dueAt: new Date(now - 50_000),
                claimedAt: new Date(now - 40_000),
                ...(params.state === "running" ? { startedAt: new Date(now - 30_000) } : {}),
                claimedByMachineId: params.machineId,
                leaseExpiresAt: params.leaseExpiresAt,
                attempt: 1,
                executionInputEnvelope: strictE2eeRecipeForAssignments([params.machineId]),
                assignments: {
                    create: [{ machineId: params.machineId, priority: 0 }],
                },
            },
            select: { id: true },
        });
        return { accountId, automationId: automation.id, runId: run.id };
    }

    it("fails closed before claiming or extending Runs for an inconsistent E2EE Account", async () => {
        const binding = createSignedAccountContentBinding();
        const account = await db.account.create({
            data: {
                publicKey: binding.publicKey,
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        await db.machine.create({
            data: {
                id: "machine-inconsistent-account",
                accountId: account.id,
                metadata: "{}",
            },
        });
        const automation = await createAutomationWithAssignments({
            accountId: account.id,
            machineIds: ["machine-inconsistent-account"],
            name: "Inconsistent Account claim fence",
        });
        const queued = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId: account.id, linkedAccountId: account.id,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: JSON.stringify({
                    t: "encrypted",
                    c: "private-queued-run-sentinel",
                }),
                assignments: frozenRunAssignments(["machine-inconsistent-account"]),
            },
            select: { id: true },
        });
        const active = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId: account.id, linkedAccountId: account.id,
                state: "claimed",
                scheduledAt: new Date(Date.now() - 60_000),
                dueAt: new Date(Date.now() - 50_000),
                claimedAt: new Date(Date.now() - 40_000),
                claimedByMachineId: "machine-inconsistent-account",
                leaseExpiresAt: new Date(Date.now() + 30_000),
                attempt: 1,
                executionInputEnvelope: JSON.stringify({
                    t: "encrypted",
                    c: "private-active-run-sentinel",
                }),
                assignments: frozenRunAssignments(["machine-inconsistent-account"]),
            },
            select: { id: true },
        });
        const before = await db.automationRun.findMany({
            where: { id: { in: [queued.id, active.id] } },
            orderBy: { id: "asc" },
            select: {
                id: true,
                state: true,
                claimedByMachineId: true,
                leaseExpiresAt: true,
                attempt: true,
                revision: true,
            },
        });

        const claim = await claimAutomationRun({
            accountId: account.id,
            machineId: "machine-inconsistent-account",
            leaseDurationMs: 30_000,
        });
        const heartbeat = await heartbeatAutomationRun({
            accountId: account.id,
            runId: active.id,
            machineId: "machine-inconsistent-account",
            attempt: 1,
            leaseDurationMs: 30_000,
        });
        const after = await db.automationRun.findMany({
            where: { id: { in: [queued.id, active.id] } },
            orderBy: { id: "asc" },
            select: {
                id: true,
                state: true,
                claimedByMachineId: true,
                leaseExpiresAt: true,
                attempt: true,
                revision: true,
            },
        });

        expect(claim).toEqual({ run: null, accountCurrentness: null });
        expect(heartbeat).toEqual({ ok: false, leaseExpiresAt: null });
        expect(after).toEqual(before);
    });

    it("terminalizes a stable malformed frozen recipe before granting a provider-effect lease", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        await db.machine.create({
            data: {
                id: "machine-invalid-frozen-recipe",
                accountId: account.id,
                metadata: "{}",
            },
        });
        const automation = await createAutomationWithAssignments({
            accountId: account.id,
            machineIds: ["machine-invalid-frozen-recipe"],
            name: "Invalid frozen recipe",
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId: account.id, linkedAccountId: account.id,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                // This is neither the strict current recipe nor the retained V2
                // recipe. It must not become a worker lease merely because it is due.
                executionInputEnvelope: JSON.stringify({ v: 1 }),
                assignments: frozenRunAssignments(["machine-invalid-frozen-recipe"]),
            },
            select: { id: true },
        });

        // Admission already froze this Run. Definition state is future-facing
        // and must not prevent the canonical lease-recovery owner from
        // recording the invalid frozen-input outcome.
        await db.automation.update({
            where: { id: automation.id },
            data: { enabled: false },
        });

        await expect(claimAutomationRun({
            accountId: account.id,
            machineId: "machine-invalid-frozen-recipe",
            leaseDurationMs: 30_000,
        })).resolves.toEqual({ run: null, accountCurrentness: null });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: run.id },
            select: {
                state: true,
                errorCode: true,
                claimedByMachineId: true,
                leaseExpiresAt: true,
                attempt: true,
            },
        })).resolves.toEqual({
            state: "failed",
            errorCode: "invalid_template",
            claimedByMachineId: null,
            leaseExpiresAt: null,
            attempt: 0,
        });
        await expect(db.automationRunEvent.findMany({
            where: { runId: run.id },
            select: { type: true },
        })).resolves.toEqual([{ type: "run_failed" }]);
        await expect(db.automationRun.count({
            where: { automationId: automation.id },
        })).resolves.toBe(1);
    });

    it("allows only one machine to claim a queued run", async () => {
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        await db.machine.createMany({
            data: [
                { id: "machine-1", accountId: account.id, metadata: "{}" },
                { id: "machine-2", accountId: account.id, metadata: "{}" },
            ],
        });
        const automation = await createAutomationWithAssignments({
            accountId: account.id,
            machineIds: ["machine-1", "machine-2"],
            name: "Race automation",
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId: account.id, linkedAccountId: account.id,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: strictE2eeRecipeForAssignments(["machine-1", "machine-2"]),
                assignments: frozenRunAssignments(["machine-1", "machine-2"]),
            },
            select: { id: true },
        });
        const [claimOne, claimTwo] = await Promise.all([
            claimAutomationRun({
                accountId: account.id,
                machineId: "machine-1",
                leaseDurationMs: 30_000,
            }),
            claimAutomationRun({
                accountId: account.id,
                machineId: "machine-2",
                leaseDurationMs: 30_000,
            }),
        ]);

        const nonNullClaims = [claimOne, claimTwo].filter((entry) => !!entry.run);
        expect(nonNullClaims).toHaveLength(1);
        const accountAfterClaim = await db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: automationAccountCurrentnessSelect,
        });
        const claimedIdentity = nonNullClaims[0]?.accountCurrentness;
        const currentIdentity = deriveAutomationAccountCurrentnessWitness(accountAfterClaim);
        if (!claimedIdentity || !currentIdentity) throw new Error('Expected admitted Account content identities');
        expect(sameAutomationAccountContentIdentityV1(claimedIdentity, currentIdentity)).toBe(true);

        const claimed = await db.automationRun.findUnique({
            where: { id: run.id },
            select: {
                state: true,
                claimedByMachineId: true,
                attempt: true,
            },
        });
        expect(claimed).toEqual(
            expect.objectContaining({
                state: "claimed",
                attempt: 1,
            }),
        );
        expect(["machine-1", "machine-2"]).toContain(claimed?.claimedByMachineId ?? "");
    });

    it("claims a Session lifecycle Run and returns its complete immutable cause", async () => {
        const machineId = "machine-session-lifecycle-claim";
        const { accountId } = await createAccountWithMachine(machineId);
        const machineInstallationId = "installation-session-lifecycle-claim";
        await db.machine.update({ where: { id: machineId }, data: { installationId: machineInstallationId } });
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Session lifecycle claim",
        });
        const occurredAt = new Date(Date.now() - 30_000);
        await db.session.create({ data: {
            id: "session-lifecycle-source", accountId, tag: randomUUID(),
            metadata: "{}", agentState: "{}", workDepth: 5,
        } });
        await db.sessionTurn.create({ data: {
            sessionId: "session-lifecycle-source", turnId: "turn-lifecycle-source",
            initiator: "agent_session", workDepth: 3, status: "completed",
            startedAt: 1n, updatedAt: 2n,
        } });
        const cause = AutomationRunCauseSchema.parse({
            kind: "trigger" as const,
            triggerId: automation.triggerId,
            triggerRevision: 0,
            triggerKind: "sessionLifecycle" as const,
            occurrenceKey: createHash("sha256")
                .update(`test-session-lifecycle:${randomUUID()}`, "utf8")
                .digest("base64url"),
            occurredAt: occurredAt.getTime(),
            evidence: {
                event: "userActionRequired" as const,
                sourceSessionId: "session-lifecycle-source",
                sourceTurnId: "turn-lifecycle-source",
                requestId: "request-lifecycle-1",
                requestKind: "permission" as const,
                policy: { kind: "nextMatches" as const, count: 2 },
            },
        });
        await db.automationRun.create({
            data: {
                automationId: automation.id,
                accountId, linkedAccountId: accountId,
                state: "queued",
                ...encodeAutomationRunCause(cause),
                scheduledAt: occurredAt,
                dueAt: occurredAt,
                executionInputEnvelope: strictE2eeRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });

        const claimRequest = { machineInstallationId, nonce: "lifecycle-depth-claim",
            expiresAt: new Date(Date.now() + 60_000) };
        const claim = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });

        // The claim candidate read is a cause reader: a partial select would
        // make every Session lifecycle Run permanently unclaimable.
        const response = toAutomationV3WorkerClaimResponse(claim);
        expect(response.run?.automationId).toBe(automation.id);
        if (response.run === null || response.run.automationId === null) {
            throw new Error("Expected an Automation-origin claim response");
        }
        expect(response.run.cause).toEqual(cause);
        expect(response.run.causeWorkDepth).toBe(3);
        await db.sessionTurn.update({ where: { sessionId_turnId: {
            sessionId: "session-lifecycle-source", turnId: "turn-lifecycle-source",
        } }, data: { workDepth: 7 } });
        const replay = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, claimRequest });
        expect(toAutomationV3WorkerClaimResponse(replay).run).toMatchObject({
            id: response.run.id, attempt: response.run.attempt, causeWorkDepth: 3,
        });
    });

    it("converges concurrent and response-loss retries of one signed V3 claim onto one Run", async () => {
        const machineId = "machine-idempotent-claim";
        const machineInstallationId = "installation-idempotent-claim";
        const { accountId } = await createAccountWithMachine(machineId);
        await db.machine.update({
            where: { id: machineId },
            data: { installationId: machineInstallationId },
        });
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Idempotent claim",
        });
        const createQueuedRun = async () => await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: strictE2eeRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });
        const [firstRun, secondRun] = await Promise.all([
            createQueuedRun(),
            createQueuedRun(),
        ]);
        const claimRequest = {
            machineInstallationId,
            nonce: "signed-claim-nonce-1",
            expiresAt: new Date(Date.now() + 300_000),
        };

        const [first, concurrentReplay] = await Promise.all([
            claimAutomationRun({
                accountId,
                machineId,
                leaseDurationMs: 30_000,
                claimRequest,
            }),
            claimAutomationRun({
                accountId,
                machineId,
                leaseDurationMs: 30_000,
                claimRequest,
            }),
        ]);
        const firstResponse = toAutomationV3WorkerClaimResponse(first);
        const concurrentResponse = toAutomationV3WorkerClaimResponse(concurrentReplay);
        expect(firstResponse.run?.id).toBeTruthy();
        const expectClaimReplay = async (response: ReturnType<typeof toAutomationV3WorkerClaimResponse>) => {
            expect(projectNativeJsonValueForTransport(response.run))
                .toEqual(projectNativeJsonValueForTransport(firstResponse.run));
            expect(response.automation).toEqual(firstResponse.automation);
            // The receipt freezes the claim effect, while Account content identity
            // comes from its canonical transition-managed row (WF-DEL step3).
            const account = await db.account.findUniqueOrThrow({
                where: { id: accountId }, select: automationAccountCurrentnessSelect,
            });
            const current = deriveAutomationAccountCurrentnessWitness(account);
            if (!response.accountCurrentness || !current) throw new Error("Expected admitted Account content identities");
            // Either of the two concurrent requests can be the one that claims. It answers with the Account
            // version it was admitted at; publishing the claim then moves that version.
            expect(sameAutomationAccountContentIdentityV1(response.accountCurrentness, current)).toBe(true);
            return current;
        };
        await expectClaimReplay(concurrentResponse);
        const claimedRunId = firstResponse.run!.id;
        const claimedBeforeReplay = await db.automationRun.findUnique({
            where: { id: claimedRunId },
            select: { attempt: true, revision: true, leaseExpiresAt: true },
        });
        expect(firstResponse.run).toHaveProperty("leaseExpiresAt", claimedBeforeReplay!.leaseExpiresAt!.getTime());
        const responseLossReplay = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });

        // The replay rejoins the original claim decision without any new
        // effect: same Run, same attempt, untouched lease/revision.
        expect(toAutomationV3WorkerClaimResponse(responseLossReplay).run).toMatchObject({
            id: claimedRunId,
            attempt: claimedBeforeReplay!.attempt,
            leaseExpiresAt: claimedBeforeReplay!.leaseExpiresAt!.getTime(),
        });
        await db.automationRun.update({
            where: { id: claimedRunId },
            data: {
                state: "running",
                startedAt: new Date(),
                leaseExpiresAt: new Date(claimedBeforeReplay!.leaseExpiresAt!.getTime() + 30_000),
                revision: { increment: 1 },
            },
        });
        // The signed nonce identifies the committed claim effect, not a later
        // Run state. Its current Account witness is projected independently.
        const advancedStateReplay = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        const advancedStateResponse = toAutomationV3WorkerClaimResponse(advancedStateReplay);
        expect(advancedStateResponse.accountCurrentness).toEqual(await expectClaimReplay(advancedStateResponse));
        await expect(db.automationRun.findUnique({
            where: { id: claimedRunId },
            select: { attempt: true, revision: true, leaseExpiresAt: true },
        })).resolves.toEqual({
            ...claimedBeforeReplay,
            leaseExpiresAt: new Date(claimedBeforeReplay!.leaseExpiresAt!.getTime() + 30_000),
            revision: claimedBeforeReplay!.revision + 1,
        });
        expect([firstRun.id, secondRun.id]).toContain(claimedRunId);
        await expect(db.automationRun.count({
            where: { id: { in: [firstRun.id, secondRun.id] }, state: { in: ["claimed", "running"] } },
        })).resolves.toBe(1);
        await expect(db.automationWorkerClaimReceipt.count({
            where: { accountId, machineId },
        })).resolves.toBe(1);
        const persistedReceipt = await readSignedClaimReceiptRow({ accountId, machineId });
        const persistedResult = JSON.parse(persistedReceipt.claimResultJson) as {
            run: Record<string, unknown> | null;
            automation?: Record<string, unknown> | null;
        };
        expect(persistedResult.run).not.toBeNull();
        // The strict result is the sole persisted owner of the claimed Run
        // identity and attempt that replay re-verifies against the live row.
        expect(persistedResult.run).toMatchObject({
            id: claimedRunId,
            attempt: claimedBeforeReplay!.attempt,
        });
        expect(persistedResult.automation).toEqual(expect.objectContaining({
            id: automation.id,
            name: "Idempotent claim",
            enabled: true,
        }));
        expect(persistedResult.run).not.toHaveProperty("assignments");
        expect(persistedResult.run).not.toHaveProperty("triggerEvidenceEnvelope");
        expect(persistedResult.run).not.toHaveProperty("resultEnvelope");
        expect(persistedResult.run).not.toHaveProperty("replyContextEnvelope");
        expect(persistedResult.run).not.toHaveProperty("errorMessage");
        expect(persistedResult.automation).not.toHaveProperty("templateCiphertext");
        // The receipt copy must not retain the private mode-correct recipe
        // envelope: the AutomationRun row is its canonical, transition-managed
        // owner, and a frozen copy would sit outside the Account encryption
        // transition census.
        expect(persistedResult.run).toMatchObject({ executionInputEnvelope: null });

        // Model the database state after expiry cleanup and advance the clock
        // to the deadline at the storage boundary of the in-flight lookup.
        await db.automationWorkerClaimReceipt.delete({ where: { id: persistedReceipt.id } });
        await expect(claimAtReceiptLookupDeadline({
            accountId, machineId, leaseDurationMs: 30_000, claimRequest,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
        const queuedRunId = claimedRunId === firstRun.id ? secondRun.id : firstRun.id;
        await expect(db.automationRun.findUnique({
            where: { id: queuedRunId }, select: { state: true, attempt: true },
        })).resolves.toEqual({ state: "queued", attempt: 0 });
        await expect(db.automationWorkerClaimReceipt.count({ where: { accountId, machineId } })).resolves.toBe(0);
    });

    it("does not write an empty claim receipt when the signed deadline is reached at lookup", async () => {
        const machineId = "machine-expiring-empty-claim";
        const machineInstallationId = "installation-expiring-empty-claim";
        const { accountId } = await createAccountWithMachine(machineId);
        await db.machine.update({ where: { id: machineId }, data: { installationId: machineInstallationId } });
        await expect(claimAtReceiptLookupDeadline({
            accountId, machineId, leaseDurationMs: 30_000,
            claimRequest: { machineInstallationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 300_000) },
        })).resolves.toEqual({ run: null, accountCurrentness: null });
        await expect(db.automationWorkerClaimReceipt.count({ where: { accountId, machineId } })).resolves.toBe(0);
    });

    it("replays an empty signed V3 claim without claiming work that appeared later", async () => {
        const machineId = "machine-empty-claim";
        const machineInstallationId = "installation-empty-claim";
        const { accountId } = await createAccountWithMachine(machineId);
        await db.machine.update({
            where: { id: machineId },
            data: { installationId: machineInstallationId },
        });
        const claimRequest = {
            machineInstallationId,
            nonce: "signed-empty-claim-nonce-1",
            expiresAt: new Date(Date.now() + 300_000),
        };
        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
        // The empty outcome persists the same columns as a claimed one: its
        // no-Run shape is carried entirely by the strict result.
        const emptyReceipt = await readSignedClaimReceiptRow({ accountId, machineId });
        expect(JSON.parse(emptyReceipt.claimResultJson)).toEqual({
            v: 2,
            run: null,
            automation: null,
        });

        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Work after empty claim",
        });
        const queued = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: strictE2eeRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });

        // The empty outcome is the signed request's durable result. Reusing
        // that proof can never claim a different Run that appeared later.
        const rescanReplay = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        expect(rescanReplay).toEqual({ run: null, accountCurrentness: null });
        await expect(db.automationRun.findUnique({
            where: { id: queued.id },
            select: { state: true, attempt: true },
        })).resolves.toEqual({
            state: "queued",
            attempt: 0,
        });
        const freshClaim = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest: {
                ...claimRequest,
                nonce: "signed-empty-claim-nonce-2",
            },
        });
        expect(freshClaim.run).toMatchObject({ id: queued.id, attempt: 1 });
        await expect(db.automationRun.findUnique({
            where: { id: queued.id },
            select: { state: true, attempt: true },
        })).resolves.toMatchObject({
            state: "claimed",
            attempt: 1,
        });
        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
    });

    it.each(["plain", "e2ee"] as const)(
        "replays a claimed V3 receipt with the current %s witness and the same claim effect",
        async (encryptionMode) => {
        const machineId = `machine-witness-replay-${encryptionMode}`;
        const machineInstallationId = `installation-witness-replay-${encryptionMode}`;
        const { accountId } = await createAccountWithMachine(machineId, encryptionMode);
        await db.machine.update({
            where: { id: machineId },
            data: { installationId: machineInstallationId },
        });
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Committed claim witness replay",
        });
        await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: encryptionMode === "e2ee"
                    ? strictE2eeRecipeForAssignments([machineId])
                    : strictPlainRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });
        const claimRequest = {
            machineInstallationId,
            nonce: "signed-witness-replay-nonce-1",
            expiresAt: new Date(Date.now() + 300_000),
        };
        const first = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        expect(first.run).toBeTruthy();
        expect(first.accountCurrentness).toBeTruthy();

        // An unrelated Account write advances the global change sequence after
        // the claim committed. The retried request keeps the exact Run/attempt
        // effect but returns the current Account witness paired with the
        // canonical Run envelope.
        await db.account.update({ where: { id: accountId }, data: { seq: { increment: 1 } } });
        const currentAccount = await db.account.findUniqueOrThrow({
            where: { id: accountId },
            select: automationAccountCurrentnessSelect,
        });
        const currentWitness = deriveAutomationAccountCurrentnessWitness(currentAccount);

        const witnessReplay = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        expect(toAutomationV3WorkerClaimResponse(witnessReplay)).toEqual({
            ...toAutomationV3WorkerClaimResponse(first),
            accountCurrentness: currentWitness,
        });
    });

    it("keeps the receipt free of the private recipe envelope and replays its canonical mode-transitioned recipe", async () => {
        const machineId = "machine-receipt-recipe-owner";
        const machineInstallationId = "installation-receipt-recipe-owner";
        const { accountId } = await createAccountWithMachine(machineId, "plain");
        await db.machine.update({
            where: { id: machineId },
            data: { installationId: machineInstallationId },
        });
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Receipt recipe owner",
        });
        const queued = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: strictPlainRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });
        const claimRequest = {
            machineInstallationId,
            nonce: "signed-receipt-recipe-nonce-1",
            expiresAt: new Date(Date.now() + 300_000),
        };
        const first = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        expect(first.run).toMatchObject({ id: queued.id });

        // The receipt must not retain the private mode-correct recipe envelope.
        // The AutomationRun row is its canonical owner and the Account
        // encryption transition rewrites it there in place; a receipt copy sits
        // outside that transition census.
        const persistedReceipt = await readSignedClaimReceiptRow({ accountId, machineId });
        const persistedResult = JSON.parse(persistedReceipt.claimResultJson) as {
            run: { executionInputEnvelope: string | null } | null;
        };
        expect(persistedResult.run?.executionInputEnvelope ?? null).toBeNull();

        // Reproduce exactly what the Account transition owner rewrites in
        // place: the Account mode and the Run's canonical recipe bytes move to
        // E2EE together.
        await db.account.update({
            where: { id: accountId },
            data: { encryptionMode: "e2ee", seq: { increment: 1 } },
        });
        const transitionedRecipe = strictE2eeRecipeForAssignments([machineId]);
        await db.automationRun.update({
            where: { id: queued.id },
            data: { executionInputEnvelope: transitionedRecipe },
        });

        const accountAfterTransition = await db.account.findUniqueOrThrow({
            where: { id: accountId },
            select: automationAccountCurrentnessSelect,
        });
        const transitionedWitness = deriveAutomationAccountCurrentnessWitness(accountAfterTransition);

        // The replayed signed request must not resurface mode-stale recipe
        // bytes under the committed plain witness. It rejoins the same claim
        // attempt with the transition-managed Run envelope and current mode
        // witness instead of waiting for lease expiry.
        const transitionedReplay = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        expect(toAutomationV3WorkerClaimResponse(transitionedReplay)).toMatchObject({
            run: {
                id: queued.id,
                attempt: 1,
                executionInputEnvelope: transitionedRecipe,
            },
            accountCurrentness: transitionedWitness,
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: queued.id },
            select: { state: true, attempt: true },
        })).resolves.toEqual({ state: "claimed", attempt: 1 });

        await db.account.update({
            where: { id: accountId },
            data: { encryptionMode: "plain", seq: { increment: 1 } },
        });
        const transitionedBackRecipe = strictPlainRecipeForAssignments([machineId]);
        await db.automationRun.update({
            where: { id: queued.id },
            data: { executionInputEnvelope: transitionedBackRecipe },
        });
        const accountAfterReverseTransition = await db.account.findUniqueOrThrow({
            where: { id: accountId },
            select: automationAccountCurrentnessSelect,
        });
        const transitionedBackWitness = deriveAutomationAccountCurrentnessWitness(
            accountAfterReverseTransition,
        );
        const transitionedBackReplay = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        expect(toAutomationV3WorkerClaimResponse(transitionedBackReplay)).toMatchObject({
            run: {
                id: queued.id,
                attempt: 1,
                executionInputEnvelope: transitionedBackRecipe,
            },
            accountCurrentness: transitionedBackWitness,
        });

        const later = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 10_000),
                dueAt: new Date(Date.now() - 5_000),
                executionInputEnvelope: transitionedBackRecipe,
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });
        const replayAfterLaterWork = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        expect(toAutomationV3WorkerClaimResponse(replayAfterLaterWork)).toMatchObject({
            run: { id: queued.id, attempt: 1, executionInputEnvelope: transitionedBackRecipe },
            accountCurrentness: transitionedBackWitness,
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: later.id },
            select: { state: true, attempt: true },
        })).resolves.toEqual({ state: "queued", attempt: 0 });
    });


    it("does not replay a newer lease attempt under an older signed V3 claim nonce", async () => {
        const machineId = "machine-claim-attempt-replay";
        const machineInstallationId = "installation-claim-attempt-replay";
        const { accountId } = await createAccountWithMachine(machineId);
        await db.machine.update({
            where: { id: machineId },
            data: { installationId: machineInstallationId },
        });
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Claim attempt replay fence",
        });
        const queued = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: strictE2eeRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });
        const originalClaimRequest = {
            machineInstallationId,
            nonce: "signed-claim-attempt-nonce-1",
            expiresAt: new Date(Date.now() + 300_000),
        };
        const original = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest: originalClaimRequest,
        });
        expect(original.run).toEqual(expect.objectContaining({ id: queued.id, attempt: 1 }));

        await db.automationRun.update({
            where: { id: queued.id },
            data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
        });
        const reclaimed = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest: {
                ...originalClaimRequest,
                nonce: "signed-claim-attempt-nonce-2",
            },
        });
        expect(reclaimed.run).toEqual(expect.objectContaining({ id: queued.id, attempt: 2 }));

        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest: originalClaimRequest,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
    });

    it("re-verifies the current canonical Run and attempt named by the receipt's strict result", async () => {
        const machineId = "machine-claim-strict-identity";
        const machineInstallationId = "installation-claim-strict-identity";
        const { accountId } = await createAccountWithMachine(machineId);
        await db.machine.update({
            where: { id: machineId },
            data: { installationId: machineInstallationId },
        });
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Claim strict identity replay",
        });
        const queued = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: strictE2eeRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });
        const claimRequest = {
            machineInstallationId,
            nonce: "signed-claim-strict-identity-nonce-1",
            expiresAt: new Date(Date.now() + 300_000),
        };
        const first = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        });
        expect(first.run).toEqual(expect.objectContaining({ id: queued.id, attempt: 1 }));

        // Replay derives the claimed Run id and attempt from the strict result
        // and then loads that Run from the live Account-scoped row. A stale
        // attempt on the current row refuses the replay outright.
        await db.automationRun.update({
            where: { id: queued.id },
            data: { attempt: 2 },
        });
        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        })).resolves.toEqual({ run: null, accountCurrentness: null });

        await db.automationRun.update({
            where: { id: queued.id },
            data: { attempt: 1 },
        });
        expect(toAutomationV3WorkerClaimResponse(await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        })).run).toMatchObject({ id: queued.id, attempt: 1 });

        // Nothing but the strict result names the Run, so a receipt whose Run
        // row is gone can no longer be re-verified and fails closed.
        await db.automationRun.delete({ where: { id: queued.id } });
        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            claimRequest,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
    });

    it("preserves unchanged assignment rows without writes and still checks assignment authority", async () => {
        const machineId = "assignment-unchanged";
        const { accountId } = await createAccountWithMachine(machineId);
        await publishInstalledTestMachine(machineId);
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: "Assignment equality" });
        const before = await db.automationAssignment.findMany({ where: { automationId: automation.id } });
        const writes: string[] = [];
        const stop = observePrismaRequests(db, { before: request => {
            if (request.model === "AutomationAssignment" && !request.action.startsWith("find")) writes.push(request.action);
        } });
        try {
            for (const assignments of [
                [{ machineId }],
                [{ machineId, enabled: false, priority: 9 }, { machineId, enabled: true, priority: 0 }],
            ]) {
                const result = await inTx(tx => replaceAutomationAssignmentsTx({ tx, accountId, automationId: automation.id, templateCiphertext: TEST_TEMPLATE_ENVELOPE, assignments }));
                expect(writes).toEqual([]);
                expect(result).toMatchObject({ changed: false, assignments: [{ machineId, enabled: true, priority: 0 }] });
            }
            expect(await db.automationAssignment.findMany({ where: { automationId: automation.id } })).toEqual(before);
            await db.machine.update({ where: { id: machineId }, data: { revokedAt: new Date() } });
            await expect(inTx(tx => replaceAutomationAssignmentsTx({
                tx, accountId, automationId: automation.id, templateCiphertext: TEST_TEMPLATE_ENVELOPE, assignments: [{ machineId }],
            }))).rejects.toBeInstanceOf(AutomationValidationError);
            expect(writes).toEqual([]);
        } finally { stop(); }
    });

    it("applies only changed assignment rows while retaining unchanged row identity", async () => {
        const machineIds = ["assignment-kept", "assignment-updated", "assignment-removed", "assignment-added"];
        const { accountId } = await createAccountWithMachine(machineIds[0]!);
        await db.machine.createMany({ data: machineIds.slice(1).map(id => ({ id, accountId, metadata: "{}" })) });
        for (const machineId of machineIds) await publishInstalledTestMachine(machineId);
        const automation = await createAutomationWithAssignments({ accountId, machineIds: machineIds.slice(0, 3), name: "Assignment delta" });
        await db.automationAssignment.updateMany({ where: { automationId: automation.id }, data: { updatedAt: new Date("2020-01-01T00:00:00.000Z") } });
        const before = await db.automationAssignment.findMany({ where: { automationId: automation.id } });
        const writes: string[] = [];
        const stop = observePrismaRequests(db, { before: request => {
            if (request.model === "AutomationAssignment" && !request.action.startsWith("find")) writes.push(request.action);
        } });
        try {
            const result = await inTx(tx => replaceAutomationAssignmentsTx({ tx, accountId, automationId: automation.id, templateCiphertext: TEST_TEMPLATE_ENVELOPE,
                assignments: [{ machineId: machineIds[3]!, priority: 2 }, { machineId: machineIds[1]!, enabled: false, priority: 4 }, { machineId: machineIds[0]! }],
            }));
            const after = await db.automationAssignment.findMany({ where: { automationId: automation.id } });
            expect(after.find(row => row.machineId === machineIds[0])).toEqual(before.find(row => row.machineId === machineIds[0]));
            const updated = after.find(row => row.machineId === machineIds[1])!;
            expect(updated).toMatchObject({ id: before.find(row => row.machineId === machineIds[1])!.id, enabled: false, priority: 4 });
            expect(updated.updatedAt.getTime()).toBeGreaterThan(new Date("2020-01-01T00:00:00.000Z").getTime());
            expect(after.map(row => row.machineId).sort()).toEqual([machineIds[0], machineIds[1], machineIds[3]].sort());
            expect(writes).toHaveLength(3);
            expect(result).toMatchObject({ changed: true, assignments: [
                { machineId: machineIds[1], enabled: false, priority: 4 },
                { machineId: machineIds[3], enabled: true, priority: 2 },
                { machineId: machineIds[0], enabled: true, priority: 0 },
            ] });
            writes.length = 0;
            const repeated = await inTx(tx => replaceAutomationAssignmentsTx({ tx, accountId, automationId: automation.id, templateCiphertext: TEST_TEMPLATE_ENVELOPE,
                assignments: [{ machineId: machineIds[0]! }, { machineId: machineIds[1]!, enabled: false, priority: 4 }, { machineId: machineIds[3]!, priority: 2 }],
            }));
            expect(repeated).toEqual({ ...result, changed: false });
            expect(writes).toEqual([]);
            const cleared = await inTx(tx => replaceAutomationAssignmentsTx({ tx, accountId, automationId: automation.id, templateCiphertext: TEST_TEMPLATE_ENVELOPE, assignments: [] }));
            expect(cleared).toEqual({ assignments: [], changed: true });
            expect(writes).toEqual(["deleteMany"]);
            writes.length = 0;
            await expect(inTx(tx => replaceAutomationAssignmentsTx({ tx, accountId, automationId: automation.id, templateCiphertext: TEST_TEMPLATE_ENVELOPE, assignments: [] })))
                .resolves.toEqual({ assignments: [], changed: false });
            expect(writes).toEqual([]);
        } finally { stop(); }
    });

    it("rejects ephemeral Machines when writing Automation assignments", async () => {
        const machineId = "ephemeral-assignment";
        const { accountId } = await createAccountWithMachine(machineId);
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [], name: "Assignment eligibility" });
        await db.machine.update({ where: { id: machineId }, data: { kind: "ephemeral_session_runner" } });
        await expect(inTx((tx) => replaceAutomationAssignmentsTx({
            tx, accountId, automationId: automation.id, templateCiphertext: TEST_TEMPLATE_ENVELOPE, assignments: [{ machineId, enabled: true }],
        }))).rejects.toBeInstanceOf(AutomationValidationError);
        expect(await db.automationAssignment.count({ where: { automationId: automation.id } })).toBe(0);
    });

    it.each([
        ["ephemeral", { kind: "ephemeral_session_runner" }],
        ["revoked", { revokedAt: new Date("2026-08-27T00:00:00.000Z") }],
        ["replaced", { replacedByMachineId: "machine-current-replacement" }],
    ] as const)("does not grant a claim to a %s machine", async (_state, machineUpdate) => {
        const machineId = `machine-${_state}-claim`;
        const { accountId } = await createAccountWithMachine(machineId);
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: `${_state} machine claim`,
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: strictE2eeRecipeForAssignments([machineId]),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });
        await db.machine.update({
            where: { id: machineId },
            data: machineUpdate,
        });

        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: run.id },
            select: { state: true, claimedByMachineId: true, attempt: true },
        })).resolves.toEqual({
            state: "queued",
            claimedByMachineId: null,
            attempt: 0,
        });
    });

    it("does not let a second machine reclaim a lease kept healthy by heartbeat", async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date("2026-08-23T12:00:00.000Z"));
            const account = await db.account.create({
                data: { encryptionMode: "plain" },
                select: { id: true },
            });
            await db.machine.createMany({
                data: [
                    { id: "machine-heartbeat-1", accountId: account.id, metadata: "{}" },
                    { id: "machine-heartbeat-2", accountId: account.id, metadata: "{}" },
                ],
            });
            const automation = await createAutomationWithAssignments({
                accountId: account.id,
                machineIds: ["machine-heartbeat-1", "machine-heartbeat-2"],
                name: "Heartbeat lease automation",
            });
            const run = await db.automationRun.create({
                data: {
                    automationId: automation.id,
                    ...scheduleRunCause(automation.triggerId),
                    accountId: account.id, linkedAccountId: account.id,
                    state: "queued",
                    scheduledAt: new Date(Date.now() - 2_000),
                    dueAt: new Date(Date.now() - 1_000),
                    executionInputEnvelope: strictPlainRecipeForAssignments([
                        "machine-heartbeat-1",
                        "machine-heartbeat-2",
                    ]),
                    executionDispatchState: null,
                    assignments: frozenRunAssignments(["machine-heartbeat-1", "machine-heartbeat-2"]),
                },
                select: { id: true },
            });
            const claim = await claimAutomationRun({
                accountId: account.id,
                machineId: "machine-heartbeat-1",
                leaseDurationMs: 5_000,
            });
            expect(claim.run).toEqual(expect.objectContaining({ id: run.id, attempt: 1 }));

            vi.setSystemTime(new Date(Date.now() + 2_500));
            await expect(heartbeatAutomationRun({
                accountId: account.id,
                runId: run.id,
                machineId: "machine-heartbeat-1",
                attempt: 1,
                leaseDurationMs: 5_000,
            })).resolves.toEqual({
                ok: true,
                leaseExpiresAt: new Date(Date.now() + 5_000),
            });

            vi.setSystemTime(new Date(Date.now() + 2_501));
            await expect(claimAutomationRun({
                accountId: account.id,
                machineId: "machine-heartbeat-2",
                leaseDurationMs: 5_000,
            })).resolves.toEqual({ run: null, accountCurrentness: null });
        } finally {
            vi.useRealTimers();
        }
    });

    it("preserves Account content identity and claim authority across unrelated sequence changes at start and settlement", async () => {
        const { accountId } = await createAccountWithMachine("machine-currentness");
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: ["machine-currentness"],
            name: "Currentness witness automation",
        });
        const staleRun = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 30_000),
                dueAt: new Date(Date.now() - 20_000),
                executionInputEnvelope: strictE2eeRecipeForAssignments(["machine-currentness"]),
                assignments: frozenRunAssignments(["machine-currentness"]),
            },
            select: { id: true },
        });
        const staleClaim = await claimAutomationRun({
            accountId,
            machineId: "machine-currentness",
            leaseDurationMs: 30_000,
        });
        expect(staleClaim.accountCurrentness).not.toBeNull();
        expect(staleClaim.run?.id).toBe(staleRun.id);

        await inTx(async tx => {
            await markAccountChanged(tx, { accountId, kind: "kv", entityId: "unrelated-claim-start-write" });
        });
        const start = { accountId, runId: staleRun.id, machineId: "machine-currentness",
            attempt: staleClaim.run!.attempt, accountCurrentness: staleClaim.accountCurrentness! };
        await expect(startAutomationRun({ ...start, attempt: start.attempt + 1 })).resolves.toBeNull();
        await expect(startAutomationRun({ ...start, machineId: "another-machine" })).resolves.toBeNull();
        await expect(startAutomationRun({ ...start,
            accountCurrentness: { mode: "plain", version: start.accountCurrentness.version, contentKeyFingerprint: null },
        })).resolves.toBeNull();
        await expect(startAutomationRun({
            accountId,
            runId: staleRun.id,
            machineId: "machine-currentness",
            attempt: staleClaim.run!.attempt,
            accountCurrentness: { ...staleClaim.accountCurrentness!, contentKeyFingerprint: "another-content-key" },
        })).resolves.toBeNull();
        await expect(startAutomationRun({
            accountId,
            runId: staleRun.id,
            machineId: "machine-currentness",
            attempt: staleClaim.run!.attempt,
            accountCurrentness: staleClaim.accountCurrentness!,
        })).resolves.toMatchObject({ run: { state: "running" } });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: staleRun.id },
            select: { state: true },
        })).resolves.toEqual({ state: "running" });

        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(Date.now() - 10_000),
                dueAt: new Date(Date.now() - 5_000),
                executionInputEnvelope: strictE2eeRecipeForAssignments(["machine-currentness"]),
                assignments: frozenRunAssignments(["machine-currentness"]),
            },
            select: { id: true },
        });
        const claim = await claimAutomationRun({
            accountId,
            machineId: "machine-currentness",
            leaseDurationMs: 30_000,
        });
        expect(claim.run?.id).toBe(run.id);
        const started = await startAutomationRun({
            accountId,
            runId: run.id,
            machineId: "machine-currentness",
            attempt: claim.run!.attempt,
            accountCurrentness: claim.accountCurrentness!,
        });
        expect(started?.run.state).toBe("running");
        expect(started?.accountCurrentness).toEqual(claim.accountCurrentness);

        // Post-effect settlement compares Account content identity (mode and
        // content key) rather than the exact sequence: the start publication
        // and the target effect it authorizes legitimately advance Account.seq
        // past S, so the server can no longer distinguish a content-identical
        // pre-start echo from the post-start echo. An encryption transition is
        // still refused.
        await expect(failAutomationRun({
            accountId,
            runId: run.id,
            machineId: "machine-currentness",
            attempt: claim.run!.attempt,
            accountCurrentness: {
                ...started!.accountCurrentness,
                mode: "plain" as const,
                contentKeyFingerprint: null,
            },
            errorCode: "stale_currentness",
        })).resolves.toBeNull();
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: run.id },
            select: { state: true },
        })).resolves.toEqual({ state: "running" });

        await expect(failAutomationRun({
            accountId,
            runId: run.id,
            machineId: "machine-currentness",
            attempt: claim.run!.attempt,
            accountCurrentness: started!.accountCurrentness,
            errorCode: "worker_crashed",
        })).resolves.toEqual(expect.objectContaining({ id: run.id, state: "failed" }));
    });

    it("reclaims a run when the previous lease expired", async () => {
        const { accountId } = await createAccountWithMachine("machine-1");
        await db.machine.create({
            data: {
                id: "machine-2",
                accountId,
                metadata: "{}",
            },
        });

        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: ["machine-1", "machine-2"],
            name: "Expired lease automation",
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "claimed",
                scheduledAt: new Date(Date.now() - 60_000),
                dueAt: new Date(Date.now() - 50_000),
                claimedAt: new Date(Date.now() - 40_000),
                claimedByMachineId: "machine-1",
                leaseExpiresAt: new Date(Date.now() - 1_000),
                attempt: 1,
                executionInputEnvelope: strictE2eeRecipeForAssignments(["machine-1", "machine-2"]),
                assignments: frozenRunAssignments(["machine-1", "machine-2"]),
            },
            select: { id: true },
        });

        const claim = await claimAutomationRun({
            accountId,
            machineId: "machine-2",
            leaseDurationMs: 30_000,
        });

        expect(claim.run?.id).toBe(run.id);
        expect(claim.run?.claimedByMachineId).toBe("machine-2");

        const updated = await db.automationRun.findUnique({
            where: { id: run.id },
            select: {
                claimedByMachineId: true,
                attempt: true,
                state: true,
            },
        });
        expect(updated).toEqual(
            expect.objectContaining({
                state: "claimed",
                claimedByMachineId: "machine-2",
                attempt: 2,
            }),
        );
    });


    it("reclaims a stale running run when lease expiration has passed", async () => {
        const { accountId } = await createAccountWithMachine("machine-1");
        await db.machine.create({
            data: {
                id: "machine-2",
                accountId,
                metadata: "{}",
            },
        });

        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: ["machine-1", "machine-2"],
            name: "Expired running lease automation",
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "running",
                scheduledAt: new Date(Date.now() - 120_000),
                dueAt: new Date(Date.now() - 110_000),
                claimedAt: new Date(Date.now() - 100_000),
                startedAt: new Date(Date.now() - 95_000),
                claimedByMachineId: "machine-1",
                leaseExpiresAt: new Date(Date.now() - 2_000),
                attempt: 1,
                executionInputEnvelope: strictE2eeRecipeForAssignments(["machine-1", "machine-2"]),
                assignments: frozenRunAssignments(["machine-1", "machine-2"]),
            },
            select: { id: true },
        });

        const claim = await claimAutomationRun({
            accountId,
            machineId: "machine-2",
            leaseDurationMs: 30_000,
        });

        expect(claim.run?.id).toBe(run.id);
        expect(claim.run?.claimedByMachineId).toBe("machine-2");
        expect(claim.run?.state).toBe("claimed");

        const updated = await db.automationRun.findUnique({
            where: { id: run.id },
            select: {
                state: true,
                claimedByMachineId: true,
                attempt: true,
            },
        });
        expect(updated).toEqual(
            expect.objectContaining({
                state: "claimed",
                claimedByMachineId: "machine-2",
                attempt: 2,
            }),
        );
    });

    it("fences stale same-machine lease attempts and admits only the reclaimed attempt", async () => {
        const { accountId } = await createAccountWithMachine("machine-1");
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: ["machine-1"],
            name: "Attempt fence automation",
        });

        async function reclaim() {
            const run = await db.automationRun.create({
                data: {
                    automationId: automation.id,
                    ...scheduleRunCause(automation.triggerId),
                    accountId, linkedAccountId: accountId,
                    state: "claimed",
                    scheduledAt: new Date(Date.now() - 60_000),
                    dueAt: new Date(Date.now() - 50_000),
                    claimedAt: new Date(Date.now() - 40_000),
                    claimedByMachineId: "machine-1",
                    leaseExpiresAt: new Date(Date.now() - 1_000),
                    attempt: 1,
                    executionInputEnvelope: strictE2eeRecipeForAssignments(["machine-1"]),
                    assignments: frozenRunAssignments(["machine-1"]),
                },
                select: { id: true },
            });
            const producedSession = await db.session.create({
                data: {
                    accountId,
                    tag: deriveSessionCreationTagV1({
                        callerCreationNamespace: `automation:${automation.id}`,
                        creationKey: `automation-run:${run.id}`,
                    }),
                    metadata: "{}",
                },
                select: { id: true },
            });
            const claimed = await claimAutomationRun({
                accountId,
                machineId: "machine-1",
                leaseDurationMs: 30_000,
            });
            expect(claimed.run).toEqual(expect.objectContaining({ id: run.id, attempt: 2 }));
            expect(claimed.accountCurrentness).not.toBeNull();
            return {
                id: run.id,
                attempt: claimed.run!.attempt,
                accountCurrentness: claimed.accountCurrentness!,
                producedSessionId: producedSession.id,
            };
        }

        const heartbeatRun = await reclaim();
        expect(await heartbeatAutomationRun({
            accountId,
            runId: heartbeatRun.id,
            machineId: "machine-1",
            attempt: 1,
            leaseDurationMs: 30_000,
        })).toEqual({ ok: false, leaseExpiresAt: null });
        expect((await heartbeatAutomationRun({
            accountId,
            runId: heartbeatRun.id,
            machineId: "machine-1",
            attempt: heartbeatRun.attempt,
            leaseDurationMs: 30_000,
        })).ok).toBe(true);

        const startRun = await reclaim();
        expect(await startAutomationRun({
            accountId,
            runId: startRun.id,
            machineId: "machine-1",
            attempt: 1,
            accountCurrentness: startRun.accountCurrentness,
        })).toBeNull();
        const started = await startAutomationRun({
            accountId,
            runId: startRun.id,
            machineId: "machine-1",
            attempt: startRun.attempt,
            accountCurrentness: startRun.accountCurrentness,
        });
        expect(started).toEqual(expect.objectContaining({
            run: expect.objectContaining({ id: startRun.id, state: "running" }),
        }));

        const succeedRun = await reclaim();
        const startedForSuccess = await startAutomationRun({
            accountId,
            runId: succeedRun.id,
            machineId: "machine-1",
            attempt: succeedRun.attempt,
            accountCurrentness: succeedRun.accountCurrentness,
        });
        expect(startedForSuccess).not.toBeNull();
        expect(await succeedAutomationRun({
            accountId,
            runId: succeedRun.id,
            machineId: "machine-1",
            attempt: 1,
            accountCurrentness: startedForSuccess!.accountCurrentness,
            producedSessionId: succeedRun.producedSessionId,
        })).toBeNull();
        expect(await succeedAutomationRun({
            accountId,
            runId: succeedRun.id,
            machineId: "machine-1",
            attempt: succeedRun.attempt,
            accountCurrentness: startedForSuccess!.accountCurrentness,
            producedSessionId: succeedRun.producedSessionId,
        })).toEqual(expect.objectContaining({ id: succeedRun.id, state: "succeeded" }));

        const failRun = await reclaim();
        const startedForFailure = await startAutomationRun({
            accountId,
            runId: failRun.id,
            machineId: "machine-1",
            attempt: failRun.attempt,
            accountCurrentness: failRun.accountCurrentness,
        });
        expect(startedForFailure).not.toBeNull();
        expect(await failAutomationRun({
            accountId,
            runId: failRun.id,
            machineId: "machine-1",
            attempt: 1,
            accountCurrentness: startedForFailure!.accountCurrentness,
            errorCode: "stale",
        })).toBeNull();
        expect(await failAutomationRun({
            accountId,
            runId: failRun.id,
            machineId: "machine-1",
            attempt: failRun.attempt,
            accountCurrentness: startedForFailure!.accountCurrentness,
            errorCode: "current",
        })).toEqual(expect.objectContaining({ id: failRun.id, state: "failed", errorCode: "current" }));
    });

    it("does not grant a current claimant a lease to origin-mismatched retained 0.2 input", async () => {
        const machineId = `machine-current-frozen-input`;
        const { accountId } = await createAccountWithMachine(machineId);
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "V2 frozen-input representability",
        });
        const now = Date.now();
        const frozenInput = (params: Readonly<{
            origin: { kind: "scheduled"; scheduledFor: number } | { kind: "manual"; invokedAt: number };
        }>) => JSON.stringify({
            kind: "happier_automation_run_execution_input_v1",
            targetType: "new_session",
            templateVersion: 1,
            templateCiphertext: TEST_TEMPLATE_ENVELOPE,
            origin: params.origin,
        });
        const [originMismatch, compatible] = await Promise.all([
            db.automationRun.create({
                data: {
                    automationId: automation.id,
                    ...scheduleRunCause(automation.triggerId),
                    accountId, linkedAccountId: accountId,
                    state: "queued",
                    scheduledAt: new Date(now - 90_000),
                    dueAt: new Date(now - 80_000),
                    executionInputEnvelope: frozenInput({
                        origin: { kind: "manual", invokedAt: now - 90_000 },
                    }),
                    assignments: frozenRunAssignments([machineId]),
                },
                select: { id: true },
            }),
            db.automationRun.create({
                data: {
                    automationId: automation.id,
                    ...scheduleRunCause(automation.triggerId),
                    accountId, linkedAccountId: accountId,
                    state: "queued",
                    scheduledAt: new Date(now - 50_000),
                    dueAt: new Date(now - 40_000),
                    executionInputEnvelope: frozenInput({
                        origin: { kind: "scheduled", scheduledFor: now - 50_000 },
                    }),
                    assignments: frozenRunAssignments([machineId]),
                },
                select: { id: true },
            }),
        ]);
        {
            await db.automationRun.createMany({
                data: Array.from({ length: 25 }, (_, index) => ({
                    automationId: automation.id,
                    ...scheduleRunCause(automation.triggerId),
                    accountId, linkedAccountId: accountId,
                    state: "queued" as const,
                    scheduledAt: new Date(now - 79_000 + index),
                    dueAt: new Date(now - 79_000 + index),
                    executionInputEnvelope: frozenInput({
                        origin: { kind: "manual", invokedAt: now - 79_000 + index },
                    }),
                })),
            });
        }

        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
            expectedTriggerKind: "schedule",
        })).resolves.toEqual(expect.objectContaining({
            run: expect.objectContaining({ id: compatible.id }),
        }));
        const originMismatches = await db.automationRun.findMany({
            where: {
                automationId: automation.id,
                id: { not: compatible.id },
            },
            orderBy: { dueAt: "asc" },
            select: {
                id: true,
                state: true,
                claimedByMachineId: true,
                leaseExpiresAt: true,
                attempt: true,
                revision: true,
            },
        });
        expect(originMismatches).toHaveLength(26);
        expect(originMismatches[0]).toEqual({
            id: originMismatch.id,
            state: "failed",
            claimedByMachineId: null,
            leaseExpiresAt: null,
            attempt: 0,
            revision: 1,
        });
        expect(originMismatches.slice(1).every((run) => (
            run.state === "queued"
            && run.claimedByMachineId === null
            && run.leaseExpiresAt === null
            && run.attempt === 0
            && run.revision === 0
        ))).toBe(true);
    });

    it("terminalizes invalid retained 0.2 candidates and reaches the later eligible Run in the same claim", async () => {
        const machineId = `machine-current-saturated-invalid-v2`;
        const { accountId } = await createAccountWithMachine(machineId);
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Saturated invalid retained V2 inputs",
        });
        const now = Date.now();
        const frozenInput = (origin: Readonly<
            { kind: "scheduled"; scheduledFor: number } | { kind: "manual"; invokedAt: number }
        >) => JSON.stringify({
            kind: "happier_automation_run_execution_input_v1",
            targetType: "new_session",
            templateVersion: 1,
            templateCiphertext: TEST_TEMPLATE_ENVELOPE,
            origin,
        });
        const invalidIds: string[] = [];
        for (let index = 0; index < 25; index += 1) {
            const run = await db.automationRun.create({
                data: {
                    automationId: automation.id,
                    ...scheduleRunCause(automation.triggerId),
                    accountId, linkedAccountId: accountId,
                    state: "queued",
                    scheduledAt: new Date(now - 120_000 + index),
                    dueAt: new Date(now - 120_000 + index),
                    executionInputEnvelope: frozenInput({
                        kind: "manual",
                        invokedAt: now - 120_000 + index,
                    }),
                    assignments: frozenRunAssignments([machineId]),
                },
                select: { id: true },
            });
            invalidIds.push(run.id);
        }
        const compatible = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                scheduledAt: new Date(now - 60_000),
                dueAt: new Date(now - 60_000),
                executionInputEnvelope: frozenInput({
                    kind: "scheduled",
                    scheduledFor: now - 60_000,
                }),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });

        const { reads, stopObserving } = observeWaitingRunReads();
        try {
            await expect(claimAutomationRun({
                accountId,
                machineId,
                leaseDurationMs: 30_000,
                expectedTriggerKind: "schedule",
            })).resolves.toEqual(expect.objectContaining({
                run: expect.objectContaining({ id: compatible.id }),
            }));
            await expect(db.automationRun.count({
                where: { id: { in: invalidIds }, state: "failed" },
            })).resolves.toBe(25);
            // SQLite reads each page once. Row-locking providers discover IDs, then
            // read the same cohort under the publication locks. No invalid Run is left to skip.
            expect(reads).toEqual(getDbProviderFromEnv(process.env, "postgres") === "sqlite"
                ? [8, 0, 8, 0, 8, 0, 2]
                : [8, 8, 0, 8, 8, 0, 8, 8, 0, 2, 2]);
        } finally { stopObserving(); }

    });

    it("does not scan another page when no Runs wait or the first page has a claimable Run", async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId);
        const automation = await createAutomationWithAssignments({ accountId, machineIds: [machineId], name: "Ordinary backlog" });
        const { reads, stopObserving } = observeWaitingRunReads();
        const claim = () => claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000, expectedTriggerKind: "schedule" });
        try {
            await expect(claim()).resolves.toMatchObject({ run: null });
            expect(reads.splice(0)).toEqual([0]);

            const now = Date.now();
            for (let index = 0; index < 10; index += 1) {
                const at = now - 60_000 + index;
                await db.automationRun.create({ data: {
                    automationId: automation.id, ...scheduleRunCause(automation.triggerId),
                    accountId, linkedAccountId: accountId, state: "queued", scheduledAt: new Date(at), dueAt: new Date(at),
                    executionInputEnvelope: JSON.stringify({
                        kind: "happier_automation_run_execution_input_v1", targetType: "new_session", templateVersion: 1,
                        templateCiphertext: TEST_TEMPLATE_ENVELOPE, origin: { kind: "scheduled", scheduledFor: at },
                    }),
                    assignments: frozenRunAssignments([machineId]),
                } });
            }
            await expect(claim()).resolves.toMatchObject({ run: { state: "claimed" } });
            expect(reads).toEqual(getDbProviderFromEnv(process.env, "postgres") === "sqlite" ? [8] : [8, 8]);
        } finally { stopObserving(); }
    });

    it("does not reclaim an expired execution Run whose durable dispatch marker has no committed start result", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        await db.machine.create({
            data: {
                id: "machine-ambiguous-execution-dispatch",
                accountId: account.id,
                metadata: "{}",
            },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Ambiguous detached dispatch",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: strictPlainRecipeForAssignments([]),
                templateVersion: 1,
                triggers: {
                    create: {
                        kind: "schedule",
                        scheduleKind: "interval",
                        everyMs: 60_000,
                    },
                },
                assignments: {
                    create: {
                        machineId: "machine-ambiguous-execution-dispatch",
                        enabled: true,
                        priority: 0,
                    },
                },
            },
            select: { id: true, triggers: { select: { id: true } } },
        });
        const triggerId = automation.triggers[0]!.id;
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(triggerId),
                accountId: account.id, linkedAccountId: account.id,
                state: "running",
                executionInputEnvelope: strictPlainRecipeForAssignments([
                    "machine-ambiguous-execution-dispatch",
                ]),
                executionDispatchState: "dispatchPermitted",
                executionAttempt: 1,
                executionDispatchCommittedAt: new Date(Date.now() - 20_000),
                scheduledAt: new Date(Date.now() - 60_000),
                dueAt: new Date(Date.now() - 50_000),
                claimedAt: new Date(Date.now() - 40_000),
                startedAt: new Date(Date.now() - 30_000),
                claimedByMachineId: "machine-ambiguous-execution-dispatch",
                leaseExpiresAt: new Date(Date.now() - 1_000),
                attempt: 1,
                assignments: frozenRunAssignments(["machine-ambiguous-execution-dispatch"]),
            },
            select: { id: true },
        });

        await expect(claimAutomationRun({
            accountId: account.id,
            machineId: "machine-ambiguous-execution-dispatch",
            leaseDurationMs: 30_000,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: run.id },
            select: {
                state: true,
                executionDispatchState: true,
                executionAttempt: true,
                claimedByMachineId: true,
                leaseExpiresAt: true,
            },
        })).resolves.toEqual({
            state: "outcome_uncertain",
            executionDispatchState: "outcomeUnknown",
            executionAttempt: 1,
            claimedByMachineId: null,
            leaseExpiresAt: null,
        });
    });

    it("keeps a disabled Definition from changing an admitted Run's frozen claim authority", async () => {
        const machineId = "machine-retired-disabled-lease";
        const leaseExpiresAt = new Date(Date.now() + 60_000);
        const { accountId, automationId, runId } = await createLeasedRetirementRun({
            machineId,
            name: "Disabled leased retirement",
            state: "claimed",
            leaseExpiresAt,
        });

        await expect(setAutomationEnabled({
            accountId,
            automationId,
            enabled: false,
        })).resolves.toEqual(expect.objectContaining({ id: automationId, enabled: false }));

        const liveWakes = await listDaemonAssignments({ accountId, machineId });
        expect(liveWakes).toEqual([
            expect.objectContaining({
                machineId,
                automation: expect.objectContaining({ id: automationId, enabled: false }),
                nextClaimAt: leaseExpiresAt,
            }),
        ]);
        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: { state: true, claimedByMachineId: true, leaseExpiresAt: true },
        })).resolves.toEqual({
            state: "claimed",
            claimedByMachineId: machineId,
            leaseExpiresAt,
        });

        await db.automationRun.update({
            where: { id: runId },
            data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
        });

        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
        })).resolves.toMatchObject({
            run: { id: runId, state: "claimed", claimedByMachineId: machineId, attempt: 2 },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: {
                state: true,
                claimedByMachineId: true,
                attempt: true,
                errorCode: true,
            },
        })).resolves.toEqual({
            state: "claimed",
            claimedByMachineId: machineId,
            attempt: 2,
            errorCode: null,
        });
    });

    it("keeps a deleted Definition from changing an admitted running Run's frozen claim authority", async () => {
        const machineId = "machine-retired-deleted-run";
        const { accountId, automationId, runId } = await createLeasedRetirementRun({
            machineId,
            name: "Deleted leased retirement",
            state: "running",
            leaseExpiresAt: new Date(Date.now() - 1_000),
        });

        await expect(deleteAutomation({ accountId, automationId })).resolves.toEqual({ removedRevision: expect.any(Number) });
        await expect(listDaemonAssignments({ accountId, machineId })).resolves.toEqual([
            expect.objectContaining({
                machineId,
                automation: expect.objectContaining({ id: automationId, enabled: false }),
                nextClaimAt: expect.any(Date),
            }),
        ]);

        await expect(claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
        })).resolves.toMatchObject({
            run: { id: runId, state: "claimed", claimedByMachineId: machineId, attempt: 2 },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: {
                state: true,
                claimedByMachineId: true,
                attempt: true,
                errorCode: true,
            },
        })).resolves.toEqual({
            state: "claimed",
            claimedByMachineId: machineId,
            attempt: 2,
            errorCode: null,
        });
    });

    it("keeps an admitted Run claimable from its frozen assignment after Definition reassignment", async () => {
        const machineId = "machine-retired-assignment-removal";
        const { accountId, automationId, runId } = await createLeasedRetirementRun({
            machineId,
            name: "Assignment-removed leased retirement",
            state: "running",
            leaseExpiresAt: new Date(Date.now() - 1_000),
        });
        // Assignment-liveness keeps an enabled definition runnable, so the
        // reachable definition mutation is a replacement machine set rather
        // than an empty one. The admitted Run must still claim from its frozen
        // assignment, not the current definition assignments.
        const reassignedMachineId = "machine-reassigned-active";
        await db.machine.create({
            data: { id: reassignedMachineId, accountId, metadata: "{}" },
        });
        await publishInstalledTestMachine(reassignedMachineId);

        await expect(updateAutomation({
            accountId,
            automationId,
            input: { assignments: [{ machineId: reassignedMachineId }] },
        })).resolves.toEqual(expect.objectContaining({ id: automationId }));
        await expect(listDaemonAssignments({ accountId, machineId })).resolves.toEqual([
            expect.objectContaining({
                machineId,
                automation: expect.objectContaining({ id: automationId, enabled: true }),
                nextClaimAt: expect.any(Date),
            }),
        ]);

        const reclaimed = await claimAutomationRun({
            accountId,
            machineId,
            leaseDurationMs: 30_000,
        });
        expect(reclaimed.run).toEqual(expect.objectContaining({
            id: runId,
            state: "claimed",
            claimedByMachineId: machineId,
            attempt: 2,
        }));
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: {
                state: true,
                claimedByMachineId: true,
                leaseExpiresAt: true,
                errorCode: true,
            },
        })).resolves.toEqual({
            state: "claimed",
            claimedByMachineId: machineId,
            leaseExpiresAt: expect.any(Date),
            errorCode: null,
        });
    });

    async function addAccountMachine(params: Readonly<{ accountId: string; machineId: string }>) {
        await db.machine.create({
            data: {
                id: params.machineId,
                accountId: params.accountId,
                metadata: "{}",
            },
        });
        return params.machineId;
    }

    it("does not transfer a disabled Definition's admitted Run to an unassigned replacement machine", async () => {
        const claimantMachineId = "machine-dead-claimant-cancelled";
        const { accountId, automationId, runId } = await createLeasedRetirementRun({
            machineId: claimantMachineId,
            name: "Dead claimant disabled retirement",
            state: "claimed",
            leaseExpiresAt: new Date(Date.now() - 1_000),
        });
        const recoveringMachineId = await addAccountMachine({
            accountId,
            machineId: "machine-recovering-cancelled",
        });

        await expect(setAutomationEnabled({
            accountId,
            automationId,
            enabled: false,
        })).resolves.toEqual(expect.objectContaining({ id: automationId, enabled: false }));

        // The claimant never comes back: only the replacement machine scans.
        await expect(claimAutomationRun({
            accountId,
            machineId: recoveringMachineId,
            leaseDurationMs: 30_000,
        })).resolves.toEqual({ run: null, accountCurrentness: null });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: {
                state: true,
                claimedByMachineId: true,
                leaseExpiresAt: true,
                errorCode: true,
                attempt: true,
                startedAt: true,
            },
        })).resolves.toEqual({
            state: "claimed",
            claimedByMachineId: claimantMachineId,
            leaseExpiresAt: expect.any(Date),
            errorCode: null,
            attempt: 1,
            startedAt: null,
        });
    });

    it("does not transfer a deleted Definition's admitted Run to an unassigned replacement machine", async () => {
        const claimantMachineId = "machine-dead-claimant-uncertain";
        const { accountId, automationId, runId } = await createLeasedRetirementRun({
            machineId: claimantMachineId,
            name: "Dead claimant deleted retirement",
            state: "running",
            leaseExpiresAt: new Date(Date.now() - 1_000),
        });
        const recoveringMachineId = await addAccountMachine({
            accountId,
            machineId: "machine-recovering-uncertain",
        });

        await expect(deleteAutomation({ accountId, automationId })).resolves.toEqual({ removedRevision: expect.any(Number) });

        await expect(claimAutomationRun({
            accountId,
            machineId: recoveringMachineId,
            leaseDurationMs: 30_000,
        })).resolves.toEqual({ run: null, accountCurrentness: null });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: {
                state: true,
                claimedByMachineId: true,
                leaseExpiresAt: true,
                errorCode: true,
                attempt: true,
            },
        })).resolves.toEqual({
            state: "running",
            claimedByMachineId: claimantMachineId,
            leaseExpiresAt: expect.any(Date),
            errorCode: null,
            attempt: 1,
        });
    });

    it("does not transfer a frozen Run assignment to an unassigned replacement machine", async () => {
        const claimantMachineId = "machine-dead-claimant-unassigned";
        const { accountId, automationId, runId } = await createLeasedRetirementRun({
            machineId: claimantMachineId,
            name: "Dead claimant unassigned retirement",
            state: "running",
            leaseExpiresAt: new Date(Date.now() - 1_000),
        });
        const recoveringMachineId = await addAccountMachine({
            accountId,
            machineId: "machine-recovering-unassigned",
        });

        // Assignment-liveness forbids emptying an enabled definition's
        // assignments, so the reachable not-transferred state is the paused
        // definition: its admitted Run keeps its frozen assignment while the
        // unassigned replacement machine sees and claims nothing.
        await expect(setAutomationEnabled({
            accountId,
            automationId,
            enabled: false,
        })).resolves.toEqual(expect.objectContaining({ id: automationId, enabled: false }));

        await expect(listDaemonAssignments({
            accountId,
            machineId: recoveringMachineId,
        })).resolves.toEqual([]);

        await expect(claimAutomationRun({
            accountId,
            machineId: recoveringMachineId,
            leaseDurationMs: 30_000,
        })).resolves.toEqual({ run: null, accountCurrentness: null });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: { state: true, claimedByMachineId: true, errorCode: true, attempt: true },
        })).resolves.toEqual({
            state: "running",
            claimedByMachineId: claimantMachineId,
            errorCode: null,
            attempt: 1,
        });
    });

    it("does not project an admitted Run's recovery wake to an unassigned replacement machine", async () => {
        const claimantMachineId = "machine-dead-claimant-wake";
        const leaseExpiresAt = new Date(Date.now() - 1_000);
        const { accountId, automationId } = await createLeasedRetirementRun({
            machineId: claimantMachineId,
            name: "Dead claimant recovery wake",
            state: "running",
            leaseExpiresAt,
        });
        const recoveringMachineId = await addAccountMachine({
            accountId,
            machineId: "machine-recovering-wake",
        });

        await expect(setAutomationEnabled({
            accountId,
            automationId,
            enabled: false,
        })).resolves.toEqual(expect.objectContaining({ id: automationId, enabled: false }));

        await expect(listDaemonAssignments({
            accountId,
            machineId: recoveringMachineId,
        })).resolves.toEqual([]);
    });

    it("leaves a live Automation's expired lease to its own assigned machines", async () => {
        const claimantMachineId = "machine-live-claimant";
        const leaseExpiresAt = new Date(Date.now() - 1_000);
        const { accountId, runId } = await createLeasedRetirementRun({
            machineId: claimantMachineId,
            name: "Live assignment lease takeover",
            state: "claimed",
            leaseExpiresAt,
        });
        const unassignedMachineId = await addAccountMachine({
            accountId,
            machineId: "machine-unassigned-bystander",
        });

        // Mutable Definition state never changes the Run's frozen assignment,
        // so an unassigned machine must neither claim it nor receive a wake.
        await expect(listDaemonAssignments({
            accountId,
            machineId: unassignedMachineId,
        })).resolves.toEqual([]);
        await expect(claimAutomationRun({
            accountId,
            machineId: unassignedMachineId,
            leaseDurationMs: 30_000,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: { state: true, claimedByMachineId: true, leaseExpiresAt: true, attempt: true },
        })).resolves.toEqual({
            state: "claimed",
            claimedByMachineId: claimantMachineId,
            leaseExpiresAt,
            attempt: 1,
        });

        // The assigned claimant still recovers its own expired lease.
        const reclaimed = await claimAutomationRun({
            accountId,
            machineId: claimantMachineId,
            leaseDurationMs: 30_000,
        });
        expect(reclaimed.run).toEqual(expect.objectContaining({
            id: runId,
            state: "claimed",
            claimedByMachineId: claimantMachineId,
            attempt: 2,
        }));
    });

    it("does not let an unassigned machine settle a live Automation's expired dispatch as uncertain", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        await db.machine.createMany({
            data: [
                { id: "machine-live-dispatch-claimant", accountId: account.id, metadata: "{}" },
                { id: "machine-live-dispatch-bystander", accountId: account.id, metadata: "{}" },
            ],
        });
        const automation = await createAutomationWithAssignments({
            accountId: account.id,
            machineIds: ["machine-live-dispatch-claimant"],
            name: "Live execution dispatch",
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId: account.id, linkedAccountId: account.id,
                state: "running",
                executionInputEnvelope: strictPlainRecipeForAssignments([
                    "machine-live-dispatch-claimant",
                ]),
                executionDispatchState: "dispatchPermitted",
                scheduledAt: new Date(Date.now() - 60_000),
                dueAt: new Date(Date.now() - 50_000),
                claimedAt: new Date(Date.now() - 40_000),
                startedAt: new Date(Date.now() - 30_000),
                claimedByMachineId: "machine-live-dispatch-claimant",
                leaseExpiresAt: new Date(Date.now() - 1_000),
                attempt: 1,
                assignments: frozenRunAssignments(["machine-live-dispatch-claimant"]),
            },
            select: { id: true },
        });

        // Frozen Run assignment is the only recovery authority. Definition
        // state is not a second decision engine for an admitted dispatch.
        await expect(claimAutomationRun({
            accountId: account.id,
            machineId: "machine-live-dispatch-bystander",
            leaseDurationMs: 30_000,
        })).resolves.toEqual({ run: null, accountCurrentness: null });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: run.id },
            select: {
                state: true,
                executionDispatchState: true,
                claimedByMachineId: true,
                attempt: true,
            },
        })).resolves.toEqual({
            state: "running",
            executionDispatchState: "dispatchPermitted",
            claimedByMachineId: "machine-live-dispatch-claimant",
            attempt: 1,
        });
    });

    it("NDP-08: claims and replays a Run without redundant Account currentness reads after the transition fence", async () => {
        const machineId = randomUUID();
        const { accountId } = await createAccountWithMachine(machineId, "plain");
        await publishInstalledTestMachine(machineId);
        const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId }, select: { installationId: true } });
        if (!installationId) throw new Error("Expected installed machine");
        const automation = await createAutomationWithAssignments({
            accountId,
            machineIds: [machineId],
            name: "Bounded account fence reads",
        });
        const run = await db.automationRun.create({
            data: {
                automationId: automation.id,
                ...scheduleRunCause(automation.triggerId),
                accountId, linkedAccountId: accountId,
                state: "queued",
                executionInputEnvelope: strictPlainRecipeForAssignments([machineId]),
                scheduledAt: new Date(Date.now() - 5_000),
                dueAt: new Date(Date.now() - 1_000),
                assignments: frozenRunAssignments([machineId]),
            },
            select: { id: true },
        });

        const claimRequest = { machineInstallationId: installationId, nonce: "claim-nonce-1", expiresAt: new Date(Date.now() + 300_000) };
        let accountReads = 0;
        const stopObserving = observePrismaRequests(db, {
            before: (request) => {
                if (request.model === "Account" && (request.action === "findUnique" || request.action === "findUniqueOrThrow" || request.action === "findFirst")) {
                    accountReads += 1;
                }
            },
        });
        try {
            const first = await claimAutomationRun({
                accountId,
                machineId,
                leaseDurationMs: 30_000,
                claimRequest,
            });
            expect(first.run?.id).toBe(run.id);
            expect(first.accountCurrentness?.mode).toBe("plain");
            // Exactly 1 Account read inside acquireAccountEncryptionTransitionFenceInTx.
            expect(accountReads).toBe(1);

            accountReads = 0;
            const replay = await claimAutomationRun({
                accountId,
                machineId,
                leaseDurationMs: 30_000,
                claimRequest,
            });
            expect(replay.receiptReplay?.run.id).toBe(run.id);
            expect(accountReads).toBe(1);
        } finally {
            stopObserving();
        }
    });
});
