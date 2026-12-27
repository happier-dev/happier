import { resolvePluginLocalizedStringV2Text, type PluginLocalizedStringV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { randomBytes, randomUUID } from 'node:crypto';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { WorkflowAcceptedCloudSnapshotV1Schema, type WorkflowAcceptedCloudSnapshotV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import {
    sealWorkflowFinalResultStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    sealWorkflowRunAcceptedEnvelopesV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { createArtifactTx } from '@/app/artifacts/artifactWriteService';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { sealDataKeyForAccountRecipient } from '@/app/encryption/sealToAccountRecipient';
import { resolveHostedDeployReviewInTx } from '@/app/growth/growthStore';
import type { Tx } from '@/storage/inTx';
import { encodeStoredText } from '@/storage/storedContent';
import { storeWorkflowRunInitialKeyEnvelopesInTx } from './workflowRunAccess';

export type CloudWorkflowTemplateOutput = Readonly<{
    accepted: WorkflowAcceptedCloudSnapshotV1;
    blockId: string;
    document?: Readonly<{ title: string; markdown: string }>;
    result: Readonly<Record<string, JsonValue>>;
    deployReviewSiteId?: string;
}>;

/** Deployed templates bind one Home-run Action and its authored final output at admission. */
export function prepareCloudWorkflowTemplate(input: Readonly<{
    automationId: string; workflow: Readonly<{ definition: unknown; title: PluginLocalizedStringV2; description?: PluginLocalizedStringV2 }>;
    inputs: Readonly<Record<string, JsonValue>>;
}>) {
    const { workflow, automationId, inputs } = input;
    const accepted = WorkflowAcceptedCloudSnapshotV1Schema.safeParse({
        source: { kind: 'automation', automationId },
        definition: workflow.definition, authoredDefinition: workflow.definition, inputs,
        metadata: { title: resolvePluginLocalizedStringV2Text(workflow.title),
            ...(workflow.description === undefined ? {} : { description: resolvePluginLocalizedStringV2Text(workflow.description) }) },
        machineId: null, executionTarget: null, workspaceTarget: null, startedBy: 'trigger',
        targetSessionIds: [], workDepth: 0, materializedLeaves: [], frozenChildren: {},
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' },
    });
    if (!accepted.success) return null;
    const { blocks, finalOutput: output } = accepted.data.definition;
    const block = blocks[0];
    if (blocks.length !== 1 || block?.kind !== 'action'
        || output?.kind !== 'result' || output.producer.blockId !== block.id
        || output.producer.scope.kind !== 'current' || output.path.length !== 0) return null;
    return { accepted: accepted.data, blockId: block.id };
}

/** The admitted occurrence gets the same Workflow identity before a worker can claim it. */
export function preparePlainCloudWorkflowRun(input: Readonly<{
    accountId: string; runId: string; acceptedSnapshot: WorkflowAcceptedCloudSnapshotV1;
}>) {
    const accepted = sealWorkflowRunAcceptedEnvelopesV1({ ...input, mode: 'plain' });
    return {
        workflowAcceptedSnapshotEnvelope: accepted.acceptedEnvelope,
        workflowDisplaySummaryEnvelope: accepted.displayEnvelope,
        workflowHasCleanup: accepted.hasCleanup,
    };
}

/** Hosted Workflow results require a plain Account or a current PQ recipient. */
export async function readCloudWorkflowTemplateRecipientInTx(tx: Tx, accountId: string) {
    const recipient = await readAccountSealRecipientInTx(tx, accountId);
    if (recipient.kind === 'unavailable') return { ok: false, error: recipient.reason } as const;
    if (recipient.kind === 'legacy') return { ok: false, error: 'update_required' } as const;
    return { ok: true, recipient } as const;
}

/** The active Cloud occurrence owns the document and exact Workflow result in one commit. */
export async function settleCloudWorkflowTemplateOutputInTx(tx: Tx, input: Readonly<{
    accountId: string; runId: string; output: CloudWorkflowTemplateOutput;
}>) {
    const { accountId, runId, output } = input;
    const readiness = await readCloudWorkflowTemplateRecipientInTx(tx, accountId);
    if (!readiness.ok) return readiness;
    const { recipient } = readiness;
    const prepared = recipient.kind === 'plain' ? { runCrypto: { mode: 'plain' as const }, recipientKeyEnvelopes: [] }
        : await prepareWorkflowRunDataKeyV1({ accountId, targetAccountRecipient: recipient.recipient, randomBytes });
    const crypto = prepared.runCrypto.mode === 'plain' ? prepared.runCrypto : { ...prepared.runCrypto, randomBytes };
    const artifactKey = output.document && recipient.kind !== 'plain' ? randomBytes(32) : null;
    try {
        let written: { artifactId: string; createdAt: number } | undefined;
        if (output.document) {
            const header = { kind: 'markdown', title: output.document.title };
            const body = { body: output.document.markdown };
            const artifactId = randomUUID();
            const saved = await createArtifactTx(tx, {
                actorUserId: accountId, artifactId, kind: deriveArtifactStoredKindV1(header),
                header: artifactKey ? await sealSessionDataKeyBundleV0(header, artifactKey)
                    : Buffer.from(encodePlainArtifactStoredContent(header), 'base64'),
                body: artifactKey ? await sealSessionDataKeyBundleV0(body, artifactKey)
                    : Buffer.from(encodePlainArtifactStoredContent(body), 'base64'),
                dataEncryptionKey: artifactKey && recipient.kind === 'other'
                    ? await sealDataKeyForAccountRecipient({ recipient, purpose: 'artifact', dataKey: artifactKey })
                    : Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
                ...(recipient.kind === 'other' ? {
                    expectedOwnerContentPublicKeyFingerprint: recipient.recipient.bindingFingerprint,
                } : {}),
            });
            if (!saved.ok) return saved;
            written = { artifactId, createdAt: saved.artifact.createdAt.getTime() };
        }
        const retained = output.deployReviewSiteId === undefined ? null
            : await resolveHostedDeployReviewInTx(tx, accountId, output.deployReviewSiteId, written);
        const result = { ...output.result, ...(written ? { artifactId: written.artifactId }
            : retained ? { artifactId: retained.artifactId, artifactCreatedAt: retained.createdAt } : {}) };
        const root = randomUUID();
        const leaf = randomUUID();
        const invocations = [
            { id: root, parentRecordId: null, sequence: 0n, blockId: '$root', blockKind: 'root' as const },
            { id: leaf, parentRecordId: root, sequence: 1n, blockId: output.blockId, blockKind: 'action' as const },
        ];
        for (const row of invocations) {
            const { id, parentRecordId, sequence, blockId, blockKind } = row;
            const envelope = sealWorkflowProgressStoredEnvelopeV1({
                ...crypto, binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id,
                    sequence: sequence.toString(), parentRecordId, memberOrdinal: '0', attempt: '0' },
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId, scope: [] },
                    blockKind, attempt: '0', logicalInvocationRecordId: id, ...(blockKind === 'action' ? { result } : {}) },
            });
            await tx.workflowRunInvocation.create({ data: {
                id, runId, parentRecordId, sequence, memberOrdinal: 0n, attempt: 0n, lifecycle: 'completed',
                contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(envelope),
            }, select: { id: true } });
        }
        const accepted = crypto.mode === 'e2ee'
            ? sealWorkflowRunAcceptedEnvelopesV1({ ...crypto, accountId, runId, acceptedSnapshot: output.accepted })
            : null;
        const finalResult = encodeStoredText(serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            ...crypto, binding: { v: 1, purpose: 'final_result', accountId, runId },
            finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'json', value: result },
                producerInvocation: { recordId: leaf } },
        })));
        await storeWorkflowRunInitialKeyEnvelopesInTx(tx, { actorAccountId: accountId, runId,
            sourceArtifactId: null, visibleTeamId: null, encryptionMode: crypto.mode,
            recipientKeyEnvelopes: prepared.recipientKeyEnvelopes });
        return { ok: true, runData: {
            ...(accepted && {
                workflowAcceptedSnapshotEnvelope: accepted.acceptedEnvelope,
                workflowDisplaySummaryEnvelope: accepted.displayEnvelope,
                workflowHasCleanup: accepted.hasCleanup, workflowCustodyState: 'settled' as const,
            }),
            resultEnvelope: finalResult.value, resultEnvelopeBytes: finalResult.bytes,
        } } as const;
    } finally {
        if (crypto.mode === 'e2ee') crypto.runDataKey.fill(0);
        artifactKey?.fill(0);
    }
}
