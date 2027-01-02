import { createWorkflowAccountRunActionOwner } from "@happier-dev/protocol/actions/executor/workflowRunActions";
import { WorkflowRunListRequestV1Schema, WorkflowRunListResultV1Schema } from "@happier-dev/protocol/workflows/actionsV1";
import { deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { AccountEncryptionMigrateAutomationsInventoryResponseSchema, type AccountEncryptionMigrateUnsignedRequest } from "@happier-dev/protocol/account/encryptionMigrate";
import { createAccountScopedCryptoMaterialSnapshotV1 } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { convertWorkflowRunAccountEncryptionV1 } from "@happier-dev/protocol/workflows/workflowRunAccountEncryptionV1";
import { resolveWorkflowRunDataKeyV1 } from "@happier-dev/protocol/workflows/workflowRunDataKeyV1";
import { handoverWorkflowRunResult, listWorkflowRuns, pullWorkflowRunOriginDelivery } from "@/app/workflows/workflowRunService";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import * as privacyKit from "privacy-kit";
import type { JsonValue } from "@happier-dev/protocol/json/strictJsonValue";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { admitAccountWritePolicy, buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol";
import {
    AutomationTriggerIdSchema,
    deriveAutomationOccurrenceKeyV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
    type AutomationStoredWorkflowDefinitionRecipeV2,
} from "@happier-dev/protocol";
import {
    openWorkflowFinalResultStoredEnvelopeV1, openWorkflowResultRecipientStoredEnvelopeV1,
    openWorkflowRunDisplaySummaryStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
    sealWorkflowFinalResultStoredEnvelopeV1, sealWorkflowResultRecipientStoredEnvelopeV1,
    materializeWorkflowAcceptedSnapshotV1,
    sealWorkflowRunAcceptedEnvelopesV1,
    sealWorkflowProgressStoredEnvelopeV1,
    workflowRunStepNameKeyV1,
    serializeWorkflowStoredContentEnvelopeV1,
    type WorkflowProgressEnvelopeV1,
} from "@happier-dev/protocol/workflows";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAccountPqMigrationRecipient, createConversionRecipientFixture, createSignedAccountContentBinding, signAccountPqModeConversion, storeAccountPqEnrollmentFixture } from "@/testkit/accountEncryption";
import { verifyAccountContentKeyBindingForAccountPublicKey } from "@/app/encryption/accountContentKeyAdmission";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerAccountEncryptionMigrateRoutes } from "@/app/api/routes/account/registerAccountEncryptionMigrateRoutes";
import {
    AutomationAccountEncryptionMigrationConflictError,
    matchAutomationAccountEncryptionMigrationPostStateInTx,
    migrateAutomationAccountEncryptionInTx,
    readAutomationAccountEncryptionMigrationInventoryInTx,
} from "./automationCrudService";
import { encodeAutomationRunCause } from "./automationRunCauseCodec";
import { PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1 } from "@happier-dev/protocol/workflows/workflowDefinitionRefV1";
import { AUTOMATION_V3_RUN_LIST_MAX_ITEMS } from "@happier-dev/protocol/automations/automationApiV3";

describe("active Account migration of current Workflow content (real SQLite)", () => {
    let harness: LightSqliteHarness;
    let sqlStatements: string[] = [];
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-workflow-account-transition-",
            onSqliteStatementAttempt: sql => sqlStatements.push(sql),
        });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('keeps Workflow-key check content with the Artifact owner during Account transitions', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const workflowOwner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const workflowId = randomUUID();
        await db.artifact.create({ data: { id: workflowId, accountId: workflowOwner.id,
            header: new Uint8Array([1]), body: new Uint8Array([1]), dataEncryptionKey: new Uint8Array([1]) } });
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1,
            workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } } }, triggerEvidence: null });
        if (recipe.kind !== 'available') throw new Error('Expected a plain Workflow context');
        const automationId = randomUUID();
        const triggerId = randomUUID();
        const shared = JSON.stringify({ t: 'workflow', revision: { headerVersion: 1, bodyVersion: 1 }, content: { t: 'encrypted', c: 'artifact-key-content' } });
        await db.automation.create({ data: { id: automationId, accountId: account.id, workflowDefinitionId: workflowId,
            name: 'Workflow-key check', enabled: false, templateVersion: 1, templateCiphertext: recipe.serialized,
            triggers: { create: { id: triggerId, kind: 'action', actionIdsJson: '["session.stop"]', phase: 'after',
                definitionEnvelope: shared } } } });
        const inventory = await inTx(tx => readAutomationAccountEncryptionMigrationInventoryInTx({ tx, accountId: account.id }));
        expect(inventory.templates).toMatchObject([{ automationId, triggerDefinitionEnvelopes: [] }]);
        const target = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 2,
            workflow: { t: 'encrypted', c: 'account-key-workflow-context' }, triggerEvidence: null });
        if (target.kind !== 'available') throw new Error('Expected the target Workflow context');
        expect(await inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: account.id, toMode: 'e2ee', directive: { action: 'migrate', runs: [], templates: [{
                automationId, expectedTemplateVersion: 1, templateCiphertext: target.serialized,
                triggerDefinitionEnvelopes: [],
            }] },
        }))).toEqual({ status: 'applied' });
        expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } })).definitionEnvelope).toBe(shared);
    });

    it("moves a repository schedule's ref in and out of the private target during Account conversion", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const automationId = randomUUID();
        const workflowDefinitionId = "repo:.happier/workflows/private-checkout.yaml";
        const workflow = { t: "plain" as const, v: {
            executionTarget: { kind: "session" as const },
            workspace: { directory: "/checkout", workspaceRefId: "checkout" },
            workflowTarget: { workflowDefinitionId, owner: null },
        } };
        const recipe = (templateVersion: number, content: typeof workflow | { t: "encrypted"; c: string }) => {
            const result = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion, triggerEvidence: null, workflow: content });
            if (result.kind !== "available") throw new Error("Expected a Workflow recipe");
            return result.serialized;
        };
        await db.automation.create({ data: { id: automationId, accountId: account.id, workflowDefinitionId, enabled: false,
            name: "Repository schedule", templateVersion: 1, templateCiphertext: recipe(1, workflow) } });
        const directiveFor = (expectedTemplateVersion: number, templateCiphertext: string) => ({
            action: "migrate" as const, runs: [], templates: [{ automationId, expectedTemplateVersion, templateCiphertext, triggerDefinitionEnvelopes: [] }],
        });
        const sealed = directiveFor(1, recipe(2, { t: "encrypted", c: "account-key-workflow-context" }));
        expect(await inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: account.id, toMode: "e2ee", directive: sealed,
        }))).toEqual({ status: "applied" });
        const row = () => db.automation.findUniqueOrThrow({ where: { id: automationId } });
        expect((await row()).workflowDefinitionId).toBe(PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1);
        expect(JSON.stringify(await row())).not.toContain(workflowDefinitionId);
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding() } });
        expect(await inTx(tx => matchAutomationAccountEncryptionMigrationPostStateInTx({
            tx, accountId: account.id, toMode: "e2ee", directive: sealed,
        }))).toEqual({ status: "matched" });
        const opened = directiveFor(2, recipe(3, workflow));
        expect(await inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: account.id, toMode: "plain", directive: opened,
        }))).toEqual({ status: "applied" });
        expect((await row()).workflowDefinitionId).toBe(workflowDefinitionId);
    });

    it("keeps a valid hosted reading seal and clears legacy private reading fields on conversion", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const makeTemplate = (templateVersion: number, workflow: AutomationStoredWorkflowDefinitionRecipeV2["workflow"]) => {
            const result = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion, triggerEvidence: null, workflow });
            if (result.kind !== "available") throw new Error("Expected a Workflow recipe");
            return result.serialized;
        };
        const automation = await db.automation.create({ data: { accountId: account.id, name: "Check", enabled: false,
            templateVersion: 1, templateCiphertext: makeTemplate(1, { t: "plain", v: {
                workspace: { directory: "/checkout" }, executionTarget: { kind: "session" },
            } }),
        } });
        const at = Date.now();
        const run = await db.automationRun.create({ data: {
            accountId: account.id, linkedAccountId: account.id, automationId: automation.id, ...encodeAutomationRunCause({ kind: "manual", invokedAt: at }),
            state: "succeeded", cloudJobKind: "data_view_run", startedAt: new Date(at), finishedAt: new Date(at),
            dueAt: new Date(at), scheduledAt: new Date(at),
        } });
        const publicReading = { at, outcome: "crossed" };
        const reading = { ...publicReading, value: 54321, limits: [123] };
        const writtenReading = { ...publicReading, told: { title: "Private check name", body: "Private notice", curve: {
            points: [{ periodStart: at - 1, periodEnd: at, value: 54321 }],
            pointIndex: 0, limit: { value: 123, side: "above" },
        } } };
        const sealedReading = { kind: "scheduled", permissionId: randomUUID(), plannedAt: at, sealedAnswer: "c2NoZWR1bGVkLWFuc3dlcg" };
        const type = "hosted_data_view_alert_reading";
        const legacy = await db.automationRunEvent.create({ data: { runId: run.id, type,
            payload: { reading, sealedReading: { ...sealedReading, unrecognizedField: 54321 } },
        } });
        const legacyWithInboxOwed = await db.automationRunEvent.create({ data: { runId: run.id, type,
            payload: { reading: publicReading, sealedInboxOwed: { value: 123, limit: 456 } },
        } });
        const authenticShape = await db.automationRunEvent.create({ data: { runId: run.id, type, payload: { reading, sealedReading } } });
        const written = await db.automationRunEvent.create({ data: { runId: run.id, type, payload: { reading: writtenReading } } });
        const pagedWritten = await Promise.all(Array.from({ length: AUTOMATION_V3_RUN_LIST_MAX_ITEMS + 1 }, (_, index) =>
            db.automationRunEvent.create({ data: { runId: run.id, type,
                payload: { reading: { ...writtenReading, told: { ...writtenReading.told, body: `Private notice ${index}` } } },
            } })
        ));
        sqlStatements = [];
        expect(await inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: account.id, toMode: "e2ee", directive: { action: "migrate", runs: [], templates: [{
                automationId: automation.id, expectedTemplateVersion: 1, triggerDefinitionEnvelopes: [],
                templateCiphertext: makeTemplate(2, { t: "encrypted", c: "account-key-workflow-context" }),
            }] },
        }))).toEqual({ status: "applied" });
        const payload = async (id: string) => (await db.automationRunEvent.findUniqueOrThrow({ where: { id } })).payload;
        expect(await payload(legacy.id)).toEqual({ reading: publicReading });
        expect(await payload(legacyWithInboxOwed.id)).toEqual({ reading: publicReading });
        expect(await payload(authenticShape.id)).toEqual({ reading: publicReading, sealedReading });
        expect(await payload(written.id)).toEqual({ reading: { ...publicReading, told: true } });
        expect(sqlStatements.filter(sql => sql.includes('`AutomationRunEvent`.`id` ASC') && sql.includes('LIMIT')).length)
            .toBeGreaterThan(1);
        for (const event of pagedWritten) {
            expect(await payload(event.id)).toEqual({ reading: { ...publicReading, told: true } });
        }
    });

    async function fixture(forDelivery = false) {
        const keyPair = tweetnacl.box.keyPair();
        const recoverySecret = tweetnacl.randomBytes(32);
        const binding = createSignedAccountContentBinding(keyPair.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret));
        const verifiedBinding = verifyAccountContentKeyBindingForAccountPublicKey({
            accountPublicKeyHex: binding.publicKey,
            contentPublicKey: binding.contentPublicKey,
            contentPublicKeySignature: binding.contentPublicKeySig,
        });
        if (!verifiedBinding) throw new Error("Expected a verified target content binding");
        const account = await db.account.create({ data: { encryptionMode: "plain", ...binding } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: "{}" } });
        const originSessionId = forDelivery ? (await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
        } })).id : undefined;
        const runId = randomUUID();
        const recordId = randomUUID();
        const runDataKey = tweetnacl.randomBytes(32);
        const mode = { mode: "e2ee" as const, runDataKey, randomBytes: tweetnacl.randomBytes };
        const materialized = await materializeWorkflowAcceptedSnapshotV1({
            definition: { version: 1, inputs: [], defaults: {
                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
            }, blocks: [
                { kind: "step" as const, id: "work", name: "Run the check", document: { text: "Work", references: [], attachments: [] }, input: [], result: { kind: "text" as const } },
            ] },
            context: {
                source: { kind: "inline" }, inputs: {}, machineId: machine.id,
                executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct", ...(originSessionId ? { originSessionId } : {}) },
                ...(originSessionId ? { resultDelivery: { kind: "originating_session", originSessionId } } : {}),
                authorization: { principal: { kind: "host" } },
            },
            admission: { kind: "user" },
            // Installed-target availability is the Machine boundary; materialization stays real.
            effects: { resolveTargetAvailability: async () => true },
        });
        if (!materialized.ok) throw new Error(`Workflow fixture admission failed: ${materialized.error.code}`);
        const acceptedSnapshot = materialized.snapshot;
        const { acceptedEnvelope: sourceAccepted, displayEnvelope: sourceDisplay } = sealWorkflowRunAcceptedEnvelopesV1({
            mode: "plain", accountId: account.id, runId, acceptedSnapshot,
        });
        const { acceptedEnvelope: targetAccepted, displayEnvelope: targetDisplay } = sealWorkflowRunAcceptedEnvelopesV1({
            ...mode, accountId: account.id, runId, acceptedSnapshot,
        });
        const invocationBinding = { v: 1 as const, purpose: "invocation_progress" as const,
            accountId: account.id, runId, recordId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" };
        const progress = { kind: "happier.workflow-progress.v1" as const,
            invocationPath: { blockId: "$root", scope: [] }, blockKind: "root" as const,
            attempt: "0", logicalInvocationRecordId: recordId };
        const sourceProgress = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: "plain", binding: invocationBinding, progress,
        }));
        const targetProgress = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            ...mode, binding: invocationBinding, progress,
        }));
        await db.automationRun.create({ data: { id: runId, accountId: account.id, linkedAccountId: account.id,
            originKind: "direct", causeKind: null, state: "running", scheduledAt: new Date(), dueAt: new Date(),
            workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: sourceAccepted, workflowDisplaySummaryEnvelope: sourceDisplay,
            ...(originSessionId ? { originSessionId, originDeliveryAckRevision: 0 } : {}),
            executionInputEnvelope: sourceAccepted,
            workflowInvocations: { create: { id: recordId, sequence: 0n, memberOrdinal: 0n,
                attempt: 0n, lifecycle: "running", contentEnvelope: sourceProgress } },
        } });
        const recipientKeyEnvelope = {
            recipientAccountId: account.id,
            recipientContentPublicKeyFingerprint: verifiedBinding.contentPublicKeyFingerprint,
            encryptedDataKey: privacyKit.encodeBase64(new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'workflow-run',
                suite: 'legacy',
                dataKey: runDataKey, recipientPublicKey: keyPair.publicKey, randomBytes: tweetnacl.randomBytes,
            }))),
        };
        const directive = { action: "migrate" as const, templates: [], runs: [{
            runId, expectedRunRevision: 0, triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null,
            executionInputEnvelope: targetAccepted, resultEnvelope: null, replyContextEnvelope: null, failureDetailEnvelope: null,
            workflow: { sourceAcceptedSnapshotEnvelope: sourceAccepted, acceptedSnapshotEnvelope: targetAccepted, displaySummaryEnvelope: targetDisplay,
                sourceCheckpointEnvelope: null, checkpointEnvelope: null, expectedDataEncryptionKey: null,
                recipientKeyEnvelopes: [recipientKeyEnvelope], invocations: [{ id: recordId,
                    expectedContentRevision: "0", sourceContentEnvelope: sourceProgress, contentEnvelope: targetProgress }] },
        }] };
        return { account, runId, recordId, originSessionId, directive, sourceDisplay, targetAccepted, targetDisplay, targetProgress, recipientKeyEnvelope, verifiedBinding, recoverySecret };
    }

    it.each(["prComment", "ciFailed", "action"] as const)("transitions a bound scoped %s definition through the migration writer", async triggerKind => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
        } });
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const binding = { v: 1 as const, automationId, triggerId, triggerRevision: 0, triggerKind };
        const definition: JsonValue = triggerKind === "action"
            ? { kind: triggerKind, phase: "after" as const, actionIds: ["session.stop"] }
            : { kind: triggerKind, pullRequest: { repository: "happier-dev/happier", number: 42 } };
        const sourceDefinition = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: "plain", binding, definition,
        }));
        const targetDefinition = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: "e2ee", binding, definition,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: "dataKey", machineKey: new Uint8Array(32).fill(9) },
            randomBytes: (length) => new Uint8Array(length).fill(6),
        }));
        const sourceRecipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2, templateVersion: 1, triggerEvidence: null,
            workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } },
        });
        const targetRecipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2, templateVersion: 2, triggerEvidence: null,
            // The server is ciphertext-blind for the Workflow definition; the
            // purpose/binding-bearing trigger envelope above uses the real codec.
            workflow: { t: "encrypted", c: "scoped-workflow-definition-target" },
        });
        if (sourceRecipe.kind !== "available" || targetRecipe.kind !== "available") {
            throw new Error("Expected canonical scoped Workflow recipes");
        }
        await db.automation.create({ data: {
            id: automationId, accountId: account.id, name: "Scoped PR transition", enabled: false,
            targetType: null, scopeSessionId: session.id, templateVersion: 1, templateCiphertext: sourceRecipe.serialized,
            triggers: { create: { id: triggerId, kind: triggerKind, definitionEnvelope: sourceDefinition,
                ...(triggerKind === "action" ? { actionIdsJson: '["session.stop"]', phase: "after" }
                    : { sourceSessionId: session.id }) } },
        } });
        const consentId = randomUUID();
        if (triggerKind === "action") await db.automationTrigger.create({ data: {
            id: consentId, automationId, kind: "action", consentForAutomationId: "shared-definition",
            consentForTriggerId: "shared-trigger", consentedWorkflowRevision: 7,
        } });
        const sourceDefinitions = [{ triggerId, triggerRevision: 0, envelope: sourceDefinition }];
        const targetDefinitions = [{ triggerId, triggerRevision: 0, envelope: targetDefinition }];
        const inventory = await inTx(tx => readAutomationAccountEncryptionMigrationInventoryInTx({ tx, accountId: account.id }));
        expect(inventory.templates).toEqual([{ automationId, expectedTemplateVersion: 1,
            templateCiphertext: sourceRecipe.serialized, triggerDefinitionEnvelopes: sourceDefinitions }]);
        const result = await inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: account.id, toMode: "e2ee", directive: {
                action: "migrate", runs: [], templates: [{ automationId, expectedTemplateVersion: 1,
                    templateCiphertext: targetRecipe.serialized, triggerDefinitionEnvelopes: targetDefinitions }],
            },
        }));
        expect(result).toEqual({ status: "applied" });
        expect(await db.automation.findUniqueOrThrow({ where: { id: automationId }, select: {
            templateVersion: true, templateCiphertext: true,
            triggers: { where: { id: triggerId }, select: { kind: true, definitionEnvelope: true } },
        } })).toEqual({ templateVersion: 2, templateCiphertext: targetRecipe.serialized,
            triggers: [{ kind: triggerKind, definitionEnvelope: targetDefinition }] });
        if (triggerKind === "action") expect(await db.automationTrigger.findUniqueOrThrow({
            where: { id: consentId }, select: { definitionEnvelope: true, consentedWorkflowRevision: true },
        })).toEqual({ definitionEnvelope: null, consentedWorkflowRevision: 7 });
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding() } });
        expect(await inTx(tx => matchAutomationAccountEncryptionMigrationPostStateInTx({
            tx, accountId: account.id, toMode: "e2ee", directive: { action: "migrate", runs: [], templates: [{
                automationId, expectedTemplateVersion: 1, templateCiphertext: targetRecipe.serialized,
                triggerDefinitionEnvelopes: targetDefinitions,
            }] },
        }))).toEqual({ status: "matched" });
        expect((await db.automation.findUniqueOrThrow({ where: { id: automationId } })).templateVersion).toBe(2);
    });

    /** The key copy the owner's device makes with its own secret, and the recipient the Account route verified for it. */
    async function sealOwnRunKey(f: Awaited<ReturnType<typeof fixture>>) {
        const { enrollment, recipient } = await createConversionRecipientFixture(f.account.id, f.recoverySecret);
        const encryptedDataKey = privacyKit.encodeBase64(new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ suite: "self", purpose: "workflow-run",
            contentRoot: deriveAccountContentRootV2(f.recoverySecret), dataKey: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes })));
        return { enrollment, recipient, encryptedDataKey };
    }

    it.each([
        ["current", false], ["legacy duplicate", true], ["pressed Automation", false],
    ] as const)("transitions %s run content and advances the invocation token", async (kind, legacyDuplicate) => {
        const f = await fixture();
        // A Run pressed for a rented computer belongs to its Automation and keeps only its accepted definition.
        const automationId = randomUUID();
        const template = JSON.stringify({ kind: "happier_automation_template_encrypted_v1", payloadCiphertext: "sealed-template" });
        if (kind === "pressed Automation") {
            await db.automation.create({ data: { id: automationId, accountId: f.account.id, name: "Rented computer", targetType: "new_session",
                templateVersion: 1, templateCiphertext: JSON.stringify({ kind: "happier_automation_template_plain_v1", payload: { directory: "/repo", prompt: "Review" } }) } });
            await db.automationRun.update({ where: { id: f.runId }, data: { originKind: "automation", automationId,
                automationScopeCaptured: true, causeInvokedByOwner: true, causeKind: "manual", causeOccurredAt: new Date() } });
        }
        const own = await sealOwnRunKey(f);
        f.directive.runs[0]!.workflow.recipientKeyEnvelopes = [{ recipientAccountId: f.account.id,
            recipientContentPublicKeyFingerprint: own.recipient.bindingFingerprint, encryptedDataKey: own.encryptedDataKey }];
        if (!legacyDuplicate) {
            await db.automationRun.update({ where: { id: f.runId }, data: { executionInputEnvelope: null } });
        }
        const directive = { ...f.directive,
            templates: kind === "pressed Automation"
                ? [{ automationId, expectedTemplateVersion: 1, templateCiphertext: template, triggerDefinitionEnvelopes: [] }] : [],
            runs: f.directive.runs.map(item => ({
                ...item, executionInputEnvelope: legacyDuplicate ? item.executionInputEnvelope : null,
            })) };
        const result = await inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: f.account.id, toMode: "e2ee", directive,
            ownerContentPublicKeyFingerprint: own.recipient.bindingFingerprint,
            targetAccountRecipient: own.recipient,
        }));
        expect(result).toEqual({ status: "applied" });
        const run = await db.automationRun.findUniqueOrThrow({ where: { id: f.runId } });
        expect(run).toMatchObject({ revision: 1, executionInputEnvelope: legacyDuplicate ? f.targetAccepted : null,
            workflowAcceptedSnapshotEnvelope: f.targetAccepted, workflowDisplaySummaryEnvelope: f.targetDisplay });
        const invocation = await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: f.recordId } });
        expect(invocation).toMatchObject({ contentRevision: 1n, contentEnvelope: f.targetProgress });
        const ownerEnvelope = await db.workflowRunDataKeyEnvelope.findUniqueOrThrow({
            where: { runId_recipientAccountId: { runId: f.runId, recipientAccountId: f.account.id } },
        });
        expect(privacyKit.encodeBase64(ownerEnvelope.encryptedDataKey)).toBe(own.encryptedDataKey);
        expect(ownerEnvelope.recipientContentPublicKeyFingerprint).toBe(own.recipient.bindingFingerprint);
        // The Account route commits the target mode and the verified recipient key with its participants.
        await storeAccountPqEnrollmentFixture(f.account.id, own.enrollment);
        await db.account.update({ where: { id: f.account.id }, data: { encryptionMode: "e2ee" } });
        const replay = () => inTx(tx => matchAutomationAccountEncryptionMigrationPostStateInTx({
            tx, accountId: f.account.id, toMode: "e2ee", directive,
        }));
        expect(await replay()).toEqual({ status: "matched" });
        await db.automationRun.update({ where: { id: f.runId }, data: { workflowDisplaySummaryEnvelope: null } });
        expect(await replay()).toEqual({ status: "mismatch" });
        await db.automationRun.update({ where: { id: f.runId }, data: { workflowDisplaySummaryEnvelope: f.targetDisplay } });
        const alteredKey = new Uint8Array(ownerEnvelope.encryptedDataKey);
        alteredKey[alteredKey.length - 1] = (alteredKey[alteredKey.length - 1] ?? 0) ^ 1;
        await db.workflowRunDataKeyEnvelope.update({
            where: { runId_recipientAccountId: { runId: f.runId, recipientAccountId: f.account.id } },
            data: { encryptedDataKey: alteredKey },
        });
        expect(await replay()).toEqual({ status: "mismatch" });
    });

    it.each(["owner", "stranger"] as const)("keeps the key copy the owner's device sealed with its own secret, and only that one (%s)", async holder => {
        const f = await fixture();
        const { recipient, encryptedDataKey } = await sealOwnRunKey(f);
        const recipientAccountId = holder === "owner" ? f.account.id : (await db.account.create({ data: { encryptionMode: "plain" } })).id;
        f.directive.runs[0]!.workflow.recipientKeyEnvelopes = [{ recipientAccountId, recipientContentPublicKeyFingerprint: recipient.bindingFingerprint, encryptedDataKey }];
        const migrate = () => inTx(tx => migrateAutomationAccountEncryptionInTx({ tx, accountId: f.account.id, toMode: "e2ee", directive: f.directive,
            ownerContentPublicKeyFingerprint: recipient.bindingFingerprint,
            targetAccountRecipient: recipient }));
        if (holder === "stranger") {
            await expect(migrate()).rejects.toMatchObject({ code: "invalid_input" });
            expect(await db.workflowRunDataKeyEnvelope.count({ where: { runId: f.runId } })).toBe(0);
            return;
        }
        expect(await migrate()).toEqual({ status: "applied" });
        const stored = await db.workflowRunDataKeyEnvelope.findUniqueOrThrow({
            where: { runId_recipientAccountId: { runId: f.runId, recipientAccountId: f.account.id } } });
        expect(privacyKit.encodeBase64(stored.encryptedDataKey)).toBe(encryptedDataKey);
    });

    it("lists the same Workflow and delivers its handed-over result after both Account mode changes", async () => {
        const { account, runId, recordId, originSessionId, recoverySecret } = await fixture(true);
        if (!originSessionId) throw new Error("Missing originating Session");
        const accountId = account.id;
        const other = await fixture();
        const readForeignRun = () => db.automationRun.findUniqueOrThrow({ where: { id: other.runId },
            select: { revision: true, workflowAcceptedSnapshotEnvelope: true, workflowDisplaySummaryEnvelope: true } });
        const foreignBefore = await readForeignRun();
        const { id: recipientSessionId } = await db.session.create({ data: {
            accountId, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
        } });
        const binding = { v: 1, accountId, runId } as const;
        const recipientBinding = { ...binding, purpose: "result_recipient" } as const;
        const resultBinding = { ...binding, purpose: "final_result" } as const;
        await handoverWorkflowRunResult({ accountId, runId, recipientSessionId, expectedRecipientSessionId: originSessionId,
            authentication: { env: process.env, authority: "present_user", authenticationEvidence: undefined },
            recipientEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowResultRecipientStoredEnvelopeV1({
                mode: "plain", binding: recipientBinding, recipientSessionId,
            })),
        });
        const finalResult = { kind: "happier.workflow-final-result.v1", result: { kind: "text", value: "kept answer" },
            producerInvocation: { recordId } } as const;
        await db.automationRun.update({ where: { id: runId }, data: {
            state: "succeeded", revision: 1, finishedAt: new Date(), workflowCustodyState: "settled",
            executionInputEnvelope: null,
            resultEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
                mode: "plain", binding: resultBinding, finalResult,
            })),
        } });
        await db.workflowRunInvocation.update({ where: { id: recordId }, data: { lifecycle: "completed" } });
        const { recipient, enrollment } = await createConversionRecipientFixture(accountId, recoverySecret);
        await storeAccountPqEnrollmentFixture(accountId, enrollment);
        const contentRoot = deriveAccountContentRootV2(recoverySecret);
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee",
            material: { type: "legacy", secret: recoverySecret, contentRoot } });
        const inventoryRun = async () => {
            const inventory = await inTx(tx => readAutomationAccountEncryptionMigrationInventoryInTx({ tx, accountId }));
            const { runs } = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(inventory);
            expect(runs.map(row => row.runId)).toEqual([runId]);
            const run = runs[0];
            if (!run?.workflow) throw new Error("Missing pending delivery from the Account conversion inventory");
            return { ...run, workflow: run.workflow };
        };
        for (const toMode of ["e2ee", "plain"] as const) {
            const run = await inventoryRun();
            const witness = run.workflow.keyCensus.ownerAccountCurrentness;
            const sourceEncryption = witness.mode === "plain"
                ? { kind: "available" as const, witness: { ...witness, mode: "plain" as const, contentKeyFingerprint: null } }
                : { kind: "available" as const, witness: { ...witness, mode: "e2ee" as const, contentKeyFingerprint: witness.contentKeyFingerprint! }, material };
            const conversion = { accountId, run, sourceEncryption, randomBytes: tweetnacl.randomBytes };
            const converted = toMode === "e2ee"
                ? await convertWorkflowRunAccountEncryptionV1({ ...conversion, homeId: enrollment.binding.homeId,
                    targetAccountRecipient: recipient, targetContentRoot: contentRoot })
                : await convertWorkflowRunAccountEncryptionV1({ ...conversion, targetEncryption: { kind: "available",
                    witness: { mode: "plain", version: witness.version + 1, contentKeyFingerprint: null } } });
            const item = { runId, expectedRunRevision: run.expectedRunRevision, triggerEvidenceEnvelope: null,
                occurrenceEvidenceEqualityTag: null, executionInputEnvelope: null, replyContextEnvelope: null,
                failureDetailEnvelope: null, ...converted };
            const target = toMode === "e2ee" ? {
                ownerContentPublicKeyFingerprint: recipient.bindingFingerprint, targetAccountRecipient: recipient,
            } : {};
            const directive = { action: "migrate" as const, templates: [], runs: [item] };
            if (toMode === "e2ee") {
                const { resultRecipient: _omitted, ...oldWorkflow } = item.workflow;
                await expect(inTx(tx => migrateAutomationAccountEncryptionInTx({ tx, accountId, toMode, ...target,
                    directive: { ...directive, runs: [{ ...item, workflow: oldWorkflow }] },
                }))).resolves.toEqual({ status: "migration_incomplete" });
            } else {
                const wrongBinding = { ...item, workflow: { ...item.workflow, displaySummaryEnvelope: other.sourceDisplay } };
                await expect(inTx(tx => migrateAutomationAccountEncryptionInTx({ tx, accountId, toMode, ...target,
                    directive: { ...directive, runs: [wrongBinding] },
                }))).resolves.toMatchObject({ status: "invalid_content" });
            }
            await inTx(async tx => {
                expect(await migrateAutomationAccountEncryptionInTx({ tx, accountId, toMode, directive, ...target }))
                    .toEqual({ status: "applied" });
                await tx.account.update({ where: { id: accountId }, data: { encryptionMode: toMode } });
            });
            expect(await inTx(tx => matchAutomationAccountEncryptionMigrationPostStateInTx({ tx, accountId, toMode, directive })))
                .toEqual({ status: "matched" });
            expect(await readForeignRun()).toEqual(foreignBefore);
            const page = await listWorkflowRuns({ accountId, runId, pageByteLimit: 65536 });
            expect(page.runs.map(row => row.id)).toEqual([runId]);
            expect(page.displayEnvelopesByRunId?.[runId]).toEqual(expect.any(String));
            expect(page.acceptedEnvelopesByRunId).toEqual({});
            const pull = (sessionId: string) => pullWorkflowRunOriginDelivery({ accountId, originSessionId: sessionId, pageByteLimit: 65536 });
            expect((await pull(originSessionId)).runs).toEqual([]);
            const { runs } = await pull(recipientSessionId);
            expect(runs.map(snapshot => snapshot.recipientSessionId)).toEqual([recipientSessionId]);
            const census = (await inventoryRun()).workflow.keyCensus;
            const targetWitness = census.ownerAccountCurrentness;
            const encryption = targetWitness.mode === "plain"
                ? { witness: { ...targetWitness, mode: "plain" as const, contentKeyFingerprint: null } }
                : { witness: { ...targetWitness, mode: "e2ee" as const, contentKeyFingerprint: targetWitness.contentKeyFingerprint! }, material };
            const resolved = await resolveWorkflowRunDataKeyV1({ encryption, census, accountMadeOnly: true });
            if (resolved.kind !== "available") throw new Error("Cannot open the converted Run key");
            const crypto = resolved.encryption.runCrypto;
            expect(openWorkflowRunDisplaySummaryStoredEnvelopeV1({ ...crypto,
                binding: { ...binding, purpose: "display_summary" },
                envelope: parseWorkflowStoredContentEnvelopeV1(page.displayEnvelopesByRunId?.[runId]),
            })).toMatchObject({ kind: "available", content: {
                authoredDefinition: { displayTitle: "Run the check" },
                startedBy: "user", origin: { kind: "direct", originSessionId },
                workspaceTarget: { project: { directory: "/repo" } },
                stepNames: { steps: { [workflowRunStepNameKeyV1([], "work")]: { kind: "step", name: "Run the check" } } },
            } });
            expect(openWorkflowResultRecipientStoredEnvelopeV1({ ...crypto, binding: recipientBinding,
                envelope: parseWorkflowStoredContentEnvelopeV1(runs[0]?.recipientEnvelope),
            })).toEqual({ kind: "available", recipientSessionId });
            expect(openWorkflowFinalResultStoredEnvelopeV1({ ...crypto, binding: resultBinding,
                envelope: parseWorkflowStoredContentEnvelopeV1(runs[0]?.resultEnvelope),
            })).toEqual({ kind: "available", content: finalResult });
        }
    });

    it("keeps finished and parked Runs in the destination list through both Account mode changes", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional", HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1" });
        const owner = await createAccountPqMigrationRecipient("plain", 62);
        const accountId = owner.id;
        const { recipient, enrollment } = await createConversionRecipientFixture(accountId, owner.recoverySecret);
        const contentRoot = deriveAccountContentRootV2(owner.recoverySecret);
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee",
            material: { type: "legacy", secret: owner.recoverySecret, contentRoot } });
        const machineId = randomUUID();
        const originSessionId = randomUUID();
        const document = { text: "Which proposal should ship?", references: [], attachments: [] };
        const choices = [{ id: "keep", label: "Keep it" }, { id: "redo", label: "Redo it" }];
        const waitName = "Choose the proposal";
        const at = new Date();
        async function storeRun(ownerId: string, title: string, finished: boolean) {
            const runId = randomUUID();
            const rootId = randomUUID();
            const waitId = randomUUID();
            const origin = { kind: "direct" as const, originSessionId };
            const workspaceTarget = { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } };
            const accepted = await materializeWorkflowAcceptedSnapshotV1({
                definition: { version: 1, inputs: [], defaults: {
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                }, blocks: [
                    { kind: "step", id: "prepare", name: "Prepare proposal", document,
                        execution: { conversation: { kind: "origin_session" } }, input: [], result: { kind: "text" } },
                    { kind: "wait", id: "review", name: waitName, document, choices },
                ] },
                context: { source: { kind: "inline" }, metadata: { title }, inputs: {}, machineId, executionTarget: { kind: "session" },
                    workspaceTarget, origin, authorization: { principal: { kind: "host" } } },
                admission: { kind: "user" }, effects: { resolveTargetAvailability: async () => true },
            });
            if (!accepted.ok) throw new Error(`Workflow fixture admission failed: ${JSON.stringify(accepted.error)}`);
            const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
                mode: "plain", accountId: ownerId, runId, acceptedSnapshot: accepted.snapshot,
            });
            const sealProgress = (recordId: string, parentRecordId: string | null, sequence: string, progress: WorkflowProgressEnvelopeV1) =>
                serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                    mode: "plain", binding: { v: 1, purpose: "invocation_progress", accountId: ownerId, runId,
                        recordId, sequence, parentRecordId, memberOrdinal: "0", attempt: "0" }, progress,
                }));
            await db.automationRun.create({ data: { id: runId, accountId: ownerId, linkedAccountId: ownerId,
                originKind: "direct", causeKind: null, state: finished ? "succeeded" : "waiting_for_review", scheduledAt: at, dueAt: at,
                startedAt: at, finishedAt: finished ? at : null, workflowCustodyState: finished ? "settled" : "pending",
                workflowAcceptedSnapshotEnvelope: acceptedEnvelope, workflowDisplaySummaryEnvelope: displayEnvelope,
            } });
            await db.workflowRunInvocation.create({ data: { id: rootId, runId, sequence: 0n, memberOrdinal: 0n, attempt: 0n,
                lifecycle: finished ? "completed" : "running", contentEnvelope: sealProgress(rootId, null, "0", {
                    kind: "happier.workflow-progress.v1", blockKind: "root", attempt: "0", logicalInvocationRecordId: rootId,
                    invocationPath: { blockId: "$root", scope: [] },
                }),
            } });
            await db.workflowRunInvocation.create({ data: { id: waitId, runId, parentRecordId: rootId, sequence: 1n, memberOrdinal: 0n, attempt: 0n,
                lifecycle: finished ? "completed" : "waiting_for_review", contentRevision: finished ? 1n : 0n,
                contentEnvelope: sealProgress(waitId, rootId, "1", {
                    kind: "happier.workflow-progress.v1", blockKind: "wait", attempt: "0", stepOrdinal: "2",
                    logicalInvocationRecordId: waitId, invocationPath: { blockId: "review", scope: [] }, input: { document, input: [] },
                    wait: { choices },
                    ...(finished ? { result: "keep", timing: { startedAt: at.toISOString(), finishedAt: at.toISOString() },
                        review: { resultSource: { kind: "human", accountId: ownerId },
                            decision: { kind: "use_result", requestedFromContentRevision: "0" } } } : {}),
                }),
            } });
            return { runId, waitId, title };
        }
        const finished = await storeRun(accountId, "Finished proposal", true);
        const active = await storeRun(accountId, "Parked proposal", false);
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const foreign = await storeRun(other.id, "Another Account's proposal", false);
        const readForeignRun = () => db.automationRun.findUniqueOrThrow({ where: { id: foreign.runId },
            select: { revision: true, workflowAcceptedSnapshotEnvelope: true, workflowDisplaySummaryEnvelope: true } });
        const foreignBefore = await readForeignRun();
        const runIds = [finished.runId, active.runId];
        const headers = { "x-test-user-id": accountId,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };

        function checkList(encryption: Parameters<typeof convertWorkflowRunAccountEncryptionV1>[0]["sourceEncryption"]) {
            const owner = createWorkflowAccountRunActionOwner({
                resolveAccountId: async () => accountId, resolveEncryption: async () => encryption,
                normalizeAbsolutePath: path => path, randomBytes: tweetnacl.randomBytes,
                definitions: { get: async () => { throw new Error("Run list must not open the saved Workflow"); } },
                storage: { execute: async operation => {
                    if (operation.operation !== "list") throw new Error(`Unexpected Run storage request: ${operation.operation}`);
                    const { projection, ...request } = WorkflowRunListRequestV1Schema.parse(operation.request);
                    if (projection === "machine_control") throw new Error("Expected an Account Run list");
                    if (typeof operation.pageByteLimit !== "number") throw new Error("Missing Run list page byte limit");
                    const page = await listWorkflowRuns({ ...request, projection, accountId, pageByteLimit: operation.pageByteLimit });
                    expect.soft(page.acceptedEnvelopesByRunId, "accepted envelopes shipped with the list").toEqual({});
                    return page;
                } },
            });
            return owner.execute({ actionId: "workflow.run.list", input: {
                runIds, targetSessionId: originSessionId, includeAnsweredReviews: true,
            }, context: { surface: "ui", authority: "present_user" } });
        }

        function expectList(raw: unknown, mode: string) {
            const page = WorkflowRunListResultV1Schema.parse(raw);
            expect.soft(page.runs.map(run => run.id).sort(), mode).toEqual(runIds.slice().sort());
            for (const run of [finished, active]) {
                expect.soft(page.runs.find(row => row.id === run.runId), mode).toMatchObject({
                    startedBy: "user", where: { machineId, directory: "/repo" },
                });
                expect.soft(page.metadataByRunId[run.runId], mode).toMatchObject({
                    kind: "available", value: { title: run.title },
                });
            }
            expect.soft(page.runs.find(row => row.id === active.runId)?.heldStep, mode).toMatchObject({
                invocationId: active.waitId, label: waitName,
            });
            expect.soft(page.answeredReviews, mode).toMatchObject([{ runId: finished.runId, invocationId: finished.waitId,
                question: document.text, choices, answer: "keep",
            }]);
            expect.soft(page.answeredReviewsIncomplete, mode).toBeUndefined();
        }

        await withAuthenticatedTestApp(app => registerAccountEncryptionMigrateRoutes(app), async app => {
            const inventory = async () => {
                const response = await app.inject({ method: "GET", url: "/v1/account/encryption/migrate/automations/inventory", headers });
                expect(response.statusCode, response.body).toBe(200);
                const { runs } = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(response.json());
                expect(runs.map(run => run.runId).sort()).toEqual(runIds.slice().sort());
                return runs;
            };
            const accountEncryption = (runs: Awaited<ReturnType<typeof inventory>>) => {
                const witness = runs[0]?.workflow?.keyCensus.ownerAccountCurrentness;
                if (!witness) throw new Error("Missing Run key census after Account migration");
                if (witness.mode === "plain") return { kind: "available" as const, witness: { ...witness, mode: "plain" as const, contentKeyFingerprint: null } };
                if (witness.contentKeyFingerprint === null) throw new Error("Missing encrypted Run owner fingerprint");
                return { kind: "available" as const, witness: { ...witness, mode: "e2ee" as const,
                    contentKeyFingerprint: witness.contentKeyFingerprint }, material };
            };
            async function readDisplaySummaries(runs: Awaited<ReturnType<typeof inventory>>) {
                const encryption = accountEncryption(runs);
                return Promise.all(runIds.map(async runId => {
                    const census = runs.find(run => run.runId === runId)?.workflow?.keyCensus;
                    if (!census) throw new Error("Missing Run key census for the display summary");
                    const resolved = await resolveWorkflowRunDataKeyV1({ encryption, census });
                    if (resolved.kind !== "available") throw new Error("Could not open the Run data key");
                    const row = await db.automationRun.findUniqueOrThrow({ where: { id: runId },
                        select: { workflowDisplaySummaryEnvelope: true } });
                    const summary = openWorkflowRunDisplaySummaryStoredEnvelopeV1({
                        ...resolved.encryption.runCrypto, binding: { v: 1, purpose: "display_summary", accountId, runId },
                        envelope: parseWorkflowStoredContentEnvelopeV1(row.workflowDisplaySummaryEnvelope),
                    });
                    if (summary.kind !== "available") throw new Error(`Could not open the Run display summary: ${summary.kind}`);
                    return summary.content;
                }));
            }
            let runs = await inventory();
            const summariesBefore = await readDisplaySummaries(runs);
            expectList(await checkList(accountEncryption(runs)), "before conversion");
            for (const toMode of ["e2ee", "plain"] as const) {
                const sourceEncryption = accountEncryption(runs);
                const convertedRuns = await Promise.all(runs.map(async run => {
                    const conversion = { accountId, run, sourceEncryption, randomBytes: tweetnacl.randomBytes };
                    const converted = toMode === "e2ee"
                        ? await convertWorkflowRunAccountEncryptionV1({ ...conversion, homeId: enrollment.binding.homeId,
                            targetAccountRecipient: recipient, targetContentRoot: contentRoot })
                        : await convertWorkflowRunAccountEncryptionV1({ ...conversion, targetEncryption: { kind: "available",
                            witness: { mode: "plain", version: sourceEncryption.witness.version + 1, contentKeyFingerprint: null } } });
                    return { ...converted, runId: run.runId, expectedRunRevision: run.expectedRunRevision, triggerEvidenceEnvelope: null,
                        occurrenceEvidenceEqualityTag: null, executionInputEnvelope: null, replyContextEnvelope: null, failureDetailEnvelope: null };
                }));
                const current = await db.account.findUniqueOrThrow({ where: { id: accountId } });
                const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
                const unsigned = {
                    toMode, expectedAccountVersion: current.seq, expectedSettingsVersion: current.settingsVersion, settingsContent: null,
                    expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
                    expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                    connectedServices: { action: "assert_empty" },
                    automations: { action: "migrate", templates: [], runs: convertedRuns },
                    machines: { action: "assert_empty" }, todos: { action: "assert_empty" },
                    artifacts: { action: "assert_empty" }, sessions: { action: "assert_empty" },
                    reviewComments: { action: "assert_empty" }, sessionOrganization: { action: "assert_empty" },
                    pets: { action: "assert_empty" },
                } satisfies AccountEncryptionMigrateUnsignedRequest;
                const payload = toMode === "e2ee" ? await signAccountPqModeConversion(unsigned, owner) : unsigned;
                const response = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate", headers, payload });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ success: true, mode: toMode });
                expect(await readForeignRun()).toEqual(foreignBefore);
                runs = await inventory();
                expectList(await checkList(accountEncryption(runs)), toMode);
                expect(await readDisplaySummaries(runs), toMode).toStrictEqual(summariesBefore);
            }
        });
    });

    it("refuses stale invocation source bytes without committing any run or key replacement", async () => {
        const f = await fixture();
        f.directive.runs[0]!.workflow.invocations[0]!.sourceContentEnvelope = "stale source";
        await expect(inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: f.account.id, toMode: "e2ee", directive: f.directive,
            ownerContentPublicKeyFingerprint: f.verifiedBinding.contentPublicKeyFingerprint,
        }))).rejects.toBeInstanceOf(AutomationAccountEncryptionMigrationConflictError);
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: f.runId } })).revision).toBe(0);
        expect(await db.workflowRunDataKeyEnvelope.count({ where: { runId: f.runId } })).toBe(0);
    });

    it("an invocation-only token change conflicts even when source ciphertext and parent revision are unchanged", async () => {
        const f = await fixture();
        await db.workflowRunInvocation.update({ where: { id: f.recordId }, data: { contentRevision: { increment: 1 } } });
        await expect(inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: f.account.id, toMode: "e2ee", directive: f.directive,
            ownerContentPublicKeyFingerprint: f.verifiedBinding.contentPublicKeyFingerprint,
        }))).rejects.toBeInstanceOf(AutomationAccountEncryptionMigrationConflictError);
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: f.runId } })).revision).toBe(0);
        expect((await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: f.recordId } })).contentRevision).toBe(1n);
        expect(await db.workflowRunDataKeyEnvelope.count({ where: { runId: f.runId } })).toBe(0);
    });

    it.each([
        ["linked", true],
        // An older Server on the migrated database leaves the link out.
        ["unlinked", false],
    ] as const)("moves a current E2EE %s run to plain without retaining client data keys", async (_kind, linked) => {
        const f = await fixture();
        if (!linked) await db.automationRun.update({ where: { id: f.runId }, data: { linkedAccountId: null } });
        const item = f.directive.runs[0]!;
        const workflow = item.workflow;
        const plainAccepted = workflow.sourceAcceptedSnapshotEnvelope;
        const plainProgress = workflow.invocations[0]!.sourceContentEnvelope;
        await db.account.update({ where: { id: f.account.id }, data: { encryptionMode: "e2ee" } });
        await db.automationRun.update({ where: { id: f.runId }, data: {
            workflowAcceptedSnapshotEnvelope: f.targetAccepted, workflowDisplaySummaryEnvelope: f.targetDisplay, executionInputEnvelope: f.targetAccepted,
        } });
        await db.workflowRunInvocation.update({ where: { id: f.recordId }, data: { contentEnvelope: f.targetProgress } });
        await db.workflowRunDataKeyEnvelope.create({ data: { runId: f.runId, recipientAccountId: f.account.id,
            recipientContentPublicKeyFingerprint: f.recipientKeyEnvelope.recipientContentPublicKeyFingerprint,
            encryptedDataKey: privacyKit.decodeBase64(f.recipientKeyEnvelope.encryptedDataKey),
        } });
        item.executionInputEnvelope = plainAccepted;
        workflow.sourceAcceptedSnapshotEnvelope = f.targetAccepted;
        workflow.acceptedSnapshotEnvelope = plainAccepted;
        workflow.displaySummaryEnvelope = f.sourceDisplay;
        // The fixture starts plain. This observation is the current encrypted owner token.
        const directive = { ...f.directive, runs: [{ ...item, workflow: { ...workflow,
            expectedDataEncryptionKey: f.recipientKeyEnvelope.encryptedDataKey, recipientKeyEnvelopes: [],
            invocations: [{ ...workflow.invocations[0]!, sourceContentEnvelope: f.targetProgress, contentEnvelope: plainProgress }],
        } }] };
        expect(await inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: f.account.id, toMode: "plain", directive,
        }))).toEqual({ status: "applied" });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({
            workflowAcceptedSnapshotEnvelope: plainAccepted, workflowDisplaySummaryEnvelope: f.sourceDisplay,
        });
        expect((await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: f.recordId } })).contentRevision).toBe(1n);
        expect(await db.workflowRunDataKeyEnvelope.count({ where: { runId: f.runId } })).toBe(0);
    });

    it("does not re-seal recognized pre-cut Workflow history during an Account transition", async () => {
        const f = await fixture();
        const outer = JSON.parse(f.directive.runs[0]!.workflow.sourceAcceptedSnapshotEnvelope);
        const legacyAccepted = JSON.stringify({ ...outer, v: { ...outer.v, v: 1 } });
        await db.automationRun.update({ where: { id: f.runId }, data: {
            workflowAcceptedSnapshotEnvelope: legacyAccepted, executionInputEnvelope: legacyAccepted,
        } });
        expect(await inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: f.account.id, toMode: "e2ee", directive: { action: "assert_empty" },
        }))).toEqual({ status: "applied" });
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: f.runId } })).workflowAcceptedSnapshotEnvelope).toBe(legacyAccepted);
        expect((await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: f.recordId } })).contentRevision).toBe(0n);
    });

    it("does not let a clear directive flip mode around retained current direct Run content", async () => {
        const f = await fixture();
        expect(await inTx(tx => migrateAutomationAccountEncryptionInTx({
            tx, accountId: f.account.id, toMode: "e2ee", directive: { action: "clear" },
        }))).toEqual({ status: "not_empty" });
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: f.runId } })).revision).toBe(0);
    });

    it.each([["e2ee", "plain", "scheduled"], ["plain", "e2ee", "manual"]] as const)(
        "turns encryption from %s to %s after a schedule kept from 0.2 ran as a Workflow (%s)", async (fromMode, toMode, originKind) => {
            const at = new Date("2026-08-10T10:03:00.000Z").getTime();
            const account = await db.account.create({ data: { encryptionMode: fromMode, ...createSignedAccountContentBinding() } });
            const template = (mode: "plain" | "e2ee") => mode === "plain"
                ? JSON.stringify({ kind: "happier_automation_template_plain_v1", payload: { directory: "/repo", prompt: "Review" } })
                : JSON.stringify({ kind: "happier_automation_template_encrypted_v1", payloadCiphertext: "sealed-template" });
            const input = (mode: "plain" | "e2ee") => JSON.stringify({ kind: "happier_automation_run_execution_input_v1",
                targetType: "new_session", templateVersion: 1, templateCiphertext: template(mode),
                origin: originKind === "scheduled" ? { kind: originKind, scheduledFor: at } : { kind: originKind, invokedAt: at } });
            const automation = await db.automation.create({ data: { id: randomUUID(), accountId: account.id, name: "Kept from 0.2",
                targetType: "new_session", templateVersion: 1, templateCiphertext: template(fromMode),
                triggers: { create: { id: randomUUID(), kind: "schedule", scheduleKind: "interval", everyMs: 60_000 } } }, include: { triggers: true } });
            const triggerId = AutomationTriggerIdSchema.parse(automation.triggers[0]!.id);
            const runId = randomUUID();
            await db.automationRun.create({ data: { id: runId, accountId: account.id, linkedAccountId: account.id, automationId: automation.id,
                state: "succeeded", scheduledAt: new Date(at), dueAt: new Date(at), workflowCustodyState: "settled",
                ...encodeAutomationRunCause(originKind === "manual" ? { kind: "manual", invokedAt: at } : { kind: "trigger", triggerId,
                    triggerRevision: 0, triggerKind: "schedule", occurredAt: at, evidence: { scheduledFor: at },
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: "schedule", scheduledFor: at } }) }),
                executionInputEnvelope: input(fromMode) } });
            await withAuthenticatedTestApp(app => registerAccountEncryptionMigrateRoutes(app), async app => {
                const response = await app.inject({ method: "GET", url: "/v1/account/encryption/migrate/automations/inventory",
                    headers: { "x-test-user-id": account.id, ...buildAccountStoredContentCompatibilityHttpHeadersV1({ v: 1, protocolVersion: 4 }) } });
                expect(response.statusCode).toBe(200);
                expect(response.json().runs).toMatchObject([{ runId, executionInputEnvelope: input(fromMode) }]);
            });
            const migrate = (executionInputEnvelope: string) => inTx(tx => migrateAutomationAccountEncryptionInTx({ tx, accountId: account.id, toMode,
                directive: { action: "migrate",
                    templates: [{ automationId: automation.id, expectedTemplateVersion: 1, templateCiphertext: template(toMode), triggerDefinitionEnvelopes: [] }],
                    runs: [{ runId, expectedRunRevision: 0, triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null,
                        executionInputEnvelope, resultEnvelope: null, replyContextEnvelope: null, failureDetailEnvelope: null }] } }));
            expect(await migrate(input(fromMode))).toMatchObject({ status: "invalid_content" });
            expect(await migrate(input(toMode))).toEqual({ status: "applied" });
            expect((await db.automationRun.findUniqueOrThrow({ where: { id: runId } })).executionInputEnvelope).toBe(input(toMode));
        });

    it("the active inventory pairs all retained invocation tokens and blobs and includes deleted templates", async () => {
        const f = await fixture();
        const automationId = randomUUID();
        const templateCiphertext = JSON.stringify({ kind: "happier_automation_template_plain_v1", payload: { prompt: "Retained template" } });
        await db.automation.create({ data: { id: automationId, accountId: f.account.id,
            name: "Deleted automation", targetType: "new_session", templateCiphertext,
            deletedAt: new Date(), enabled: false } });
        await withAuthenticatedTestApp(app => registerAccountEncryptionMigrateRoutes(app), async app => {
            const response = await app.inject({ method: "GET", url: "/v1/account/encryption/migrate/automations/inventory",
                headers: { "x-test-user-id": f.account.id, ...buildAccountStoredContentCompatibilityHttpHeadersV1({ v: 1, protocolVersion: 4 }) } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({
                templates: [{ automationId, expectedTemplateVersion: 0, templateCiphertext, triggerDefinitionEnvelopes: [] }],
                runs: [{ runId: f.runId, expectedRunRevision: 0, workflow: {
                    acceptedSnapshotEnvelope: f.directive.runs[0]!.workflow.sourceAcceptedSnapshotEnvelope,
                    checkpointEnvelope: null,
                    invocations: [{ index: { id: f.recordId, contentRevision: "0" },
                        contentEnvelope: f.directive.runs[0]!.workflow.invocations[0]!.sourceContentEnvelope }],
                    keyCensus: { ownerAccountId: f.account.id, dataEncryptionKey: null },
                } }],
            });
            const other = await db.account.create({ data: { encryptionMode: "plain" } });
            const unrelated = await app.inject({ method: "GET", url: "/v1/account/encryption/migrate/automations/inventory",
                headers: { "x-test-user-id": other.id, ...buildAccountStoredContentCompatibilityHttpHeadersV1({ v: 1, protocolVersion: 4 }) } });
            expect(unrelated.statusCode).toBe(200);
            expect(unrelated.json()).toEqual({ templates: [], runs: [] });
        });
    });
});
