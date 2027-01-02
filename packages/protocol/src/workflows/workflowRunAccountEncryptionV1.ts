import { AccountEncryptionMigrateWorkflowRunDirectiveSchema, type AccountEncryptionMigrateAutomationsInventoryResponse,
  type AccountEncryptionMigrateWorkflowRunDirective } from '../account/encryptionMigrate.js';
import type { AvailableAutomationAccountEncryptionV1 } from '../automations/automationAccountCurrentnessV1.js';
import type { VerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import type { BinaryBlobReferenceV1 } from '../storage/binaryBlobV1.js';
import { isWorkflowRunRevisionRecordV1 } from './workflowRunStorageV1.js';
import { prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1, type WorkflowRunDataKeyV1 } from './workflowRunDataKeyV1.js';
import {
  parseWorkflowStoredContentEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  openWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1,
  openWorkflowCheckpointStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  openWorkflowProgressSnapshotV1, sealWorkflowProgressStoredEnvelopeV1, sealWorkflowDestinationProgressV1,
  openWorkflowFinalResultStoredEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1,
  openWorkflowResultRecipientStoredEnvelopeV1, sealWorkflowResultRecipientStoredEnvelopeV1,
  openWorkflowInvocationFilmStoredEnvelopeV1, sealWorkflowInvocationFilmStoredEnvelopeV1,
  openWorkflowRunRevisionStoredEnvelopeV1, sealWorkflowRunRevisionStoredEnvelopeV1,
} from './workflowStoredContentV1.js';

type FilmMigration = NonNullable<AccountEncryptionMigrateWorkflowRunDirective['invocations'][number]['film']>;
export type WorkflowRunFileConversionSourceV1 =
  | Readonly<{ reference: BinaryBlobReferenceV1; fileId?: never }>
  | Readonly<{ reference?: never; fileId: string }>;

export type StageWorkflowRunFilmConversionV1 = (input: Readonly<{
  runId: string;
  source: WorkflowRunDataKeyV1;
  target: WorkflowRunDataKeyV1;
}> & WorkflowRunFileConversionSourceV1) => Promise<Omit<NonNullable<FilmMigration['file']>, 'fileId'>>;

/** Stages all current private Run rows under one replacement key in the active V4 directive. */
export async function convertWorkflowRunAccountEncryptionV1(params: Readonly<{
  accountId: string;
  run: AccountEncryptionMigrateAutomationsInventoryResponse['runs'][number];
  sourceEncryption: AvailableAutomationAccountEncryptionV1;
  homeId?: string;
  randomBytes: (length: number) => Uint8Array;
  stageFilm?: StageWorkflowRunFilmConversionV1;
}> & (
  // The target does not activate or override the persisted Account mode.
  | Readonly<{ targetEncryption: AvailableAutomationAccountEncryptionV1; targetAccountRecipient?: never }>
  | Readonly<{ targetEncryption?: never; targetAccountRecipient: VerifiedOtherResourceRecipientV1; targetContentRoot: Uint8Array }>
)): Promise<Readonly<{ workflow: AccountEncryptionMigrateWorkflowRunDirective; resultEnvelope: string | null }>> {
  const source = params.run.workflow;
  const unavailable = () => Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
  if (!source || source.keyCensus.runId !== params.run.runId || source.keyCensus.ownerAccountId !== params.accountId) throw unavailable();
  const resolved = await resolveWorkflowRunDataKeyV1({ encryption: params.sourceEncryption, census: source.keyCensus });
  if (resolved.kind !== 'available') throw unavailable();
  const openMode = resolved.encryption.runCrypto;
  const binding = { v: 1 as const, accountId: params.accountId, runId: params.run.runId };
  const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...openMode,
    binding: { ...binding, purpose: 'accepted_snapshot' },
    envelope: parseWorkflowStoredContentEnvelopeV1(source.acceptedSnapshotEnvelope) });
  if (accepted.kind !== 'available') throw unavailable();
  // The Home could read a Plain Run until now, so it still names the Team. An encrypted Run names its own.
  const visibleTeamId = openMode.mode === 'plain' ? source.keyCensus.visibleTeamId ?? undefined : accepted.content.visibleTeamId;
  const prepared = await prepareWorkflowRunDataKeyV1({ accountId: params.accountId, homeId: params.homeId,
    ...(params.targetAccountRecipient ? { targetAccountRecipient: params.targetAccountRecipient, targetContentRoot: params.targetContentRoot }
      : { encryption: params.targetEncryption }),
    census: source.keyCensus, visibleTeamId, randomBytes: params.randomBytes });
  const sealMode = prepared.runCrypto.mode === 'plain' ? prepared.runCrypto
    : { ...prepared.runCrypto, randomBytes: params.randomBytes };
  const { acceptedEnvelope: acceptedSnapshotEnvelope, displayEnvelope: displaySummaryEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
    ...sealMode, accountId: binding.accountId, runId: binding.runId,
    acceptedSnapshot: { ...accepted.content, ...(visibleTeamId ? { visibleTeamId } : {}),
      materializedLeaves: sealMode.mode === 'plain'
        ? accepted.content.materializedLeaves.map(({ automaticDeploymentOwner: _owner, automaticDeploymentSourceOwner: _sourceOwner, ...leaf }) => leaf)
        : accepted.content.materializedLeaves },
  });
  let checkpointEnvelope: string | null = null;
  if (source.checkpointEnvelope !== null) {
    const checkpoint = openWorkflowCheckpointStoredEnvelopeV1({ ...openMode,
      binding: { ...binding, purpose: 'checkpoint' }, envelope: parseWorkflowStoredContentEnvelopeV1(source.checkpointEnvelope) });
    if (checkpoint.kind !== 'available') throw unavailable();
    checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      ...sealMode, binding: { ...binding, purpose: 'checkpoint' }, checkpoint: checkpoint.content,
    }));
  }
  let resultEnvelope: string | null = null;
  if (params.run.resultEnvelope !== null) {
    const finalResult = openWorkflowFinalResultStoredEnvelopeV1({ ...openMode,
      binding: { ...binding, purpose: 'final_result' }, envelope: parseWorkflowStoredContentEnvelopeV1(params.run.resultEnvelope) });
    if (finalResult.kind !== 'available') throw unavailable();
    resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
      ...sealMode, binding: { ...binding, purpose: 'final_result' }, finalResult: finalResult.content,
    }));
  }
  const sourceRecipient = source.resultRecipientEnvelope;
  let resultRecipient: AccountEncryptionMigrateWorkflowRunDirective['resultRecipient'];
  if (sourceRecipient !== undefined) {
    const recipientBinding = { ...binding, purpose: 'result_recipient' } as const;
    const opened = openWorkflowResultRecipientStoredEnvelopeV1({ ...openMode,
      binding: recipientBinding, envelope: parseWorkflowStoredContentEnvelopeV1(sourceRecipient) });
    if (opened.kind !== 'available') throw unavailable();
    resultRecipient = { sourceEnvelope: sourceRecipient,
      envelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowResultRecipientStoredEnvelopeV1({
        ...sealMode, binding: recipientBinding, recipientSessionId: opened.recipientSessionId,
      })) };
  }
  const invocations: AccountEncryptionMigrateWorkflowRunDirective['invocations'] = [];
  for (const row of source.invocations) {
    const { index } = row;
    if (index.runId !== params.run.runId) throw unavailable();
    if (isWorkflowRunRevisionRecordV1(index)) {
      if (row.destinationEnvelopes?.length) throw unavailable();
      const revisionBinding = { ...binding, purpose: 'run_revision' as const, recordId: index.id, revision: Number(index.attempt) };
      const opened = openWorkflowRunRevisionStoredEnvelopeV1({ ...openMode, binding: revisionBinding,
        envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) });
      if (opened.kind !== 'available') throw unavailable();
      invocations.push({ id: index.id, expectedContentRevision: index.contentRevision, sourceContentEnvelope: row.contentEnvelope,
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
          ...sealMode, binding: revisionBinding, revision: opened.content,
        })) });
      continue;
    }
    const rowBinding = { ...binding, purpose: 'invocation_progress' as const,
      recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
      memberOrdinal: index.memberOrdinal, attempt: index.attempt };
    const opened = openWorkflowProgressSnapshotV1({ ...openMode, binding: rowBinding,
      envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope), destinationEnvelopes: row.destinationEnvelopes });
    if (opened.kind !== 'available') throw unavailable();
    let progress = opened.content;
    let destinationEnvelopes: string[] | undefined;
    if (progress.destinationSnapshotDigest !== undefined) {
      const { stepProgress } = progress;
      if (!stepProgress?.destinations) throw unavailable();
      const { destinations, ...counts } = stepProgress;
      progress = { ...progress, stepProgress: counts };
      destinationEnvelopes = destinations.map((content, ordinal) =>
        sealWorkflowDestinationProgressV1({ ...sealMode, accountId: binding.accountId, runId: binding.runId, ordinal, content }));
    } else if (row.destinationEnvelopes?.length) {
      throw unavailable();
    }
    let film: FilmMigration | undefined;
    if (row.filmEnvelope !== undefined) {
      const filmBinding = { ...binding, purpose: 'invocation_film' as const, recordId: index.id };
      const openedFilm = openWorkflowInvocationFilmStoredEnvelopeV1({ ...openMode, binding: filmBinding,
        envelope: parseWorkflowStoredContentEnvelopeV1(row.filmEnvelope) });
      if (openedFilm.kind !== 'available') throw unavailable();
      const content = openedFilm.content.status === 'saving'
        ? { status: 'not_kept', reason: 'storage_unavailable' } as const
        : openedFilm.content;
      let file: FilmMigration['file'];
      if (content.status === 'kept') {
        if (!params.stageFilm) throw unavailable();
        file = { fileId: content.download.blobId, ...await params.stageFilm({
          runId: binding.runId, reference: content.download, source: openMode, target: prepared.runCrypto,
        }) };
      }
      film = { sourceEnvelope: row.filmEnvelope, envelope: serializeWorkflowStoredContentEnvelopeV1(
        sealWorkflowInvocationFilmStoredEnvelopeV1({ ...sealMode, binding: filmBinding, film: content })),
        ...(file ? { file } : {}) };
    }
    let reportFile: AccountEncryptionMigrateWorkflowRunDirective['invocations'][number]['reportFile'];
    if (row.reportFile) {
      if (!params.stageFilm) throw unavailable();
      reportFile = { fileId: row.reportFile, ...await params.stageFilm({
        runId: binding.runId, fileId: row.reportFile, source: openMode, target: prepared.runCrypto,
      }) };
    }
    invocations.push({ id: index.id, expectedContentRevision: index.contentRevision, sourceContentEnvelope: row.contentEnvelope,
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        ...sealMode, binding: rowBinding, progress,
      })),
      ...(destinationEnvelopes?.length ? { destinationEnvelopes } : {}),
      ...(film ? { film } : {}),
      ...(reportFile ? { reportFile } : {}) });
  }
  return { resultEnvelope, workflow: AccountEncryptionMigrateWorkflowRunDirectiveSchema.parse({
    sourceAcceptedSnapshotEnvelope: source.acceptedSnapshotEnvelope, acceptedSnapshotEnvelope, displaySummaryEnvelope,
    sourceCheckpointEnvelope: source.checkpointEnvelope, checkpointEnvelope,
    ...(resultRecipient ? { resultRecipient } : {}),
    expectedDataEncryptionKey: source.keyCensus.dataEncryptionKey,
    recipientKeyEnvelopes: prepared.recipientKeyEnvelopes, invocations,
  }) };
}
