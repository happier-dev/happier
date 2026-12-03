import type {
  ExternalSessionOperationRecordV1,
  ExternalSessionsSource,
} from '@happier-dev/protocol';

import type {
  ExternalSessionExecutionSurface,
  ExternalSessionTranscriptPage,
} from '@/session/external/providerOps';

import type { ExternalSessionPersistedTakeoverImportRecord } from './materializeAction';
import { ExternalSessionPersistedTakeoverPreflightError } from './persistedTakeoverPreflightError';
import {
  matchesExternalSessionSourceGenerationAnchor,
} from './sourceGenerationAnchor';

export type ExternalSessionPersistedTakeoverContinuityRequirement =
  | 'allow_advanced_for_catch_up'
  | 'already_current_for_admission';

export async function assertExternalSessionPersistedTakeoverSourceContinuity(
  input: Readonly<{
    record: ExternalSessionPersistedTakeoverImportRecord;
    providerOps: Pick<ExternalSessionExecutionSurface, 'readAfterTranscript'>;
    source: ExternalSessionsSource;
    requirement: ExternalSessionPersistedTakeoverContinuityRequirement;
  }>,
): Promise<void> {
  const sourceSnapshotEvidenceRef =
    input.record.canonicalOwnerEvidence.sourceSnapshotEvidenceRef;
  if (!sourceSnapshotEvidenceRef) {
    throw new ExternalSessionPersistedTakeoverPreflightError(
      'source_unavailable',
      'Persisted takeover source-generation evidence is unavailable.',
    );
  }
  if (input.record.phase === 'validating') {
    assertSourceGeneration(input.record.request.source.sourceGeneration, sourceSnapshotEvidenceRef);
  }
  await assertSourceContinuity({
    ...input,
    cursor: sourceSnapshotEvidenceRef,
    remoteSessionId: input.record.request.source.remoteSessionId,
  });
}

type ExternalLinkedTakeoverRecord = ExternalSessionOperationRecordV1 & Readonly<{
  request: Extract<
    ExternalSessionOperationRecordV1['request'],
    { plan: 'takeover' }
  > & Readonly<{ targetStorageMode: 'external-linked' }>;
}>;

export async function assertExternalSessionExternalLinkedTakeoverSourceContinuity(
  input: Readonly<{
    record: ExternalLinkedTakeoverRecord;
    providerOps: Pick<ExternalSessionExecutionSurface, 'readAfterTranscript'>;
    source: ExternalSessionsSource;
  }>,
): Promise<void> {
  const sourceSnapshotEvidenceRef =
    input.record.canonicalOwnerEvidence.sourceSnapshotEvidenceRef;
  if (!sourceSnapshotEvidenceRef) {
    throw new ExternalSessionPersistedTakeoverPreflightError(
      'source_unavailable',
      'External-linked takeover source-generation evidence is unavailable.',
    );
  }
  assertSourceGeneration(input.record.request.source.sourceGeneration, sourceSnapshotEvidenceRef);
  await assertSourceContinuity({
    ...input,
    cursor: sourceSnapshotEvidenceRef,
    remoteSessionId: input.record.request.source.remoteSessionId,
    requirement: 'allow_advanced_for_catch_up',
  });
}

function assertSourceGeneration(sourceGeneration: string, evidenceRef: string): void {
  if (!matchesExternalSessionSourceGenerationAnchor(sourceGeneration, evidenceRef)) {
    throw new ExternalSessionPersistedTakeoverPreflightError(
      'source_changed',
      'Takeover source-generation evidence no longer matches.',
    );
  }
}

export function assertTakeoverSourceRecordsReadable(
  diagnostics: ExternalSessionTranscriptPage['diagnostics'],
): void {
  if (diagnostics?.some((diagnostic) => diagnostic.severity === 'required')) {
    throw new ExternalSessionPersistedTakeoverPreflightError(
      'required_items_failed',
      'One or more required source records could not be read.',
    );
  }
}

async function assertSourceContinuity(input: Readonly<{
  providerOps: Pick<ExternalSessionExecutionSurface, 'readAfterTranscript'>;
  source: ExternalSessionsSource;
  remoteSessionId: string;
  cursor: string;
  requirement: ExternalSessionPersistedTakeoverContinuityRequirement;
}>): Promise<void> {
  const continuity = await input.providerOps.readAfterTranscript?.({
    source: input.source,
    remoteSessionId: input.remoteSessionId,
    cursor: input.cursor,
    maxBytes: 512 * 1024,
    maxItems: 1,
  }).catch(() => null);
  if (continuity?.outcome === 'advanced' || continuity?.outcome === 'read_failed') {
    assertTakeoverSourceRecordsReadable(continuity.diagnostics);
  }
  switch (continuity?.outcome) {
    case 'already_current':
      return;
    case 'advanced':
      if (input.requirement === 'allow_advanced_for_catch_up') return;
      throw new ExternalSessionPersistedTakeoverPreflightError(
        'source_changed',
        'Takeover source advanced after final catch-up.',
      );
    case 'gap_or_cursor_expired':
    case 'source_replaced':
      throw new ExternalSessionPersistedTakeoverPreflightError(
        'source_changed',
        'Takeover source continuity changed.',
      );
    case 'read_failed':
      throw new ExternalSessionPersistedTakeoverPreflightError(
        'read_failed',
        'Takeover could not read the source transcript.',
      );
    default:
      throw new ExternalSessionPersistedTakeoverPreflightError(
        'source_unavailable',
        'Takeover source continuity could not be revalidated.',
      );
  }
}
