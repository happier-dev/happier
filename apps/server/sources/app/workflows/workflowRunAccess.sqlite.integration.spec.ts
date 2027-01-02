import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getHappierTempRoot, readHappierTempDirOwner } from "@happier-dev/cli-common/tempDirs";
import { AccountEncryptionMigrateAutomationsInventoryResponseSchema, type AccountEncryptionMigrateUnsignedRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import type { AutomationAccountCurrentnessWitnessV1, AvailableAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { BinaryBlobAccountEncryptionStageV1Schema } from '@happier-dev/protocol/storage/binaryBlobV1';
import { openAesGcmPayloadWebCrypto, sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { frameSessionDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import { deriveAccountEncryptionMigrationKeyFingerprints } from '@/app/encryption/accountEncryptionTransition';
import { createHash } from "node:crypto";
import * as privateFiles from "@/storage/blob/files";
import { readArtifactForCallerInTx } from "@/app/artifacts/artifactAccessService";
import { decodePlainArtifactStoredContent } from "@happier-dev/protocol";
import type { ArtifactHttpReadV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { matchesReturnedResultSelectionV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { openPlainArtifactRevisionDetailsV1, readPlainArtifactDetailsV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { encodeBinaryUploadMetadataV1 } from "@happier-dev/transfers";
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1, AutomationRunCauseSchema, PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol';
import { WORKFLOW_ADMISSION_REVIEW_SLOT_V1, WORKFLOW_PR_ADMISSION_REVIEW_BLOCK_V1, workflowAdmissionReviewIdV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { WorkflowAddressedReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { openWorkflowInvocationFilmStoredEnvelopeV1, sealWorkflowInvocationFilmStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { openWorkflowProgressSnapshotV1, sealWorkflowProgressStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { createSignedPluginInstallationPublisherHeader } from '@/testkit/pluginInstallationPublisherTestkit';
import { registerAccountEncryptionMigrateRoutes } from '@/app/api/routes/account/registerAccountEncryptionMigrateRoutes';
import { admitAccountWritePolicy, buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { migrateAutomationAccountEncryptionInTx } from '@/app/automations/automationCrudService';
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from '@/app/automations/automationAccountCurrentness';
import Fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { enableErrorHandlers } from "@/app/api/utils/enableErrorHandlers";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { WORKFLOW_RUN_STORAGE_HTTP_PATH, WORKFLOW_RUN_FILE_DOWNLOAD_HTTP_PATH, WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH,
    WORKFLOW_RUN_FILM_CONTENT_TYPE_V1, WorkflowRunReportOutcomeV1Schema, bindWorkflowRunFileHttpPathV1 } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, sealEncryptedDataKeyEnvelopeV1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";
import tweetnacl from "tweetnacl";
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowRunDisplaySummaryStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from "@happier-dev/protocol/workflows";
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { sealAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { WorkflowRunSummaryV1Schema } from "@happier-dev/protocol/workflows/workflowProgressV1";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { admitWorkflowRun, deleteWorkflowRun, getWorkflowRun, listWorkflowRuns, pauseWorkflowRun, setQueuedWorkflowRunWaitInTx, resolveAssignedWorkflowRunCredentialContext, resolveAutomationWorkflowAcceptedSnapshot, summarizeWorkflowRuns, setWorkflowRunReadState } from "./workflowRunService";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { executeHomeAccountRead, resolveHomeAccountRead } from "@/app/api/routes/actions/executeHomeAccountRead";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { registerDiscussionRoutes } from "@/app/api/routes/discussions/registerDiscussionRoutes";
import { createAccountPqMigrationRecipient, createSignedAccountContentBinding, signAccountPqModeConversion } from "@/testkit/accountEncryption";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { writePrivateFile } from "@/storage/blob/files";
import { preparePrivateBinaryContent } from "@/storage/privateFiles/privateBinaryContent";
import { inTx } from "@/storage/inTx";
import { readWorkflowRunKeyProjectionsInTx, readWorkflowRunRecipientCensusInTx, resolveWorkflowRunAdmissionVisibilityInTx,
    resolveWorkflowRunRecipientAccountIdsInTx } from "./workflowRunAccess";
import { readTeamSummaryForActorInTx } from "@/app/teams/lifecycle";
import { auth } from '@/app/auth/auth';
import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import type { TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import { createDiscussion, postDiscussionMessage } from '@/app/discussions/mutations';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { canReadFollowSourceInTx, canReadFollowSourcesInTx } from '@/app/session/follow/followSourceAdmission';
import { loadSessionViewerProjection } from '@/app/session/personal/projection';
import { inviteDiscussionParticipant } from '@/app/discussions/accessService';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import type { ForwardWorkflowRunRevision } from '@/app/api/socket/workflowRunRevisionDispatcher';
import { sealWorkflowRunRevisionStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { workflowRunRevisionRecordIdV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WorkflowRunCombinedSummariesResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunSourceSummariesResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { projectTriageEntryAutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { CreatePluginInstallationPublisherHeader } from '../../../../cli/src/plugins/installations/publisherProof';

import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, AccountRecoveryHistoryReadResponseV1Schema } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { openAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { convertWorkflowRunAccountEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunAccountEncryptionV1';
import { isResourceRecipientEnvelopeOwedV1, projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resolveWorkflowRunDataKeyV1, runWorkflowRecipientKeyPreparationV1, type WorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { WorkflowRunRecipientCensusResponseV1Schema, WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';


// Only the external push service is replaced.
const sendPush = vi.hoisted(() => vi.fn(async (messages: unknown[]) => messages.map(() => ({ status: 'ok' }))));
vi.mock('expo-server-sdk', () => ({ Expo: class {
    static isExpoPushToken() { return true; }
    chunkPushNotifications(messages: unknown[]) { return [messages]; }
    async sendPushNotificationsAsync(messages: unknown[]) { return await sendPush(messages); }
    async getPushNotificationReceiptsAsync() { return {}; }
} }));

describe("Workflow Run live Team access (real SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-run-access-", initEncrypt: true, initAuth: true, initFiles: true,
            env: { HAPPIER_WEB_LATENCY_TRACE: "1", HAPPIER_SQL_TELEMETRY: "1" } });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    async function fixture(withApprovedOperation = false, subjectIndex?: ReturnType<typeof projectTriageEntryAutomationSubjectV1>,
        sourceOwner: "account" | "team" = "account", ownerId?: string, cloudReport = false, reportName = 'notes.md') {
        const owner = ownerId
            ? await db.account.findUniqueOrThrow({ where: { id: ownerId } })
            : await db.account.create({ data: { encryptionMode: "plain" } });
        const viewer = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Workflow viewers" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: "member" } });
        if (sourceOwner === "team") {
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin" } });
        }
        const artifactOwner = sourceOwner === "team" ? { ownerTeamId: team.id, teamEncryptionMode: "plain" } : { accountId: owner.id };
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), ...artifactOwner,
            header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" }))),
            body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
            dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)) } });
        if (sourceOwner === "account") {
            await db.artifactGrant.create({ data: { principalKind: 'team' as const, artifactId: artifact.id, teamId: team.id, accessLevel: "view", createdByAccountId: owner.id } });
        }
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, installationId: crypto.randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'workflow-test', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }), metadataVersion: 1,
            dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)) } });
        const runId = crypto.randomUUID();
        const originSession = cloudReport ? await db.session.create({ data: {
            accountId: viewer.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } }) : undefined;
        if (originSession) {
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: originSession.id,
                accountId: owner.id, accessLevel: 'edit', createdByAccountId: viewer.id } });
        }
        const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: cloudReport
            ? { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }
            : {}, blocks: [
            cloudReport
                ? { kind: 'step', id: 'answer', name: 'Write the report', input: [], document: { text: 'Write notes.md', references: [], attachments: [] },
                    result: { kind: 'text' }, reportFile: { name: 'notes.md', mimeType: 'text/markdown' } }
                : { kind: "wait", id: "answer", document: { text: "Answer", references: [], attachments: [] }, result: { kind: "text" } },
        ] };
        const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({ mode: "plain", accountId: owner.id, runId,
            acceptedSnapshot: { ...await materializeWorkflowAcceptedSnapshotFixture({ definition, context: {
                source: { kind: "inline", sourceArtifactId: artifact.id }, inputs: {}, machineId: machine.id, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct", ...(originSession ? { originSessionId: originSession.id } : {}) }, authorization: { principal: { kind: "host" } } } }),
                ...(withApprovedOperation ? { approvedOperation: {
                    parent: { actionId: 'machines.setup.apply', input: { machineId: machine.id, setup: {} } },
                    approvedBy: { accountId: owner.id },
                    steps: [{ actionId: 'machines.setup.apply', input: { machineId: machine.id, setup: {} } }],
                } } : {}) },
        });
        await db.automationRun.create({ data: { id: runId, accountId: owner.id, linkedAccountId: owner.id, originKind: "direct", causeKind: null,
            sourceArtifactId: artifact.id, visibleTeamId: team.id, state: "queued", scheduledAt: new Date(), dueAt: new Date(),
            ...subjectIndex,
            ...(originSession ? { originSessionId: originSession.id, automationScopeCaptured: true, automationScopeSessionId: originSession.id,
                executionInputEnvelope: JSON.stringify({ t: 'plain', v: {
                    workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
                    inlineDefinition: { ...definition, blocks: definition.blocks.map(block => block.kind === 'step' && block.reportFile
                        ? { ...block, reportFile: { ...block.reportFile, name: reportName } } : block) },
                } }),
                admittedPresetPlacement: { kind: 'hosted',
                homeId: await getOrCreateServerIdentityId(), presetId: crypto.randomUUID(), reportOnly: true } } : {}),
            workflowAcceptedSnapshotEnvelope: acceptedEnvelope, workflowCustodyState: "pending",
            assignments: { create: { machineId: machine.id, priority: 0 } } } });
        return { owner, viewer, team, membership, artifact, runId, machine, acceptedEnvelope, displayEnvelope, originSession };
    }

    it("forwards the signed-in editor to the exact coordinator and leaves their draft unaccepted while offline", async () => {
        const { runId, owner, viewer: editor, machine, artifact, team } = await fixture();
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const grant = await db.artifactGrant.findFirstOrThrow({ where: { artifactId: artifact.id, teamId: team.id }, select: { id: true } });
        await db.artifactGrant.update({ where: { id: grant.id }, data: { accessLevel: "edit" } });
        await db.automationRun.update({ where: { id: runId }, data: {
            state: "running", claimedByMachineId: machine.id, leaseExpiresAt: new Date(Date.now() + 60_000),
            attempt: 2, revision: 6,
        } });
        await db.automationRunAssignment.update({
            where: { runId_machineId: { runId, machineId: machine.id } },
            data: { admittedMachineInstallationId: machine.installationId },
        });
        const requestId = crypto.randomUUID();
        const recordId = workflowRunRevisionRecordIdV1(runId, editor.id, requestId);
        const revisionRecord = { id: recordId, revision: 1,
            contentEnvelope: JSON.stringify(sealWorkflowRunRevisionStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "run_revision", accountId: owner.id, runId, recordId, revision: 1 },
                revision: { requestDigest: "A".repeat(43), settings: [], materializedLeaves: [] },
            })),
        };
        const target = { machineId: machine.id, installationId: machine.installationId };
        const forward = vi.fn<ForwardWorkflowRunRevision>()
            .mockResolvedValueOnce({ kind: "coordinator_unavailable" })
            .mockResolvedValueOnce({ kind: "accepted", revision: 1 });
        const [editorToken, outsiderToken] = await Promise.all([editor, outsider].map(person => auth.createToken(
            person.id, undefined, { kind: "account", authority: "present_user", signIn: "new" },
        )));
        await withAuthenticatedTestApp(app => {
            app.decorate("forwardWorkflowRunRevisionToMachine", forward);
            registerWorkflowRunStorageRoutes(app);
        }, async app => {
            const submit = (token: string) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                headers: { authorization: `Bearer ${token}` },
                payload: { operation: "run-revisions.submit", runId, requestId, revisionRecord },
            });
            const refused = await submit(outsiderToken);
            expect(refused.statusCode, refused.body).toBe(404);
            expect(refused.json()).toEqual({ error: "run_not_found" });
            expect(forward).not.toHaveBeenCalled();

            const beforeDispatch = Date.now();
            const offline = await submit(editorToken);
            expect(offline.statusCode, offline.body).toBe(200);
            expect(offline.json()).toEqual({ kind: "coordinator_unavailable" });
            expect(await db.workflowRunInvocation.count({ where: { runId } })).toBe(0);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId }, select: { revision: true } }))
                .toEqual({ revision: 6 });

            const rejoined = await submit(editorToken);
            expect(rejoined.statusCode, rejoined.body).toBe(200);
            expect(rejoined.json()).toEqual({ kind: "accepted", revision: 1 });
            expect(forward.mock.calls).toEqual([
                [owner.id, { editorAccountId: editor.id, editedAtMs: expect.any(Number), runId, requestId, revisionRecord, target, attempt: 2 }],
                [owner.id, { editorAccountId: editor.id, editedAtMs: expect.any(Number), runId, requestId, revisionRecord, target, attempt: 2 }],
            ]);
            for (const [, dispatch] of forward.mock.calls) {
                expect(dispatch).toMatchObject({
                    editedAtMs: expect.toSatisfy((time: number) => time >= beforeDispatch && time <= Date.now()),
                });
            }
        }, { authentication: "real" });
    });

    it.each(['approve', 'stop', 'source disappears before reclaim'] as const)('parks an exact PR claim until %s', async decision => {
        const { owner, viewer, machine, runId } = await fixture();
        const keyPair = installationKeyPairFixture();
        await db.machine.update({ where: { id: machine.id }, data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        const workflow = { t: 'plain' as const, v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } } };
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1, workflow, triggerEvidence: null });
        if (recipe.kind !== 'available') throw new Error('Expected the plain Workflow recipe');
        const source = decision === 'source disappears before reclaim' ? await db.session.create({
            data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        }) : null;
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'PR Workflow', targetType: null, templateVersion: 1, templateCiphertext: recipe.serialized,
            scopeSessionId: source?.id ?? null,
        } });
        const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
        const eventRef = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' };
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(crypto.randomUUID());
        const evidence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef, sourceSelectorId, occurrenceId: 'pr-opened',
            occurredAt: Date.now(), payload: { pullRequest: { headSha: 'a'.repeat(40) } } };
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
        const cause = AutomationRunCauseSchema.parse({
            kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
            occurrenceKey, occurredAt: evidence.occurredAt, evidence: { eventRef, sourceSelectorId },
        });
        await db.automationRun.update({ where: { id: runId }, data: {
            automationId: automation.id, originKind: 'automation', ...encodeAutomationRunCause(cause), occurrenceKey,
            assignments: { updateMany: { where: { machineId: machine.id }, data: { admittedMachineInstallationId: machine.installationId } } },
            triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
            executionInputEnvelope: JSON.stringify(workflow),
            workflowAcceptedSnapshotEnvelope: null,
        } });
        const claim = () => claimAutomationRun({ accountId: owner.id, machineId: machine.id,
            scope: 'workflow', leaseDurationMs: 45_000 });
        const first = (await claim()).run;
        expect(first?.id).toBe(runId);
        if (!first || !machine.installationId) throw new Error('Expected claimed installed Machine');
        const accountCurrentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({
            where: { id: owner.id }, select: automationAccountCurrentnessSelect,
        }));
        if (!accountCurrentness) throw new Error('Expected available Account currentness');
        const invocationId = workflowAdmissionReviewIdV1(runId);
        const seal = (headSha: string, requestedFromContentRevision?: string) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId,
                recordId: invocationId, ...WORKFLOW_ADMISSION_REVIEW_SLOT_V1 },
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: '0',
                invocationPath: { blockId: WORKFLOW_PR_ADMISSION_REVIEW_BLOCK_V1, scope: [] },
                logicalInvocationRecordId: invocationId,
                input: { occurrenceKey, headSha, repository: 'acme/widgets', number: 17, author: 'contributor' },
                ...(requestedFromContentRevision === undefined ? {} : {
                    review: { decision: { kind: 'use_result', requestedFromContentRevision } },
                }) },
        }));
        const envelope = seal('a'.repeat(40));
        const path = '/v3/automations/runs/workflow-storage';
        const [ownerToken, viewerToken] = await Promise.all([owner, viewer].map(account => auth.createToken(
            account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } })));
        const unattendedOwnerToken = await auth.createToken(owner.id, undefined,
            { kind: 'terminal', authority: 'account_automation', signIn: { none: 'readiness' } });
        await withAuthenticatedTestApp(app => {
            registerWorkflowRunStorageRoutes(app);
            registerAccountEncryptionMigrateRoutes(app);
        }, async app => {
            const post = (payload: Record<string, unknown>, token = ownerToken, headers: Record<string, string> = {}) =>
                app.inject({ method: 'POST', url: path, headers: { authorization: `Bearer ${token}`, ...headers }, payload });
            const record = (key: string) => {
                const payload = { operation: 'invocations.record_admission', runId, publisherMachineId: machine.id,
                    parentAttempt: first.attempt, expectedRevision: first.revision, accountCurrentness, occurrenceKey: key,
                    decision: 'waiting_for_review', contentEnvelope: envelope, recipientKeyEnvelopes: [] };
                return post(payload, ownerToken, { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]:
                    createSignedPluginInstallationPublisherHeader({ keyPair, machineId: machine.id,
                        installationId: machine.installationId!, path, body: payload, nonce: crypto.randomUUID() }) });
            };
            expect((await record('B'.repeat(43))).json()).toEqual({ error: 'currentness_conflict' });
            // This computer may not read the owner's devices, so the Home says that the Run needs them. The viewer hears nothing.
            await db.machine.update({ where: { id: machine.id }, data: { accessClass: 'restricted' } });
            for (const { id } of [owner, viewer]) await db.accountPushToken.create({ data: { accountId: id, token: `ExponentPushToken[${id}]` } });
            sendPush.mockClear();
            const parked = await record(occurrenceKey);
            expect(parked.statusCode, parked.body).toBe(200);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId },
                select: { state: true, claimedByMachineId: true, workflowAcceptedSnapshotEnvelope: true, workflowCheckpointEnvelope: true },
            })).toEqual({ state: 'waiting_for_review', claimedByMachineId: null,
                workflowAcceptedSnapshotEnvelope: null, workflowCheckpointEnvelope: null });
            const told = () => sendPush.mock.calls.flatMap(([messages]) => messages as { title?: string; to: string }[]).filter(({ title }) => title);
            await vi.waitFor(() => expect(told()).not.toEqual([]));
            expect(told()).toEqual([expect.objectContaining({ to: `ExponentPushToken[${owner.id}]`, title: 'A workflow needs you' })]);
            await db.machine.update({ where: { id: machine.id }, data: { accessClass: 'full' } });
            expect((await claim()).run).toBeNull();

            const held = await post({ operation: 'invocations.get', runId, invocationId }, viewerToken);
            expect(held.statusCode, held.body).toBe(200);
            expect(held.json().invocation).toMatchObject({ index: { id: invocationId, lifecycle: 'waiting_for_review' }, contentEnvelope: envelope });
            const pause = await post({ operation: 'pause', runId, expectedRevision: parked.json().revision });
            expect(pause.json()).toEqual({ error: 'ineligible_state' });
            const approve = { operation: 'invocations.complete_review', runId, invocationId, mode: 'use_result',
                invocationAttempt: '0', expectedContentRevision: held.json().invocation.index.contentRevision,
                accountCurrentness, contentEnvelope: envelope };
            const denied = await post(approve, viewerToken);
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toEqual({ error: 'run_access_denied' });
            const unattended = await post(approve, unattendedOwnerToken, { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
            expect(unattended.statusCode, unattended.body).toBe(403);
            expect(unattended.json()).toEqual({ error: 'run_access_denied' });
            const readMigrationInventory = () => app.inject({ method: 'GET', url: '/v1/account/encryption/migrate/automations/inventory',
                headers: { authorization: `Bearer ${ownerToken}`, ...buildAccountStoredContentCompatibilityHttpHeadersV1({
                    v: 1, protocolVersion: 4,
                }) } });
            const migration = await readMigrationInventory();
            expect(migration.statusCode, migration.body).toBe(400);
            expect(migration.json()).toEqual({ error: 'invalid-params', reason: 'workflow_admission_approval_pending' });
            expect(await inTx(tx => migrateAutomationAccountEncryptionInTx({
                tx, accountId: owner.id, toMode: 'e2ee', directive: { action: 'assert_empty' },
            }))).toEqual({ status: 'workflow_admission_approval_pending' });
            if (decision === 'stop') {
                const stopped = await post({ operation: 'cancel', runId, expectedRevision: parked.json().revision });
                expect(stopped.statusCode, stopped.body).toBe(200);
                expect(await db.workflowRunInvocation.findUnique({ where: { id: invocationId } })).toBeNull();
                const available = await readMigrationInventory();
                expect(available.statusCode, available.body).toBe(200);
                const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
                    material: { type: 'legacy', secret: tweetnacl.randomBytes(32) } });
                const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
                const encrypted = (kind: 'automation_template_payload' | 'automation_trigger_evidence', payload: unknown) =>
                    ({ t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                        writePolicy, kind, material: material.material, payload, randomBytes: tweetnacl.randomBytes,
                    }) });
                const targetWorkflow = encrypted('automation_template_payload', workflow.v);
                const target = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                    v: 2, templateVersion: 2, workflow: targetWorkflow, triggerEvidence: null,
                });
                if (target.kind !== 'available') throw new Error('Expected the encrypted Workflow recipe');
                const retained = await db.automationRun.findUniqueOrThrow({ where: { id: runId }, select: { revision: true } });
                const result = await inTx(async tx => {
                    const applied = await migrateAutomationAccountEncryptionInTx({ tx, accountId: owner.id, toMode: 'e2ee',
                        directive: { action: 'migrate', templates: [{ automationId: automation.id, expectedTemplateVersion: 1,
                            templateCiphertext: target.serialized, triggerDefinitionEnvelopes: [] }],
                        runs: [{ runId, expectedRunRevision: retained.revision,
                            triggerEvidenceEnvelope: JSON.stringify(encrypted('automation_trigger_evidence', evidence)),
                            occurrenceEvidenceEqualityTag: deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
                                accountId: owner.id, automationId: automation.id, triggerId, evidence, material: material.material,
                            }),
                            executionInputEnvelope: JSON.stringify(targetWorkflow), resultEnvelope: null,
                            replyContextEnvelope: null, failureDetailEnvelope: null }] } });
                    if (applied.status === 'applied') await tx.account.update({ where: { id: owner.id },
                        data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
                    return applied;
                });
                expect(result).toEqual({ status: 'applied' });
                return;
            }
            const unchanged = await post(approve);
            expect(unchanged.statusCode, unchanged.body).toBe(422);
            const approvedEnvelope = seal('a'.repeat(40), approve.expectedContentRevision);
            const answer = { ...approve, contentEnvelope: approvedEnvelope };
            const allowed = await post(answer);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toMatchObject({ run: { state: 'queued' },
                invocation: { index: { id: invocationId, lifecycle: 'completed' }, contentEnvelope: approvedEnvelope } });
            expect((await post(answer)).statusCode).toBe(409);
            if (source) {
                await db.session.delete({ where: { id: source.id } });
                expect((await claim()).run).toBeNull();
                expect(await db.automationRun.findUnique({ where: { id: runId },
                    select: { state: true, errorCode: true, workflowCustodyState: true },
                })).toEqual({ state: 'failed', errorCode: 'source_unavailable', workflowCustodyState: 'settled' });
                expect(await db.workflowRunInvocation.findUnique({ where: { id: invocationId } })).toBeNull();
                const inventory = await readMigrationInventory();
                expect(inventory.statusCode, inventory.body).toBe(200);
                return;
            }
            expect((await claim()).run).toMatchObject({ id: runId, attempt: first.attempt + 1 });
            await db.automationRun.update({ where: { id: runId }, data: { leaseExpiresAt: new Date(0) } });
            expect((await claim()).run).toMatchObject({ id: runId, attempt: first.attempt + 2 });
            expect(await db.workflowRunInvocation.findUnique({ where: { id: invocationId }, select: { lifecycle: true } }))
                .toEqual({ lifecycle: 'completed' });
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('shows finished and acknowledged %s Run history only to a present person after a mode switch', async storedMode => {
        const f = await fixture();
        const currentMode = storedMode === 'plain' ? 'e2ee' : 'plain';
        const ownerKeys = tweetnacl.box.keyPair();
        const runDataKey = tweetnacl.randomBytes(32);
        const ownerBinding = createSignedAccountContentBinding(ownerKeys.publicKey);
        const sealing = storedMode === 'plain' ? { mode: storedMode } as const
            : { mode: storedMode, runDataKey, randomBytes: tweetnacl.randomBytes } as const;
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: f.owner.id, runId: f.runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(f.acceptedEnvelope) });
        if (accepted.kind !== 'available') throw new Error(accepted.kind);
        const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
            ...sealing, accountId: f.owner.id, runId: f.runId, acceptedSnapshot: accepted.content,
        });
        let ownerWrap: string | null = null;
        if (storedMode === 'e2ee') {
            await db.account.update({ where: { id: f.owner.id }, data: { encryptionMode: storedMode, ...ownerBinding } });
            const encryptedDataKey = sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy',
                dataKey: runDataKey, recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes });
            ownerWrap = privacyKit.encodeBase64(encryptedDataKey);
            await db.workflowRunDataKeyEnvelope.create({ data: { runId: f.runId, recipientAccountId: f.owner.id, encryptedDataKey,
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(ownerKeys.publicKey) } });
        }
        const originSession = await db.session.create({ data: {
            accountId: f.owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: storedMode,
        } });
        const invocationId = crypto.randomUUID();
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            ...sealing, binding: { v: 1, purpose: 'invocation_progress', accountId: f.owner.id, runId: f.runId,
                recordId: invocationId, sequence: '1', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: '0',
                invocationPath: { blockId: 'answer', scope: [] }, logicalInvocationRecordId: invocationId },
        }));
        const filmEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({
            ...sealing, binding: { v: 1, purpose: 'invocation_film', accountId: f.owner.id, runId: f.runId, recordId: invocationId },
            film: { status: 'not_kept', reason: 'capture_unavailable' },
        }));
        await db.workflowRunInvocation.create({ data: { id: invocationId, runId: f.runId,
            sequence: 1n, memberOrdinal: 0n, lifecycle: 'completed', contentEnvelope, filmEnvelope } });
        await db.automationRun.update({ where: { id: f.runId }, data: {
            state: 'succeeded', finishedAt: new Date(), workflowCustodyState: 'settled', revision: 5,
            originSessionId: originSession.id, originDeliveryAckRevision: 5,
            workflowAcceptedSnapshotEnvelope: acceptedEnvelope, workflowDisplaySummaryEnvelope: displayEnvelope,
        } });

        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const token = await auth.createToken(f.owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const send = (payload: Record<string, unknown>, headers: Record<string, string> = {}) => app.inject({ method: 'POST',
                url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers: { authorization: `Bearer ${token}`, ...headers }, payload });
            const get = { operation: 'get', runId: f.runId };
            const step = { operation: 'invocations.get', runId: f.runId, invocationId };
            expect((await send(get)).json()).toMatchObject({ acceptedEnvelope });
            expect((await send(step)).json()).toMatchObject({ invocation: { contentEnvelope, filmEnvelope } });
            await db.account.update({ where: { id: f.owner.id }, data: {
                encryptionMode: currentMode, ...(currentMode === 'e2ee' ? ownerBinding : {}),
            } });

            for (const request of [get, step]) {
                expect((await send(request)).json()).toMatchObject({ error: 'content_unavailable' });
                const unattended = await send({ ...request, retainedHistory: true }, { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
                expect(unattended.statusCode).toBe(403);
                expect(unattended.json()).toMatchObject({ error: 'run_access_denied' });
            }
            const detail = await send({ ...get, retainedHistory: true });
            expect(detail.statusCode, detail.body).toBe(200);
            expect(detail.json()).toMatchObject({ acceptedEnvelope });
            const census = { ownerAccountCurrentness: { mode: currentMode }, encryptionMode: storedMode, callerDataEncryptionKey: ownerWrap };
            expect(WorkflowRunRecipientCensusResponseV1Schema.parse(detail.json().keyCensus)).toMatchObject(census);
            const list = await send({ operation: 'list', request: { runId: f.runId, limit: 1 }, retainedHistory: true, pageByteLimit: 1_000_000 });
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json()).toMatchObject({ displayEnvelopesByRunId: { [f.runId]: displayEnvelope }, keyCensusByRunId: { [f.runId]: census } });
            const invocation = await send({ ...step, retainedHistory: true });
            expect(invocation.statusCode, invocation.body).toBe(200);
            expect(invocation.json()).toMatchObject({ keyCensus: census, invocation: { contentEnvelope, filmEnvelope } });
            const invocations = await send({ operation: 'invocations.list', runId: f.runId, limit: 10, progressEnvelopes: true,
                retainedHistory: true, pageByteLimit: 1_000_000 });
            expect(invocations.statusCode, invocations.body).toBe(200);
            expect(invocations.json()).toMatchObject({ keyCensus: census, progressEnvelopesByInvocationId: { [invocationId]: contentEnvelope } });
            expect((await send({ operation: 'run-key.census', runId: f.runId })).json()).toMatchObject({ encryptionMode: currentMode });
            const pull = { operation: 'delivery.pull', originSessionId: originSession.id, pageByteLimit: 1_000_000 };
            expect((await send(pull)).json()).toMatchObject({ runs: [] });

            await db.automationRun.update({ where: { id: f.runId }, data: { originDeliveryAckRevision: 4 } });
            expect((await send({ ...get, retainedHistory: true })).json()).toMatchObject({ error: 'content_unavailable' });
            expect((await send(pull)).json()).toMatchObject({ error: 'content_unavailable' });
            await db.automationRun.update({ where: { id: f.runId }, data: { originDeliveryAckRevision: 5, workflowCustodyState: 'pending' } });
            expect((await send({ ...step, retainedHistory: true })).json()).toMatchObject({ error: 'content_unavailable' });
        }, { authentication: 'real' });
    });

    it("loads Event display envelopes with the Run batch and keeps membership body-free", async () => {
        const f = await fixture();
        const now = new Date();
        await db.automationRun.update({ where: { id: f.runId }, data: {
            state: "succeeded", finishedAt: now, workflowDisplaySummaryEnvelope: f.displayEnvelope,
        } });
        const incompleteRunId = crypto.randomUUID();
        // Retained legacy trigger rows can have no Automation association. Current writes reject that shape.
        await db.$transaction(async tx => {
            await tx.$executeRaw`PRAGMA ignore_check_constraints = ON`;
            try {
                await tx.automationRun.create({ data: {
                    id: incompleteRunId, accountId: f.owner.id, linkedAccountId: f.owner.id, originKind: "automation", causeKind: "trigger",
                    causeTriggerKind: "runLifecycle", state: "queued", scheduledAt: now, dueAt: now,
                    workflowCustodyState: "pending", workflowDisplaySummaryEnvelope: f.displayEnvelope,
                    assignments: { create: { machineId: f.machine.id, priority: 0 } },
                } });
            } finally {
                await tx.$executeRaw`PRAGMA ignore_check_constraints = OFF`;
            }
        });
        const selects: unknown[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === "AutomationRun" && request.action === "findMany") selects.push(request.args);
        } });
        try {
            const query = { accountId: f.owner.id, pageByteLimit: 64_000 };
            const page = await listWorkflowRuns({ ...query, projection: "activity" });
            expect(page.runs.map(run => run.id)).toEqual(expect.arrayContaining([f.runId, incompleteRunId]));
            expect(page.displayEnvelopesByRunId).toEqual({ [f.runId]: f.displayEnvelope });
            expect(page.keyCensusByRunId).not.toHaveProperty(incompleteRunId);
            expect(selects).toEqual([
                expect.objectContaining({ select: expect.objectContaining({
                    id: true, workflowDisplaySummaryEnvelope: true, workflowAcceptedSnapshotEnvelope: false,
                }) }),
                expect.objectContaining({ where: expect.objectContaining({ id: { in: [f.runId] },
                    workflowInvocations: { some: { lifecycle: "failed" } } }), select: { id: true } }),
            ]);
            selects.length = 0;
            const membership = await listWorkflowRuns({ ...query, projection: "membership" });
            expect(membership.displayEnvelopesByRunId).toBeUndefined();
            expect(membership.acceptedEnvelopesByRunId).toEqual({});
            const membershipSelects = JSON.stringify(selects, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value);
            expect(membershipSelects).not.toContain('"workflowDisplaySummaryEnvelope":true');
            expect(membershipSelects).not.toContain('"workflowAcceptedSnapshotEnvelope":true');
            await db.automationRun.update({ where: { id: f.runId }, data: { workflowDisplaySummaryEnvelope: null } });
            const legacy = await listWorkflowRuns({ ...query, projection: "activity" });
            expect(legacy.runs.map(run => run.id)).toEqual(page.runs.map(run => run.id));
            expect(legacy.acceptedEnvelopesByRunId).toEqual({});
        } finally {
            stop();
        }
    });

    it("lists a queued plugin Event Run in Activity before it settles", async () => {
        const { owner, machine, artifact, runId: directRunId } = await fixture();
        const now = new Date();
        const occurredAt = now.getTime();
        const workflow = { t: "plain" as const, v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } };
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1, workflow, triggerEvidence: null });
        if (recipe.kind !== "available") throw new Error("Expected the plain Workflow recipe");
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: "Machine Workflow", targetType: null, templateVersion: 1, templateCiphertext: recipe.serialized,
        } });
        const eventRef = { pluginId: "happier.machine.services", localId: "machine-offline" };
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(crypto.randomUUID());
        const scheduleEvidence = { v: 1 as const, kind: "schedule" as const, scheduledFor: occurredAt };
        const pluginEvidence = { v: 1 as const, kind: "pluginEvent" as const, eventRef, sourceSelectorId,
            occurrenceId: "machine-went-offline", occurredAt, payload: { machineId: machine.id } };
        const queue = async (evidence: typeof scheduleEvidence | typeof pluginEvidence) => {
            const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
            const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
            const cause = AutomationRunCauseSchema.parse({
                kind: "trigger", triggerKind: evidence.kind, triggerId, triggerRevision: 1, occurrenceKey, occurredAt,
                evidence: evidence.kind === "pluginEvent" ? { eventRef, sourceSelectorId } : { scheduledFor: occurredAt },
            });
            return db.automationRun.create({ data: {
                id: crypto.randomUUID(), accountId: owner.id, linkedAccountId: owner.id,
                automationId: automation.id, originKind: "automation", ...encodeAutomationRunCause(cause), occurrenceKey,
                sourceArtifactId: artifact.id, state: "queued", scheduledAt: now, dueAt: now, workflowCustodyState: "pending",
                causePluginEventEvidenceJson: evidence.kind === "pluginEvent" ? JSON.stringify(evidence) : null,
                executionInputEnvelope: JSON.stringify(workflow),
                assignments: { create: { machineId: machine.id, priority: 0, admittedMachineInstallationId: machine.installationId } },
            } });
        };
        const eventRun = await queue(pluginEvidence);
        const scheduledRun = await queue(scheduleEvidence);
        const query = { accountId: owner.id, pageByteLimit: 64_000 };
        const membership = await listWorkflowRuns({ ...query, projection: "membership" });
        expect(new Set(membership.runs.map(run => run.id))).toEqual(new Set([eventRun.id, scheduledRun.id, directRunId]));
        const activity = await listWorkflowRuns({ ...query, projection: "activity" });
        expect(activity.runs).toEqual([expect.objectContaining({ id: eventRun.id, state: "queued",
            origin: expect.objectContaining({ kind: "automation", cause: expect.objectContaining({
                kind: "trigger", triggerKind: "pluginEvent", evidence: { eventRef, sourceSelectorId },
            }) }),
        })]);
    });

    it('lists only the shared same-subject Run for a Team viewer and retires it on suspension', async () => {
        const serverId = await getOrCreateServerIdentityId();
        const entry = { source: { pluginId: 'happier.scm.forge.github', localId: 'github-forge' },
            kindId: 'pull-request', collisionScope: 'github:42', entryId: '12' };
        const subjectIndex = projectTriageEntryAutomationSubjectV1(serverId, entry);
        const otherSubject = projectTriageEntryAutomationSubjectV1(serverId, { ...entry, collisionScope: 'github:41' });
        const f = await fixture(false, subjectIndex);
        const unrelated = await fixture(false, subjectIndex);
        const read = (index = subjectIndex) => listWorkflowRuns({ accountId: f.viewer.id, subjectIndex: index,
            includeActiveWaits: true, pageByteLimit: 64_000 });

        const shared = await read();
        expect(shared.runs.map(run => run.id)).toEqual([f.runId]);
        expect(shared.invocationProgressByRunId).toEqual({ [f.runId]: [] });
        expect(shared.keyCensusByRunId[f.runId]?.access).toBe('view');
        expect(shared.keyCensusByRunId).not.toHaveProperty(unrelated.runId);
        await expect(read(otherSubject)).resolves.toMatchObject({ runs: [], invocationProgressByRunId: {} });
        await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: 'suspended' } });
        await expect(read()).resolves.toMatchObject({ runs: [], invocationProgressByRunId: {} });
    });

    it('keeps Discussion Run-id hints private from a Team Run reader without Discussion membership', async () => {
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED', '1');
        try {
            const f = await fixture();
            const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Private composer question' }] };
            const created = await createDiscussion({ actorAccountId: f.owner.id,
                authentication: createPresentUserSessionAccessAuthentication(),
                request: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: crypto.randomUUID(),
                    titleContent: { t: 'plain', v: { v: 1, title: 'Private composer' } },
                    firstMessage: { localId: f.runId, content: { t: 'plain', v: content }, authoredContent: content,
                        mentionedAccountIds: [] } }) });
            if (!created.ok) throw new Error(created.error);
            const discussionId = created.value.discussion.id;
            await withAuthenticatedTestApp(app => {
                registerWorkflowRunStorageRoutes(app);
                registerDiscussionRoutes(app);
            }, async app => {
                const knownRun = await app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                    headers: { 'x-test-user-id': f.viewer.id }, payload: { operation: 'get', runId: f.runId } });
                expect(knownRun.statusCode, knownRun.body).toBe(200);
                expect(knownRun.json().run.id).toBe(f.runId);
                const read = (accountId: string) => app.inject({ method: 'GET', url: `/v1/discussions/${discussionId}/messages`,
                    headers: { 'x-test-user-id': accountId } });
                const denied = await read(f.viewer.id);
                // The canonical Discussion route collapses absence and denied reads to 404.
                expect(denied.statusCode, denied.body).toBe(404);
                expect(denied.json()).toEqual({ error: 'discussion_not_found' });
                expect(denied.body).not.toContain(f.runId);
                const owner = await read(f.owner.id);
                expect(owner.statusCode, owner.body).toBe(200);
                expect(owner.json().messages).toEqual([expect.objectContaining({ localId: f.runId })]);
                await db.discussionGrant.create({ data: { principalKind: 'account' as const, discussionId, accountId: f.viewer.id,
                    accessLevel: 'view', createdByAccountId: f.owner.id } });
                const member = await read(f.viewer.id);
                expect(member.statusCode, member.body).toBe(200);
                expect(member.json().messages).toEqual([expect.objectContaining({ localId: null })]);
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('stores exact approved operation content in the existing private Run envelope and revokes its reader with Team access', async () => {
        const f = await fixture(true);
        const stored = await getWorkflowRun({ accountId: f.viewer.id, runId: f.runId });
        expect(stored.acceptedEnvelope).toBe(f.acceptedEnvelope);
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: f.owner.id, runId: f.runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(stored.acceptedEnvelope) });
        expect(opened).toMatchObject({ kind: 'available', content: { approvedOperation: {
            approvedBy: { accountId: f.owner.id },
            steps: [{ actionId: 'machines.setup.apply', input: { machineId: f.machine.id, setup: {} } }],
        } } });
        expect(stored.run).not.toHaveProperty('approvedOperation');
        await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: 'suspended' } });
        await expect(getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).rejects.toMatchObject({ code: 'run_not_found' });
    });

    it('returns the typed pre-execution refusal only on the owning Account’s exact Run read', async () => {
        const { owner, viewer, runId } = await fixture();
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Scheduled Workflow', targetType: null, templateCiphertext: '{}',
        } });
        const envelope = JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
            mode: 'plain', correspondence: { automationId: automation.id, runId }, detail: 'Private refusal',
            failureCause: { phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode: 'invalid_input',
                httpStatus: null, workflowInputReason: 'unknown_field' },
        }));
        const triggerId = AutomationTriggerIdSchema.parse(crypto.randomUUID());
        const occurredAt = Date.now();
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId,
            evidence: { v: 1, kind: 'schedule', scheduledFor: occurredAt } });
        await db.automationRun.update({ where: { id: runId }, data: {
            automationId: automation.id, originKind: 'automation', state: 'failed', workflowCustodyState: 'settled',
            ...encodeAutomationRunCause({ kind: 'trigger', triggerId, triggerKind: 'schedule', triggerRevision: 0,
                occurredAt, occurrenceKey, evidence: { scheduledFor: occurredAt } }),
            workflowAcceptedSnapshotEnvelope: null, errorCode: 'invalid_input', errorMessage: envelope,
        } });
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const read = (accountId: string) => app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                headers: { 'x-test-user-id': accountId }, payload: { operation: 'get', runId } });
            const own = await read(owner.id);
            expect(own.statusCode, own.body).toBe(422);
            expect(own.json()).toMatchObject({ error: 'invalid_input', preExecutionFailure: { automationId: automation.id, envelope } });
            const shared = await read(viewer.id);
            expect(shared.statusCode).toBeGreaterThanOrEqual(400);
            expect(shared.json()).not.toHaveProperty('preExecutionFailure');
        });
    });

    it('projects unsealed and pre-execution Runs without reporting unreadable Run history', async () => {
        const f = await fixture();
        const now = new Date();
        const automation = await db.automation.create({ data: {
            accountId: f.owner.id, name: 'Scheduled Workflow', targetType: null, templateCiphertext: '{}',
        } });
        const outcomes = [
            { id: crypto.randomUUID(), state: 'skipped', errorCode: 'overlap_coalesced' },
            { id: crypto.randomUUID(), state: 'failed', errorCode: 'invalid_input' },
            // Its cloud computer could not be made, so the Run never had one.
            { id: crypto.randomUUID(), state: 'failed', errorCode: 'provider_unavailable', machineId: null },
            // A person stopped it while its cloud computer was being made.
            { id: crypto.randomUUID(), state: 'cancelled', machineId: null },
        ] as const;
        await db.automationRun.update({ where: { id: f.runId }, data: { state: 'failed', startedAt: now, finishedAt: now,
            workflowDisplaySummaryEnvelope: f.displayEnvelope } });
        const placement = (run: Readonly<{ machineId?: null }>) => run.machineId === null ? {}
            : { assignments: { create: { machineId: f.machine.id, priority: 0 } } };
        for (const { machineId, ...outcome } of outcomes.map(outcome => ({ machineId: undefined, ...outcome }))) {
            await db.automationRun.create({ data: {
                ...outcome, automationId: automation.id, accountId: f.owner.id, linkedAccountId: f.owner.id, originKind: 'automation',
                causeKind: 'manual', causeOccurredAt: now, workflowCustodyState: 'settled',
                scheduledAt: now, dueAt: now, finishedAt: now, ...placement({ machineId }),
            } });
        }
        const unsealed = [
            { id: crypto.randomUUID(), state: 'queued' },
            { id: crypto.randomUUID(), state: 'claimed' },
            // Waiting for its cloud computer.
            { id: crypto.randomUUID(), state: 'queued', machineId: null },
        ] as const;
        for (const { machineId, ...run } of unsealed.map(run => ({ machineId: undefined, ...run }))) {
            await db.automationRun.create({ data: {
                ...run, automationId: automation.id, accountId: f.owner.id, linkedAccountId: f.owner.id, originKind: 'automation',
                causeKind: 'manual', causeOccurredAt: now, workflowCustodyState: 'pending',
                scheduledAt: now, dueAt: now, ...placement({ machineId }),
            } });
        }
        const unreadableRunId = crypto.randomUUID();
        await db.automationRun.create({ data: {
            id: unreadableRunId, automationId: automation.id, accountId: f.owner.id, linkedAccountId: f.owner.id, originKind: 'automation',
            causeKind: 'manual', causeOccurredAt: now, state: 'failed', workflowCustodyState: 'settled',
            scheduledAt: now, dueAt: now, finishedAt: now, workflowAcceptedSnapshotEnvelope: f.acceptedEnvelope,
            assignments: { create: { machineId: f.machine.id, priority: 0 } },
        } });
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const read = async (accountId: string, projection?: 'activity') => {
                let storagePage: unknown;
                const owner = createWorkflowAccountRunActionOwner({
                    resolveAccountId: async () => accountId,
                    storage: { execute: async operation => {
                        const response = await app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                            headers: { 'x-test-user-id': accountId }, payload: operation });
                        expect(response.statusCode, response.body).toBe(200);
                        const body: unknown = response.json();
                        storagePage = body;
                        return body;
                    } },
                    definitions: { get: async () => { throw new Error('Events do not read mutable definitions'); } },
                    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
                    resolveRunReportPolicy: async () => ({ preset: 'important' }),
                    normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
                    randomBytes: () => { throw new Error('Plain reads stay keyless'); },
                });
                const page = WorkflowRunListResultV1Schema.parse(await owner.execute({
                    actionId: 'workflow.run.list', input: projection ? { projection } : {}, context: {},
                }));
                return { page, storagePage };
            };
            const { page: history, storagePage } = await read(f.owner.id);
            expect(history.runs).toEqual(expect.arrayContaining(unsealed.map(run => expect.objectContaining(run))));
            expect(history.runs.map(run => run.id)).toContain(unreadableRunId);
            expect(storagePage).toHaveProperty('acceptedEnvelopesByRunId', {});
            for (const { id } of unsealed) {
                expect(storagePage).not.toHaveProperty(['displayEnvelopesByRunId', id]);
                expect(history.metadataByRunId[id]).toBeUndefined();
                expect(history.callerAccessByRunId?.[id]).toBeDefined();
            }
            const { page } = await read(f.owner.id, 'activity');
            expect(page.runs).toEqual(expect.arrayContaining(outcomes.map(outcome => expect.objectContaining(outcome))));
            for (const { id } of outcomes) {
                expect(page.metadataByRunId[id]).toBeUndefined();
                expect(page.callerAccessByRunId?.[id]).toBeDefined();
            }
            expect(page.metadataByRunId[f.runId]).toMatchObject({ kind: 'available' });
            expect(page.metadataByRunId[unreadableRunId]).toBeUndefined();
            const { page: shared } = await read(f.viewer.id, 'activity');
            expect(shared.runs.map(run => run.id)).toEqual([f.runId]);
        });
    });

    it('tells only the owner that a finished Run could not deliver its answer to the chat, and only while that is so', async () => {
        const f = await fixture();
        const read = async (accountId: string) => ({
            get: (await getWorkflowRun({ accountId, runId: f.runId })).run,
            list: (await listWorkflowRuns({ accountId, limit: 10, pageByteLimit: 1_000_000 })).runs.find(run => run.id === f.runId),
        });
        const finishedAt = new Date();
        const automation = await db.automation.create({ data: { accountId: f.owner.id, name: 'Answers a chat', targetType: null, templateCiphertext: '{}' } });
        await db.automationRun.update({ where: { id: f.runId }, data: {
            originKind: 'automation', automationId: automation.id, causeKind: 'conversation', causeOccurredAt: finishedAt,
            occurrenceKey: 'A'.repeat(43), triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: {} }),
            replyContextEnvelope: JSON.stringify({ t: 'plain', v: {} }), replyHandoffActionPluginId: 'happier.channels',
            replyHandoffActionLocalId: 'automation/result-deliver-v1', replyHandoffTargetMachineId: f.machine.id,
            replyHandoffTargetMachineInstallationId: f.machine.installationId, replyHandoffTargetMaterializationId: 'materialization',
            replyHandoffId: `handoff-${f.runId}`, replyHandoffState: 'blocked',
            state: 'succeeded', workflowCustodyState: 'settled', finishedAt, revision: 2 } });
        const owner = await read(f.owner.id);
        expect(owner.get).toMatchObject({ state: 'succeeded', answerUndelivered: true, attentionRequired: false });
        expect(owner.list).toMatchObject({ state: 'succeeded', answerUndelivered: true });
        const viewer = await read(f.viewer.id);
        expect(viewer.get).toMatchObject({ state: 'succeeded' });
        expect(viewer.list).toMatchObject({ state: 'succeeded' });
        expect(viewer.get).not.toHaveProperty('answerUndelivered');
        expect(viewer.list).not.toHaveProperty('answerUndelivered');

        for (const changed of [{ replyHandoffState: 'ready' }, { replyHandoffState: 'accepted' },
            // A Run that failed says why it failed; no answer was made that could be missing.
            { replyHandoffState: 'blocked', state: 'failed' }] as const) {
            await db.automationRun.update({ where: { id: f.runId }, data: { ...changed, revision: { increment: 1 } } });
            const later = await read(f.owner.id);
            expect(later.get).not.toHaveProperty('answerUndelivered');
            expect(later.list).not.toHaveProperty('answerUndelivered');
        }
    });

    it('keeps failure seen owner-only, rejects stale observations, and preserves independent holds and new failures', async () => {
        const f = await fixture();
        const failedAt = new Date('2026-10-23T10:00:00.000Z');
        await db.automationRun.update({ where: { id: f.runId }, data: { state: 'failed', revision: 2, startedAt: failedAt, finishedAt: failedAt } });
        expect((await getWorkflowRun({ accountId: f.owner.id, runId: f.runId })).run)
            .toMatchObject({ state: 'failed', failureUnseen: true, attentionRequired: true, invocationAttentionRequired: false });
        expect((await getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).run)
            .toMatchObject({ state: 'failed', failureUnseen: false, attentionRequired: false, attentionSeenFailureAt: null });
        const sourceSummary = (accountId: string) => summarizeWorkflowRuns({ accountId,
            sourceArtifactIds: [f.artifact.id], recent: 3, pageByteLimit: 1_000_000 });
        expect((await sourceSummary(f.owner.id)).summaries[0]).toMatchObject({ needsYouCount: 0, needsYouRunId: null,
            recent: [{ runId: f.runId, state: 'failed', failureUnseen: true, invocationAttentionRequired: false, attentionRequired: true }] });
        expect((await sourceSummary(f.viewer.id)).summaries[0]).toMatchObject({ needsYouCount: 0,
            recent: [{ runId: f.runId, state: 'failed', failureUnseen: false, invocationAttentionRequired: false, attentionRequired: false }] });
        const observed = { runId: f.runId, revision: 2, failedAt: failedAt.toISOString() };
        await expect(setWorkflowRunReadState({ ...observed, accountId: f.viewer.id })).rejects.toMatchObject({ code: 'run_access_denied' });
        await expect(setWorkflowRunReadState({ ...observed, accountId: f.owner.id, revision: 1 })).rejects.toMatchObject({ code: 'currentness_conflict' });
        await expect(setWorkflowRunReadState({ ...observed, accountId: f.owner.id, failedAt: '2026-10-22T10:00:00.000Z' })).rejects.toMatchObject({ code: 'currentness_conflict' });
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const response = await app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                headers: { 'x-test-user-id': f.owner.id }, payload: { operation: 'read_state.set', ...observed } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ runId: f.runId, attentionSeenFailureAt: observed.failedAt });
        });
        const seenChange = await db.accountChange.findFirst({
            where: { accountId: f.owner.id, kind: 'account', entityId: `workflow-run:${f.runId}` },
            orderBy: { cursor: 'desc' },
            select: { hint: true },
        });
        expect(seenChange?.hint).toMatchObject({ workflowRun: { attentionChanged: true } });
        await db.automationRun.update({ where: { id: f.runId }, data: { revision: 3, workflowCustodyState: 'settled' } });
        expect((await getWorkflowRun({ accountId: f.owner.id, runId: f.runId })).run)
            .toMatchObject({ revision: 3, failureUnseen: false, attentionRequired: false });
        expect((await sourceSummary(f.owner.id)).summaries[0]).toMatchObject({ needsYouCount: 0,
            lastRun: { failureUnseen: false, invocationAttentionRequired: false, attentionRequired: false } });
        await expect(setWorkflowRunReadState({ ...observed, accountId: f.owner.id }))
            .resolves.toEqual({ runId: f.runId, attentionSeenFailureAt: observed.failedAt });
        await db.workflowRunInvocation.create({ data: { id: crypto.randomUUID(), runId: f.runId, sequence: 0n,
            memberOrdinal: 0n, lifecycle: 'waiting_for_review', contentEnvelope: 'private-unopened' } });
        expect((await getWorkflowRun({ accountId: f.owner.id, runId: f.runId })).run)
            .toMatchObject({ failureUnseen: false, invocationAttentionRequired: true, attentionRequired: true });
        expect((await getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).run)
            .toMatchObject({ failureUnseen: false, invocationAttentionRequired: true, attentionRequired: true, attentionSeenFailureAt: null });
        expect((await sourceSummary(f.owner.id)).summaries[0]).toMatchObject({ needsYouCount: 1,
            lastRun: { failureUnseen: false, invocationAttentionRequired: true, attentionRequired: true } });
        await db.automationRun.update({ where: { id: f.runId }, data: { finishedAt: new Date('2026-10-23T11:00:00.000Z'), revision: 4 } });
        expect((await getWorkflowRun({ accountId: f.owner.id, runId: f.runId })).run).toMatchObject({ failureUnseen: true });
        await expect(setWorkflowRunReadState({ ...observed, accountId: f.owner.id })).rejects.toMatchObject({ code: 'currentness_conflict' });
    });

    it('publishes the covered step failure as seen only for the Run owner', async () => {
        const f = await fixture();
        const failedAt = new Date('2026-10-23T10:00:00.000Z');
        await db.automationRun.update({ where: { id: f.runId },
            data: { state: 'failed', revision: 2, startedAt: failedAt, finishedAt: failedAt } });
        const otherRun = await fixture(false, undefined, 'account', f.owner.id);

        const failedStep = async (accountId: string, originRunId: string, observedAt: number, tag: string) => {
            const step = await db.session.create({ data: {
                accountId, tag, originKind: 'run_step', originRunId, metadata: 'opaque', seq: 5,
                latestTurnId: 'failed-turn', latestTurnStatus: 'failed', latestTurnStatusObservedAt: BigInt(observedAt),
                accountReadStates: { create: { accountId, lastViewedSessionSeq: 0 } },
            } });
            await db.sessionTurn.create({ data: { sessionId: step.id, turnId: 'failed-turn',
                status: 'failed', startedAt: BigInt(observedAt - 1), updatedAt: BigInt(observedAt),
                transcriptAnchorsJson: JSON.stringify({ endSeqInclusive: 3 }) } });
            return step.id;
        };
        const covered = await failedStep(f.owner.id, f.runId, failedAt.getTime(), 'covered');
        const later = await failedStep(f.owner.id, f.runId, failedAt.getTime() + 1, 'later');
        const unrelated = await failedStep(f.owner.id, otherRun.runId, failedAt.getTime(), 'unrelated');
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: covered,
            createdByAccountId: f.owner.id, accountId: f.viewer.id, accessLevel: 'view' } });
        await db.accountSessionReadState.create({ data: {
            accountId: f.viewer.id, sessionId: covered, lastViewedSessionSeq: 1,
        } });
        const cursor = (accountId: string, sessionId: string) => db.accountSessionReadState.findUniqueOrThrow({
            where: { accountId_sessionId: { accountId, sessionId } }, select: { lastViewedSessionSeq: true },
        });
        expect(await cursor(f.owner.id, covered)).toEqual({ lastViewedSessionSeq: 0 });
        const observed = { runId: f.runId, revision: 2, failedAt: failedAt.toISOString() };
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const response = await app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                headers: { 'x-test-user-id': f.owner.id }, payload: { operation: 'read_state.set', ...observed } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ runId: f.runId, attentionSeenFailureAt: observed.failedAt });
        });
        expect(await cursor(f.owner.id, covered)).toEqual({ lastViewedSessionSeq: 3 });
        expect(await cursor(f.owner.id, later)).toEqual({ lastViewedSessionSeq: 0 });
        expect(await cursor(f.owner.id, unrelated)).toEqual({ lastViewedSessionSeq: 0 });
        expect(await cursor(f.viewer.id, covered)).toEqual({ lastViewedSessionSeq: 1 });
        expect(await db.accountChange.findMany({
            where: { kind: 'session', entityId: { in: [covered, later, unrelated] } }, select: { accountId: true, entityId: true },
        })).toEqual([{ accountId: f.owner.id, entityId: covered }]);
    });

    describe('the ended steps of a Run whose failure was seen', () => {
        const failedAt = new Date('2026-10-23T10:00:00.000Z');
        const failRun = (runId: string) => db.automationRun.update({ where: { id: runId },
            data: { state: 'failed', revision: 2, startedAt: failedAt, finishedAt: failedAt } });
        const endedStep = async (accountId: string, originRunId: string,
            options: Readonly<{ status?: 'completed' | 'cancelled' | 'failed'; observedAt?: number; notifyOnce?: string; following?: boolean; inputAfter?: 'session' | 'background Run' }> = {}) => {
            const { status = 'completed', observedAt = failedAt.getTime() - 1_000, notifyOnce, following, inputAfter } = options;
            const step = await db.session.create({ data: {
                accountId, tag: crypto.randomUUID(), originKind: 'run_step', originRunId, metadata: 'opaque',
                // As a real turn leaves it: its own output ends at 3, then come the ready event and the stop notice.
                seq: inputAfter ? 6 : 5, latestReadyEventSeq: 4, latestReadyEventAt: new Date(observedAt),
                latestTurnId: 'last-turn', latestTurnStatus: status, latestTurnStatusObservedAt: BigInt(observedAt),
                accountReadStates: { create: { accountId, lastViewedSessionSeq: 0 } },
                turns: { create: { turnId: 'last-turn', status, startedAt: BigInt(observedAt - 1), updatedAt: BigInt(observedAt),
                    transcriptAnchorsJson: JSON.stringify({ endSeqInclusive: 3 }) } },
            } });
            if (inputAfter) await db.sessionMessage.create({ data: { sessionId: step.id, seq: 6, localId: crypto.randomUUID(),
                messageRole: 'user', content: { t: 'encrypted', c: 'next input' },
                sidechainId: inputAfter === 'background Run' ? 'background-run' : null } });
            if (following || notifyOnce) await db.accountSessionFollow.create({ data: { accountId, sessionId: step.id,
                following: following === true, hasPersistentFollow: following === true, notifyOnce: notifyOnce ?? null } });
            return step.id;
        };
        const cursor = async (accountId: string, sessionId: string) => (await db.accountSessionReadState.findUniqueOrThrow({
            where: { accountId_sessionId: { accountId, sessionId } }, select: { lastViewedSessionSeq: true } })).lastViewedSessionSeq;
        const unread = async (accountId: string, sessionId: string) => (await loadSessionViewerProjection({ accountId, sessionId,
            authentication: createPresentUserSessionAccessAuthentication() }))?.attention.needsAttention;
        const seeFailure = (accountId: string, runId: string) => withAuthenticatedTestApp(
            app => registerWorkflowRunStorageRoutes(app), async app => {
                const response = await app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                    headers: { 'x-test-user-id': accountId },
                    payload: { operation: 'read_state.set', runId, revision: 2, failedAt: failedAt.toISOString() } });
                expect(response.statusCode, response.body).toBe(200);
            });

        it('are read for whoever saw it, however they ended, and for nobody else', async () => {
            const f = await fixture();
            await failRun(f.runId);
            const otherRun = await fixture(false, undefined, 'account', f.owner.id);
            const completed = await endedStep(f.owner.id, f.runId);
            const cancelled = await endedStep(f.owner.id, f.runId, { status: 'cancelled' });
            const ranInBackground = await endedStep(f.owner.id, f.runId, { inputAfter: 'background Run' });
            const continuedLater = await endedStep(f.owner.id, f.runId, { observedAt: failedAt.getTime() + 1 });
            const ofAnotherRun = await endedStep(f.owner.id, otherRun.runId);
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: completed,
                createdByAccountId: f.owner.id, accountId: f.viewer.id, accessLevel: 'view' } });
            await db.accountSessionReadState.create({ data: { accountId: f.viewer.id, sessionId: completed, lastViewedSessionSeq: 1 } });
            expect(await unread(f.owner.id, completed)).toBe(true);
            await seeFailure(f.owner.id, f.runId);
            expect(await unread(f.owner.id, completed)).toBe(false);
            expect(await unread(f.owner.id, cancelled)).toBe(false);
            expect(await unread(f.owner.id, ranInBackground)).toBe(false);
            expect(await cursor(f.owner.id, continuedLater)).toBe(0);
            expect(await cursor(f.owner.id, ofAnotherRun)).toBe(0);
            expect(await cursor(f.viewer.id, completed)).toBe(1);
        });

        it('stay unread when somebody continued them, also while the new turn has not started', async () => {
            const f = await fixture();
            await failRun(f.runId);
            const running = await endedStep(f.owner.id, f.runId);
            await db.session.update({ where: { id: running }, data: { seq: 6, latestTurnId: 'next-turn', latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: BigInt(failedAt.getTime() - 500) } });
            const endedAfterFailure = await endedStep(f.owner.id, f.runId, { observedAt: failedAt.getTime() + 1 });
            const written = await endedStep(f.owner.id, f.runId, { inputAfter: 'session' });
            await seeFailure(f.owner.id, f.runId);
            expect(await cursor(f.owner.id, running)).toBe(0);
            expect(await unread(f.owner.id, endedAfterFailure)).toBe(true);
            expect(await cursor(f.owner.id, written)).toBe(0);
            expect(await unread(f.owner.id, written)).toBe(true);
        });

        it('stay unread when the person follows that step, unless the step failed', async () => {
            const f = await fixture();
            await failRun(f.runId);
            const followed = await endedStep(f.owner.id, f.runId, { following: true });
            const tellMeOnce = await endedStep(f.owner.id, f.runId, { notifyOnce: 'armed' });
            const followedFailure = await endedStep(f.owner.id, f.runId, { following: true, status: 'failed' });
            await seeFailure(f.owner.id, f.runId);
            expect(await cursor(f.owner.id, followed)).toBe(0);
            expect(await cursor(f.owner.id, tellMeOnce)).toBe(0);
            expect(await cursor(f.owner.id, followedFailure)).toBe(3);
        });

        it('are read with as many queries for twelve steps as for one', async () => {
            const requestsFor = async (count: number) => {
                const f = await fixture();
                await failRun(f.runId);
                const steps: string[] = [];
                for (let index = 0; index < count; index += 1) steps.push(await endedStep(f.owner.id, f.runId));
                const requests: string[] = [];
                const stop = observeSqliteRequests({ before: request => { requests.push(`${request.model ?? 'raw'}.${request.action}`); } });
                try { await seeFailure(f.owner.id, f.runId); } finally { stop(); }
                for (const step of steps) expect(await unread(f.owner.id, step)).toBe(false);
                return requests;
            };
            const one = await requestsFor(1);
            expect(one.filter(request => request === 'SessionTurn.findMany')).toHaveLength(1);
            expect(await requestsFor(12)).toEqual(one);
        });
    });

    it('lists Discussion waits through the real route with Run read and Review permissions', async () => {
        const { owner, viewer, team, runId } = await fixture();
        const privateRun = await fixture(false, undefined, 'account', owner.id);
        const outside = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: outside.id, role: 'member' } });

        const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Which result should we use?' }] };
        const created = await createDiscussion({ actorAccountId: owner.id,
            authentication: createPresentUserSessionAccessAuthentication(),
            request: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: crypto.randomUUID(),
                titleContent: { t: 'plain', v: { v: 1, title: 'Review the results' } },
                firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: content }, authoredContent: content,
                    mentionedAccountIds: [] } }) });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        await db.discussionGrant.create({ data: { principalKind: 'account', discussionId, accountId: viewer.id,
            accessLevel: 'view', createdByAccountId: owner.id } });

        const question = await postDiscussionMessage({ actorAccountId: owner.id, discussionId,
            authentication: createPresentUserSessionAccessAuthentication(),
            request: { localId: crypto.randomUUID(), content: { t: 'plain', v: { v: 1, parts: [
                { t: 'mention', participant: { kind: 'account', accountId: viewer.id } }, ...content.parts,
            ] } }, mentionedAccountIds: [viewer.id] } });
        expect(question).toMatchObject({ ok: true });

        async function parkWait(id: string) {
            await db.automationRun.update({ where: { id }, data: { originDiscussionId: discussionId, state: 'running' } });
            const invocationId = crypto.randomUUID();
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId: id,
                    recordId: invocationId, sequence: '1', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
                progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: '0',
                    invocationPath: { blockId: 'answer', scope: [] }, logicalInvocationRecordId: invocationId },
            }));
            await db.workflowRunInvocation.create({ data: { id: invocationId, runId: id, sequence: 1n, memberOrdinal: 0n,
                lifecycle: 'waiting_for_review', contentEnvelope } });
            return { index: { id: invocationId, runId: id, lifecycle: 'waiting_for_review' }, contentEnvelope };
        }
        const sharedWait = await parkWait(runId);
        const privateWait = await parkWait(privateRun.runId);

        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const post = (accountId: string, payload: Record<string, unknown>) => app.inject({ method: 'POST',
                url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers: { 'x-test-user-id': accountId }, payload });
            const list = (accountId: string) => post(accountId, { operation: 'list', pageByteLimit: 64_000,
                request: { originDiscussionId: discussionId, includeActiveWaits: true } });
            const get = (accountId: string) => post(accountId, { operation: 'invocations.get', runId, invocationId: sharedWait.index.id });
            for (const [account, access] of [[owner, 'owner'], [viewer, 'view'], [outside, 'view']] as const) {
                const exact = await get(account.id);
                expect(exact.statusCode, exact.body).toBe(200);
                expect(exact.json()).toMatchObject({ invocation: sharedWait, keyCensus: { access } });
            }

            let waitReads = 0;
            const stop = observeSqliteRequests({ before: query => {
                const args = query.args as { where?: { OR?: readonly { lifecycle?: string }[] } };
                if (query.model === 'WorkflowRunInvocation' && query.action === 'findMany'
                    && args.where?.OR?.some(branch => branch.lifecycle === 'waiting_for_review')) waitReads++;
            } });
            const owned = await list(owner.id).finally(stop);
            expect(owned.statusCode, owned.body).toBe(200);
            expect(owned.json()).toMatchObject({ keyCensusByRunId: { [runId]: { access: 'owner' } },
                invocationProgressByRunId: { [runId]: [sharedWait], [privateRun.runId]: [privateWait] } });
            expect(waitReads).toBe(1);

            const readOnly = await list(viewer.id);
            expect(readOnly.statusCode, readOnly.body).toBe(200);
            expect(readOnly.json()).toMatchObject({ runs: [{ id: runId }], keyCensusByRunId: { [runId]: { access: 'view' } },
                invocationProgressByRunId: { [runId]: [sharedWait] } });
            expect(Object.keys(readOnly.json().invocationProgressByRunId)).toEqual([runId]);
            const deniedAnswer = await post(viewer.id, { operation: 'invocations.complete_review', mode: 'use_result',
                runId, invocationId: sharedWait.index.id, invocationAttempt: '0', expectedContentRevision: '0',
                accountCurrentness: { mode: 'plain', version: viewer.seq, contentKeyFingerprint: null },
                contentEnvelope: sharedWait.contentEnvelope });
            expect(deniedAnswer.statusCode, deniedAnswer.body).toBe(403);
            expect(deniedAnswer.json()).toEqual({ error: 'run_access_denied' });

            const outsideDiscussion = await list(outside.id);
            expect(outsideDiscussion.statusCode, outsideDiscussion.body).toBe(404);
            expect(outsideDiscussion.json()).toEqual({ error: 'run_not_found' });
        });
    });

    it('admits a Workflow Discussion destination only at its committed frontier with current grants, keys and Session disclosure', async () => {
        const f = await fixture();
        await db.automationRun.delete({ where: { id: f.runId } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Compare these answers' }] };
        const created = await createDiscussion({ actorAccountId: f.owner.id, authentication,
            request: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: crypto.randomUUID(),
                titleContent: { t: 'plain', v: { v: 1, title: 'Pattern origin' } },
                firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: content }, authoredContent: content,
                    mentionedAccountIds: [] } }) });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const target = await db.session.create({ data: { accountId: f.owner.id, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        expect(await inviteDiscussionParticipant({ actorAccountId: f.owner.id, authentication, discussionId,
            request: { participant: { kind: 'session', sessionId: target.id } } })).toMatchObject({ ok: true });
        const origin = { kind: 'direct' as const, discussion: { discussion: { serverId: 'home', discussionId },
            messageId: created.value.firstMessage.id, throughSeq: created.value.firstMessage.seq } };
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId: f.owner.id, runId: f.runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(f.acceptedEnvelope) });
        if (opened.kind !== 'available') throw new Error('fixture accepted snapshot unavailable');
        const sealed = sealWorkflowRunAcceptedEnvelopesV1({
            mode: 'plain', accountId: f.owner.id, runId: f.runId, acceptedSnapshot: { ...opened.content, origin },
        });
        const input = { accountId: f.owner.id, runId: f.runId, origin, machineId: f.machine.id,
            ...sealed, discussionTargetSessionIds: [target.id],
            resultDelivery: { kind: 'originating_discussion' as const },
            accountCurrentness: { mode: 'plain' as const, version: f.owner.seq, contentKeyFingerprint: null },
            discussionAuthentication: authentication,
            authentication: { authenticationAuthority: 'present_user' as const } };
        await expect(admitWorkflowRun({ ...input, origin: { ...origin,
            discussion: { ...origin.discussion, throughSeq: origin.discussion.throughSeq + 1 } } }))
            .rejects.toMatchObject({ code: 'invalid_input' });
        const share = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: target.id, createdByAccountId: f.owner.id,
            accountId: f.viewer.id, accessLevel: 'view' } });
        await expect(admitWorkflowRun(input)).rejects.toMatchObject({ code: 'run_access_denied' });
        await db.sessionGrant.delete({ where: { principalKind: 'account', id: share.id } });
        await db.discussionParticipant.update({ where: { discussionId_sessionId: { discussionId, sessionId: target.id } },
            data: { answerPolicy: 'reads_only' } });
        await expect(admitWorkflowRun(input)).rejects.toMatchObject({ code: 'run_access_denied' });
        await db.discussionParticipant.update({ where: { discussionId_sessionId: { discussionId, sessionId: target.id } },
            data: { answerPolicy: 'when_addressed' } });
        const foreign = await db.session.create({ data: { accountId: f.viewer.id, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadata: '{}' } });
        await db.discussionGrant.create({ data: { principalKind: 'account' as const, discussionId, accountId: f.viewer.id, accessLevel: 'view',
            createdByAccountId: f.owner.id } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: foreign.id, createdByAccountId: f.viewer.id,
            accountId: f.owner.id, accessLevel: 'edit' } });
        expect(await inviteDiscussionParticipant({ actorAccountId: f.owner.id, authentication, discussionId,
            request: { participant: { kind: 'session', sessionId: foreign.id } } })).toMatchObject({ ok: true });
        // The current protected Workflow input contract has no cross-Account
        // custody. Read grants cannot manufacture that execution authority.
        await expect(admitWorkflowRun({ ...input, discussionTargetSessionIds: [foreign.id] }))
            .rejects.toMatchObject({ code: 'run_access_denied' });
        await expect(admitWorkflowRun(input)).resolves.toMatchObject({ kind: 'created', run: { origin: { kind: 'direct' } } });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: f.runId } }))
            .toMatchObject({ originDeliveryAckRevision: null, originDiscussionId: discussionId });
        const unrelatedId = crypto.randomUUID();
        await db.automationRun.create({ data: { id: unrelatedId, accountId: f.owner.id, linkedAccountId: f.owner.id, originKind: 'direct', causeKind: null,
            state: 'queued', scheduledAt: new Date(), dueAt: new Date(), createdAt: new Date(Date.now() + 1000),
            workflowAcceptedSnapshotEnvelope: f.acceptedEnvelope, workflowCustodyState: 'pending',
            assignments: { create: { machineId: f.machine.id, priority: 0 } } } });
        const selected = { accountId: f.owner.id, originDiscussionId: discussionId, limit: 1, pageByteLimit: 1_000_000 };
        const reads: unknown[] = [];
        const stop = observeSqliteRequests({ before: request => {
            const args = request.args as { where?: { originDiscussionId?: unknown } };
            if (request.model === 'AutomationRun' && request.action === 'findMany'
                && args.where?.originDiscussionId !== undefined) reads.push(request.args);
        } });
        try {
            const page = await listWorkflowRuns(selected);
            expect(page.runs.map(run => run.id)).toEqual([f.runId]);
            expect(page.nextCursor).toBeUndefined();
            expect(reads).toHaveLength(1);
        } finally { stop(); }
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: unrelatedId } }))
            .toMatchObject({ originDiscussionId: null });
        expect((await listWorkflowRuns({ ...selected, accountId: f.viewer.id })).runs).toEqual([]);
        const all = await listWorkflowRuns({ accountId: f.owner.id, limit: 1, pageByteLimit: 1_000_000 });
        expect(all.nextCursor).toEqual(expect.any(String));
        await expect(listWorkflowRuns({ ...selected, cursor: all.nextCursor })).rejects.toMatchObject({ code: 'invalid_input' });
        const plan = await db.$queryRawUnsafe<Array<{ detail: string }>>(
            'EXPLAIN QUERY PLAN SELECT "id" FROM "AutomationRun" WHERE "originDiscussionId" = ? ORDER BY "createdAt" DESC, "id" DESC', discussionId);
        expect(plan.some(row => row.detail.includes('AutomationRun_originDiscussion_created_id_idx'))).toBe(true);
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const requests: unknown[] = [];
            const actionOwner = createWorkflowAccountRunActionOwner({
                resolveAccountId: async () => f.owner.id,
                storage: { execute: async operation => {
                    if (operation.operation !== 'list') throw new Error('unexpected storage operation');
                    requests.push(operation.request);
                    const response = await app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                        headers: { 'x-test-user-id': f.owner.id }, payload: operation });
                    expect(response.statusCode, response.body).toBe(200);
                    const page: unknown = response.json();
                    return page;
                } },
                definitions: { get: async () => { throw new Error('list does not read mutable definitions'); } },
                resolveEncryption: async () => ({ kind: 'available', witness: {
                    mode: 'plain', version: f.owner.seq, contentKeyFingerprint: null,
                } }),
                resolveRunReportPolicy: async () => ({ preset: 'important' }),
                normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
                randomBytes: () => { throw new Error('list does not prepare keys'); },
            });
            const request = { originDiscussionId: discussionId, limit: 1 };
            expect(await actionOwner.execute({ actionId: 'workflow.run.list', input: request,
                context: { serverId: 'home' } })).toMatchObject({ runs: [{ id: f.runId, origin }] });
            expect(requests).toEqual([request]);
        });
        await db.discussion.update({ where: { id: discussionId }, data: { archivedAt: new Date() } });
        await expect(admitWorkflowRun(input)).rejects.toMatchObject({ code: 'run_access_denied' });
    });

    async function claimedReport(declared = true, frozenReportName?: string, ownerId?: string) {
        const { owner, viewer, machine, runId, originSession } = await fixture(false, undefined, 'account', ownerId, declared, frozenReportName);
        const keyPair = installationKeyPairFixture();
        await db.machine.update({ where: { id: machine.id }, data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        await db.automationRunAssignment.update({ where: { runId_machineId: { runId, machineId: machine.id } },
            data: { admittedMachineInstallationId: machine.installationId } });
        const { run } = await claimAutomationRun({ accountId: owner.id, machineId: machine.id,
            scope: 'workflow', leaseDurationMs: 45_000 });
        if (run?.id !== runId || !machine.installationId) throw new Error('Expected the held Workflow Run');
        const rootId = crypto.randomUUID();
        const invocationId = crypto.randomUUID();
        const writeInvocation = (id: string, parentRecordId: string | null, sequence: bigint, memberOrdinal: bigint, blockKind: 'root' | 'step' | 'wait') => {
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId,
                    recordId: id, sequence: String(sequence), parentRecordId, memberOrdinal: String(memberOrdinal), attempt: '0' },
                progress: { kind: 'happier.workflow-progress.v1', blockKind, attempt: '0',
                    invocationPath: { blockId: blockKind === 'root' ? '$root' : 'answer', scope: [] }, logicalInvocationRecordId: id },
            }));
            return db.workflowRunInvocation.create({ data: { id, runId, parentRecordId, sequence, memberOrdinal,
                lifecycle: 'running', contentEnvelope } });
        };
        await writeInvocation(rootId, null, 0n, 0n, 'root');
        await writeInvocation(invocationId, rootId, 1n, 0n, declared ? 'step' : 'wait');
        const forgeInvocation = async () => {
            const id = crypto.randomUUID();
            await writeInvocation(id, rootId, 2n, 1n, 'step');
            return id;
        };
        const homeId = await getOrCreateServerIdentityId();
        const signIn = await db.accountSignIn.create({ data: { accountId: viewer.id, kind: 'terminal', method: 'approval' } });
        await db.machine.update({ where: { id: machine.id }, data: { accountId: viewer.id, signInId: signIn.id, accessClass: 'restricted' } });
        await db.automationRunAssignment.update({ where: { runId_machineId: { runId, machineId: machine.id } },
            data: { restrictedRunGrant: { keptStart: { v: 1, homeId, actorAccountId: owner.id,
                custodianAccountId: viewer.id, machineId: machine.id, installationId: machine.installationId,
                role: 'use', encryptionMode: 'plain', tokenEpoch: owner.tokenEpoch } } } });
        const token = await auth.createToken(viewer.id, {
            restrictedMachine: { v: 1, homeId, machineId: machine.id, installationId: machine.installationId },
        }, { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } });
        const upload = (bytes = Buffer.from('# Report'), id = invocationId, parentAttempt = run.attempt) =>
            withReportApp(async app => {
                const path = `/v3/workflow-runs/${runId}/invocations/${id}/film`;
                const body = { purpose: 'invocation_report', publisherMachineId: machine.id, parentAttempt, storedSizeBytes: bytes.length };
                return app.inject({ method: 'POST', url: path,
                    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/vnd.happier.workflow-run-film-v1',
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            keyPair, machineId: machine.id, installationId: machine.installationId!, path, body, nonce: crypto.randomUUID(),
                        }) }, payload: Buffer.concat([encodeBinaryUploadMetadataV1(body), bytes]),
                });
            });
        return { owner, viewer, originSession, runId, attempt: run.attempt, invocationId, upload, forgeInvocation };
    }

    async function withReportApp<T>(execute: (app: Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0]) => Promise<T>): Promise<T> {
        let response: { value: T } | undefined;
        await withAuthenticatedTestApp(registerWorkflowRunStorageRoutes, async app => { response = { value: await execute(app) }; }, { authentication: 'real' });
        if (!response) throw new Error('Expected a report route response');
        return response.value;
    }

    it.each(['undeclared', 'worker chose a different file'] as const)("refuses an invocation report when %s", async which => {
        const report = which === 'undeclared' ? await claimedReport(false) : await claimedReport(true, 'decoy.md');
        const response = await report.upload();
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: 'report_not_declared' });
        expect(await db.workflowRunFile.count({ where: { runId: report.runId } })).toBe(0);
    });

    it.each(['another invocation', 'old claim'] as const)('refuses a report for an %s', async which => {
        const report = await claimedReport();
        const response = which === 'another invocation'
            ? await report.upload(undefined, crypto.randomUUID())
            : await report.upload(undefined, report.invocationId, report.attempt - 1);
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: 'report_claim_inactive' });
        expect(await db.workflowRunFile.count({ where: { runId: report.runId } })).toBe(0);
    });

    it('refuses another structural member that asserts the declared report path', async () => {
        const report = await claimedReport();
        const forgedId = await report.forgeInvocation();
        const response = await report.upload(undefined, forgedId);
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: 'report_claim_inactive' });
        expect(await db.workflowRunFile.count({ where: { runId: report.runId } })).toBe(0);
    });

    it('can retry after an interrupted Artifact blob write without partial report custody', async () => {
        const report = await claimedReport();
        const write = privateFiles.writePrivateFile;
        const interrupt = vi.spyOn(privateFiles, 'writePrivateFile').mockImplementation(async (key, bytes) => {
            if (key.startsWith('artifacts/')) throw new privateFiles.PrivateStorageUnavailableError('backend_unavailable');
            return await write(key, bytes);
        });
        try {
            expect((await report.upload()).statusCode).toBeGreaterThanOrEqual(500);
            expect(await db.workflowRunFile.count({ where: { runId: report.runId } })).toBe(0);
        } finally {
            interrupt.mockRestore();
        }
        const response = await report.upload();
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ status: 'posted', artifactId: expect.any(String) });
        expect(await db.workflowRunFile.count({ where: { runId: report.runId } })).toBe(1);
    });

    it.each(['different bytes', 'reply lost', 'reply lost and chat access revoked'] as const)('settles one report to the recorded chat after %s', async which => {
        const report = await claimedReport();
        const first = await report.upload();
        expect(first.statusCode, first.body).toBe(200);
        const posted = first.json<{ status: string; artifactId: string }>();
        expect(posted).toEqual({ status: 'posted', artifactId: expect.any(String) });
        if (which === 'reply lost and chat access revoked') {
            await db.sessionGrant.deleteMany({ where: { accountId: report.owner.id, sessionId: report.originSession!.id } });
        }
        const retry = await report.upload(which === 'different bytes' ? Buffer.from('# Others') : undefined);
        expect(retry.statusCode, retry.body).toBe(which === 'different bytes' ? 409 : 200);
        expect(retry.json()).toEqual(which === 'different bytes' ? { error: 'report_file_conflict' } : posted);
        expect(await db.workflowRunFile.count({ where: { runId: report.runId } })).toBe(1);
        expect(await db.artifact.findMany({ where: { accountId: report.owner.id, id: posted.artifactId }, select: {
            id: true, bodyWrittenBy: true,
        } })).toEqual([{ id: posted.artifactId, bodyWrittenBy: null }]);
        expect(await db.artifactGrant.count({ where: { artifactId: posted.artifactId } })).toBe(0);
        const read = await inTx(tx => readArtifactForCallerInTx(tx, {
            actorAccountId: report.owner.id, artifactId: posted.artifactId,
        }));
        if (!read.ok) throw new Error(read.error);
        const header = decodePlainArtifactStoredContent(privacyKit.encodeBase64(read.artifact.header));
        expect(header).toMatchObject({ title: 'notes.md', mime: 'text/markdown' });
        expect(header).not.toHaveProperty('returned');
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const listed = await app.inject({ method: 'GET', url: '/v1/artifacts?limit=100', headers: { 'x-test-user-id': report.owner.id } });
            expect(listed.statusCode, listed.body).toBe(200);
            const resultsOf = (sessionId: string) => listed.json<ArtifactHttpReadV1[]>().filter(item => {
                const { provenance } = readPlainArtifactDetailsV1({ artifactId: item.id, bodyVersion: item.bodyVersion, provenance: item.provenance });
                return provenance?.returned && matchesReturnedResultSelectionV1(provenance.returned, { sessionIds: new Set([sessionId]) });
            }).map(item => item.id);
            expect(resultsOf(report.originSession!.id)).toEqual([posted.artifactId]);
            expect(resultsOf(crypto.randomUUID())).toEqual([]);
        });
        expect(openPlainArtifactRevisionDetailsV1({ artifactId: posted.artifactId, bodyVersion: 1,
            provenance: privacyKit.encodeBase64(read.artifact.provenance!) })).toMatchObject({
            returned: { by: { kind: 'workflow_run', id: report.runId }, forSessionId: report.originSession?.id },
        });
        expect(await inTx(tx => readArtifactForCallerInTx(tx, {
            actorAccountId: report.viewer.id, artifactId: posted.artifactId,
        }))).toMatchObject({ ok: false });
    });

    it.each(['the requester loses chat access', 'the recorded chat is deleted'])('keeps the accepted report with the Run when %s', async which => {
        const report = await claimedReport();
        const originSessionId = report.originSession!.id;
        if (which === 'the recorded chat is deleted') {
            await db.session.delete({ where: { id: originSessionId } });
            expect(await db.automationRun.findUnique({ where: { id: report.runId }, select: { originSessionId: true } }))
                .toEqual({ originSessionId: null });
        } else {
            await db.sessionGrant.deleteMany({ where: { accountId: report.owner.id, sessionId: originSessionId } });
        }
        const response = await report.upload();
        expect(response.statusCode, response.body).toBe(200);
        const receipt = response.json<{ fileId: string }>();
        expect(receipt).toEqual({ status: 'kept', reason: 'report_origin_unavailable', fileId: expect.any(String) });
        const replay = await report.upload();
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toEqual(receipt);
        expect(await db.workflowRunFile.findUnique({ where: { id: receipt.fileId } })).toMatchObject({ runId: report.runId });
        expect(await db.artifact.count({ where: { accountId: report.owner.id } })).toBe(1);
    });

    it.each([
        { history: 'deferred', selected: false },
        { history: 'selected', selected: true },
    ])('keeps the report bytes through an encryption switch with $history Run history', async ({ history, selected }) => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1' });
        onTestFinished(() => { harness.resetEnv(); });
        const target = await createAccountPqMigrationRecipient('plain', selected ? 71 : 72);
        const report = await claimedReport(true, undefined, target.id);
        const { runId, invocationId, owner: { id: accountId } } = report;
        const starterOrigin = IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN;
        const title = 'Converted report Workflow';
        const source = await db.automationRun.findUniqueOrThrow({ where: { id: runId },
            select: { workflowAcceptedSnapshotEnvelope: true } });
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(source.workflowAcceptedSnapshotEnvelope!) });
        if (opened.kind !== 'available') throw new Error('Expected the source Workflow');
        const project = opened.content.workspaceTarget?.project;
        if (!project) throw new Error('Expected the source Workflow workspace');
        const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId, runId,
            acceptedSnapshot: { ...opened.content, metadata: { title },
                authoredDefinition: { ...opened.content.authoredDefinition, starterOrigin } } });
        const summaryBinding = { v: 1, purpose: 'display_summary', accountId, runId } as const;
        const originalSummary = openWorkflowRunDisplaySummaryStoredEnvelopeV1({
            mode: 'plain', binding: summaryBinding, envelope: parseWorkflowStoredContentEnvelopeV1(displayEnvelope),
        });
        expect(originalSummary).toMatchObject({ kind: 'available', content: {
            metadata: { title },
            workspaceTarget: { project: { machineId: project.machineId, directory: project.directory } },
        } });
        await db.automationRun.update({ where: { id: runId }, data: { starterOrigin,
            workflowAcceptedSnapshotEnvelope: acceptedEnvelope, workflowDisplaySummaryEnvelope: displayEnvelope } });
        await db.sessionGrant.deleteMany({ where: { accountId, sessionId: report.originSession!.id } });
        const original = Buffer.from('# Kept report\n\nSame bytes after switching encryption.\n');
        const upload = await report.upload(original);
        expect(upload.statusCode, upload.body).toBe(200);
        const receipt = WorkflowRunReportOutcomeV1Schema.parse(upload.json());
        if (receipt.status !== 'kept') throw new Error('Expected the original upload to stay with the Run');
        const { fileId } = receipt;
        const automation = await db.automation.create({ data: {
            accountId, name: 'Report Workflow', targetType: null, templateVersion: 1,
            templateCiphertext: JSON.stringify({ kind: 'observationOnly', templateVersion: 1 }),
        } });
        await db.automationRun.update({ where: { id: runId }, data: {
            automationId: automation.id, originKind: 'automation', sourceArtifactId: null, visibleTeamId: null,
            state: 'succeeded', finishedAt: new Date(), workflowCustodyState: 'settled', executionInputEnvelope: null,
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: Date.now() })),
        } });
        // The source definition is no longer needed by this settled Run.
        await db.artifact.deleteMany({ where: { accountId } });
        await db.workflowRunInvocation.updateMany({ where: { runId }, data: { lifecycle: 'completed' } });
        const invocation = await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: invocationId } });
        const binding = { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: invocationId,
            sequence: String(invocation.sequence), parentRecordId: invocation.parentRecordId,
            memberOrdinal: String(invocation.memberOrdinal), attempt: String(invocation.attempt) } as const;
        const progress = openWorkflowProgressSnapshotV1({ mode: 'plain', binding,
            envelope: parseWorkflowStoredContentEnvelopeV1(invocation.contentEnvelope) });
        if (progress.kind !== 'available') throw new Error('Expected Plain invocation progress');
        await db.workflowRunInvocation.update({ where: { id: invocationId }, data: {
            contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', binding, progress: { ...progress.content, reportOutcome: receipt },
            })),
        } });
        const targetAccountRecipient = projectVerifiedOtherResourceRecipientV1(target.enrollment.binding);
        const contentRoot = deriveAccountContentRootV2(target.recoverySecret);
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
            material: { type: 'legacy', secret: target.recoverySecret, contentRoot } });
        const signIn = await db.accountSignIn.create({ data: { accountId, kind: 'account', method: 'qr' } });
        const headers = { authorization: `Bearer ${await auth.createToken(accountId, undefined,
            { kind: 'account', authority: 'present_user', signIn: { existing: signIn.id } })}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        const encryptionFor = (witness: AutomationAccountCurrentnessWitnessV1): AvailableAutomationAccountEncryptionV1 => {
            if (witness.mode === 'plain' && witness.contentKeyFingerprint === null) {
                return { kind: 'available', witness: { ...witness, mode: 'plain', contentKeyFingerprint: null } };
            }
            if (witness.mode === 'e2ee' && witness.contentKeyFingerprint !== null) {
                return { kind: 'available', witness: { ...witness, mode: 'e2ee', contentKeyFingerprint: witness.contentKeyFingerprint }, material };
            }
            throw new Error('Expected the Account encryption witness');
        };
        const openReport = (bytes: Uint8Array, key: WorkflowRunDataKeyV1) => key.mode === 'e2ee'
            ? openAesGcmPayloadWebCrypto(bytes.subarray(1), key.runDataKey)
            : bytes;
        await withAuthenticatedTestApp(app => {
            registerWorkflowRunStorageRoutes(app);
            registerAccountEncryptionMigrateRoutes(app);
        }, async app => {
            const download = () => app.inject({ method: 'GET', headers,
                url: bindWorkflowRunFileHttpPathV1(WORKFLOW_RUN_FILE_DOWNLOAD_HTTP_PATH, runId, fileId) });
            const stage = async (replacement: Uint8Array, t: 'plain' | 'encrypted') => {
                const response = await app.inject({ method: 'POST',
                    url: bindWorkflowRunFileHttpPathV1(WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH, runId, fileId),
                    headers: { ...headers, 'content-type': WORKFLOW_RUN_FILM_CONTENT_TYPE_V1 },
                    payload: Buffer.concat([encodeBinaryUploadMetadataV1({ t, storedSizeBytes: replacement.length }), replacement]),
                });
                expect(response.statusCode, response.body).toBe(200);
                return BinaryBlobAccountEncryptionStageV1Schema.parse(response.json());
            };
            const migrationUrl = '/v1/account/encryption/migrate';
            const switchAccount = async (toMode: 'plain' | 'e2ee') => {
                const response = await app.inject({ method: 'GET', headers,
                    url: `${migrationUrl}/automations/inventory?toMode=${toMode}&runFilms=1` });
                expect(response.statusCode, response.body).toBe(200);
                const inventory = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(response.json());
                const finishedRun = inventory.finishedRuns?.items.find(row => row.runId === runId);
                const runs: Extract<AccountEncryptionMigrateUnsignedRequest['automations'], { action: 'migrate' }>['runs'] = [];
                if (selected) {
                    if (!finishedRun?.workflow) throw new Error('Expected the report in the finished Run inventory');
                    expect(finishedRun.workflow.invocations.find(row => row.index.id === invocationId)?.reportFile).toBe(fileId);
                    const witness = finishedRun.workflow.keyCensus.ownerAccountCurrentness;
                    const converted = await convertWorkflowRunAccountEncryptionV1({
                        accountId, run: finishedRun, sourceEncryption: encryptionFor(witness),
                        homeId: target.enrollment.binding.homeId, randomBytes: tweetnacl.randomBytes,
                        ...(toMode === 'e2ee' ? { targetAccountRecipient, targetContentRoot: contentRoot } : {
                            targetEncryption: { kind: 'available' as const,
                                witness: { mode: 'plain' as const, version: witness.version + 1, contentKeyFingerprint: null } },
                        }),
                        stageFilm: async ({ fileId: stagedId, source, target }) => {
                            expect(stagedId).toBe(fileId);
                            const before = await download();
                            expect(before.statusCode, before.body).toBe(200);
                            const bytes = await openReport(before.rawPayload, source);
                            const replacement = target.mode === 'e2ee'
                                ? frameSessionDataKeyBundle(await sealAesGcmPayloadWebCrypto(bytes, target.runDataKey), 0)
                                : bytes;
                            return { expectedContentSha256: createHash('sha256').update(before.rawPayload).digest('hex'),
                                content: await stage(replacement, target.mode === 'e2ee' ? 'encrypted' : 'plain') };
                        },
                    });
                    runs.push({
                        runId, expectedRunRevision: finishedRun.expectedRunRevision, resultEnvelope: converted.resultEnvelope,
                        triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null, executionInputEnvelope: null,
                        replyContextEnvelope: null, failureDetailEnvelope: null, workflow: converted.workflow,
                    });
                }
                const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
                const { signingKeyFingerprint, contentKeyFingerprint } = deriveAccountEncryptionMigrationKeyFingerprints(account);
                const template = inventory.templates.find(row => row.automationId === automation.id);
                if (!template) throw new Error('Expected the report Automation in the switch inventory');
                const empty = { action: 'assert_empty' } as const;
                const unsigned = {
                    toMode, expectedAccountVersion: account.seq, expectedSettingsVersion: account.settingsVersion,
                    expectedSigningKeyFingerprint: signingKeyFingerprint, expectedContentKeyFingerprint: contentKeyFingerprint,
                    settingsContent: null, artifacts: empty, sessions: empty, connectedServices: empty, machines: empty,
                    todos: empty, reviewComments: empty, sessionOrganization: empty, pets: empty,
                    automations: { action: 'migrate', retainedFinishedRuns: selected
                        ? { afterRunId: runId, count: 0 }
                        : { afterRunId: null, count: 1 },
                    templates: [{
                        automationId: automation.id, expectedTemplateVersion: template.expectedTemplateVersion,
                        templateCiphertext: JSON.stringify({ kind: 'observationOnly', templateVersion: template.expectedTemplateVersion + 1 }),
                        triggerDefinitionEnvelopes: [],
                    }], runs },
                } satisfies AccountEncryptionMigrateUnsignedRequest;
                const payload = toMode === 'e2ee' ? await signAccountPqModeConversion(unsigned, target) : unsigned;
                const switched = await app.inject({ method: 'POST', headers, url: migrationUrl, payload });
                expect(switched.statusCode, switched.body).toBe(200);
                expect(inventory.runs).toEqual([]);
                expect(inventory.finishedRuns).toMatchObject({ total: 1, items: [{ runId }] });
            };

            const expectReportReopens = async (accountMode: 'plain' | 'e2ee', fileMode: 'plain' | 'e2ee') => {
                expect(await db.workflowRunFile.findUnique({ where: { id: fileId } })).toMatchObject({ runId, encryptionMode: fileMode });
                const read = await app.inject({ method: 'POST', headers, url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    payload: { operation: 'invocations.get', runId, invocationId, retainedHistory: true } });
                expect(read.statusCode, read.body).toBe(200);
                const census = WorkflowRunRecipientCensusResponseV1Schema.parse(read.json<{ keyCensus: unknown }>().keyCensus);
                expect(census).toMatchObject({ ownerAccountCurrentness: { mode: accountMode }, encryptionMode: fileMode });
                const actionOwner = createWorkflowAccountRunActionOwner({
                    resolveAccountId: async () => accountId,
                    storage: { execute: async operation => {
                        const response = await app.inject({ method: 'POST', headers, url: WORKFLOW_RUN_STORAGE_HTTP_PATH, payload: operation });
                        expect(response.statusCode, response.body).toBe(200);
                        return response.json();
                    } },
                    definitions: { get: async () => { throw new Error('Stored history does not read mutable definitions'); } },
                    resolveEncryption: async () => encryptionFor(census.ownerAccountCurrentness),
                    resolveRetainedRunDataKeyOpener: async () => null,
                    resolveRunReportPolicy: async () => ({ preset: 'important' }),
                    normalizeAbsolutePath: directory => directory.startsWith('/') ? directory : null,
                    randomBytes: tweetnacl.randomBytes,
                });
                const historyPage = await actionOwner.execute({ actionId: 'workflow.run.invocations.list',
                    input: { runId, invocationId, includeContent: true }, context: { surface: 'ui', authority: 'present_user' } });
                expect(historyPage).toMatchObject({ invocationDetails: [{ index: { id: invocationId }, progress: { reportOutcome: receipt } }] });
                if (selected) {
                    const stored = await db.automationRun.findUniqueOrThrow({ where: { id: runId },
                        select: { workflowDisplaySummaryEnvelope: true } });
                    const listed = await app.inject({ method: 'POST', headers, url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                        payload: { operation: 'list', request: { runIds: [runId] }, pageByteLimit: 1_000_000 } });
                    expect(listed.statusCode, listed.body).toBe(200);
                    const page = listed.json<{
                        runs: Array<{ id: string; starterOrigin?: string }>;
                        acceptedEnvelopesByRunId: Record<string, string>;
                        displayEnvelopesByRunId?: Record<string, string>;
                        keyCensusByRunId: Record<string, unknown>;
                    }>();
                    expect(page.runs).toMatchObject([{ id: runId, starterOrigin }]);
                    expect(page.acceptedEnvelopesByRunId).toEqual({});
                    const envelope = page.displayEnvelopesByRunId?.[runId];
                    if (!envelope) throw new Error('Expected the converted Workflow display summary in the list');
                    expect(envelope).toBe(stored.workflowDisplaySummaryEnvelope);
                    const listedCensus = WorkflowRunRecipientCensusResponseV1Schema.parse(page.keyCensusByRunId[runId]);
                    expect(listedCensus.encryptionMode).toBe(accountMode);
                    const key = await resolveWorkflowRunDataKeyV1({
                        census: listedCensus, encryption: encryptionFor(listedCensus.ownerAccountCurrentness),
                    });
                    if (key.kind !== 'available') throw new Error('Expected the converted Workflow key');
                    expect(openWorkflowRunDisplaySummaryStoredEnvelopeV1({
                        ...key.encryption.runCrypto, binding: summaryBinding,
                        envelope: parseWorkflowStoredContentEnvelopeV1(envelope),
                    })).toEqual(originalSummary);
                    const projected = await actionOwner.execute({ actionId: 'workflow.run.list',
                        input: { runIds: [runId] }, context: { surface: 'ui', authority: 'present_user' } });
                    expect(projected).toMatchObject({ runs: [{ id: runId, starterOrigin }],
                        metadataByRunId: { [runId]: { kind: 'available', value: { title } } } });
                }

                const reopened = await download();
                expect(reopened.statusCode, reopened.body).toBe(200);
                // The signed-in file reader uses the Run's stored mode for retained history.
                if (census.encryptionMode === 'plain') {
                    expect(reopened.rawPayload).toEqual(original);
                } else {
                    const key = await resolveWorkflowRunDataKeyV1({ census, encryption: encryptionFor(census.ownerAccountCurrentness) });
                    if (key.kind !== 'available') throw new Error(`Expected the ${history} Run key: ${key.reason}`);
                    expect(Buffer.from(await openReport(reopened.rawPayload, key.encryption.runCrypto))).toEqual(original);
                }
            };

            await switchAccount('e2ee');
            await expectReportReopens('e2ee', selected ? 'e2ee' : 'plain');
            if (selected) {
                await switchAccount('plain');
                await expectReportReopens('plain', 'plain');
            }
        }, { authentication: 'real' });
    });

    it.each(["requester", "restricted", "composed", "composed-ask", "quota"] as const)("stores an assigned Machine's film after the failed Run has settled (%s)", async authKind => {
        const { owner, machine, viewer, runId } = await fixture();
        const keyPair = installationKeyPairFixture();
        const homeId = await getOrCreateServerIdentityId();
        const signIn = authKind === 'restricted'
            ? await db.accountSignIn.create({ data: { accountId: viewer.id, kind: 'terminal', method: 'approval' } })
            : undefined;
        await db.machine.update({ where: { id: machine.id }, data: {
            accountId: viewer.id, ...(signIn ? { signInId: signIn.id, accessClass: 'restricted' } : {}), installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
        } });
        await db.automationRunAssignment.update({ where: { runId_machineId: { runId, machineId: machine.id } },
            data: { admittedMachineInstallationId: machine.installationId, ...(signIn ? {
                restrictedRunGrant: { keptStart: { v: 1, homeId, actorAccountId: owner.id,
                    custodianAccountId: viewer.id, machineId: machine.id, installationId: machine.installationId,
                    role: 'use', encryptionMode: 'plain', tokenEpoch: owner.tokenEpoch } },
            } : {}) } });
        await db.automationRun.update({ where: { id: runId }, data: {
            state: 'failed', finishedAt: new Date(), workflowCustodyState: 'settled', attempt: 1,
        } });
        const usesRecorder = authKind === 'composed' || authKind === 'composed-ask';
        const invocationId = usesRecorder ? runId : crypto.randomUUID();
        const fileId = crypto.randomUUID();
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: owner.id, runId,
                recordId: invocationId, sequence: '1', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: '0',
                invocationPath: { blockId: 'answer', scope: [] }, logicalInvocationRecordId: invocationId },
        }));
        await db.workflowRunInvocation.create({ data: { id: invocationId, runId, sequence: 1n, memberOrdinal: 0n,
            lifecycle: 'completed', contentEnvelope } });
        const filmFixture = usesRecorder ? await import('../../../../cli/src/daemon/workflows/workflowRunFilm.testkit') : undefined;
        let bytes: Buffer = Buffer.from([7, 11, 13]);
        if (filmFixture) {
            const directory = await mkdtemp(join(tmpdir(), 'happier-workflow-film-playback-'));
            try {
                const film = await filmFixture.createColourFilm(join(directory, 'film.mp4'));
                if (!film) throw new Error('The playback fixture requires FFmpeg');
                bytes = film;
            } finally { await rm(directory, { recursive: true, force: true }); }
        }
        const filmEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_film', accountId: owner.id, runId, recordId: invocationId },
            film: { status: 'kept', chapters: [], download: { blobId: fileId, mime: 'video/webm',
                sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } },
        }));
        const path = `/v3/workflow-runs/${runId}/invocations/${invocationId}/film`;
        const previousEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_film', accountId: owner.id, runId, recordId: invocationId },
            film: { status: 'saving' },
        }));
        if (!usesRecorder) await db.workflowRunInvocation.update({ where: { id: invocationId }, data: { filmEnvelope: previousEnvelope } });
        const readAnnouncements = async () => Object.fromEntries((await db.accountChange.findMany({
            where: { kind: 'account', entityId: `workflow-run:${runId}` }, select: { accountId: true, cursor: true },
        })).map(change => [change.accountId, Number(change.cursor)]));
        const body = { publisherMachineId: machine.id, parentAttempt: 1, previousEnvelope, filmEnvelope,
            file: { id: fileId, t: 'plain', storedSizeBytes: bytes.length } };
        const bearer = async (accountId: string) => ({
            authorization: `Bearer ${await auth.createToken(accountId, undefined,
                { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } })}`,
        });
        const credential = signIn ? { authorization: `Bearer ${await auth.createToken(viewer.id, {
            restrictedMachine: { v: 1, homeId, machineId: machine.id, installationId: machine.installationId! },
        }, { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } })}` }
            : await bearer(owner.id);
        await withAuthenticatedTestApp(registerWorkflowRunStorageRoutes, async app => {
            const upload = async (headers: { authorization: string }) => app.inject({ method: 'POST', url: path,
                headers: { ...headers, 'content-type': 'application/vnd.happier.workflow-run-film-v1',
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair, machineId: machine.id, installationId: machine.installationId!, path, body, nonce: crypto.randomUUID(),
                    }) },
                payload: Buffer.concat([encodeBinaryUploadMetadataV1(body), bytes]),
            });
            expect((await upload(await bearer(viewer.id))).statusCode).toBe(401);
            if (authKind === 'quota') {
                const root = getHappierTempRoot();
                const transferDirectories = async () => {
                    const entries = await readdir(root).catch(error => {
                        if (error.code === 'ENOENT') return [];
                        throw error;
                    });
                    return entries.filter(entry => {
                        const owner = readHappierTempDirOwner(join(root, entry));
                        return owner?.pid === process.pid && owner.purpose === 'file-transfers';
                    }).sort();
                };
                const existing = await transferDirectories();
                vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', '1');
                try {
                    const refused = await upload(credential);
                    expect(refused.statusCode, refused.body).toBe(413);
                    expect(refused.json()).toEqual({ error: 'quota_exceeded' });
                    expect(await transferDirectories()).toEqual(existing);
                    expect(await db.workflowRunFile.count({ where: { runId } })).toBe(0);
                } finally {
                    vi.unstubAllEnvs();
                }
                return;
            }
            if (usesRecorder) {
                const { runFailingTestWithRecorder } = filmFixture!;
                const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
                const createPublisherHeader: CreatePluginInstallationPublisherHeader = request => createSignedPluginInstallationPublisherHeader({
                    ...request, keyPair, machineId: machine.id, installationId: machine.installationId!, nonce: crypto.randomUUID(),
                });
                const run = await runFailingTestWithRecorder({ serverHttpBaseUrl,
                    token: credential.authorization.slice('Bearer '.length), bytes, accountId: owner.id, runId,
                    machineId: machine.id, createPublisherHeader, askForOpen: authKind === 'composed-ask',
                });
                expect(run.result).toMatchObject({ state: 'failed' });
                expect(run.records).toEqual(expect.arrayContaining([
                    expect.objectContaining({ blockId: 'open', lifecycle: 'completed' }),
                    expect.objectContaining({ blockId: 'check', lifecycle: 'failed', reason: 'test_failed' }),
                ]));
            } else {
                const before = await readAnnouncements();
                const saved = await upload(credential);
                expect(saved.statusCode, saved.body).toBe(200);
                // The Run had ended already: without this, whoever watches "Saving the recording" would wait for good.
                const announced = await readAnnouncements();
                for (const reader of [owner.id, viewer.id]) expect(announced[reader] ?? 0).toBeGreaterThan(before[reader] ?? 0);
                if (authKind === 'requester') {
                    vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', '1');
                    try {
                        const replayed = await upload(credential);
                        expect(replayed.statusCode, replayed.body).toBe(200);
                        expect(replayed.json()).toEqual({ saved: true });
                        expect(await readAnnouncements()).toEqual(announced);
                        expect(await db.workflowRunFile.count({ where: { runId } })).toBe(1);
                    } finally {
                        vi.unstubAllEnvs();
                    }
                }
            }
            const receipt = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                headers: await bearer(owner.id), payload: { operation: 'invocations.get', runId, invocationId } });
            let downloadableId: string = fileId;
            if (usesRecorder) {
                const envelope = parseWorkflowStoredContentEnvelopeV1(receipt.json().invocation.filmEnvelope);
                if (!envelope) throw new Error('Film receipt missing');
                const opened = openWorkflowInvocationFilmStoredEnvelopeV1({
                    mode: 'plain', envelope,
                    binding: { v: 1, purpose: 'invocation_film', accountId: owner.id, runId, recordId: invocationId },
                });
                expect(opened, JSON.stringify(opened)).toMatchObject({ kind: 'available', content: { status: 'kept' } });
                if (opened.kind !== 'available' || opened.content.status !== 'kept') throw new Error('Film could not be opened');
                downloadableId = opened.content.download.blobId;
            } else {
                expect(receipt.json()).toMatchObject({ invocation: { filmEnvelope } });
            }
            const downloaded = await app.inject({ method: 'GET', url: `/v3/workflow-runs/${runId}/files/${downloadableId}`,
                headers: await bearer(viewer.id) });
            expect(downloaded.statusCode, downloaded.body).toBe(200);
            expect(downloaded.rawPayload).toEqual(bytes);
            const run = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
            expect(run).toMatchObject({ state: 'failed', attempt: 1 });
            if (filmFixture) {
                const { takeWorkflowTestStill } = await import('../../../../cli/src/daemon/workflows/workflowRunFilms');
                const directory = await mkdtemp(join(tmpdir(), 'happier-reopened-workflow-film-'));
                try {
                    const path = join(directory, 'film.mp4');
                    await writeFile(path, downloaded.rawPayload);
                    const last = await takeWorkflowTestStill({ failedAtMs: 6_000, capture: Promise.resolve({
                        kind: 'captured', recordingId: 'film', originMs: 0, path, mime: 'video/mp4',
                        chapters: [], discard: async () => {},
                    }) });
                    expect(last && await filmFixture.readPictureColour(last)).toBe('blue');
                } finally { await rm(directory, { recursive: true, force: true }); }

                await expect(deleteWorkflowRun({ accountId: owner.id, runId, expectedRevision: run.revision }))
                    .resolves.toMatchObject({ deleted: true });
                expect(await db.workflowRunFile.count({ where: { runId } })).toBe(0);
                const reopened = await app.inject({ method: 'GET', url: `/v3/workflow-runs/${runId}/files/${downloadableId}`,
                    headers: await bearer(viewer.id) });
                expect(reopened.statusCode, reopened.body).toBe(404);
            }
        }, { authentication: 'real' });
    });

    it("downloads a Run file for a viewer on another Account only while their Run access is present", async () => {
        const f = await fixture();
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const fileId = crypto.randomUUID();
        const storageKey = ['private', 'workflow-runs', f.runId, fileId].join('/');
        const bytes = Buffer.from([7, 11, 13]);
        const content = preparePrivateBinaryContent(['workflow-run-file', f.owner.id, f.runId, fileId],
            { t: 'plain', v: bytes.toString('base64') });
        await writePrivateFile(storageKey, content.stored);
        await db.workflowRunFile.create({ data: { id: fileId, runId: f.runId, storageKey, encryptionMode: 'plain',
            storedSizeBytes: BigInt(content.sizeBytes) } });
        const [viewerToken, outsiderToken] = await Promise.all([f.viewer, outsider].map(account => auth.createToken(
            account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } })));
        expect(f.viewer.id).not.toBe(f.machine.accountId);
        await withAuthenticatedTestApp(registerWorkflowRunStorageRoutes, async app => {
            const download = (token: string) => app.inject({ method: "GET",
                url: `/v3/workflow-runs/${f.runId}/files/${fileId}`,
                headers: { authorization: `Bearer ${token}` } });
            const allowed = await download(viewerToken);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.rawPayload).toEqual(bytes);
            expect((await download(outsiderToken)).statusCode).toBe(404);
            await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: "suspended" } });
            const withdrawn = await download(viewerToken);
            expect(withdrawn.statusCode).toBe(404);
            expect(withdrawn.json()).toEqual({ error: "run_not_found" });
        }, { authentication: "real" });
    });

    it("a Team viewer reads owner-bound content, cannot control it, and immediately loses visibility when membership is removed", async () => {
        const f = await fixture();
        const read = await getWorkflowRun({ accountId: f.viewer.id, runId: f.runId });
        expect(read.run.ownerAccountId).toBe(f.owner.id);
        expect(read.run.visibleTeamId).toBe(f.team.id);
        expect(read.keyCensus).toMatchObject({ ownerAccountId: f.owner.id, encryptionMode: "plain", access: "view" });
        expect(read.acceptedEnvelope).toBeTruthy();
        await expect(pauseWorkflowRun({ accountId: f.viewer.id, runId: f.runId, expectedRevision: 0 })).rejects.toMatchObject({ code: "run_access_denied" });
        await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: "suspended" } });
        await expect(getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).rejects.toMatchObject({ code: "run_not_found" });
    });

    it('tells a Team viewer why a Run waits for a cloud computer, but not on which preset', async () => {
        const f = await fixture();
        await db.automationRunAssignment.deleteMany({ where: { runId: f.runId } });
        await db.automationRun.update({ where: { id: f.runId }, data: { admittedPresetPlacement: { kind: 'hosted', homeId: 'home', presetId: 'preset-of-owner', templateVersion: 1 } } });
        expect(await inTx(tx => setQueuedWorkflowRunWaitInTx(tx, { accountId: f.owner.id, runId: f.runId, revision: 0, errorCode: 'preset_limit_reached' }))).toBe(true);
        for (const accountId of [f.owner.id, f.viewer.id]) {
            const { runs } = await listWorkflowRuns({ accountId, pageByteLimit: 64_000 });
            expect(runs).toMatchObject([{ id: f.runId, state: 'queued', errorCode: 'preset_limit_reached', failureUnseen: false, attentionRequired: false }]);
            expect(JSON.stringify([runs, await getWorkflowRun({ accountId, runId: f.runId })])).not.toContain('preset-of-owner');
        }
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await expect(getWorkflowRun({ accountId: outsider.id, runId: f.runId })).rejects.toMatchObject({ code: 'run_not_found' });
    });

    it("uses native Team ownership as the exact frozen source audience without a self-grant", async () => {
        const f = await fixture(false, undefined, "team");
        const audience = await inTx(tx => resolveWorkflowRunAdmissionVisibilityInTx(tx, {
            actorAccountId: f.owner.id, sourceArtifactId: f.artifact.id, visibleTeamId: f.team.id,
        }));
        expect(audience).toBe(f.team.id);
        expect(await getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).toMatchObject({
            run: { id: f.runId, ownerAccountId: f.owner.id, visibleTeamId: f.team.id },
            keyCensus: { ownerAccountId: f.owner.id, access: "view" },
        });
        expect((await listWorkflowRuns({ accountId: f.viewer.id, pageByteLimit: 1_000_000 })).runs.map(run => run.id)).toEqual([f.runId]);
        expect((await listWorkflowRuns({ accountId: f.viewer.id, sourceArtifactId: f.artifact.id, pageByteLimit: 1_000_000 })).runs.map(run => run.id))
            .toEqual([f.runId]);
        expect(await inTx(tx => resolveWorkflowRunRecipientAccountIdsInTx(tx, f.runId))).toEqual(expect.arrayContaining([f.owner.id, f.viewer.id]));

        const unrelatedTeam = await db.team.create({ data: { name: "Unrelated audience" } });
        await db.teamMembership.create({ data: { teamId: unrelatedTeam.id, accountId: f.viewer.id, role: "member" } });
        await expect(inTx(tx => resolveWorkflowRunAdmissionVisibilityInTx(tx, {
            actorAccountId: f.viewer.id, sourceArtifactId: f.artifact.id, visibleTeamId: unrelatedTeam.id,
        }))).rejects.toMatchObject({ code: "visible_team_not_granted" });

        await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: "suspended" } });
        await expect(getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).rejects.toMatchObject({ code: "run_not_found" });
        expect((await listWorkflowRuns({ accountId: f.viewer.id, pageByteLimit: 1_000_000 })).runs).toEqual([]);
        expect(await inTx(tx => resolveWorkflowRunRecipientAccountIdsInTx(tx, f.runId))).toEqual([f.owner.id]);

        await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: "active" } });
        await db.team.update({ where: { id: f.team.id }, data: {
            authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "email_password" }] },
        } });
        await db.accountIdentity.create({ data: { accountId: f.viewer.id, provider: "email", providerUserId: "native-workflow-viewer@example.test", profile: {} } });
        await db.accountPasswordCredential.create({ data: { accountId: f.viewer.id, credential: {
            v: 1, kind: "password_verifier", kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("native workflow test factor")) },
        } } });
        vi.stubEnv("HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        try {
            await withAuthenticatedTestApp(app => {
                registerWorkflowRunStorageRoutes(app);
                // Home answers the same reads for the CLI and MCP from its own Action owner.
                for (const [actionId, input] of [["workflow.run.list", { sourceArtifactId: f.artifact.id }],
                    ["workflow.run.summaries", { sourceArtifactIds: [f.artifact.id], recent: 1 }]] as const) {
                    app.post(`/home/${actionId}`, { preHandler: app.authenticate }, request => {
                        const homeRead = resolveHomeAccountRead(actionId);
                        if (!homeRead) throw new Error(`Home has no read for ${actionId}`);
                        return executeHomeAccountRead(homeRead, input, request, { context: {}, encryptionMode: "plain" },
                            new AbortController().signal, app);
                    });
                }
            }, async app => {
                const authenticationEvidence = [{ kind: "home_method", methodId: "email_password" }] as const;
                const read = (payload: object, qualifies: boolean) => app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", payload,
                    headers: { "x-test-user-id": f.viewer.id, ...(qualifies ? { "x-test-authentication-evidence":
                        JSON.stringify(authenticationEvidence) } : {}) } });
                const get = { operation: "get", runId: f.runId };
                const list = { operation: "list", request: { sourceArtifactId: f.artifact.id }, pageByteLimit: 1_000_000 };
                expect((await read(get, true)).json()).toMatchObject({ run: { id: f.runId, ownerAccountId: f.owner.id } });
                expect((await read(list, true)).json()).toMatchObject({ runs: [{ id: f.runId }] });
                const readHome = async (url: string, qualifies: boolean) => (await app.inject({ method: "POST", url,
                    headers: { "x-test-user-id": f.viewer.id, ...(qualifies ? { "x-test-authentication-evidence":
                        JSON.stringify(authenticationEvidence) } : {}) } })).body;
                for (const url of ["/home/workflow.run.list", "/home/workflow.run.summaries"]) {
                    expect(await readHome(url, true), url).toContain(f.runId);
                    expect(await readHome(url, false), url).not.toContain(f.runId);
                }
                const source = { kind: "workflow_run", runId: f.runId } as const;
                const credential = createPresentUserSessionAccessAuthentication({ authenticationEvidence });
                expect(await inTx(tx => canReadFollowSourceInTx(tx, { accountId: f.viewer.id, source, authentication: credential }))).toBe(true);
                expect((await inTx(tx => canReadFollowSourcesInTx(tx, { accountId: f.viewer.id, sources: [source], authentication: credential }))).size).toBe(1);
                const pause = { operation: "pause", runId: f.runId, expectedRevision: 0 };
                const restrictedViewer = await read(pause, true);
                expect(restrictedViewer.statusCode).toBe(403);
                expect(restrictedViewer.json()).toEqual({ error: "run_access_denied" });
                const unqualifiedCaller = await read(pause, false);
                expect(unqualifiedCaller.statusCode).toBe(404);
                expect(unqualifiedCaller.json()).toEqual({ error: "run_not_found" });
                expect((await read(get, false)).statusCode).toBe(404);
                expect((await read(list, false)).json()).toMatchObject({ runs: [] });

                await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: f.artifact.id,
                    accountId: f.viewer.id, accessLevel: 'view', createdByAccountId: f.owner.id } });
                const unqualified = createPresentUserSessionAccessAuthentication();
                expect(await inTx(tx => canReadFollowSourceInTx(tx, { accountId: f.viewer.id, source, authentication: unqualified }))).toBe(false);
                expect((await inTx(tx => canReadFollowSourcesInTx(tx, { accountId: f.viewer.id, sources: [source], authentication: unqualified }))).size).toBe(0);
                expect((await read(get, false)).statusCode).toBe(404);
                expect((await read(list, false)).json()).toMatchObject({ runs: [] });
            });
        } finally { vi.unstubAllEnvs(); }
    });

    it("projects attention membership through real HTTP and Protocol without private content, preserving locked Team rows and revocation", async () => {
        const f = await fixture();
        const automation = await db.automation.create({ data: { accountId: f.owner.id, name: "Public trigger status", targetType: null, templateCiphertext: "{}" } });
        await db.automationRun.update({ where: { id: f.runId }, data: { state: "failed", startedAt: new Date(), originKind: "automation",
            automationId: automation.id, causeKind: "manual", causeOccurredAt: new Date() } });
        // Shared failure history and holds require a caller who can act before they reach attention membership.
        await db.workflowRunInvocation.create({ data: { id: crypto.randomUUID(), runId: f.runId, sequence: 0n,
            memberOrdinal: 0n, lifecycle: 'waiting_for_review', contentEnvelope: 'private-unopened' } });
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const storage = { execute: async (operation: Readonly<Record<string, unknown>>) => {
                const response = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": f.viewer.id }, payload: operation });
                expect(response.statusCode, response.body).toBe(200);
                // The HTTP boundary is untyped; the real Protocol consumer validates its producer's result below.
                const page: Awaited<ReturnType<typeof listWorkflowRuns>> = response.json();
                return page;
            } };
            const request = { attention: "required" as const, projection: "membership" as const };
            expect(await storage.execute({ operation: "list", request, pageByteLimit: 1_000_000 }))
                .toMatchObject({ projection: "membership", runs: [] });
            await db.artifactGrant.updateMany({ where: { principalKind: 'team', artifactId: f.artifact.id, teamId: f.team.id },
                data: { accessLevel: 'edit' } });
            const raw = await storage.execute({ operation: "list", request, pageByteLimit: 1_000_000 });
            expect(raw).toMatchObject({ projection: "membership", runs: [{ id: f.runId, attentionRequired: true }],
                acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, rootProgressByRunId: {}, heldProgressByRunId: {} });
            for (const sidecar of [raw.acceptedEnvelopesByRunId, raw.keyCensusByRunId, raw.rootProgressByRunId, raw.heldProgressByRunId]) {
                expect(sidecar).toEqual({});
            }
            const owner = createWorkflowAccountRunActionOwner({
                resolveAccountId: async () => f.viewer.id, storage,
                definitions: { get: async () => { throw new Error("membership_does_not_read_definitions"); } },
                resolveEncryption: async () => { throw new Error("membership_does_not_open_private_content"); },
                resolveRunReportPolicy: async () => ({ preset: "important" }),
                normalizeAbsolutePath: directory => directory.startsWith("/") ? directory : null,
                randomBytes: () => { throw new Error("membership_does_not_prepare_keys"); },
            });
            expect(WorkflowRunListResultV1Schema.parse(await owner.execute({ actionId: "workflow.run.list",
                input: request, context: {} }))).toMatchObject({ projection: "membership", runs: [{ id: f.runId }], metadataByRunId: {} });
            const statusRequest = { automationIds: [automation.id] };
            const expectedStatus = { automationSummaries: [{ automationId: automation.id, lastRun: expect.objectContaining({
                id: f.runId, state: "failed", workflowCustodyState: "pending", attentionRequired: true,
            }) }], remainingAutomationIds: [] };
            expect(await owner.execute({ actionId: "workflow.run.summaries", input: statusRequest, context: {} })).toEqual(expectedStatus);
            const full = await storage.execute({ operation: "list", request: { attention: "required" }, pageByteLimit: 1_000_000 });
            expect(full).not.toHaveProperty("projection");
            expect(full.acceptedEnvelopesByRunId).toEqual({});
            expect(raw.runs).toEqual(full.runs);
            const fullBytes = Buffer.byteLength(JSON.stringify(full), "utf8");
            const membershipBytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
            expect(membershipBytes).toBeLessThan(fullBytes);
            console.info("PERF-C10-membership", JSON.stringify({ fullBytes, membershipBytes,
                acceptedSidecarBytes: Buffer.byteLength(JSON.stringify(full.acceptedEnvelopesByRunId), "utf8"),
                keySidecarBytes: Buffer.byteLength(JSON.stringify(full.keyCensusByRunId), "utf8"),
                rootSidecarBytes: Buffer.byteLength(JSON.stringify(full.rootProgressByRunId), "utf8"),
                heldSidecarBytes: Buffer.byteLength(JSON.stringify(full.heldProgressByRunId), "utf8") }));
            for (const invalid of [{ projection: "unknown" }, { ...request, targetSessionId: "" },
                { ...request, originDiscussionId: "" }, { ...request, underSessionId: "" },
                { ...request, invocationProvenance: [{ runId: f.runId }] }]) {
                const response = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": f.viewer.id }, payload: { operation: "list", request: invalid, pageByteLimit: 1_000_000 } });
                expect(response.statusCode).toBe(400);
            }
            await db.account.update({ where: { id: f.owner.id }, data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding() } });
            const locked = WorkflowRunListResultV1Schema.parse(await owner.execute({ actionId: "workflow.run.list", input: request, context: {} }));
            expect(locked.runs.map(run => run.id)).toEqual([f.runId]);
            expect(locked.metadataByRunId).toEqual({});
            const lockedFull = await storage.execute({ operation: "list", request: { attention: "required" }, pageByteLimit: 1_000_000 });
            expect(lockedFull.runs).toEqual(raw.runs);
            expect(lockedFull.keyCensusByRunId[f.runId].callerDataEncryptionKey).toBeNull();
            expect(lockedFull.acceptedEnvelopesByRunId).toEqual({});
            expect(await owner.execute({ actionId: "workflow.run.summaries", input: statusRequest, context: {} })).toEqual(expectedStatus);
            await db.artifactGrant.deleteMany({ where: { principalKind: 'team', artifactId: f.artifact.id, teamId: f.team.id } });
            expect(await owner.execute({ actionId: "workflow.run.list", input: request, context: {} }))
                .toMatchObject({ projection: "membership", runs: [], metadataByRunId: {} });
            expect(await owner.execute({ actionId: "workflow.run.summaries", input: statusRequest, context: {} })).toEqual({
                automationSummaries: [{ automationId: automation.id, lastRun: null }], remainingAutomationIds: [],
            });
        });
    });

    it("grants identical live Team authority reads across a Run page and rechecks them on the next invocation", async () => {
        const f = await fixture();
        const runIds = [f.runId, ...Array.from({ length: 128 }, () => crypto.randomUUID())];
        await db.automationRun.createMany({ data: runIds.slice(1).map(id => ({
            id, accountId: f.owner.id, linkedAccountId: f.owner.id, sourceArtifactId: f.artifact.id, visibleTeamId: f.team.id,
            originKind: "direct", causeKind: null, state: "queued", scheduledAt: new Date(), dueAt: new Date(),
            workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: f.acceptedEnvelope,
        })) });
        // Observe real provider IO without depending on diagnostic log levels.
        const reads: string[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model && ["TeamMembership", "Artifact", "ArtifactGrant", "TeamGroupMembership"].includes(request.model)
                && request.action.startsWith("find")) reads.push(`${request.model}.${request.action}`);
        } });
        const authorityReads = () => [...reads].sort();
        try {
            const single = await inTx(tx => readWorkflowRunKeyProjectionsInTx(tx, { actorAccountId: f.viewer.id, runIds: [f.runId] }));
            const singleReads = authorityReads();
            expect(singleReads.length).toBeGreaterThan(0);
            reads.length = 0;
            const page = await inTx(tx => readWorkflowRunKeyProjectionsInTx(tx, { actorAccountId: f.viewer.id, runIds }));
            expect(new Set(page.keys())).toEqual(new Set(runIds));
            for (const runId of runIds) expect(page.get(runId)).toEqual({ ...single.get(f.runId), runId });
            const pageReads = authorityReads();
            expect({ singleAuthorityReads: singleReads.length, pageAuthorityReads: pageReads.length })
                .toEqual({ singleAuthorityReads: singleReads.length, pageAuthorityReads: singleReads.length });
            expect(pageReads).toEqual(singleReads);
            await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: "suspended" } });
            await expect(inTx(tx => readWorkflowRunKeyProjectionsInTx(tx, { actorAccountId: f.viewer.id, runIds })))
                .rejects.toMatchObject({ code: "run_not_found" });
        } finally { stop(); }
    });

    it("keeps distinct Run owners, sources and frozen Teams separate in the same key batch", async () => {
        const f = await fixture();
        const late = await db.account.create({ data: { encryptionMode: "plain" } });
        const otherTeam = await db.team.create({ data: { name: "Another frozen audience" } });
        await db.teamMembership.createMany({ data: [f.viewer.id, late.id].map(accountId => ({
            teamId: otherTeam.id, accountId, role: "member",
        })) });
        await db.artifactGrant.create({ data: { principalKind: 'team' as const, artifactId: f.artifact.id, teamId: otherTeam.id,
            accessLevel: "view", createdByAccountId: f.owner.id } });
        const otherSource = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: f.owner.id,
            header: f.artifact.header, body: f.artifact.body, dataEncryptionKey: f.artifact.dataEncryptionKey } });
        const otherOwnerRunId = crypto.randomUUID();
        const otherTeamRunId = crypto.randomUUID();
        const otherSourceRunId = crypto.randomUUID();
        await db.automationRun.createMany({ data: [
            { id: otherOwnerRunId, accountId: f.viewer.id, sourceArtifactId: f.artifact.id, visibleTeamId: f.team.id },
            { id: otherTeamRunId, accountId: f.owner.id, sourceArtifactId: f.artifact.id, visibleTeamId: otherTeam.id },
            { id: otherSourceRunId, accountId: f.owner.id, sourceArtifactId: otherSource.id, visibleTeamId: f.team.id },
        ].map(row => ({ ...row, linkedAccountId: row.accountId, originKind: "direct", causeKind: null, state: "queued", scheduledAt: new Date(),
            dueAt: new Date(), workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: f.acceptedEnvelope })) });
        const read = (runIds: string[]) => inTx(tx => readWorkflowRunKeyProjectionsInTx(tx, { actorAccountId: f.viewer.id, runIds }));
        const page = await read([f.runId, otherOwnerRunId, otherTeamRunId]);
        expect(page.get(f.runId)).toMatchObject({ ownerAccountId: f.owner.id, access: "view", visibleTeamId: f.team.id });
        expect(page.get(f.runId)?.recipients.map(row => row.recipientAccountId).sort()).toEqual([f.owner.id, f.viewer.id].sort());
        expect(page.get(otherOwnerRunId)).toMatchObject({ ownerAccountId: f.viewer.id, access: "owner" });
        expect(page.get(otherOwnerRunId)?.recipients.map(row => row.recipientAccountId)).toEqual([f.viewer.id]);
        expect(page.get(otherTeamRunId)?.recipients.map(row => row.recipientAccountId).sort())
            .toEqual([f.owner.id, f.viewer.id, late.id].sort());
        await expect(read([f.runId, otherSourceRunId])).rejects.toMatchObject({ code: "run_not_found" });
        await db.automationRun.update({ where: { id: otherTeamRunId }, data: { visibleTeamId: null } });
        await expect(read([f.runId, otherTeamRunId])).rejects.toMatchObject({ code: "run_not_found" });
        await db.automationRun.delete({ where: { id: otherOwnerRunId } });
        await expect(read([f.runId, otherOwnerRunId])).rejects.toMatchObject({ code: "run_not_found" });
    });

    it("removing the frozen Team grant revokes a Team Run even when the caller retains a personal document grant", async () => {
        const f = await fixture();
        await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: f.artifact.id, accountId: f.viewer.id,
            accessLevel: "edit", createdByAccountId: f.owner.id } });
        const otherTeam = await db.team.create({ data: { name: "Another workflow audience" } });
        await db.teamMembership.create({ data: { teamId: otherTeam.id, accountId: f.viewer.id, role: "member" } });
        await db.artifactGrant.create({ data: { principalKind: 'team' as const, artifactId: f.artifact.id, teamId: otherTeam.id,
            accessLevel: "edit", createdByAccountId: f.owner.id } });
        expect((await getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).keyCensus.access).toBe("edit");
        await db.artifactGrant.deleteMany({ where: { principalKind: 'team', artifactId: f.artifact.id, teamId: f.team.id } });
        await expect(getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).rejects.toMatchObject({ code: "run_not_found" });
        expect((await listWorkflowRuns({ accountId: f.viewer.id, sourceArtifactId: f.artifact.id,
            pageByteLimit: 1_000_000 })).runs).toEqual([]);
        expect((await summarizeWorkflowRuns({ accountId: f.viewer.id, sourceArtifactIds: [f.artifact.id],
            recent: 5, pageByteLimit: 1_000_000 })).summaries).toEqual([{ sourceArtifactId: f.artifact.id,
                lastRun: null, recent: [], needsYouCount: 0, needsYouRunId: null }]);
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const census = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                headers: { "x-test-user-id": f.owner.id }, payload: { operation: "run-key.census", runId: f.runId } });
            expect(census.statusCode).toBe(200);
            expect(census.json().recipients.map((row: { recipientAccountId: string }) => row.recipientAccountId)).toEqual([f.owner.id]);
        });
    });

    it("personal workflow grants cannot reveal starter-private Runs", async () => {
        const f = await fixture();
        await db.automationRun.update({ where: { id: f.runId }, data: { visibleTeamId: null } });
        await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: f.artifact.id, accountId: f.viewer.id,
            accessLevel: "edit", createdByAccountId: f.owner.id } });
        await expect(getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).rejects.toMatchObject({ code: "run_not_found" });
        for (const filter of [{}, { sourceArtifactId: f.artifact.id }, { runIds: [f.runId] }]) {
            expect((await listWorkflowRuns({ accountId: f.viewer.id, ...filter, pageByteLimit: 1_000_000 })).runs).toEqual([]);
        }
    });

    it('lists review holds in Inbox membership only for callers who can answer', async () => {
        const { owner, viewer, artifact, team, runId } = await fixture();
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outside = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { accountId: editor.id, teamId: team.id, role: 'member' } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: artifact.id,
            accountId: editor.id, accessLevel: 'edit', createdByAccountId: owner.id } });
        await db.automationRun.update({ where: { id: runId }, data: { state: 'waiting_for_review' } });
        await db.workflowRunInvocation.create({ data: {
            id: crypto.randomUUID(), runId, sequence: 1n, memberOrdinal: 0n,
            lifecycle: 'waiting_for_review', contentEnvelope: 'unopened',
        } });

        for (const [account, canRead, canEdit] of [[owner, true, true], [viewer, true, false],
            [editor, true, true], [outside, false, false]] as const) {
            const query = { accountId: account.id, projection: 'membership', runIds: [runId], pageByteLimit: 64_000 } as const;
            expect((await listWorkflowRuns(query)).runs.map(run => run.id)).toEqual(canRead ? [runId] : []);
            const attention = await listWorkflowRuns({ ...query, attention: 'required' });
            expect.soft(attention.runs.map(run => run.id)).toEqual(canEdit ? [runId] : []);
        }
        // The rail's personal attention window uses the same predicate before paging.
        const attention = await listWorkflowRuns({ accountId: viewer.id, projection: 'membership',
            attention: 'required', limit: 1, pageByteLimit: 64_000 });
        expect(attention.runs.some(run => run.id === runId)).toBe(false);
    });

    it('summarizes review waits for each reader across saved Workflows', async () => {
        const { owner, viewer, artifact, team, runId } = await fixture();
        const own = await fixture(false, undefined, 'account', viewer.id);
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outside = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { accountId: editor.id, teamId: team.id, role: 'member' } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: artifact.id,
            accountId: editor.id, accessLevel: 'edit', createdByAccountId: owner.id } });

        const startedAt = new Date();
        const additional: Array<Awaited<ReturnType<typeof fixture>>> = [];
        for (let index = 0; index < 18; index++) additional.push(await fixture(false, undefined, 'account', owner.id));
        await db.teamMembership.createMany({ data: additional.map(({ team }) => ({
            teamId: team.id, accountId: viewer.id, role: 'member',
        })) });
        await db.automationRun.updateMany({ where: { id: { in: [runId, own.runId, ...additional.map(extra => extra.runId)] } },
            data: { state: 'waiting_for_review', startedAt } });
        await db.workflowRunInvocation.createMany({ data: [runId, own.runId, ...additional.map(extra => extra.runId)].map(id => ({
            id: crypto.randomUUID(), runId: id, sequence: 1n, memberOrdinal: 0n,
            lifecycle: 'waiting_for_review', contentEnvelope: 'unopened',
        })) });

        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const post = (accountId: string, request: Record<string, unknown>) => app.inject({ method: 'POST',
                url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers: { 'x-test-user-id': accountId },
                payload: { operation: 'summaries', request, pageByteLimit: 64_000 } });
            const read = async (accountId: string, sourceArtifactIds: string[], combined: boolean) => {
                const selection = { sourceArtifactIds, recent: 1 };
                const response = await post(accountId, combined ? { ...selection, automationIds: [] } : selection);
                expect(response.statusCode, response.body).toBe(200);
                const schema = combined ? WorkflowRunCombinedSummariesResultV1Schema : WorkflowRunSourceSummariesResultV1Schema;
                const result = schema.parse(response.json());
                expect(result.remainingSourceArtifactIds).toEqual([]);
                return result.summaries;
            };
            const firstTwo = [artifact.id, own.artifact.id];
            const all = [...firstTwo, ...additional.map(extra => extra.artifact.id)];
            const countStatements = async (sourceArtifactIds: string[], combined: boolean) => {
                const params = { accountId: viewer.id, sourceArtifactIds, recent: 1, pageByteLimit: 64_000 };
                const { summary } = await captureSqlTelemetry(() =>
                    summarizeWorkflowRuns(combined ? { ...params, automationIds: [] } : params));
                return summary?.sqlCount ?? 0;
            };
            // Warm the service before comparing steady-state SQL cost.
            await countStatements(firstTwo, false);
            for (const combined of [false, true]) {
                const two = await read(viewer.id, firstTwo, combined);
                const twenty = await read(viewer.id, all, combined);
                const atTwo = await countStatements(firstTwo, combined);
                const atTwenty = await countStatements(all, combined);
                console.info('Review summary statements', { combined, two: atTwo, twenty: atTwenty });
                expect.soft(atTwo).toBeGreaterThan(0);
                expect.soft(atTwenty).toEqual(atTwo);
                expect(twenty.slice(0, 2)).toEqual(two);
                expect(twenty.slice(2).map(summary => summary.lastRun?.runId)).toEqual(additional.map(extra => extra.runId));
                expect.soft(twenty.slice(2).map(summary => summary.needsYouCount)).toEqual(additional.map(() => 0));

                const cases = [[owner, 'owner', true], [viewer, 'view', false], [editor, 'edit', true], [outside, null, false]] as const;
                for (const [account, access, canEdit] of cases) {
                    const [shared, personal] = account === viewer ? two : await read(account.id, firstTwo, combined);
                    if (access === null) {
                        await expect(getWorkflowRun({ accountId: account.id, runId })).rejects.toMatchObject({ code: 'run_not_found' });
                        expect(shared).toMatchObject({ lastRun: null, recent: [], needsYouCount: 0, needsYouRunId: null });
                    } else {
                        const exact = await getWorkflowRun({ accountId: account.id, runId });
                        expect(exact.keyCensus.access).toBe(access);
                        expect(shared?.lastRun).toMatchObject({ runId, state: 'waiting_for_review', canEdit });
                        expect.soft(shared).toMatchObject({ needsYouCount: Number(canEdit), needsYouRunId: canEdit ? runId : null,
                            recent: [{ runId, attentionRequired: canEdit, invocationAttentionRequired: true }] });
                    }
                    expect(personal).toMatchObject(account === viewer
                        ? { lastRun: { runId: own.runId, state: 'waiting_for_review', canEdit: true },
                            needsYouCount: 1, needsYouRunId: own.runId }
                        : { lastRun: null, recent: [], needsYouCount: 0, needsYouRunId: null });
                }
            }
        });
    });

    it("summarizes the last visible successful Run beyond the recent failures", async () => {
        const f = await fixture();
        const startedAt = new Date("2026-10-23T10:00:00.000Z");
        const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "final_result", accountId: f.owner.id, runId: f.runId },
            finalResult: {
                kind: "happier.workflow-final-result.v1",
                result: { kind: "text", value: "Completed result" },
                producerInvocation: { recordId: "workflow-final-producer" },
            },
        }));
        await db.automationRun.update({ where: { id: f.runId }, data: {
            visibleTeamId: null, state: "succeeded", workflowCustodyState: "settled",
            createdAt: startedAt, startedAt, finishedAt: startedAt, resultEnvelope,
        } });
        const recent = 8;
        const failures = Array.from({ length: recent }, (_, index) => {
            const at = new Date(startedAt.getTime() + (index + 1) * 1000);
            return { id: crypto.randomUUID(), accountId: f.owner.id, linkedAccountId: f.owner.id,
                sourceArtifactId: f.artifact.id, visibleTeamId: f.team.id, causeKind: null, originKind: "direct" as const,
                state: "failed" as const, workflowCustodyState: "settled" as const, workflowAcceptedSnapshotEnvelope: f.acceptedEnvelope,
                scheduledAt: at, dueAt: at, createdAt: at, startedAt: at, finishedAt: at };
        });
        await db.automationRun.createMany({ data: failures });

        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const read = async (accountId: string) => {
                const response = await app.inject({ method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    headers: { "x-test-user-id": accountId },
                    payload: { operation: "summaries", request: { sourceArtifactIds: [f.artifact.id], recent }, pageByteLimit: 64_000 } });
                expect(response.statusCode, response.body).toBe(200);
                const page = WorkflowRunSourceSummariesResultV1Schema.parse(response.json());
                expect(page.remainingSourceArtifactIds).toEqual([]);
                const [summary] = page.summaries;
                expect(summary?.lastRun).toMatchObject({ runId: failures.at(-1)?.id, state: "failed" });
                expect(summary?.recent.map(run => run.runId)).toEqual(failures.map(run => run.id).reverse());
                return summary;
            };
            const owner = await read(f.owner.id);
            const viewer = await read(f.viewer.id);
            await expect(getWorkflowRun({ accountId: f.owner.id, runId: f.runId })).resolves.toMatchObject({ resultEnvelope });
            await expect(getWorkflowRun({ accountId: f.viewer.id, runId: f.runId })).rejects.toMatchObject({ code: "run_not_found" });
            expect(owner).toMatchObject({ lastSuccessfulRunId: f.runId });
            expect(viewer).not.toHaveProperty("lastSuccessfulRunId");
        });
    });

    it("selects several saved sources in one authorized Workflow Run storage request", async () => {
        const first = await fixture();
        const second = await fixture();
        const hidden = await fixture();
        await db.teamMembership.create({ data: { teamId: second.team.id, accountId: first.viewer.id, role: "member" } });
        const sourceArtifactIds = [first.artifact.id, second.artifact.id, first.artifact.id, hidden.artifact.id];
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const read = async (request: object) => await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                headers: { "x-test-user-id": first.viewer.id }, payload: { operation: "list", request, pageByteLimit: 1_000_000 } });
            const batch = await read({ sourceArtifactIds, projection: "membership" });
            expect(batch.statusCode).toBe(200);
            const parsePage = (body: { projection: unknown; runs: unknown; nextCursor?: unknown }) =>
                WorkflowRunListResultV1Schema.parse({ projection: body.projection, runs: body.runs,
                    nextCursor: body.nextCursor, metadataByRunId: {} });
            const page = parsePage(batch.json());
            expect(page.projection).toBe("membership");
            expect(page.runs.map(run => run.id).sort()).toEqual([first.runId, second.runId].sort());
            expect(page.nextCursor).toBeUndefined();

            const narrow = await read({ sourceArtifactIds, runIds: [second.runId], projection: "membership" });
            expect(narrow.statusCode).toBe(200);
            expect(parsePage(narrow.json()).runs.map(run => run.id)).toEqual([second.runId]);
            const head = await read({ sourceArtifactIds, projection: "membership", limit: 1 });
            expect(head.statusCode).toBe(200);
            const firstPage = parsePage(head.json());
            expect(firstPage.nextCursor).toEqual(expect.any(String));
            const tail = await read({ sourceArtifactIds: [...new Set(sourceArtifactIds)].reverse(),
                projection: "membership", cursor: firstPage.nextCursor });
            expect(tail.statusCode).toBe(200);
            expect([...firstPage.runs, ...parsePage(tail.json()).runs].map(run => run.id).sort())
                .toEqual([first.runId, second.runId].sort());
            const wrong = await read({ sourceArtifactIds: [first.artifact.id], projection: "membership", cursor: firstPage.nextCursor });
            expect(wrong.statusCode).toBe(422);
            expect(wrong.json()).toMatchObject({ error: "invalid_input" });
            const empty = await read({ sourceArtifactIds: [], projection: "membership" });
            expect(empty.statusCode).toBe(200);
            expect(parsePage(empty.json()).runs).toEqual([]);
        });
    });

    it("every Run list filter discovers the same accessible Team Runs and immediately honors revocation", async () => {
        const f = await fixture();
        const automation = await db.automation.create({ data: { accountId: f.owner.id, name: "Team trigger",
            targetType: null, templateCiphertext: "{}" } });
        await db.automationRun.update({ where: { id: f.runId }, data: { automationId: automation.id, originKind: "automation",
            causeKind: "manual", causeOccurredAt: new Date() } });
        const filters = [{}, { sourceArtifactId: f.artifact.id }, { runId: f.runId }, { runIds: [f.runId] },
            { automationId: automation.id }, { origin: "automation" as const }];
        for (const filter of filters) {
            const page = await listWorkflowRuns({ accountId: f.viewer.id, ...filter, pageByteLimit: 1_000_000 });
            expect(page.runs.map(run => run.id), JSON.stringify(filter)).toEqual([f.runId]);
            expect(WorkflowRunSummaryV1Schema.parse(page.runs[0]).ownerAccountId).toBe(f.owner.id);
        }
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            for (const request of filters) {
                const response = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                    headers: { "x-test-user-id": f.viewer.id }, payload: { operation: "list", request, pageByteLimit: 1_000_000 } });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ runs: [{ id: f.runId, ownerAccountId: f.owner.id }],
                    keyCensusByRunId: { [f.runId]: { ownerAccountId: f.owner.id, access: "view" } } });
            }
        });
        await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: "suspended" } });
        expect((await listWorkflowRuns({ accountId: f.viewer.id, runId: f.runId, pageByteLimit: 1_000_000 })).runs).toEqual([]);
        await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: "active" } });
        await db.artifactGrant.deleteMany({ where: { principalKind: 'team', artifactId: f.artifact.id, teamId: f.team.id } });
        for (const filter of filters) {
            expect((await listWorkflowRuns({ accountId: f.viewer.id, ...filter, pageByteLimit: 1_000_000 })).runs).toEqual([]);
        }
        expect((await getWorkflowRun({ accountId: f.owner.id, runId: f.runId })).run.ownerAccountId).toBe(f.owner.id);
    });

    it("reviewed inline admission auto-selects one granted Team, requires a choice among several, and refuses ungranted or private audiences", async () => {
        const f = await fixture();
        await db.teamMembership.create({ data: { teamId: f.team.id, accountId: f.owner.id, role: "member" } });
        await db.automationRun.delete({ where: { id: f.runId } });
        const input = { accountId: f.owner.id, runId: f.runId, origin: { kind: "direct" as const }, machineId: f.machine.id,
            sourceArtifactId: f.artifact.id, acceptedEnvelope: f.acceptedEnvelope,
            accountCurrentness: { mode: "plain" as const, version: f.owner.seq, contentKeyFingerprint: null } };
        const privateInput = { ...input, visibleTeamId: null };
        await expect(admitWorkflowRun(privateInput)).rejects.toMatchObject({ code: "visible_team_not_granted" });
        const ungrantedTeam = await db.team.create({ data: { name: "No workflow grant" } });
        await expect(admitWorkflowRun({ ...input, visibleTeamId: ungrantedTeam.id }))
            .rejects.toMatchObject({ code: "visible_team_not_granted" });
        expect(await db.automationRun.findUnique({ where: { id: f.runId } })).toBeNull();
        const admitted = await admitWorkflowRun(input);
        expect(admitted.run).toMatchObject({ visibleTeamId: f.team.id });
        const claim = { accountId: f.owner.id, workflowRunId: f.runId, installationId: f.machine.installationId! };
        await expect(resolveAssignedWorkflowRunCredentialContext(claim)).resolves.toEqual({
            ok: true, originSessionId: null, visibleTeamId: f.team.id,
        });
        await expect(resolveAssignedWorkflowRunCredentialContext({ ...claim, accountId: f.viewer.id })).resolves.toEqual({
            ok: false, code: 'run_not_found',
        });
        await db.automationRun.delete({ where: { id: f.runId } });
        const secondTeam = await db.team.create({ data: { name: "Second workflow audience" } });
        await db.teamMembership.create({ data: { teamId: secondTeam.id, accountId: f.owner.id, role: "member" } });
        await db.artifactGrant.create({ data: { principalKind: 'team' as const, artifactId: f.artifact.id, teamId: secondTeam.id,
            accessLevel: "view", createdByAccountId: f.owner.id } });
        input.accountCurrentness.version = (await db.account.findUniqueOrThrow({ where: { id: f.owner.id }, select: { seq: true } })).seq;
        await expect(admitWorkflowRun(input)).rejects.toMatchObject({ code: "visible_team_not_granted" });
        const chosen = { ...input, visibleTeamId: secondTeam.id };
        expect((await admitWorkflowRun(chosen)).run).toMatchObject({ visibleTeamId: secondTeam.id });
        expect((await admitWorkflowRun(input))).toMatchObject({ kind: "existing", run: { visibleTeamId: secondTeam.id } });
        expect((await admitWorkflowRun(chosen))).toMatchObject({ kind: "existing", run: { visibleTeamId: secondTeam.id } });
        await expect(admitWorkflowRun({ ...input, visibleTeamId: f.team.id })).rejects.toMatchObject({ code: "currentness_conflict" });
        expect(await db.workflowRunDataKeyEnvelope.count({ where: { runId: f.runId } })).toBe(0);

        await db.automationRun.delete({ where: { id: f.runId } });
        await db.team.update({ where: { id: secondTeam.id }, data: {
            authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "email_password" }] },
        } });
        input.accountCurrentness.version = (await db.account.findUniqueOrThrow({ where: { id: f.owner.id }, select: { seq: true } })).seq;
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app, {
            verifyPublisher: async () => ({ machineId: f.machine.id, installationId: f.machine.installationId!,
                requestNonce: crypto.randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000) }),
        }), async app => {
            const post = (payload: Record<string, unknown>) => app.inject({
                method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                headers: { "x-test-user-id": f.owner.id }, payload,
            });
            const census = { operation: "run-key.census", runId: f.runId, sourceArtifactId: f.artifact.id };
            const admission = { operation: "admit", publisherMachineId: f.machine.id, runId: input.runId,
                machineId: input.machineId, origin: input.origin, sourceArtifactId: input.sourceArtifactId,
                acceptedEnvelope: input.acceptedEnvelope, accountCurrentness: input.accountCurrentness };
            for (const payload of [census, admission]) {
                const omitted = await post(payload);
                expect(omitted.statusCode, omitted.body).toBe(403);
                expect(omitted.json()).toMatchObject({ error: "run_access_denied" });
                const restricted = await post({ ...payload, visibleTeamId: secondTeam.id });
                expect(restricted.statusCode, restricted.body).toBe(403);
                expect(restricted.json()).toMatchObject({ error: "run_access_denied" });
            }
            const eligible = await post({ ...census, visibleTeamId: f.team.id });
            expect.soft(eligible.statusCode, eligible.body).toBe(200);
            expect.soft(eligible.json()).toMatchObject({ visibleTeamId: f.team.id });
            const started = await post({ ...admission, visibleTeamId: f.team.id });
            expect(started.statusCode, started.body).toBe(200);
            expect(started.json()).toMatchObject({ kind: "created", run: { visibleTeamId: f.team.id } });
        });
    });

    it("admission refuses a forged non-member Team despite a direct Artifact grant", async () => {
        const f = await fixture();
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId: f.artifact.id, accountId: outsider.id,
            accessLevel: "view", createdByAccountId: f.owner.id } });
        await expect(inTx(tx => resolveWorkflowRunAdmissionVisibilityInTx(tx, {
            actorAccountId: outsider.id, sourceArtifactId: f.artifact.id, visibleTeamId: f.team.id,
        }))).rejects.toMatchObject({ code: "visible_team_not_granted" });
        expect(await inTx(tx => resolveWorkflowRunAdmissionVisibilityInTx(tx, {
            actorAccountId: outsider.id, sourceArtifactId: f.artifact.id,
        }))).toBeNull();
        expect(await inTx(tx => resolveWorkflowRunAdmissionVisibilityInTx(tx, {
            actorAccountId: f.viewer.id, sourceArtifactId: f.artifact.id,
        }))).toBe(f.team.id);
    });

    it("admission preserves the qualified credential of a member of a restricted Team", async () => {
        const f = await fixture();
        await db.team.update({ where: { id: f.team.id }, data: {
            authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "email_password" }] },
        } });
        await db.accountIdentity.create({ data: { accountId: f.viewer.id, provider: "email", providerUserId: "workflow-member@example.test", profile: {} } });
        await db.accountPasswordCredential.create({ data: { accountId: f.viewer.id, credential: {
            v: 1, kind: "password_verifier", kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("workflow test password factor")) },
        } } });
        const authentication = { env: {
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1", HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        }, authenticationAuthority: "present_user", authenticationEvidence: [{ kind: "home_method", methodId: "email_password" }] } satisfies TeamOperationAuthenticationContext;
        expect(await inTx(tx => readTeamSummaryForActorInTx(tx, { teamId: f.team.id, actorAccountId: f.viewer.id, authentication }))).toMatchObject({ ok: true });
        const input = { actorAccountId: f.viewer.id, sourceArtifactId: f.artifact.id, authentication };
        expect(await inTx(tx => resolveWorkflowRunAdmissionVisibilityInTx(tx, input))).toBe(f.team.id);
        await expect(inTx(tx => resolveWorkflowRunAdmissionVisibilityInTx(tx, { ...input,
            authentication: { ...authentication, authenticationEvidence: [] },
        }))).rejects.toMatchObject({ code: "run_access_denied" });
        // The member's own computer, connected with that sign-in, starts and reads it with no person present.
        const byComputer = (evidence: typeof authentication.authenticationEvidence) => inTx(tx => resolveWorkflowRunAdmissionVisibilityInTx(tx, { ...input,
            authentication: { ...authentication, authenticationAuthority: "account_automation", authenticationEvidence: evidence },
            artifactAuthentication: { env: authentication.env, authority: "account_automation", authenticationEvidence: evidence } }));
        expect(await byComputer(authentication.authenticationEvidence)).toBe(f.team.id);
        await expect(byComputer([])).rejects.toMatchObject({ code: "run_access_denied" });
        // The HTTP authentication boundary stamps these verified facts; no body field supplies them.
        for (const [name, value] of Object.entries(authentication.env)) vi.stubEnv(name, value);
        try {
            await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
                const payload = { operation: "run-key.census", runId: crypto.randomUUID(), sourceArtifactId: f.artifact.id, visibleTeamId: f.team.id };
                const qualified = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", payload,
                    headers: { "x-test-user-id": f.viewer.id, "x-test-authentication-evidence": JSON.stringify(authentication.authenticationEvidence) } });
                expect(qualified.statusCode).toBe(200);
                expect(qualified.json()).toMatchObject({ visibleTeamId: f.team.id, ownerAccountId: f.viewer.id });
                const unqualified = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", payload,
                    headers: { "x-test-user-id": f.viewer.id } });
                expect(unqualified.statusCode).toBe(403);
                expect(unqualified.json()).toEqual({ error: "run_access_denied" });
                // A policy the Home cannot judge refuses nobody for good: the Run is not admitted, and may be tried again.
                await db.team.update({ where: { id: f.team.id }, data: { authenticationPolicy: { v: 99 } } });
                const unjudged = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", payload,
                    headers: { "x-test-user-id": f.viewer.id, "x-test-authentication-evidence": JSON.stringify(authentication.authenticationEvidence) } });
                expect(unjudged.statusCode).toBe(422);
                expect(unjudged.json()).toEqual({ error: "content_unavailable" });
            });
        } finally { vi.unstubAllEnvs(); }
    });

    it("Automation snapshot rejoin preserves omitted or matching frozen Team choice and refuses another explicit Team", async () => {
        const f = await fixture();
        await db.teamMembership.create({ data: { teamId: f.team.id, accountId: f.owner.id, role: "member" } });
        await db.automationRun.delete({ where: { id: f.runId } });
        const otherTeam = await db.team.create({ data: { name: "Another trigger audience" } });
        await db.artifactGrant.create({ data: { principalKind: 'team' as const, artifactId: f.artifact.id, teamId: otherTeam.id,
            accessLevel: "view", createdByAccountId: f.owner.id } });
        const automation = await db.automation.create({ data: { accountId: f.owner.id, name: "Team workflow trigger",
            targetType: null, templateCiphertext: "{}" } });
        const definitionEnvelope = JSON.stringify({ t: "plain", v: { definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: "wait", id: "answer", document: { text: "Answer", references: [], attachments: [] }, result: { kind: "text" } },
        ] }, source: { definitionId: f.artifact.id, revision: "1" } } });
        await db.automationRun.create({ data: { id: f.runId, accountId: f.owner.id, linkedAccountId: f.owner.id, originKind: "automation",
            automationId: automation.id, state: "claimed", causeKind: "manual", causeOccurredAt: new Date(),
            scheduledAt: new Date(), dueAt: new Date(), claimedByMachineId: f.machine.id,
            executionInputEnvelope: definitionEnvelope, workflowCustodyState: "pending",
            assignments: { create: { machineId: f.machine.id, priority: 0 } } } });
        const request = { accountId: f.owner.id, runId: f.runId, automationId: automation.id, machineId: f.machine.id,
            expectedAttempt: 0, expectedRevision: 0, definitionEnvelope, acceptedEnvelope: f.acceptedEnvelope,
            sourceArtifactId: f.artifact.id, visibleTeamId: f.team.id,
            accountCurrentness: { mode: "plain" as const, version: f.owner.seq, contentKeyFingerprint: null } };
        expect(await resolveAutomationWorkflowAcceptedSnapshot(request)).toMatchObject({ disposition: "created",
            run: { visibleTeamId: f.team.id } });
        const { visibleTeamId, ...withoutTeam } = request;
        expect(await resolveAutomationWorkflowAcceptedSnapshot(withoutTeam)).toMatchObject({ disposition: "existing",
            run: { visibleTeamId } });
        expect(await resolveAutomationWorkflowAcceptedSnapshot(request)).toMatchObject({ disposition: "existing",
            run: { visibleTeamId } });
        await expect(resolveAutomationWorkflowAcceptedSnapshot({ ...request, visibleTeamId: otherTeam.id }))
            .rejects.toMatchObject({ code: "currentness_conflict" });
    });

    it('lets the installed custodian resolve only the source of the requester’s held Workflow Run', async () => {
        const f = await fixture();
        const installationId = f.machine.installationId!;
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const signIn = await db.accountSignIn.create({ data: { accountId: custodian.id, kind: 'terminal', method: 'approval' } });
        const keyPair = installationKeyPairFixture();
        await db.machine.update({ where: { id: f.machine.id }, data: { accountId: custodian.id, signInId: signIn.id,
            accessClass: 'restricted', installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        const serverIdentityId = await getOrCreateServerIdentityId();
        const token = await auth.createToken(custodian.id, { restrictedMachine: { v: 1, homeId: serverIdentityId,
            machineId: f.machine.id, installationId } }, { kind: 'restricted_machine', authority: 'account_automation',
            signIn: { existing: signIn.id } });
        const automation = await db.automation.create({ data: {
            accountId: f.owner.id, name: 'Scheduled Workflow', templateVersion: 1, templateCiphertext: '{}',
        } });
        const trigger = await db.automationTrigger.create({ data: {
            automationId: automation.id, kind: 'schedule', scheduleKind: 'interval', everyMs: 60_000,
        } });
        const now = new Date();
        const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId: trigger.id, triggerKind: 'schedule',
            triggerRevision: trigger.revision, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id,
                evidence: { v: 1, kind: 'schedule', scheduledFor: now.getTime() } }),
            occurredAt: now.getTime(), evidence: { scheduledFor: now.getTime() },
        });
        const definitionEnvelope = JSON.stringify({ t: 'plain', v: {} });
        const otherSource = await db.artifact.create({ data: {
            id: crypto.randomUUID(), accountId: f.owner.id, kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
            header: f.artifact.header, body: f.artifact.body, dataEncryptionKey: f.artifact.dataEncryptionKey,
        } });
        await db.automationRun.update({ where: { id: f.runId }, data: {
            originKind: 'automation', automationId: automation.id, ...encodeAutomationRunCause(cause),
            state: 'claimed', claimedByMachineId: f.machine.id,
            claimedAt: now, leaseExpiresAt: new Date(now.getTime() + 60_000), visibleTeamId: null,
            executionInputEnvelope: definitionEnvelope, workflowAcceptedSnapshotEnvelope: null,
            assignments: { updateMany: { where: { machineId: f.machine.id }, data: {
                admittedMachineInstallationId: installationId,
                restrictedRunGrant: { keptStart: { v: 1, homeId: serverIdentityId, automationId: automation.id,
                    actorAccountId: f.owner.id, custodianAccountId: custodian.id, machineId: f.machine.id, installationId,
                    role: 'use', encryptionMode: 'plain', tokenEpoch: f.owner.tokenEpoch,
                    frozen: { templateVersion: automation.templateVersion, armingGrantId: crypto.randomUUID(),
                        stepActionIds: [], keptMaterial: { mode: 'plain', partA: 'fixture', partB: null } } } },
            } } },
        } });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableErrorHandlers(app);
        enableAuthentication(app);
        registerWorkflowRunStorageRoutes(app);
        const post = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
            headers: { authorization: `Bearer ${token}`,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                    keyPair, machineId: f.machine.id, installationId, path: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    body: payload, nonce: crypto.randomUUID(),
                }),
            }, payload,
        });
        const request = { operation: 'accepted-snapshot.resolve', publisherMachineId: f.machine.id, runId: f.runId,
            automationId: automation.id, expectedAttempt: 0, expectedRevision: 0, definitionEnvelope,
            acceptedEnvelope: f.acceptedEnvelope, sourceArtifactId: f.artifact.id,
            accountCurrentness: { mode: 'plain', version: f.owner.seq, contentKeyFingerprint: null } };
        try {
            const anotherRun = await post({ ...request, runId: crypto.randomUUID() });
            expect(anotherRun.statusCode, anotherRun.body).toBe(403);
            const anotherSource = await post({ ...request, sourceArtifactId: otherSource.id });
            expect.soft(anotherSource.json()).toEqual({ error: 'run_access_denied' });
            const admitted = await post(request);
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.json()).toMatchObject({ disposition: 'created', run: {
                id: f.runId, ownerAccountId: f.owner.id, sourceArtifactId: f.artifact.id,
            } });
            const retried = await post(request);
            expect(retried.statusCode, retried.body).toBe(200);
            expect(retried.json()).toMatchObject({ disposition: 'existing' });
        } finally { await app.close(); }
    });

    it('opens a Team Workflow snapshot and key census for its signed requester beside a split-role Machine presence owner', async () => {
        const f = await fixture();
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const keyPair = installationKeyPairFixture();
        const installationId = f.machine.installationId!;
        await db.machine.update({ where: { id: f.machine.id }, data: { accountId: custodian.id,
            installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        await db.teamMembership.create({ data: { teamId: f.team.id, accountId: f.owner.id, role: 'owner' } });
        await db.team.update({ where: { id: f.team.id }, data: {
            authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'email_password' }] },
        } });
        const hash = await hashPasswordMaterial(new TextEncoder().encode('workflow test password factor'));
        for (const { id } of [f.owner, f.viewer]) {
            await db.accountIdentity.create({ data: { accountId: id, provider: 'email',
                providerUserId: `${id}@workflow.test`, profile: {} } });
            await db.accountPasswordCredential.create({ data: { accountId: id, credential: {
                v: 1, kind: 'password_verifier', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash },
            } } });
        }
        await db.artifactGrant.deleteMany({ where: { artifactId: f.artifact.id } });
        await db.artifact.update({ where: { id: f.artifact.id }, data: {
            accountId: null, ownerTeamId: f.team.id, teamEncryptionMode: 'plain', kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
        } });
        const automation = await db.automation.create({ data: { accountId: f.owner.id, name: 'Team Workflow start',
            targetType: null, templateCiphertext: '{}' } });
        const definitionEnvelope = JSON.stringify({ t: 'plain', v: { definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } },
        ] }, source: { definitionId: f.artifact.id, revision: '1' } } });
        await db.automationRun.delete({ where: { id: f.runId } });
        await db.automationRun.create({ data: { id: f.runId, accountId: f.owner.id, linkedAccountId: f.owner.id, originKind: 'automation',
            automationId: automation.id, state: 'claimed', causeKind: 'manual', causeOccurredAt: new Date(),
            scheduledAt: new Date(), dueAt: new Date(), claimedByMachineId: f.machine.id,
            executionInputEnvelope: definitionEnvelope, workflowCustodyState: 'pending',
            assignments: { create: { machineId: f.machine.id, priority: 0, admittedMachineInstallationId: installationId } } } });
        vi.stubEnv('HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        // Socket room discovery is the only Machine presence dependency of this worker role.
        app.decorate('machineDaemonPresence', { in: () => ({ fetchSockets: async () => [] }) });
        enableSchemaValidation(app);
        enableErrorHandlers(app);
        enableAuthentication(app);
        registerWorkflowRunStorageRoutes(app);
        try {
            const issueSignedPasswordBearer = (accountId: string) => auth.createToken(accountId, undefined, {
                kind: 'account', authority: 'present_user', signIn: { none: 'readiness' },
                authenticationEvidence: [{ kind: 'home_method', methodId: 'email_password' }],
            });
            const requesterToken = await issueSignedPasswordBearer(f.owner.id);
            const viewerToken = await issueSignedPasswordBearer(f.viewer.id);
            const outsiderToken = await auth.createToken(outsider.id, undefined, { kind: 'account', authority: 'present_user',
                signIn: { none: 'readiness' } });
            const witness = await db.account.findUniqueOrThrow({ where: { id: f.owner.id }, select: { seq: true } });
            const operation = { operation: 'accepted-snapshot.resolve', publisherMachineId: f.machine.id, runId: f.runId,
                automationId: automation.id, expectedAttempt: 0, expectedRevision: 0, definitionEnvelope,
                acceptedEnvelope: f.acceptedEnvelope, sourceArtifactId: f.artifact.id, visibleTeamId: f.team.id,
                accountCurrentness: { mode: 'plain', version: witness.seq, contentKeyFingerprint: null } };
            const path = WORKFLOW_RUN_STORAGE_HTTP_PATH;
            const post = (token: string, payload: Record<string, unknown>, publisher = false) => app.inject({ method: 'POST', url: path,
                headers: { authorization: `Bearer ${token}`, ...(publisher ? {
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                        keyPair, machineId: f.machine.id, installationId, path, body: payload, nonce: crypto.randomUUID(),
                    }),
                } : {}) }, payload,
            });
            const refused = await post(outsiderToken, operation, true);
            expect(refused.statusCode, refused.body).toBe(401);
            const census = { operation: 'run-key.census', runId: f.runId };
            const refusedCensus = await post(outsiderToken, census);
            expect(refusedCensus.statusCode, refusedCensus.body).toBe(404);
            await expect(db.automationRun.findUnique({ where: { id: f.runId }, select: { revision: true, workflowAcceptedSnapshotEnvelope: true } }))
                .resolves.toEqual({ revision: 0, workflowAcceptedSnapshotEnvelope: null });
            await expect(db.workflowRunDataKeyEnvelope.count({ where: { runId: f.runId } })).resolves.toBe(0);
            const admissionCensus = await post(requesterToken, { ...census, sourceArtifactId: f.artifact.id, visibleTeamId: f.team.id });
            expect.soft(admissionCensus.statusCode, admissionCensus.body).toBe(200);
            const accepted = await post(requesterToken, operation, true);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toMatchObject({ disposition: 'created', run: { id: f.runId, visibleTeamId: f.team.id } });
            const keys = await post(viewerToken, census);
            expect(keys.statusCode, keys.body).toBe(200);
            expect(keys.json()).toMatchObject({ runId: f.runId, ownerAccountId: f.owner.id,
                visibleTeamId: f.team.id, encryptionMode: 'plain', callerDataEncryptionKey: null });
        } finally {
            await app.close();
            keyPair.secretKey.fill(0);
            vi.unstubAllEnvs();
        }
    });

    it("Account key census keeps Plain Runs keyless and includes only the current live audience", async () => {
        const f = await fixture();
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const read = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                headers: { "x-test-user-id": f.viewer.id }, payload: { operation: "run-key.census", runId: f.runId } });
            expect(read.statusCode).toBe(200);
            expect(read.json()).toMatchObject({ runId: f.runId, ownerAccountId: f.owner.id, encryptionMode: "plain",
                access: "view", dataEncryptionKey: null, callerDataEncryptionKey: null });
            expect(read.json().recipients.map((row: { recipientAccountId: string }) => row.recipientAccountId).sort())
                .toEqual([f.owner.id, f.viewer.id].sort());
        });
        expect(await db.workflowRunDataKeyEnvelope.count({ where: { runId: f.runId } })).toBe(0);
    });

    it("admits replay within the readable source Workflow and its live Team, and keeps seeded Test Step private", async () => {
        const f = await fixture();
        const another = await fixture();
        const otherDefinition = await db.artifact.create({ data: {
            id: crypto.randomUUID(), accountId: f.owner.id, header: f.artifact.header, body: f.artifact.body,
            dataEncryptionKey: f.artifact.dataEncryptionKey,
        } });
        await db.automationRun.update({ where: { id: f.runId }, data: { visibleTeamId: null } });
        await db.artifactGrant.deleteMany({ where: { artifactId: f.artifact.id } });
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: "plain",
            binding: { v: 1, purpose: "accepted_snapshot", accountId: f.owner.id, runId: f.runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(f.acceptedEnvelope) });
        if (accepted.kind !== "available") throw new Error(accepted.kind);
        const attemptId = crypto.randomUUID();
        await db.workflowRunInvocation.create({ data: {
            id: attemptId, runId: f.runId, sequence: 1n, memberOrdinal: 0n, lifecycle: "failed", contentEnvelope: "test-cut",
        } });
        const input = {
            accountId: f.owner.id, origin: { kind: "direct" as const }, machineId: f.machine.id,
            accountCurrentness: { mode: "plain" as const, version: f.owner.seq, contentKeyFingerprint: null },
            sourceArtifactId: f.artifact.id,
        };
        const peerSnapshot = await materializeWorkflowAcceptedSnapshotFixture({ definition: accepted.content.authoredDefinition, context: {
            source: { kind: "inline", sourceArtifactId: f.artifact.id }, inputs: {}, machineId: another.machine.id, executionTarget: { kind: "session" },
            workspaceTarget: { project: { machineId: another.machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
            origin: { kind: "direct" }, authorization: { principal: { kind: "host" } },
        } });
        const start = (overrides: { sourceArtifactId?: string; visibleTeamId?: string; seededFromRunId?: string;
            sourceAttemptId?: string; kind?: "replay" | "test_step";
            targetRevision?: Pick<typeof f.artifact, "headerVersion" | "bodyVersion"> } = {}, requester = f) => {
            const { seededFromRunId = f.runId, sourceAttemptId = attemptId, kind = "replay", targetRevision, ...rest } = overrides;
            const runId = crypto.randomUUID();
            const seed = { seededFromRunId, sourceAttemptId };
            const executionAdmission = kind === "replay" ? { kind, ...seed, targetRevision } : { kind, seed };
            const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: "plain",
                binding: { v: 1, purpose: "accepted_snapshot", accountId: requester.owner.id, runId },
                acceptedSnapshot: requester === f ? accepted.content : peerSnapshot }));
            return { ...input, accountId: requester.owner.id, machineId: requester.machine.id,
                accountCurrentness: { ...input.accountCurrentness, version: requester.owner.seq },
                runId, ...rest, executionAdmission, acceptedEnvelope };
        };
        await expect(getWorkflowRun({ accountId: f.owner.id, runId: f.runId })).resolves.toMatchObject({ run: { id: f.runId } });
        await expect(admitWorkflowRun(start())).resolves.toMatchObject({ kind: "created", run: { visibleTeamId: null } });
        await expect(admitWorkflowRun(start({ sourceArtifactId: otherDefinition.id }))).rejects.toMatchObject({ code: "invalid_input" });
        await expect(admitWorkflowRun(start({ seededFromRunId: another.runId }))).rejects.toMatchObject({ code: "run_not_found" });
        await expect(admitWorkflowRun(start({ sourceAttemptId: crypto.randomUUID() }))).rejects.toMatchObject({ code: "invalid_input" });
        await db.automationRun.update({ where: { id: f.runId }, data: { visibleTeamId: another.team.id } });
        await db.artifactGrant.create({ data: { principalKind: "team", artifactId: f.artifact.id, teamId: another.team.id,
            accessLevel: "edit", createdByAccountId: f.owner.id } });
        await expect(admitWorkflowRun(start())).rejects.toMatchObject({ code: "run_access_denied" });
        const replayMembership = await db.teamMembership.create({ data: { teamId: another.team.id, accountId: f.owner.id, role: "member" } });
        await expect(admitWorkflowRun(start())).resolves.toMatchObject({ kind: "created", run: { visibleTeamId: another.team.id } });
        await expect(admitWorkflowRun(start({ visibleTeamId: f.team.id }))).rejects.toMatchObject({ code: "run_access_denied" });
        await db.teamMembership.update({ where: { id: replayMembership.id }, data: { status: "suspended" } });
        await expect(admitWorkflowRun(start())).rejects.toMatchObject({ code: "run_access_denied" });
        const peerReplay = start({}, another);
        await expect(admitWorkflowRun(peerReplay)).rejects.toMatchObject({ code: "run_not_found" });
        const peerMembership = await db.teamMembership.create({ data: { teamId: another.team.id, accountId: another.owner.id, role: "member" } });
        await expect(admitWorkflowRun(peerReplay)).resolves.toMatchObject({
            kind: "created", run: { ownerAccountId: another.owner.id, visibleTeamId: another.team.id },
        });
        await db.artifactGrant.updateMany({
            where: { artifactId: f.artifact.id, teamId: another.team.id },
            data: { accessLevel: "view" },
        });
        const readOnlyReplay = start({}, another);
        await expect(inTx(tx => readWorkflowRunRecipientCensusInTx(tx, {
            actorAccountId: readOnlyReplay.accountId, runId: readOnlyReplay.runId,
            sourceArtifactId: readOnlyReplay.sourceArtifactId, executionAdmission: readOnlyReplay.executionAdmission,
        }))).resolves.toMatchObject({ access: "owner", ownerAccountId: another.owner.id, visibleTeamId: another.team.id });
        await expect(admitWorkflowRun(readOnlyReplay)).resolves.toMatchObject({
            kind: "created", run: { ownerAccountId: another.owner.id, visibleTeamId: another.team.id },
        });
        // The Run this member just started is their own; they may start it again from a step too.
        const ownAttemptId = crypto.randomUUID();
        await db.workflowRunInvocation.create({ data: {
            id: ownAttemptId, runId: readOnlyReplay.runId, sequence: 1n, memberOrdinal: 0n, lifecycle: "failed", contentEnvelope: "test-cut",
        } });
        await expect(admitWorkflowRun(start({ seededFromRunId: readOnlyReplay.runId, sourceAttemptId: ownAttemptId }, another)))
            .resolves.toMatchObject({ kind: "created", run: { ownerAccountId: another.owner.id, visibleTeamId: another.team.id } });
        await expect(admitWorkflowRun(start({ kind: "test_step" }, another)))
            .rejects.toMatchObject({ code: "run_access_denied" });
        await db.team.update({ where: { id: another.team.id }, data: {
            authenticationPolicy: { v: 1, mode: "restricted", accepted: [{ kind: "home_method", methodId: "email_password" }] },
        } });
        await db.accountIdentity.create({ data: { accountId: another.owner.id, provider: "email", providerUserId: "workflow-replay@example.test", profile: {} } });
        await db.accountPasswordCredential.create({ data: { accountId: another.owner.id, credential: {
            v: 1, kind: "password_verifier", kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("workflow replay password factor")) },
        } } });
        const authentication = {
            env: { HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1", HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" },
            authenticationAuthority: "present_user",
            authenticationEvidence: [{ kind: "home_method", methodId: "email_password" }],
        } satisfies TeamOperationAuthenticationContext;
        const replay = start({}, another);
        const census = { actorAccountId: replay.accountId, runId: replay.runId, sourceArtifactId: replay.sourceArtifactId,
            executionAdmission: replay.executionAdmission };
        await expect(inTx(tx => readWorkflowRunRecipientCensusInTx(tx, { ...census, authentication })))
            .resolves.toMatchObject({ visibleTeamId: another.team.id });
        await expect(admitWorkflowRun({ ...replay, authentication })).resolves.toMatchObject({
            kind: "created", run: { visibleTeamId: another.team.id },
        });
        const refused = start({}, another);
        const unqualified = { ...authentication, authenticationEvidence: [] };
        const unqualifiedCensus = inTx(tx => readWorkflowRunRecipientCensusInTx(tx, {
            ...census, runId: refused.runId, authentication: unqualified,
        }));
        await expect(Promise.allSettled([unqualifiedCensus, admitWorkflowRun({ ...refused, authentication: unqualified })]))
            .resolves.toMatchObject([
                { status: "rejected", reason: { code: "run_access_denied" } },
                { status: "rejected", reason: { code: "run_access_denied" } },
            ]);
        await db.teamMembership.delete({ where: { id: peerMembership.id } });
        await expect(admitWorkflowRun(start({}, another))).rejects.toMatchObject({ code: "run_not_found" });
        await expect(admitWorkflowRun(start({ kind: "test_step", visibleTeamId: another.team.id })))
            .rejects.toMatchObject({ code: "run_access_denied" });
        const draft = start({ kind: "test_step" });
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app, {
            // Publisher proof verification is the credential boundary. The HTTP handler still resolves and admits the real Run.
            verifyPublisher: async () => ({ machineId: f.machine.id, installationId: f.machine.installationId!,
                requestNonce: crypto.randomUUID(), proofExpiresAt: new Date(Date.now() + 60_000) }),
        }), async app => {
            const response = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage",
                headers: { "x-test-user-id": f.owner.id },
                payload: { operation: "admit", publisherMachineId: f.machine.id, runId: draft.runId, machineId: draft.machineId,
                    origin: draft.origin, sourceArtifactId: draft.sourceArtifactId, executionAdmission: draft.executionAdmission,
                    acceptedEnvelope: draft.acceptedEnvelope, accountCurrentness: draft.accountCurrentness } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ kind: "created", run: { visibleTeamId: null } });
        });
        await expect(getWorkflowRun({ accountId: another.viewer.id, runId: draft.runId })).rejects.toMatchObject({ code: "run_not_found" });
        await db.automationRun.update({ where: { id: f.runId }, data: { visibleTeamId: null } });
        const { headerVersion, bodyVersion } = await db.artifact.update({
            where: { id: f.artifact.id }, data: { accountId: another.owner.id, bodyVersion: { increment: 1 } },
        });
        const viewGrant = await db.artifactGrant.create({ data: { principalKind: "account", artifactId: f.artifact.id, accountId: f.owner.id,
            accessLevel: "view", createdByAccountId: another.owner.id } });
        await expect(getWorkflowRun({ accountId: f.owner.id, runId: f.runId })).resolves.toMatchObject({ run: { id: f.runId } });
        // Can use is enough to start this Workflow, so it is enough to start the person's own Run again from a step.
        await expect(admitWorkflowRun(start())).resolves.toMatchObject({ kind: "created", run: { visibleTeamId: null } });
        const savedReplay = start({ targetRevision: { headerVersion, bodyVersion } });
        await expect(inTx(tx => readWorkflowRunRecipientCensusInTx(tx, {
            actorAccountId: savedReplay.accountId, runId: savedReplay.runId, sourceArtifactId: savedReplay.sourceArtifactId,
            executionAdmission: savedReplay.executionAdmission,
        }))).resolves.toMatchObject({ access: "owner", ownerAccountId: f.owner.id });
        await expect(admitWorkflowRun(savedReplay)).resolves.toMatchObject({ kind: "created", run: { visibleTeamId: null } });

        await db.artifactGrant.update({ where: { id: viewGrant.id }, data: { accessLevel: "edit" } });
        await expect(admitWorkflowRun(start({ targetRevision: { headerVersion, bodyVersion: bodyVersion - 1 } })))
            .rejects.toMatchObject({ code: "currentness_conflict" });
        await expect(admitWorkflowRun(start({ targetRevision: { headerVersion, bodyVersion } })))
            .resolves.toMatchObject({ kind: "created", run: { visibleTeamId: null } });
        await db.artifactGrant.delete({ where: { id: viewGrant.id } });
        await expect(admitWorkflowRun(start())).rejects.toMatchObject({ code: "run_not_found" });
    });

    it("a key holder prepares a late joiner, skips changed recipient bindings and loses access on live revocation", async () => {
        const f = await fixture();
        const owner = await db.account.update({ where: { id: f.owner.id }, data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const viewer = await db.account.update({ where: { id: f.viewer.id }, data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const key = tweetnacl.randomBytes(32);
        const envelopeFor = (account: typeof owner) => {
            const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
            if (readiness.status !== "available") throw new Error("fixture recipient binding unavailable");
            return { recipientAccountId: account.id,
                recipientContentPublicKeyFingerprint: readiness.binding.contentPublicKeyFingerprint,
                encryptedDataKey: privacyKit.encodeBase64(new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy', dataKey: key,
                    recipientPublicKey: readiness.binding.contentPublicKey, randomBytes: tweetnacl.randomBytes }))) };
        };
        const ownerEnvelope = envelopeFor(owner);
        const viewerEnvelope = envelopeFor(viewer);
        for (const envelope of [ownerEnvelope, viewerEnvelope]) await db.workflowRunDataKeyEnvelope.create({ data: {
            runId: f.runId, ...envelope, encryptedDataKey: new Uint8Array(privacyKit.decodeBase64(envelope.encryptedDataKey)),
        } });
        async function prepareCurrentEnvelope(accountId: string) {
            const recipients = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]));
            const recipient = recipients.get(accountId)?.recipient;
            if (!recipient) throw new Error("fixture recipient binding unavailable");
            return sealAccountRecipientDataKey({ purpose: "workflow-run", dataKey: key, randomBytes: tweetnacl.randomBytes,
                recipient: { kind: "other", recipient } });
        }
        let staleEnvelope: Awaited<ReturnType<typeof prepareCurrentEnvelope>> | undefined;
        const late = await createRotatedE2eeAccount({ seed: 101, beforeRotation: async accountId => {
            staleEnvelope = await prepareCurrentEnvelope(accountId);
        } });
        const secondLate = await createRotatedE2eeAccount({ seed: 116 });
        const outsider = await createRotatedE2eeAccount({ seed: 117 });
        const lateMembership = await db.teamMembership.create({ data: { teamId: f.team.id, accountId: late.accountId, role: "member" } });
        await db.teamMembership.create({ data: { teamId: f.team.id, accountId: secondLate.accountId, role: "member" } });
        const recipientKeyEnvelopes = await Promise.all([late, outsider, secondLate].map(account => prepareCurrentEnvelope(account.accountId)));
        if (!staleEnvelope) throw new Error("fixture never prepared a wrap before rotating the recipient");
        await db.workflowRunDataKeyEnvelope.create({ data: {
            runId: f.runId, ...staleEnvelope, encryptedDataKey: privacyKit.decodeBase64(staleEnvelope.encryptedDataKey),
        } });
        await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
            const send = (operation: "run-key.census" | "run-key.commit", fields: Record<string, unknown> = {}, actorAccountId = viewer.id) => app.inject({
                method: "POST", url: "/v3/automations/runs/workflow-storage", headers: { "x-test-user-id": actorAccountId },
                payload: { operation, runId: f.runId, ...fields },
            });
            const census = await send("run-key.census");
            expect(census.statusCode).toBe(200);
            expect(census.json()).toMatchObject({ dataEncryptionKey: ownerEnvelope.encryptedDataKey,
                callerDataEncryptionKey: viewerEnvelope.encryptedDataKey });
            expect(census.json().recipients).toEqual(expect.arrayContaining([expect.objectContaining({
                recipientAccountId: late.accountId, encryptedDataKey: null,
            })]));
            const readinessReads: string[] = [];
            const stopObserving = observeSqliteRequests({ before: request => {
                const args = request.args as { select?: { contentPublicKeySig?: boolean } } | undefined;
                if (request.model === "Account" && request.action.startsWith("find") && args?.select?.contentPublicKeySig) {
                    readinessReads.push(request.action);
                }
            } });
            try {
                const commit = await send("run-key.commit", { expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey,
                    recipientKeyEnvelopes });
                expect(commit.statusCode).toBe(200);
                expect(commit.json()).toEqual({ appliedRecipientAccountIds: [late.accountId, secondLate.accountId], skippedRecipientAccountIds: [outsider.accountId] });
                expect(readinessReads.filter(action => action === "findMany")).toHaveLength(2);
                expect(readinessReads.filter(action => action === "findUnique").length).toBeLessThan(3);
            } finally { stopObserving(); }
            expect(await db.workflowRunDataKeyEnvelope.count({ where: { runId: f.runId, recipientAccountId: outsider.accountId } })).toBe(0);
            const replacement = await prepareCurrentEnvelope(late.accountId);
            const current = await send("run-key.commit", { expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey,
                recipientKeyEnvelopes: [replacement] });
            expect(current.statusCode).toBe(200);
            expect(current.json()).toEqual({ appliedRecipientAccountIds: [], skippedRecipientAccountIds: [late.accountId] });
            const unchanged = await send("run-key.census");
            const unchangedEnvelope = WorkflowRunRecipientCensusResponseV1Schema.parse(unchanged.json()).recipients
                .find(recipient => recipient.recipientAccountId === late.accountId)?.encryptedDataKey;
            expect(unchangedEnvelope === recipientKeyEnvelopes[0]!.encryptedDataKey).toBe(true);
            const stale = await send("run-key.commit", { expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey,
                recipientKeyEnvelopes: [staleEnvelope] });
            expect(stale.json()).toEqual({ appliedRecipientAccountIds: [], skippedRecipientAccountIds: [late.accountId] });
            const ownerReplacement = await send("run-key.commit", { expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey,
                recipientKeyEnvelopes: [replacement] }, owner.id);
            expect(ownerReplacement.json()).toEqual({ appliedRecipientAccountIds: [late.accountId], skippedRecipientAccountIds: [] });
            await db.teamMembership.update({ where: { id: lateMembership.id }, data: { status: "suspended" } });
            await db.teamMembership.update({ where: { id: f.membership.id }, data: { status: "suspended" } });
            expect((await send("run-key.census")).statusCode).toBe(404);
        });
    });

    it('reopens the shared Run reading after the recipient replaces their recovery key', async () => {
        const { owner, viewer, team, membership, runId, machine, acceptedEnvelope } = await fixture();
        const other = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: other.id, role: 'member' } });
        const ownerKeys = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: owner.id }, data: {
            ...createSignedAccountContentBinding(ownerKeys.publicKey), encryptionMode: 'e2ee',
        } });
        const runDataKey = tweetnacl.randomBytes(32);
        const ownerWrap = sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy',
            dataKey: runDataKey, recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes });
        await db.workflowRunDataKeyEnvelope.create({ data: { runId, recipientAccountId: owner.id, encryptedDataKey: ownerWrap,
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(ownerKeys.publicKey) } });

        const invocationId = crypto.randomUUID();
        const binding = { v: 1 as const, accountId: owner.id, runId };
        const progressBinding = { ...binding, purpose: 'invocation_progress' as const,
            recordId: invocationId, parentRecordId: null, sequence: '1', memberOrdinal: '0', attempt: '0' };
        const reading = {
            reading: { kind: 'value', measure: 'parcels', unit: 'count', subject: 'west depot',
                value: 27, period: { from: 100, to: 200 }, coverage: 'complete' },
            source: { invocation: { runId, invocationRecordId: invocationId, invocationAttempt: '0' },
                revision: 'checked-revision', environment: 'linux-worker', runner: machine.id },
        } as const satisfies WorkflowAddressedReadingV1;
        const sealing = { mode: 'e2ee' as const, runDataKey, randomBytes: tweetnacl.randomBytes };
        const snapshot = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { ...binding, purpose: 'accepted_snapshot' },
            envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
        });
        if (snapshot.kind !== 'available') throw new Error(snapshot.kind);
        const retained = sealWorkflowRunAcceptedEnvelopesV1({
            ...sealing, accountId: owner.id, runId, acceptedSnapshot: snapshot.content,
        });
        await db.automationRun.update({ where: { id: runId }, data: {
            state: 'succeeded', finishedAt: new Date(), workflowCustodyState: 'settled',
            workflowAcceptedSnapshotEnvelope: retained.acceptedEnvelope, workflowDisplaySummaryEnvelope: retained.displayEnvelope,
        } });
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            ...sealing, binding: progressBinding,
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: '0',
                invocationPath: { blockId: 'answer', scope: [] }, logicalInvocationRecordId: invocationId, reading },
        }));
        await db.workflowRunInvocation.create({ data: {
            id: invocationId, runId, sequence: 1n, memberOrdinal: 0n, lifecycle: 'completed', contentEnvelope,
        } });

        await withAuthenticatedTestApp(app => {
            registerWorkflowRunStorageRoutes(app);
            registerAccountEncryptionRoutes(app);
        }, async app => {
            const signIn = async (accountId: string) => ({ authorization: `Bearer ${await auth.createToken(accountId, undefined, {
                signIn: 'new', kind: 'account', authority: 'present_user',
            })}` });
            const send = (headers: { authorization: string }, operation: string, fields: Record<string, unknown> = {}) =>
                app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers, payload: { operation, runId, ...fields } });
            const readCensus = async (headers: { authorization: string }) => {
                const response = await send(headers, 'run-key.census');
                expect(response.statusCode).toBe(200);
                return WorkflowRunRecipientCensusResponseV1Schema.parse(response.json());
            };
            const readInvocation = (headers: { authorization: string }) => send(headers, 'invocations.get', { invocationId });
            const reopen = async (headers: { authorization: string }, key: Uint8Array) => {
                const response = await readInvocation(headers);
                expect(response.statusCode, response.body).toBe(200);
                const envelope = parseWorkflowStoredContentEnvelopeV1(response.json().invocation.contentEnvelope);
                const progress = openWorkflowProgressSnapshotV1({
                    mode: 'e2ee', runDataKey: key, binding: progressBinding, envelope,
                });
                expect(progress).toMatchObject({ kind: 'available', content: { reading } });
            };
            const ownerHeaders = await signIn(owner.id);
            let wrappedKey: string | undefined;
            const rotated = await createRotatedE2eeAccount({ existingAccountId: viewer.id, beforeRotation: async accountId => {
                const current = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId);
                if (!current) throw new Error('Expected the enrolled Run recipient');
                const wrap = await sealAccountRecipientDataKey({ purpose: 'workflow-run', dataKey: runDataKey,
                    randomBytes: tweetnacl.randomBytes, recipient: { kind: 'other', recipient: current.recipient } });
                const commit = await send(ownerHeaders, 'run-key.commit', { expectedDataEncryptionKey: privacyKit.encodeBase64(ownerWrap),
                    recipientKeyEnvelopes: [wrap] });
                expect(commit.statusCode).toBe(200);
                expect(WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema.parse(commit.json()).appliedRecipientAccountIds).toEqual([accountId]);
                const before = await readCensus(await signIn(accountId));
                expect(before.callerDataEncryptionKey === wrap.encryptedDataKey).toBe(true);
                wrappedKey = wrap.encryptedDataKey;
            } });

            const viewerHeaders = await signIn(viewer.id);
            const census = await readCensus(viewerHeaders);
            expect(census.callerDataEncryptionKey === wrappedKey, 'the Run still returns the recipient copy').toBe(true);
            const ownerCensus = await readCensus(ownerHeaders);
            const recipient = ownerCensus.recipients.find(row => row.recipientAccountId === viewer.id);
            expect(recipient && isResourceRecipientEnvelopeOwedV1(recipient)).toBe(true);
            expect(recipient?.encryptedDataKey).toBeNull();

            const homeId = await getOrCreateServerIdentityId();
            const readPredecessorHistory = async () => {
                const response = await app.inject({ method: 'POST', url: ACCOUNT_RECOVERY_HISTORY_PATH_V1,
                    headers: viewerHeaders, payload: { homeId, accountId: viewer.id } });
                expect(response.statusCode).toBe(200);
                const { binding, historyCapsule } = AccountRecoveryHistoryReadResponseV1Schema.parse(response.json());
                return openAccountRecoveryHistoryV1({ contentRoot: rotated.rotatedRoot, capsule: privacyKit.decodeBase64(historyCapsule, 'base64url'),
                    scope: { homeId, accountId: viewer.id, locator: privacyKit.decodeBase64(binding.ed25519Pk, 'base64url') } });
            };
            const opened = await resolveWorkflowRunDataKeyV1({ census, encryption: {
                witness: { mode: 'e2ee' }, readPredecessorHistory, material: createAccountScopedCryptoMaterialSnapshotV1({
                    accountEncryptionMode: 'e2ee', material: { type: 'contentRoot', contentRoot: rotated.rotatedRoot },
                }),
            } });
            if (opened.kind !== 'available' || opened.encryption.runCrypto.mode !== 'e2ee') {
                throw new Error('The rotated recipient could not open the retained Run key');
            }
            await reopen(viewerHeaders, opened.encryption.runCrypto.runDataKey);

            const otherCensus = await readCensus(await signIn(other.id));
            expect(otherCensus.callerDataEncryptionKey).toBeNull();
            expect(otherCensus.recipients.find(row => row.recipientAccountId === viewer.id)?.encryptedDataKey).toBeNull();
            await db.teamMembership.update({ where: { id: membership.id }, data: { status: 'suspended' } });
            expect((await send(viewerHeaders, 'run-key.census')).statusCode).toBe(404);
            const refused = await readInvocation(viewerHeaders);
            expect(refused.statusCode).toBe(404);
            expect(refused.json()).toEqual({ error: 'run_not_found' });
            await reopen(ownerHeaders, runDataKey);
        }, { authentication: 'real' });
    });

    it('admits a current Team recipient and preserves both Run reader formats across the writer switch', async () => {
        const f = await fixture();

        try {
            const owner = await createRotatedE2eeAccount({ existingAccountId: f.owner.id });
            const viewer = await createRotatedE2eeAccount({ existingAccountId: f.viewer.id, seed: 39 });
            const homeId = await getOrCreateServerIdentityId();
            const runDataKey = tweetnacl.randomBytes(32);
            const randomBytes = tweetnacl.randomBytes;
            const publicKey = owner.currentRecipient.publicKey;
            const ownerEnvelope = await sealAccountRecipientDataKey({ purpose: 'workflow-run', dataKey: runDataKey, randomBytes,
                recipient: { kind: 'other', recipient: { recipientAccountId: owner.accountId, publicKey,
                    bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) } } });
            await db.workflowRunDataKeyEnvelope.create({ data: {
                runId: f.runId, ...ownerEnvelope, encryptedDataKey: privacyKit.decodeBase64(ownerEnvelope.encryptedDataKey),
            } });
            const oldViewer = await db.account.findUniqueOrThrow({ where: { id: viewer.accountId } });
            const oldViewerReadiness = deriveAccountRecipientEnvelopeReadinessFromRow(oldViewer);
            if (oldViewerReadiness.status !== 'available') throw new Error('Expected retained Team content key');
            const priorWrap = sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy', dataKey: runDataKey,
                recipientPublicKey: viewer.retiredContent.publicKey, randomBytes });
            await db.workflowRunDataKeyEnvelope.create({ data: { runId: f.runId, recipientAccountId: viewer.accountId,
                recipientContentPublicKeyFingerprint: oldViewerReadiness.binding.contentPublicKeyFingerprint, encryptedDataKey: priorWrap } });
            await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
                const execute = async (accountId: string, operation: string, fields: Record<string, unknown> = {}) => {
                    const response = await app.inject({ method: 'POST', url: '/v3/automations/runs/workflow-storage',
                        headers: { 'x-test-user-id': accountId }, payload: { operation, runId: f.runId, ...fields } });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                };
                const readCensus = async (accountId: string) => WorkflowRunRecipientCensusResponseV1Schema.parse(await execute(accountId, 'run-key.census'));
                const opening = async (material: Parameters<typeof createAccountScopedCryptoMaterialSnapshotV1>[0]['material']) => {
                    const census = await readCensus(viewer.accountId);
                    const resolved = await resolveWorkflowRunDataKeyV1({ census, encryption: {
                        witness: { mode: 'e2ee' }, material: createAccountScopedCryptoMaterialSnapshotV1({
                            accountEncryptionMode: 'e2ee', material,
                            ...(material.type === 'dataKey' ? { dataKeyPublicKey: viewer.retiredContent.publicKey } : {}),
                        }),
                    } });
                    expect(resolved).toMatchObject({ kind: 'available', encryption: { runCrypto: { mode: 'e2ee', runDataKey } } });
                    return census.callerDataEncryptionKey;
                };
                expect(await opening({ type: 'dataKey', machineKey: viewer.retiredContent.secretKey })).toBe(privacyKit.encodeBase64(priorWrap));
                await expect(runWorkflowRecipientKeyPreparationV1({
                    runId: f.runId, readActor: () => ({ accountId: owner.accountId }), runCrypto: { mode: 'e2ee', runDataKey }, openedDataEncryptionKey: ownerEnvelope.encryptedDataKey,
                    homeId, randomBytes, readSealedTeamId: () => f.team.id, readCensus: () => readCensus(owner.accountId),
                    commit: async fields => WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema.parse(await execute(owner.accountId, 'run-key.commit', fields)),
                })).resolves.toEqual({ appliedRecipientAccountIds: [viewer.accountId], skippedRecipientAccountIds: [] });
                const current = await opening({ type: 'legacy', secret: new Uint8Array(32), contentRoot: viewer.rotatedRoot });
                expect(current).not.toBe(privacyKit.encodeBase64(priorWrap));

                expect(await opening({ type: 'legacy', secret: new Uint8Array(32), contentRoot: viewer.rotatedRoot })).toBe(current);
            });
        } finally {

        }
    });

    it("admits a Run under the key its owner's device sealed for itself, and only for the owner", async () => {
        const f = await fixture();
        const owner = await createRotatedE2eeAccount({ existingAccountId: f.owner.id });
        const viewer = await createRotatedE2eeAccount({ existingAccountId: f.viewer.id });
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: "plain",
            binding: { v: 1, purpose: "accepted_snapshot", accountId: f.owner.id, runId: f.runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(f.acceptedEnvelope) });
        if (accepted.kind !== "available") throw new Error(accepted.kind);
        const randomBytes = tweetnacl.randomBytes;
        const selfSealed = async (account: typeof owner, dataKey: Uint8Array) => ({ recipientAccountId: account.accountId,
            encryptedDataKey: privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
                contentRoot: account.rotatedRoot, dataKey, randomBytes })),
            recipientContentPublicKeyFingerprint: (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [account.accountId])))
                .get(account.accountId)?.recipient?.bindingFingerprint ?? '' });
        const start = async () => {
            const runId = crypto.randomUUID(), runDataKey = tweetnacl.randomBytes(32);
            const census = await inTx(tx => readWorkflowRunRecipientCensusInTx(tx, { actorAccountId: owner.accountId, runId, sourceArtifactId: f.artifact.id }));
            const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "e2ee", runDataKey, randomBytes, acceptedSnapshot: accepted.content,
                binding: { v: 1, purpose: "accepted_snapshot", accountId: owner.accountId, runId } }));
            return { runDataKey, input: { accountId: owner.accountId, runId, origin: { kind: "direct" as const }, machineId: f.machine.id,
                accountCurrentness: census.ownerAccountCurrentness, sourceArtifactId: f.artifact.id, acceptedEnvelope,
                recipientKeyEnvelopes: [await selfSealed(owner, runDataKey)] } };
        };
        const { input, runDataKey } = await start();
        await expect(admitWorkflowRun(input)).resolves.toMatchObject({ kind: "created" });
        await expect(admitWorkflowRun(input)).resolves.toMatchObject({ kind: "existing" });
        // A Run with no display summary still carries its key census on ordinary and answered-Review pages.
        for (const reading of [{}, { includeAnsweredReviews: true as const }]) {
            const page = await listWorkflowRuns({ accountId: owner.accountId, pageByteLimit: 1_000_000, ...reading });
            expect(page.runs.map(run => run.id)).toContain(input.runId);
            expect(page.acceptedEnvelopesByRunId).toEqual({});
            expect(page.keyCensusByRunId[input.runId]?.callerDataEncryptionKey).toBe(input.recipientKeyEnvelopes[0].encryptedDataKey);
        }
        const census = WorkflowRunRecipientCensusResponseV1Schema.parse(await inTx(tx =>
            readWorkflowRunRecipientCensusInTx(tx, { actorAccountId: owner.accountId, runId: input.runId })));
        expect(census.callerDataEncryptionKey).toBe(input.recipientKeyEnvelopes[0].encryptedDataKey);
        await expect(resolveWorkflowRunDataKeyV1({ census, encryption: { witness: { mode: 'e2ee' },
            material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
                material: { type: 'legacy', secret: new Uint8Array(32), contentRoot: owner.rotatedRoot } }) } }))
            .resolves.toMatchObject({ kind: 'available', encryption: { runCrypto: { mode: 'e2ee', runDataKey } } });
        // Nobody else's row may claim that its Account sealed the key itself.
        const forged = (await start()).input;
        await expect(admitWorkflowRun({ ...forged, recipientKeyEnvelopes: [...forged.recipientKeyEnvelopes, await selfSealed(viewer, runDataKey)] }))
            .rejects.toMatchObject({ code: 'invalid_input' });
    });

    it("refuses E2EE replay admission and census when destination audience includes an Account absent from source Run recipients (SEC D14)", async () => {
        const f = await fixture();
        const owner = await createRotatedE2eeAccount({ existingAccountId: f.owner.id, seed: 61 });
        const viewer = await createRotatedE2eeAccount({ existingAccountId: f.viewer.id, seed: 73 });
        await db.teamMembership.create({ data: { teamId: f.team.id, accountId: owner.accountId, role: "member" } });
        const key = tweetnacl.randomBytes(32);
        const recipients = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId, viewer.accountId]));
        const envelopeFor = (account: typeof owner, runKey = key) => {
            const recipient = recipients.get(account.accountId)?.recipient;
            if (!recipient) throw new Error("fixture recipient binding unavailable");
            return sealAccountRecipientDataKey({ purpose: "workflow-run", dataKey: runKey, randomBytes: tweetnacl.randomBytes,
                recipient: { kind: "other", recipient } });
        };
        for (const envelope of await Promise.all([envelopeFor(owner), envelopeFor(viewer)])) {
            await db.workflowRunDataKeyEnvelope.create({
                data: { runId: f.runId, ...envelope, encryptedDataKey: new Uint8Array(privacyKit.decodeBase64(envelope.encryptedDataKey)) },
            });
        }
        const attemptId = crypto.randomUUID();
        await db.workflowRunInvocation.create({
            data: { id: attemptId, runId: f.runId, sequence: 1n, memberOrdinal: 0n, lifecycle: "failed", contentEnvelope: "test-cut" },
        });
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: "plain",
            binding: { v: 1, purpose: "accepted_snapshot", accountId: f.owner.id, runId: f.runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(f.acceptedEnvelope),
        });
        if (accepted.kind !== "available") throw new Error(accepted.kind);

        await db.automationRun.update({ where: { id: f.runId }, data: {
            workflowAcceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: 'e2ee', runDataKey: key, randomBytes: tweetnacl.randomBytes,
                binding: { v: 1, purpose: 'accepted_snapshot', accountId: f.owner.id, runId: f.runId },
                acceptedSnapshot: accepted.content,
            })),
        } });

        const makeReplay = async (accountCurrentness: Awaited<ReturnType<typeof readWorkflowRunRecipientCensusInTx>>["ownerAccountCurrentness"]) => {
            const runId = crypto.randomUUID();
            const destKey = tweetnacl.randomBytes(32);
            const executionAdmission = { kind: "replay" as const, seededFromRunId: f.runId, sourceAttemptId: attemptId };
            const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "e2ee",
                runDataKey: destKey,
                randomBytes: tweetnacl.randomBytes,
                binding: { v: 1, purpose: "accepted_snapshot", accountId: owner.accountId, runId },
                acceptedSnapshot: accepted.content,
            }));
            return {
                runId,
                executionAdmission,
                admitInput: {
                    accountId: owner.accountId,
                    runId,
                    origin: { kind: "direct" as const },
                    machineId: f.machine.id,
                    accountCurrentness,
                    sourceArtifactId: f.artifact.id,
                    executionAdmission,
                    acceptedEnvelope,
                    recipientKeyEnvelopes: await Promise.all([envelopeFor(owner, destKey), envelopeFor(viewer, destKey)]),
                },
            };
        };

        // Matching subset audience {owner, viewer} succeeds for census and admit.
        const matchingRunId = crypto.randomUUID();
        const matchingAdmission = { kind: "replay" as const, seededFromRunId: f.runId, sourceAttemptId: attemptId };
        const matchingCensus = await inTx(tx => readWorkflowRunRecipientCensusInTx(tx, {
            actorAccountId: owner.accountId,
            runId: matchingRunId,
            sourceArtifactId: f.artifact.id,
            executionAdmission: matchingAdmission,
        }));
        expect(matchingCensus).toMatchObject({ visibleTeamId: f.team.id });
        const matching = await makeReplay(matchingCensus.ownerAccountCurrentness);
        await expect(admitWorkflowRun(matching.admitInput)).resolves.toMatchObject({
            kind: "created", run: { visibleTeamId: f.team.id },
        });

        // A retained source in the previous mode is ineligible for replay and seeded Test Step.
        const sameModeEnvelope = (await db.automationRun.findUniqueOrThrow({ where: { id: f.runId },
            select: { workflowAcceptedSnapshotEnvelope: true } })).workflowAcceptedSnapshotEnvelope;
        await db.automationRun.update({ where: { id: f.runId }, data: {
            state: 'failed', finishedAt: new Date(), workflowCustodyState: 'settled',
            workflowAcceptedSnapshotEnvelope: f.acceptedEnvelope,
        } });
        const replay = await makeReplay(matchingCensus.ownerAccountCurrentness);
        const seed = { kind: 'test_step' as const, seed: { seededFromRunId: f.runId, sourceAttemptId: attemptId } };
        for (const executionAdmission of [replay.executionAdmission, seed]) {
            await expect(inTx(tx => readWorkflowRunRecipientCensusInTx(tx, {
                actorAccountId: owner.accountId, runId: replay.runId, sourceArtifactId: f.artifact.id, executionAdmission,
            }))).rejects.toMatchObject({ code: 'content_unavailable' });
            await expect(admitWorkflowRun({ ...replay.admitInput, executionAdmission }))
                .rejects.toMatchObject({ code: 'content_unavailable' });
        }
        await db.automationRun.update({ where: { id: f.runId }, data: { workflowAcceptedSnapshotEnvelope: sameModeEnvelope } });

        // Adding a new Team member after the source Run expands destination audience beyond source recipients -> refused.
        const late = await createRotatedE2eeAccount({ seed: 57 });
        const lateMembership = await db.teamMembership.create({ data: { teamId: f.team.id, accountId: late.accountId, role: "member" } });
        const expanded = await makeReplay(matchingCensus.ownerAccountCurrentness);
        await expect(inTx(tx => readWorkflowRunRecipientCensusInTx(tx, {
            actorAccountId: owner.accountId,
            runId: expanded.runId,
            sourceArtifactId: f.artifact.id,
            executionAdmission: expanded.executionAdmission,
        }))).rejects.toMatchObject({ code: "run_access_denied" });
        await expect(admitWorkflowRun(expanded.admitInput)).rejects.toMatchObject({ code: "run_access_denied" });

        // Caller lacking their own source envelope still receives typed waiting_for_keys (distinct from subset refusal).
        const lateCensusAttempt = await makeReplay(matchingCensus.ownerAccountCurrentness);
        await expect(inTx(tx => readWorkflowRunRecipientCensusInTx(tx, {
            actorAccountId: late.accountId,
            runId: lateCensusAttempt.runId,
            sourceArtifactId: f.artifact.id,
            executionAdmission: lateCensusAttempt.executionAdmission,
        }))).rejects.toMatchObject({ code: "waiting_for_keys" });

        // Once the late member is removed from the live Team, destination audience is again a subset -> succeeds.
        await db.teamMembership.update({ where: { id: lateMembership.id }, data: { status: "suspended" } });
        const restored = await makeReplay(matchingCensus.ownerAccountCurrentness);
        await expect(inTx(tx => readWorkflowRunRecipientCensusInTx(tx, {
            actorAccountId: owner.accountId,
            runId: restored.runId,
            sourceArtifactId: f.artifact.id,
            executionAdmission: restored.executionAdmission,
        }))).resolves.toMatchObject({ visibleTeamId: f.team.id });
        await expect(admitWorkflowRun(restored.admitInput)).resolves.toMatchObject({
            kind: "created", run: { visibleTeamId: f.team.id },
        });
    });
});
