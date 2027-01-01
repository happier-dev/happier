import {
  createReviewRecordPortV1,
  openReviewArtifactV1,
  ReviewArtifactBodyV1Schema,
  ReviewMetadataV1Schema,
  ReviewMetadataWriteV1Schema,
  type ReviewArtifactBodyV1,
  type ReviewArtifactTransportV1,
  type ReviewMetadataV1,
  type ReviewRecordPortV1,
} from './reviewArtifactV1.js';

/** Replace only Artifact persistence; Review admission, content and settlement stay real. */
export function createInMemoryReviewRecordPortV1(options: Readonly<{ beforeCreate?: () => void; afterCreate?: () => void }> = {}): ReviewRecordPortV1 & Readonly<{
  readMetadata(reviewId: string): ReviewMetadataV1 | null;
  editBody(reviewId: string, edit: (body: ReviewArtifactBodyV1) => ReviewArtifactBodyV1): void;
  readTransportCounts(): Readonly<{ reads: number; creates: number; updates: number }>;
}> {
  type Row = NonNullable<Awaited<ReturnType<ReviewArtifactTransportV1['read']>>> & {
    reviewMetadata: ReviewMetadataV1;
    roundRuns: Map<number, { runId: string; composedRunId?: string }>;
  };
  const rows = new Map<string, Row>();
  const counts = { reads: 0, creates: 0, updates: 0 };
  const records = createReviewRecordPortV1({
    read: async (artifactId, options) => {
      counts.reads++;
      options?.signal?.throwIfAborted();
      return rows.get(artifactId) ?? null;
    },
    create: async input => {
      counts.creates++;
      input.signal?.throwIfAborted();
      options.beforeCreate?.();
      if (rows.has(input.artifactId)) throw Object.assign(new Error('artifact_already_exists'), { code: 'conflict' });
      const row: Row = { artifactId: input.artifactId, header: input.header, body: input.body,
        reviewMetadata: ReviewMetadataV1Schema.parse(input.reviewMetadata),
        roundRuns: new Map(), revision: { headerVersion: 1, bodyVersion: 1 } };
      if (row.reviewMetadata.workflowRunId) {
        row.roundRuns.set(row.reviewMetadata.currentRoundOrdinal, { runId: row.reviewMetadata.workflowRunId });
      }
      rows.set(input.artifactId, row);
      options.afterCreate?.();
      return row;
    },
    linkWorkflowRun: async input => {
      input.signal?.throwIfAborted();
      const row = rows.get(input.artifactId);
      if (!row) return { ok: false, errorCode: 'not_found' };
      if (row.revision.headerVersion !== input.expectedRevision.headerVersion
        || row.revision.bodyVersion !== input.expectedRevision.bodyVersion) {
        return { ok: false, errorCode: 'version_mismatch' };
      }
      const { currentRoundOrdinal, workflowRunId, composedWorkflowRunId } = input.reviewMetadata;
      const run = row.roundRuns.get(currentRoundOrdinal);
      if (currentRoundOrdinal !== row.reviewMetadata.currentRoundOrdinal
        || (composedWorkflowRunId ? run?.runId !== workflowRunId || run.composedRunId !== undefined : run !== undefined)) {
        return { ok: false, errorCode: 'review_round_binding_mismatch' };
      }
      row.roundRuns.set(currentRoundOrdinal, { runId: workflowRunId,
        ...(composedWorkflowRunId ? { composedRunId: composedWorkflowRunId } : {}) });
      if (currentRoundOrdinal === 1 && row.reviewMetadata.workflowRunId == null) {
        row.reviewMetadata = { ...row.reviewMetadata, workflowRunId };
      }
      return { ok: true };
    },
    update: async input => {
      counts.updates++;
      input.signal?.throwIfAborted();
      const previous = rows.get(input.artifactId);
      if (!previous) return { ok: false, errorCode: 'artifact_not_found' };
      if (previous.revision.headerVersion !== input.expectedRevision.headerVersion
        || previous.revision.bodyVersion !== input.expectedRevision.bodyVersion) {
        return { ok: false, errorCode: 'version_mismatch' };
      }
      const revision = { headerVersion: previous.revision.headerVersion + 1, bodyVersion: previous.revision.bodyVersion + 1 };
      const metadata = input.reviewMetadata && ReviewMetadataWriteV1Schema.parse(input.reviewMetadata);
      const patch = metadata && 'startedAt' in metadata ? {
        state: metadata.state, currentRoundOrdinal: metadata.currentRoundOrdinal,
        startedAt: metadata.startedAt, finishedAt: metadata.finishedAt, sourceSessionId: metadata.sourceSessionId,
      } : metadata;
      const reviewMetadata = ReviewMetadataV1Schema.parse({ ...previous.reviewMetadata, ...patch });
      if (metadata && 'startedAt' in metadata && metadata.workflowRunId) {
        previous.roundRuns.set(metadata.currentRoundOrdinal, { runId: metadata.workflowRunId });
      }
      rows.set(input.artifactId, { ...previous, header: input.header, body: input.body, revision, reviewMetadata });
      return { ok: true, revision };
    },
  });
  return { ...records, readMetadata: reviewId => rows.get(reviewId)?.reviewMetadata ?? null,
    editBody: (reviewId, edit) => {
      const row = rows.get(reviewId);
      if (!row) throw new Error('Review fixture record is unavailable');
      const { rounds } = openReviewArtifactV1(row);
      const body = ReviewArtifactBodyV1Schema.parse(edit({ v: 1, rounds }));
      rows.set(reviewId, { ...row, body: JSON.stringify(body),
        revision: { ...row.revision, bodyVersion: row.revision.bodyVersion + 1 } });
    },
    readTransportCounts: () => ({ ...counts }) };
}
