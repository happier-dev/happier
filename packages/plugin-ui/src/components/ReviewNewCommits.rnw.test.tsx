import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { PluginUiProviderInternal } from './PluginUiProvider.js';
import {
  HappierReviewNewCommits,
  type HappierReviewNewCommitsRefusal,
} from './ReviewNewCommits.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);

function renderOffer(refusal: HappierReviewNewCommitsRefusal | null) {
  const context = createSurfaceContext();
  const scopes: string[] = [];
  const view = mountThroughReactNativeWeb(
    <PluginUiProviderInternal
      context={context}
      hostApi={createHostApiStub(context)}
      presentationHost={{
        renderMarkdown: () => null,
        renderCodeBlock: () => null,
        renderPopover: () => null,
        renderIcon: () => null,
      }}
    >
      <HappierReviewNewCommits
        reviewedHead={HEAD_A}
        observedHead={HEAD_B}
        refusal={refusal}
        onReview={(scope) => {
          scopes.push(scope);
        }}
      />
    </PluginUiProviderInternal>,
  );
  const button = (testID: string) =>
    view.container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
  return { view, scopes, button };
}

// Plan 03 U3-A1213: a moved pull request offers Review new commits (A..B) and Review all changes as equal choices
// through the one `review.new_round` scope; each typed refusal offers Review all changes, never a silent full review.
describe('HappierReviewNewCommits', () => {
  it('names the A..B range and offers both scopes of the same new round', async () => {
    const { view, scopes, button } = renderOffer(null);
    try {
      expect(view.container.textContent).toContain(
        `${HEAD_A.slice(0, 7)}..${HEAD_B.slice(0, 7)}`,
      );
      await act(async () => {
        button('review-new-commits:new-commits')?.click();
      });
      await act(async () => {
        button('review-new-commits:all-changes')?.click();
      });
      expect(scopes).toEqual(['new_commits', 'all_changes']);
    } finally {
      view.unmount();
    }
  });

  it('turns a refused range into its reason with only Review all changes', async () => {
    for (const refusal of [
      'baseline_unavailable',
      'baseline_not_ancestor',
    ] as const) {
      const { view, scopes, button } = renderOffer(refusal);
      try {
        expect(button('review-new-commits:new-commits')).toBeNull();
        expect(
          view.container.querySelector(
            `[data-testid="review-new-commits:refusal:${refusal}"]`,
          ),
        ).not.toBeNull();
        await act(async () => {
          button('review-new-commits:all-changes')?.click();
        });
        expect(scopes).toEqual(['all_changes']);
      } finally {
        view.unmount();
      }
    }
  });

  it.each(['no_new_commits', 'no_changes_in_scope'] as const)('shows the %s refusal without starting a round', refusal => {
    const { view, button } = renderOffer(refusal);
    try {
      expect(
        view.container.querySelector(
          `[data-testid="review-new-commits:refusal:${refusal}"]`,
        ),
      ).not.toBeNull();
      expect(button('review-new-commits:new-commits')).toBeNull();
      expect(button('review-new-commits:all-changes')).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
