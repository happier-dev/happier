import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { PluginUiActionFailureV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiProviderInternal } from './PluginUiProvider.js';
import { HappierReviewSummaryHost } from './ReviewSummaryHost.js';
import { Tabs } from './Tabs.js';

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
const EMPTY_WINDOW = { status: 'loaded', comments: [], pending: {}, cursor: null, rows: [], unavailableFindings: [] };
const encode = (value: unknown, revision: string) => ({ contentType: 'application/json',
  digest: `sha256:${revision.repeat(64)}`, bytes: new TextEncoder().encode(JSON.stringify(value)) });
const isDetail = (resource: Parameters<PluginUiHostApi['readResource']>[0]) =>
  'hostRead' in resource && resource.hostRead === 'review.get';

function mountSummary(reads: Pick<PluginUiHostApi, 'readResource'> & Partial<Pick<PluginUiHostApi, 'watchResource'>>) {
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
    ...reads,
  });
  const presentationHost = { renderMarkdown: () => null, renderCodeBlock: () => null, renderPopover: () => null,
    renderIcon: () => null };
  const panel = (value: 'overview' | 'files') => (
    <PluginUiProviderInternal context={context} hostApi={hostApi} presentationHost={presentationHost}>
      <Tabs value={value} onValueChange={() => {}} ariaLabel="Pull request" tabList="host">
        <Tabs.Item value="overview" title="Overview" retention="retain">
          <HappierReviewSummaryHost reviewId="review-1" />
        </Tabs.Item>
        <Tabs.Item value="files" title="Files" />
      </Tabs>
    </PluginUiProviderInternal>
  );
  const view = mountThroughReactNativeWeb(panel('overview'));
  return Object.assign(view, {
    presented,
    select: (value: 'overview' | 'files') => view.render(panel(value)),
    text: () => view.container.textContent ?? '',
    retry: () => [...view.container.querySelectorAll<HTMLElement>('[role="button"]')].find(button => button.textContent === 'Retry'),
  });
}

async function renderSummary(findings: unknown, detailError?: Error) {
  const view = mountSummary({ readResource: async resource => {
    if (isDetail(resource) && detailError) throw detailError;
    return encode(isDetail(resource) ? REVIEW : findings, '3');
  } });
  await vi.waitFor(() => expect(view.text()).toContain('Host words for'));
  return view;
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

  it('keeps the settled findings cause and Retry on a held reveal, and retries both reads', async () => {
    const failure = { ok: false, errorCode: 'database_transaction_timeout', error: 'database_transaction_timeout',
      details: { httpStatus: 503 } } satisfies PluginUiActionFailureV1;
    const failedWindow = { ...EMPTY_WINDOW, status: 'failed', comments: [FINDING_ROW.comment], rows: [FINDING_ROW], failure };
    const resolvedReview = { ...REVIEW, review: { ...REVIEW.review, counts: { total: 0, needsDecision: 0 } } };
    let releaseReveal!: () => void;
    const heldReveal = new Promise<void>(resolve => { releaseReveal = resolve; });
    let phase: 'original' | 'reveal' | 'retry' = 'original';
    const revealed = new Set<boolean>();
    const retried = new Set<boolean>();
    const view = mountSummary({
      watchResource: async () => ({ admittedDigest: encode(null, phase === 'original' ? '3' : '4').digest, dispose() {} }),
      readResource: async resource => {
        const detail = isDetail(resource);
        if (phase === 'original') return encode(detail ? REVIEW : failedWindow, '3');
        if (phase === 'reveal') {
          revealed.add(detail);
          await heldReveal;
          return encode(detail ? REVIEW : failedWindow, '4');
        }
        retried.add(detail);
        return encode(detail ? resolvedReview : EMPTY_WINDOW, '5');
      },
    });
    try {
      await vi.waitFor(() => expect(view.text()).toContain('Host words for database_transaction_timeout'));
      expect(view.text()).toContain(FINDING_ROW.finding.title);
      await view.select('files');
      phase = 'reveal';
      await view.select('overview');
      expect(revealed).toEqual(new Set([true, false]));
      expect(view.text()).not.toContain('1 finding to decide');
      expect(view.text()).not.toContain(FINDING_ROW.finding.title);
      expect(view.text()).toContain('Host words for database_transaction_timeout');
      expect(view.presented.at(-1)).toEqual(failure);
      const retry = view.retry();
      expect(retry).toBeDefined();
      phase = 'retry';
      await act(async () => { retry!.click(); });
      expect(retried).toEqual(new Set([true, false]));
      expect(view.text()).toContain('Nothing to fix');
      expect(view.text()).not.toContain('Host words for database_transaction_timeout');
    } finally {
      releaseReveal();
      view.unmount();
    }
  });

  it('keeps a transient detail error and Retry without restoring the outdated verdict on reveal', async () => {
    let reveal = false;
    const view = mountSummary({
      watchResource: async () => ({ admittedDigest: encode(null, reveal ? '4' : '3').digest, dispose() {} }),
      readResource: async resource => {
        if (isDetail(resource) && reveal) throw Object.assign(new Error('daemon offline'), { code: 'unavailable', retryable: true });
        return encode(isDetail(resource) ? REVIEW : EMPTY_WINDOW, reveal ? '4' : '3');
      },
    });
    try {
      await vi.waitFor(() => expect(view.text()).toContain('1 finding to decide'));
      await view.select('files');
      reveal = true;
      await view.select('overview');
      await vi.waitFor(() => expect(view.text()).toContain('This review didn’t open'));
      expect(view.text()).not.toContain('1 finding to decide');
      expect(view.retry()).toBeDefined();
    } finally { view.unmount(); }
  });
});
