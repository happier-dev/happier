import { createHash } from 'node:crypto';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { workflowRunReportFileIdV1, workflowRunReportArtifactIdentityV1, type WorkflowRunReportOutcomeV1, type WorkflowRunReportUploadV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { resolveArtifactPublicationAdmissionIntent } from '@/app/artifacts/artifactAccessService';
import { checkWorkflowRunFileStorageBudgetInTx } from '@/app/artifacts/artifactStorageService';
import {
    cleanupRejectedArtifactBlobUploads, discardArtifactBlobCandidate, prepareArtifactBlobCandidate, storeArtifactBlobCandidate,
} from '@/app/artifacts/artifactBlobService';
import { createArtifactTx } from '@/app/artifacts/artifactWriteService';
import { validateAutomationStoredContentEnvelopeOuterForMode } from '@/app/automations/automationStoredContentRead';
import { isHostedWorkflowReportPlacement } from '@/app/automations/automationRunPresetPlacement';
import { assertSessionCapabilityInTx } from '@/app/session/access/sessionAccess';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { discardAfterRefusal } from '@/storage/privateFiles/accountPrivateFileCustody';
import { openPrivateBinaryContent, readStagedPrivateBinaryStoredSize } from '@/storage/privateFiles/privateBinaryContent';
import { acquireWorkflowRunOwnerPublicationLocksInTx } from './acquireWorkflowPublicationLocksInTx';
import { readWorkflowRunOwnerCurrentnessInTx } from './workflowRunAccess';
import { workflowRunFileContentPath, writeWorkflowRunInvocationFile, type StagedWorkflowRunFile } from './workflowRunFileService';
import { readCurrentWorkflowRunInvocationRowInTx } from './workflowRunService';
import { workflowRunHeldByMachineWhere } from './workflowRunHeldByMachine';

export type WorkflowRunReportUpload = Readonly<{
    runId: string; invocationId: string; accountId: string; installationId: string; upload: WorkflowRunReportUploadV1;
}>;

export type WorkflowRunReportRefusal = 'report_not_declared' | 'report_claim_inactive' | 'report_file_conflict'
    | 'quota_exceeded' | 'storage_unavailable' | 'invalid_input';

export function workflowRunReportFileId({ accountId, runId, invocationId }: WorkflowRunReportUpload): string {
    return workflowRunReportFileIdV1(accountId, runId, invocationId);
}

function heldReportInvocationWhere({ accountId, runId, invocationId, installationId, upload }: WorkflowRunReportUpload) {
    return { id: invocationId, runId, lifecycle: 'running' as const, run: {
        accountId, attempt: upload.parentAttempt, workflowCustodyState: 'pending' as const,
        ...workflowRunHeldByMachineWhere(upload.publisherMachineId),
        assignments: { some: { machineId: upload.publisherMachineId, admittedMachineInstallationId: installationId } },
    } };
}

async function readAcceptedReportInTx(tx: Tx, input: WorkflowRunReportUpload, mode: string | undefined) {
    const { accountId, runId, invocationId } = input;
    if (mode !== 'plain') return 'report_not_declared' as const;
    const invocation = await tx.workflowRunInvocation.findFirst({
        where: heldReportInvocationWhere(input),
        select: { parentRecordId: true, memberOrdinal: true,
            run: { select: { admittedPresetPlacement: true, workflowAcceptedSnapshotEnvelope: true, executionInputEnvelope: true,
                automationScopeCaptured: true, automationScopeSessionId: true, createdAt: true } } },
    });
    if (!invocation) return 'report_claim_inactive' as const;
    if (!isHostedWorkflowReportPlacement(invocation.run.admittedPresetPlacement)) return 'report_not_declared' as const;
    // Hosted report placement admits exactly one authored step, in the first member of the Run root.
    if (!invocation.parentRecordId || invocation.memberOrdinal !== 0n) return 'report_claim_inactive' as const;
    const root = await tx.workflowRunInvocation.findFirst({
        where: { runId, parentRecordId: null, sequence: 0n, memberOrdinal: 0n, attempt: 0n }, select: { id: true },
    });
    if (root?.id !== invocation.parentRecordId) return 'report_claim_inactive' as const;
    const current = await readCurrentWorkflowRunInvocationRowInTx(tx, { runId, parentRecordId: root.id, memberOrdinal: 0n });
    if (current?.id !== invocationId) return 'report_claim_inactive' as const;
    const raw = invocation.run.executionInputEnvelope;
    if (raw === null) return 'report_not_declared' as const;
    const frozen = validateAutomationStoredContentEnvelopeOuterForMode({ raw, mode });
    if (frozen.kind !== 'available' || frozen.envelope.t !== 'plain') return 'report_not_declared' as const;
    const definition = AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(frozen.envelope.v).data?.inlineDefinition;
    const authored = definition?.blocks.length === 1 ? definition.blocks[0] : undefined;
    const declaration = authored?.kind === 'step' ? authored.reportFile : undefined;
    // The captured scope retains the address when deleting the Session clears the origin relation.
    const originSessionId = invocation.run.automationScopeCaptured ? invocation.run.automationScopeSessionId : null;
    if (authored?.kind !== 'step' || !declaration || !originSessionId) return 'report_not_declared' as const;

    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode,
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(invocation.run.workflowAcceptedSnapshotEnvelope),
    });
    const blocks = accepted.kind === 'available' ? accepted.content.definition.blocks : [];
    const occurrence = blocks.length === 1 ? blocks[0] : undefined;
    if (accepted.kind !== 'available' || accepted.content.origin?.originSessionId !== originSessionId
        || occurrence?.kind !== 'step' || occurrence.id !== authored.id
        || occurrence.reportFile?.name !== declaration.name || occurrence.reportFile.mimeType !== declaration.mimeType) {
        return 'report_not_declared' as const;
    }
    return { ...declaration, originSessionId, acceptedAt: invocation.run.createdAt.getTime() };
}

export async function inspectWorkflowRunReportUpload(input: WorkflowRunReportUpload): Promise<'admitted' | WorkflowRunReportRefusal> {
    return await inReadSnapshot(async tx => {
        const owner = await readWorkflowRunOwnerCurrentnessInTx(tx, input.accountId);
        const accepted = await readAcceptedReportInTx(tx, input, owner?.mode);
        if (typeof accepted === 'string') return accepted;
        const id = workflowRunReportFileId(input);
        if (await tx.workflowRunFile.findUnique({ where: { id }, select: { id: true } })) return 'admitted';
        const bytes = readStagedPrivateBinaryStoredSize('plain', input.upload.storedSizeBytes);
        return await checkWorkflowRunFileStorageBudgetInTx(tx, input.accountId, bytes) ? 'quota_exceeded' : 'admitted';
    }, { transactionClass: 'workflow-run-inspect-report-upload' });
}

export async function writeWorkflowRunReport(input: WorkflowRunReportUpload, staged?: StagedWorkflowRunFile):
    Promise<WorkflowRunReportOutcomeV1 | WorkflowRunReportRefusal> {
    if (!staged || staged.sizeBytes !== input.upload.storedSizeBytes) return 'invalid_input';
    const { accountId, runId, invocationId } = input;
    const id = workflowRunReportFileId(input);
    const identity = workflowRunReportArtifactIdentityV1(accountId, runId, invocationId);
    const blobId = deriveWorkflowReplacementId(['invocation_report_blob', identity.artifactId]);
    const content = { t: 'plain' as const, staged };
    await cleanupRejectedArtifactBlobUploads(accountId);
    const preparedBlob = await storeArtifactBlobCandidate(prepareArtifactBlobCandidate({
        accountId, artifactId: identity.artifactId, blobId, content,
    }));
    let artifactWritten = false;
    try {
        return await writeWorkflowRunInvocationFile<WorkflowRunReportOutcomeV1 | WorkflowRunReportRefusal>({
            accountId, runId, file: { id, ...content },
            acquirePublicationLocksInTx: async tx => {
                artifactWritten = false;
                const origin = await tx.automationRun.findFirst({
                    where: { id: runId, accountId, automationScopeCaptured: true }, select: { automationScopeSessionId: true },
                });
                if (origin?.automationScopeSessionId) {
                    await acquireSessionAccountCursorLocksInTx(tx, [origin.automationScopeSessionId], [accountId], {
                        intent: await resolveArtifactPublicationAdmissionIntent(tx),
                    });
                }
                await acquireWorkflowRunOwnerPublicationLocksInTx(tx, { accountId, runId });
            },
        }, async (tx, mode, save) => {
            if (mode === 'e2ee') return { status: 'discarded', reason: 'report_account_encryption_changed' };
            const accepted = await readAcceptedReportInTx(tx, input, mode);
            if (typeof accepted === 'string') return accepted;
            const incumbent = await tx.workflowRunFile.findUnique({ where: { id }, select: { storageKey: true, encryptionMode: true } });
            if (incumbent) {
                if (incumbent.encryptionMode !== 'plain') return 'storage_unavailable';
                const currentBytes = await openPrivateBinaryContent(workflowRunFileContentPath(accountId, runId, id), incumbent);
                if (createHash('sha256').update(currentBytes).digest('hex') !== staged.sha256) return 'report_file_conflict';
            } else {
                const bytes = readStagedPrivateBinaryStoredSize('plain', staged.sizeBytes);
                if (await checkWorkflowRunFileStorageBudgetInTx(tx, accountId, bytes)) return 'quota_exceeded';
                if (!await save()) return 'storage_unavailable';
            }

            const { originSessionId, name, mimeType, acceptedAt } = accepted;
            const returned: ArtifactReturnedV1 = { v: 1, at: acceptedAt, by: { kind: 'workflow_run', id: runId }, forSessionId: originSessionId };
            const result = await createArtifactTx(tx, {
                ...identity, actorUserId: accountId,
                authorizeWorkflowReportPublicationInTx: async tx => (await assertSessionCapabilityInTx({
                    tx, accountId, sessionId: originSessionId, capability: 'editSessionRecords',
                    authentication: backgroundDeliveryAuthentication(),
                })).ok,
                header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'published.v1', title: name, mime: mimeType, sizeBytes: staged.sizeBytes })),
                provenance: decodeBase64(encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({
                    artifactId: identity.artifactId, bodyVersion: 1, provenance: { returned },
                }))),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: {
                    blobId, mime: mimeType, sizeBytes: staged.sizeBytes, sha256: staged.sha256,
                } })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                blob: { blobId, content }, preparedBlob,
            });
            if (!result.ok) {
                const reason = result.error === 'artifact_access_forbidden' ? 'report_origin_unavailable' : 'report_publication_unavailable';
                return { status: 'kept', fileId: id, reason };
            }
            artifactWritten = result.didWrite;
            return { status: 'posted', artifactId: result.artifact.id };
        }, 'storage_unavailable');
    } catch (error) {
        artifactWritten = false;
        throw error;
    } finally {
        if (!artifactWritten) await discardAfterRefusal(() => discardArtifactBlobCandidate(preparedBlob));
    }
}
