import * as React from 'react';
import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { PluginUiProviderInternal } from './PluginUiProvider.js';
import { HappierReviewSummaryHost } from './ReviewSummaryHost.js';
import type { PluginUiPresentationHost } from '../presentationHost/context.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);

// The host Resource is the plugin realm's boundary: these bodies have the shape the app's admitted `review.get` and
// `reviews.comments.list` producers return, including the round's reviewed head (PRHEAD's host projection).
function reviewGet(reviewedHead: string | null) {
  return {
    review: {
      reviewId: 'review-1',
      projectSourceId: null,
      workflowId: null,
      subjectKind: 'repository',
      sourceKind: 'direct',
      state: 'completed',
      currentRoundOrdinal: 1,
      startedAt: 1,
      finishedAt: 2,
      createdAt: 1,
      updatedAt: 2,
      counts: { total: 0, needsDecision: 0 },
    },
    human: {
      reviewId: 'review-1',
      roundOrdinal: 1,
      requests: [],
      verdicts: [],
      needsYou: {
        reviewId: 'review-1',
        roundOrdinal: 1,
        reason: 'review_needs_you',
        needsYou: false,
        requestedVerdict: false,
        pendingDecisions: false,
        canSubmitVerdict: false,
      },
    },
    ...(reviewedHead === null
      ? {}
      : { roundRevision: { roundOrdinal: 1, reviewedHead } }),
    roundQuality: { roundOrdinal: 1, aggregation: 'lowest', score: 3, reviewers: [{ displayName: 'Codex', score: 3 }] },
  };
}
const EMPTY_FINDINGS = {
  status: 'loaded',
  comments: [],
  pending: {},
  cursor: null,
  rows: [],
  unavailableFindings: [],
};

async function renderSummary(
  reviewedHead: string | null,
  observedHead: string | undefined,
  renderReviewRoundFindings?: PluginUiPresentationHost['renderReviewRoundFindings'],
  roundRevisions?: readonly Readonly<{ ordinal: number; reviewedHead: string }>[],
) {
  const context = createSurfaceContext();
  const encode = (value: unknown) => ({
    contentType: 'application/json',
    digest: `sha256:${'2'.repeat(64)}`,
    bytes: new TextEncoder().encode(JSON.stringify(value)),
  });
  // Reads per host Resource, so a test can prove which reads a composition makes.
  const reads = new Map<string, number>();
  const hostApi = createHostApiStub(context, {
    readResource: async (resource) => {
      const hostRead = 'hostRead' in resource ? resource.hostRead : 'other';
      reads.set(hostRead, (reads.get(hostRead) ?? 0) + 1);
      return encode(
        'hostRead' in resource && resource.hostRead === 'review.get'
          ? { ...reviewGet(reviewedHead), roundRevisions }
          : EMPTY_FINDINGS,
      );
    },
  });
  const presentationHost = {
    renderMarkdown: () => null,
    renderCodeBlock: () => null,
    renderPopover: () => null,
    renderIcon: () => null,
    ...(renderReviewRoundFindings ? { renderReviewRoundFindings } : {}),
  };
  const view = mountThroughReactNativeWeb(
    <PluginUiProviderInternal
      context={context}
      hostApi={hostApi}
      presentationHost={presentationHost}
    >
      <HappierReviewSummaryHost
        reviewId="review-1"
        pullRequest={{
          roundOrdinal: 1,
          ...(observedHead ? { observedHead } : {}),
        }}
      />
    </PluginUiProviderInternal>,
  );
  for (
    let attempt = 0;
    attempt < 20 && !view.container.textContent?.includes('Nothing to fix');
    attempt += 1
  ) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  return Object.assign(view, { reads });
}

describe('HappierReviewSummaryHost on a pull request', () => {
  it('keeps the Review verdict and says quietly whether it still describes the pull request head', async () => {
    const statusOf = (container: HTMLElement) =>
      container.querySelector('[data-testid="review-summary:status"]')
        ?.textContent ?? null;

    const current = await renderSummary(HEAD_A, HEAD_A);
    try {
      expect(current.container.textContent).toContain('Nothing to fix');
      expect(
        current.container.querySelector(
          '[data-testid="review-summary:revision"]',
        )?.textContent,
      ).toContain(HEAD_A.slice(0, 7));
      expect(statusOf(current.container)).toBeNull();
    } finally {
      current.unmount();
    }

    // The head moved on: the verdict stays the Review's own, and the head's word says it is for an older commit.
    const moved = await renderSummary(HEAD_A, HEAD_B);
    try {
      expect(moved.container.textContent).toContain('Nothing to fix');
      expect(statusOf(moved.container)).toBe('For an older commit');
    } finally {
      moved.unmount();
    }

    // No reviewed head recorded: the summary cannot vouch for the head either way.
    const unknown = await renderSummary(null, HEAD_B, ({ renderNewRoundOffer }) => renderNewRoundOffer?.({ onReview() {} }));
    try {
      expect(unknown.container.textContent).toContain('Nothing to fix');
      expect(statusOf(unknown.container)).toBe('Reviewed commit unknown');
      expect(unknown.container.querySelector('[data-testid="review-new-commits:all-changes"]')).not.toBeNull();
      expect(unknown.container.querySelector('[data-testid="review-new-commits:new-commits"]')).toBeNull();
    } finally {
      unknown.unmount();
    }
  });

  it('names the latest reviewed commit and shows its findings once no round matches the head', async () => {
    const LATEST = 'c'.repeat(40);
    const rounds = [{ ordinal: 1, reviewedHead: HEAD_A }, { ordinal: 2, reviewedHead: LATEST }];
    const view = await renderSummary(HEAD_A, HEAD_B, ({ roundOrdinal }) => <div data-testid="host-review-findings">{`${roundOrdinal}`}</div>, rounds);
    try {
      expect(view.container.querySelector('[data-testid="review-summary:revision"]')?.textContent).toContain(LATEST.slice(0, 7));
      expect(view.container.querySelector('[data-testid="host-review-findings"]')?.textContent).toBe('2');
    } finally {
      view.unmount();
    }
  });

  // FINALISE B3: where the host can draw the Review page's own findings (decisions, questions, paging), the pull
  // request shows those, pinned to its bound round, instead of a read-only copy; the verdict and head word stay.
  it('draws the bound round through the host Review findings owner when the host offers it', async () => {
    const inputs: unknown[] = [];
    const view = await renderSummary(HEAD_A, HEAD_B, (input) => {
      inputs.push(input);
      return <div data-testid="host-review-findings">{`${input.reviewId}:${input.roundOrdinal}`}</div>;
    });
    try {
      expect(view.container.textContent).toContain('Nothing to fix');
      expect(view.container.querySelector('[data-testid="host-review-findings"]')?.textContent).toBe('review-1:1');
      expect(inputs.at(-1)).toMatchObject({ reviewId: 'review-1', roundOrdinal: 1, renderNewRoundOffer: expect.any(Function) });
    } finally {
      view.unmount();
    }
  });

  // The findings stand above the card's buttons: a button drawn before them slides away under the finger.
  it('shows its buttons together with the findings the host draws, never before them', async () => {
    let settle: (() => void) | undefined;
    const view = await renderSummary(HEAD_A, HEAD_A, ({ onSettled }) => {
      settle = onSettled;
      return <div data-testid="host-review-findings" />;
    });
    try {
      expect(view.container.querySelector('[data-testid="host-review-findings"]')).not.toBeNull();
      expect(view.container.textContent).not.toContain('Open review');
      act(() => settle?.());
      expect(view.container.textContent).toContain('Open review');
    } finally {
      view.unmount();
    }
  });

  // FINALISE B3 / pre-land 3–4: when the host draws the Review page's findings, that owner reads them and shows the
  // round's quality with each reviewer's reason, so the card makes no findings read and says quality once.
  it('leaves the findings read and the quality line to the host findings owner', async () => {
    const hosted = await renderSummary(HEAD_A, HEAD_A, () => <div data-testid="host-review-findings" />);
    try {
      expect(hosted.container.querySelector('[data-testid="host-review-findings"]')).not.toBeNull();
      expect(hosted.reads.get('reviews.comments.list') ?? 0).toBe(0);
      expect(hosted.container.textContent).not.toContain('Quality 3/5');
    } finally {
      hosted.unmount();
    }
    const plain = await renderSummary(HEAD_A, HEAD_A);
    try {
      expect(plain.reads.get('reviews.comments.list')).toBe(1);
      expect(plain.container.textContent).toContain('Quality 3/5');
    } finally {
      plain.unmount();
    }
  });
});
