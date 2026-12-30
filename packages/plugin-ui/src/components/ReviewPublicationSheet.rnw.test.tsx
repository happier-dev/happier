import { act, useCallback, useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { useHappierReviewPublicationPreview } from '../hostApi/index.public.js';
import { createReviewPublicationPreviewFixture } from '../testing/reviewPublicationPreview.testSupport.js';

import type { ReviewCommentProposalWithBodyV1 } from '../hostApi/reviewCommentProposals.public.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiProviderInternal } from './PluginUiProvider.js';
import { ReviewPublicationSheet, useReviewPublicationSelection } from './ReviewPublicationSheet.js';

function proposal(index: number): ReviewCommentProposalWithBodyV1 {
  const id = `proposal-${index}`;
  return {
    v: 1, id, accountId: 'account', workspace: { machineId: 'machine', path: '/repo' },
    body: `Finding ${index}`, bodyVersion: 1, snapshot: { kind: 'none', capturedAt: 1 },
    anchor: { kind: 'file', filePath: `src/file-${index}.ts` },
    finding: { id, title: `Finding ${index}`, severity: 'high', category: 'correctness', summary: `Finding ${index}` },
    author: { kind: 'plugin', pluginId: 'test.reviewer' }, state: 'proposed', flags: {}, dispositions: {},
    threadId: id, edits: [], transitions: [], serverRevision: 1, createdAt: 1, updatedAt: 1,
  };
}

describe('ReviewPublicationSheet', () => {
  it.each([
    ['running', 'a', 'unknown', 'reviewRoundUnavailable'],
    ['completed', 'a', 'current', undefined],
    ['completed', 'b', 'moved', 'reviewMoved'],
    ['completed', 'a', 'unknown', 'reviewHeadUnknown', false],
  ] as const)('reports the publication status for a %s round at head %s (%s: %s)', async (state, head, status, blockedReason, hasRecordedHead = true) => {
    const context = createSurfaceContext();
    const reviewedHead = hasRecordedHead ? 'a'.repeat(40) : undefined;
    const reviewId = 'review-1';
    const commentIds: string[] = [];
    const fixture = createReviewPublicationPreviewFixture({ reviewId, rounds: [{ ordinal: 1, reviewedHead, state }], comments: [] });
    const hostApi = createHostApiStub(context, {
      readResource: async () => ({ digest: 'review', contentType: 'application/json',
        bytes: new TextEncoder().encode(JSON.stringify({ roundRevision: { roundOrdinal: 1, reviewedHead } })) }),
      executeAction: ((_action, input) => fixture.preview(input)) as PluginUiHostApi['executeAction'],
    });
    let observed: ReturnType<typeof useHappierReviewPublicationPreview> | undefined;
    function Draft() {
      observed = useHappierReviewPublicationPreview(reviewId, 1, head.repeat(40), 'https://github.com/acme/repo/pull/42', commentIds);
      return null;
    }
    const view = mountThroughReactNativeWeb(
      <PluginUiProviderInternal context={context} hostApi={hostApi}><Draft /></PluginUiProviderInternal>,
    );
    try {
      await act(async () => {});
      expect(observed?.reviewedHead).toBe(reviewedHead);
      expect(observed?.status).toBe(status);
      expect(observed?.blockedReason).toBe(blockedReason);
    } finally {
      view.unmount();
    }
  });

  it('shows the comment each finding posts under its title, with the folded part named', async () => {
    const context = createSurfaceContext();
    const written = proposal(1);
    const finding = { ...written.finding!, summary: 'The total grows instead of shrinking.',
      suggestion: 'Subtract the discount.', evidence: 'totals.py line 8 adds it.' };
    const edited = { ...proposal(2), bodyVersion: 2, body: 'My own words for this one.' };
    const view = mountThroughReactNativeWeb(
      <PluginUiProviderInternal context={context} hostApi={createHostApiStub(context)}>
        <ReviewPublicationSheet forgeName="GitHub" summary={null} preview={null} inlineCommentCount={2} actions={null} blocked={null}
          verdict={{ options: [{ value: 'comment', label: 'Comment' }], value: 'comment', onChange: () => {} }}
          proposals={[{ ...written, finding }, edited]} selectedIds={['proposal-1', 'proposal-2']}
          onSelectedIdsChange={() => {}} onCancel={() => {}} />
      </PluginUiProviderInternal>,
    );
    try {
      const row = (id: string) => view.container.querySelector(`[data-testid="review-publication-comment-${id}"]`)?.textContent;
      expect(row('proposal-1')).toContain('The total grows instead of shrinking.');
      expect(row('proposal-1')).toContain('Subtract the discount.');
      expect(row('proposal-1')).toContain('Details');
      expect(row('proposal-2')).toBe('My own words for this one.');
      // The comment is indented for a page row, so its finding is one wherever a service shows the step.
      const finding = view.container.querySelector('[data-testid="review-publication-finding-proposal-1"]')!;
      const insets = [finding, ...finding.querySelectorAll('*')].map((element) => getComputedStyle(element).paddingLeft);
      expect(insets).toContain(`${HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx}px`);
    } finally {
      view.unmount();
    }
  });
});

describe('a comment that is already published', () => {
  it('starts unchecked, says so, and can still be chosen', () => {
    const context = createSurfaceContext();
    const proposals = [{ ...proposal(1), published: true as const }, proposal(2)];
    let choose: (ids: readonly string[]) => void = () => {};
    function Draft() {
      const [selectedIds, setSelectedIds] = useReviewPublicationSelection(proposals);
      choose = setSelectedIds;
      return <ReviewPublicationSheet forgeName="GitHub" summary={null} preview={null} inlineCommentCount={1} actions={null} blocked={null}
        verdict={{ options: [{ value: 'comment', label: 'Comment' }], value: 'comment', onChange: () => {} }}
        proposals={proposals} selectedIds={selectedIds} onSelectedIdsChange={setSelectedIds} onCancel={() => {}} />;
    }
    const view = mountThroughReactNativeWeb(
      <PluginUiProviderInternal context={context} hostApi={createHostApiStub(context)}><Draft /></PluginUiProviderInternal>);
    try {
      const row = (id: string) => view.container.querySelector(`[data-testid="review-publication-finding-${id}"]`)!;
      const checked = (id: string) => row(id).querySelector('[role="checkbox"]')?.getAttribute('aria-checked');
      expect([checked('proposal-1'), checked('proposal-2')]).toEqual(['false', 'true']);
      expect(row('proposal-1').textContent).toContain('already published');
      expect(row('proposal-1').textContent).not.toContain('not posted');
      act(() => choose(['proposal-1', 'proposal-2']));
      expect(checked('proposal-1')).toBe('true');
    } finally {
      view.unmount();
    }
  });
});

describe('ReviewPublicationSheet rendering cost', () => {
  it('leaves sibling findings untouched while editing the summary or toggling one of 204 proposals', async () => {
    const proposals = Array.from({ length: 204 }, (_, index) => proposal(index));
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context);
    let markRenders = 0;
    const presentationHost = {
      renderMarkdown: () => null,
      renderCodeBlock: () => null,
      renderPopover: () => null,
      renderIcon: () => null,
      renderCheckboxMark: () => { markRenders += 1; return null; },
    };
    const observedSelections: string[][] = [];
    const callbackCalls: string[] = [];
    function Draft({ proposals, callbackVersion }: Readonly<{
      proposals: readonly ReviewCommentProposalWithBodyV1[];
      callbackVersion: string;
    }>) {
      const [summary, setSummary] = useState('Summary');
      const [selectedIds, setSelectedIds] = useReviewPublicationSelection(proposals);
      const updateSelection = useCallback((ids: readonly string[]) => {
        callbackCalls.push(callbackVersion);
        setSelectedIds(ids);
      }, [callbackVersion, setSelectedIds]);
      observedSelections.push([...selectedIds]);
      return <ReviewPublicationSheet
        forgeName="GitHub" verdict={{ options: [{ value: 'comment', label: 'Comment' }], value: 'comment', onChange: () => {} }}
        summary={<button onClick={() => setSummary(current => `${current}!`)}>{summary}</button>}
        proposals={proposals} selectedIds={selectedIds} onSelectedIdsChange={updateSelection}
        preview={null} inlineCommentCount={selectedIds.length} actions={null} blocked={null} onCancel={() => {}}
      />;
    }
    const surface = (proposals: readonly ReviewCommentProposalWithBodyV1[], callbackVersion = 'initial') => (
      <PluginUiProviderInternal context={context} hostApi={hostApi} presentationHost={presentationHost}>
        <Draft proposals={proposals} callbackVersion={callbackVersion} />
      </PluginUiProviderInternal>
    );
    const view = mountThroughReactNativeWeb(surface(proposals));
    try {
      expect(view.container.querySelectorAll('[role="checkbox"]')).toHaveLength(204);
      expect(markRenders).toBe(204);
      markRenders = 0;
      act(() => view.container.querySelector<HTMLButtonElement>('button')!.click());
      expect(view.container.textContent).toContain('Summary!');
      expect.soft(markRenders, 'summary editing does not render unchanged finding rows').toBe(0);
      markRenders = 0;

      const checkbox = (index: number) => view.container.querySelector<HTMLElement>(
        `[data-testid="review-publication-finding-proposal-${index}"] [role="checkbox"]`,
      )!;
      act(() => checkbox(0).click());
      expect(checkbox(0).getAttribute('aria-checked')).toBe('false');
      expect(observedSelections.at(-1)).toHaveLength(203);
      expect.soft(markRenders, 'only the changed finding renders').toBe(1);
      markRenders = 0;
      act(() => checkbox(1).click());
      expect(checkbox(1).getAttribute('aria-checked')).toBe('false');
      expect(checkbox(0).getAttribute('aria-checked')).toBe('false');
      expect(observedSelections.at(-1)).toHaveLength(202);
      expect.soft(markRenders).toBe(1);
      markRenders = 0;
      act(() => checkbox(0).click());
      expect(observedSelections.at(-1)).toEqual(proposals.filter(item => item.id !== 'proposal-1').map(item => item.id));
      expect.soft(markRenders).toBe(1);
      markRenders = 0;
      await view.render(surface(proposals.map(item => item.id === 'proposal-50' && item.finding
        ? { ...item, body: 'Updated finding body', bodyVersion: 2, serverRevision: 2, finding: { ...item.finding, title: 'Updated finding' } }
        : item), 'replacement'));
      expect(view.container.querySelector('[data-testid="review-publication-finding-proposal-50"]')?.textContent).toContain('Updated finding');
      expect(checkbox(1).getAttribute('aria-checked')).toBe('false');
      expect.soft(markRenders, 'a changed proposal reaches the mounted row without rendering its siblings').toBe(1);
      markRenders = 0;
      act(() => checkbox(2).click());
      expect(callbackCalls).toEqual(['initial', 'initial', 'initial', 'replacement']);
      expect(checkbox(1).getAttribute('aria-checked')).toBe('false');
      expect(checkbox(2).getAttribute('aria-checked')).toBe('false');
      expect.soft(markRenders).toBe(1);
    } finally {
      view.unmount();
    }
  });
});
