import * as React from 'react';
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import type { PluginUiActionFailureV1 } from '@happier-dev/plugin-sdk/ui';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiProviderInternal } from './PluginUiProvider.js';
import { HappierReviewSummaryHost } from './ReviewSummaryHost.js';

// Host Resource bodies in the shape the app's admitted `review.get` and `reviews.comments.list` producers return.
// The finding window carries the comment-window owner's typed failure as `failure` (REV-F-PRHEAD-1213, board 16:03).
const REVIEW = {
  review: { reviewId: 'review-1', projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
    state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
    counts: { total: 1, needsDecision: 1 } },
  human: { reviewId: 'review-1', roundOrdinal: 1, requests: [], verdicts: [],
    needsYou: { reviewId: 'review-1', roundOrdinal: 1, reason: 'review_needs_you', needsYou: true,
      requestedVerdict: false, pendingDecisions: true, canSubmitVerdict: false } },
};
const FINDING_ROW = {
  rowId: 'finding-1',
  finding: { id: 'finding-1', title: 'Retry loses the socket', severity: 'high', category: 'correctness',
    summary: 'The reconnect path drops the socket it retries.' },
  comment: { id: 'finding-1', reviewId: 'review-1', state: 'open', reviewTriageStatus: null, transitions: [], edits: [] },
};
async function renderSummary(findings: unknown, detailError?: Error) {
  const context = createSurfaceContext();
  const presented: PluginUiActionFailureV1[] = [];
  const stub = createHostApiStub(context);
  const hostApi = createHostApiStub(context, {
    // The host's presenter turns the owner's typed failure into the reader's words.
    version: () => ({ ...stub.version(), methods: [...stub.version().methods, 'presentActionFailure'] }),
    presentActionFailure: async failure => {
      presented.push(failure);
      return { reason: `Host words for ${failure.errorCode}`, nextStep: null,
        technicalDetails: [{ key: 'code', label: 'Code', value: failure.errorCode }] };
    },
    readResource: async resource => {
      const isDetail = 'hostRead' in resource && resource.hostRead === 'review.get';
      if (isDetail && detailError) throw detailError;
      return { contentType: 'application/json', digest: `sha256:${'3'.repeat(64)}`,
        bytes: new TextEncoder().encode(JSON.stringify(isDetail ? REVIEW : findings)) };
    },
  });
  const presentationHost = { renderMarkdown: () => null, renderCodeBlock: () => null, renderPopover: () => null,
    renderIcon: () => null };
  const view = mountThroughReactNativeWeb(
    <PluginUiProviderInternal context={context} hostApi={hostApi} presentationHost={presentationHost}>
      <HappierReviewSummaryHost reviewId="review-1" />
    </PluginUiProviderInternal>,
  );
  for (let attempt = 0; attempt < 40 && !view.container.textContent?.includes('Host words for'); attempt += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }
  return Object.assign(view, { presented });
}

describe('HappierReviewSummaryHost finding window failure (REAUDIT-1215 gap 2)', () => {
  it('keeps retained findings and says the owner\'s typed refresh failure beside them, never a generic line', async () => {
    const failure = { ok: false, errorCode: 'database_transaction_timeout', error: 'database_transaction_timeout',
      details: { httpStatus: 503 } } satisfies PluginUiActionFailureV1;
    const view = await renderSummary({ status: 'failed', comments: [FINDING_ROW.comment], pending: {}, cursor: null,
      rows: [FINDING_ROW], unavailableFindings: [], failure });
    try {
      const text = view.container.textContent ?? '';
      expect(text).toContain('Retry loses the socket');
      expect(text).toContain('Host words for database_transaction_timeout');
      expect(text).not.toContain('This review didn’t open');
      // The owner's envelope reaches the host presenter unchanged.
      expect(view.presented[0]).toEqual(failure);
    } finally { view.unmount(); }
  });

  it('shows the window owner\'s refusal when both reads lose access to the Review', async () => {
    // The comments route returns this typed 404. The detail Resource rejects with its owner’s refusal.
    const failure = { ok: false, errorCode: 'review_comment_not_found', error: 'Review not found',
      details: { httpStatus: 404 } } satisfies PluginUiActionFailureV1;
    const detailError = Object.assign(new Error('review_not_found'), { code: 'permission_denied', retryable: false });
    const view = await renderSummary({ status: 'failed', comments: [], pending: {}, cursor: null,
      rows: [], unavailableFindings: [], failure }, detailError);
    try {
      const text = view.container.textContent ?? '';
      expect(text).not.toContain('Retry loses the socket');
      expect(view.presented[0]).toEqual(failure);
      expect(text).toContain('Host words for review_comment_not_found');
      expect(text).not.toContain('This review didn’t open');
    } finally { view.unmount(); }
  });
});
