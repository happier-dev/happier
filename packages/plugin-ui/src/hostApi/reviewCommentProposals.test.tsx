import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { createReviewCommentLinkedIssueIdV1 } from '@happier-dev/plugin-sdk/reviews';
import renderer from 'react-test-renderer';
import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { PluginHostApiProvider } from './context.js';
import {
  useReviewCommentProposalsForEntry,
  type ReviewCommentProposalReadV1,
} from './reviewCommentProposals.public.js';

const PROPOSAL = {
  id: 'comment-1',
  state: 'proposed',
  body: 'Use the canonical proposal reader.',
  snapshot: {
    kind: 'text',
    selectedLines: ['Use the canonical proposal reader.'],
    beforeContext: [],
    afterContext: [],
    selectedLinesHash: 'selected-lines',
    contextWindowHash: 'context-window',
    capturedAt: 1,
    fileLength: 1,
    source: 'committed',
    isUncommitted: false,
    isUntracked: false,
    truncated: false,
    hasBidiControls: false,
    likelyMinified: false,
  },
  linkedRefs: [{ kind: 'pullRequest', url: 'https://gitlab.com/group/project/-/merge_requests/42' }],
};
const ISSUE_ID = createReviewCommentLinkedIssueIdV1({
  source: { pluginId: 'happier.scm.gitlab', localId: 'gitlab' },
  kindId: 'issue',
  collisionScope: 'gitlab:group/project',
  entryId: '42',
});

describe('useReviewCommentProposalsForEntry', () => {
  it('reads only publishable entry proposals from the selected Review Resource without scanning linked Sessions', async () => {
    const requests: unknown[] = [];
    const hostApi = {
      executeAction: async (_action: unknown, input: unknown) => {
        requests.push(input);
        const request = input as Readonly<{ reviewId?: string }>;
        return { items: [{ ...PROPOSAL, id: request.reviewId === 'selected-review' ? 'selected-finding' : 'unselected-finding' }], cursor: null };
      },
      readResource: async (resource: unknown) => {
        requests.push(resource);
        return { contentType: 'application/json', digest: 'review-window',
          bytes: new TextEncoder().encode(JSON.stringify({ status: 'loaded', cursor: null, comments: [
            { ...PROPOSAL, id: 'selected-finding' },
            { ...PROPOSAL, id: 'already-open', state: 'open' },
            { ...PROPOSAL, id: 'ignored', state: 'dismissed' },
            { ...PROPOSAL, id: 'resolved', state: 'resolved' },
            { ...PROPOSAL, id: 'empty-body', body: '  ' },
            { ...PROPOSAL, id: 'missing-snapshot', snapshot: null },
            { ...PROPOSAL, id: 'another-entry', linkedRefs: [{ kind: 'pullRequest', url: 'https://example.com/other' }] },
          ] })) };
      },
    } as unknown as PluginUiHostApi; // Host Action transport is the plugin boundary.
    const reads: ReviewCommentProposalReadV1[] = [];
    const query = { reviewId: 'selected-review', linkedSessionIds: ['session-1', 'session-2'],
      entry: { kind: 'pullRequest' as const, url: 'https://gitlab.com/group/project/-/merge_requests/42' } };
    function Probe() {
      reads.push(useReviewCommentProposalsForEntry(query));
      return null;
    }
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>);
    });
    try {
      await vi.waitFor(() => expect(reads.at(-1)).toMatchObject({ status: 'ready' }));
      expect(reads.at(-1)?.proposals.map(proposal => proposal.id)).toEqual(['selected-finding', 'already-open']);
      expect(requests).toEqual([{ hostRead: 'reviews.comments.list', input: { reviewId: 'selected-review' } }]);
      // Publishing changes no comment, so its caller asks for the list again.
      await act(async () => { reads.at(-1)?.refresh?.(); });
      await vi.waitFor(() => expect(requests).toHaveLength(2));
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('reads one candidate page per linked Session and continues only on explicit demand', async () => {
    const executeAction = vi.fn(async (_action: unknown, input: unknown) => {
      const request = input as Readonly<{ sessionId: string; cursor?: string }>;
      if (request.cursor === undefined) {
        return {
          items: [
            { ...PROPOSAL, id: `wrong-${request.sessionId}`, linkedRefs: [{ kind: 'issue', id: ISSUE_ID, url: 'https://gitlab.com/group/project/-/issues/42' }] },
          ],
          cursor: 'next-page',
        };
      }
      return { items: [PROPOSAL], cursor: null };
    });
    const hostApi = {
      executeAction,
      readResource: vi.fn(async () => { throw new Error('not used'); }),
    } as unknown as PluginUiHostApi;
    const reads: ReviewCommentProposalReadV1[] = [];

    function Probe() {
      reads.push(useReviewCommentProposalsForEntry({
        linkedSessionIds: ['session-1', 'session-2'],
        entry: { kind: 'pullRequest', url: 'https://gitlab.com/group/project/-/merge_requests/42' },
      }));
      return null;
    }

    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(
        <PluginHostApiProvider hostApi={hostApi}>
          <Probe />
        </PluginHostApiProvider>,
      );
    });
    await vi.waitFor(() => {
      expect(reads.at(-1)).toMatchObject({ status: 'ready', proposals: [] });
    });
    expect(executeAction).toHaveBeenCalledTimes(2);
    expect(reads.at(-1)?.loadMore).toEqual(expect.any(Function));
    await act(async () => { reads.at(-1)?.loadMore?.(); });
    await vi.waitFor(() => expect(executeAction).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(reads.at(-1)?.loadMore).toBeUndefined());
    expect(reads.at(-1)?.proposals.map(proposal => proposal.id)).toEqual(['comment-1']);
    expect(executeAction).toHaveBeenCalledWith(
      'reviews.comments.list',
      expect.objectContaining({ sessionId: 'session-1', limit: 200 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    act(() => tree?.unmount());
  });

  it('exposes a failed read and recovers only after an explicit retry', async () => {
    const hostApi = {
      executeAction: vi.fn().mockRejectedValueOnce(new Error('reviews unavailable'))
        .mockResolvedValue({ items: [PROPOSAL], cursor: null }),
      readResource: vi.fn(async () => { throw new Error('not used'); }),
    } as unknown as PluginUiHostApi;
    const reads: ReviewCommentProposalReadV1[] = [];
    function Probe() {
      reads.push(useReviewCommentProposalsForEntry({
        linkedSessionIds: ['session-1'],
        entry: { kind: 'pullRequest', url: 'https://gitlab.com/group/project/-/merge_requests/42' },
      }));
      return null;
    }
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>);
    });
    await vi.waitFor(() => expect(reads.at(-1)).toMatchObject({ status: 'failed', proposals: [], loadMore: expect.any(Function) }));
    expect(hostApi.executeAction).toHaveBeenCalledTimes(1);
    await act(async () => { reads.at(-1)?.loadMore?.(); });
    await vi.waitFor(() => expect(reads.at(-1)).toMatchObject({ status: 'ready', proposals: [{ id: 'comment-1' }] }));
    act(() => tree?.unmount());
  });

  it('clears the prior entry proposals before a replacement entry read settles', async () => {
    let invocation = 0;
    const neverSettles = new Promise<never>(() => {});
    const hostApi = {
      executeAction: vi.fn(async () => {
        invocation += 1;
        if (invocation === 1) return { items: [PROPOSAL], cursor: null };
        return await neverSettles;
      }),
      readResource: vi.fn(async () => { throw new Error('not used'); }),
    } as unknown as PluginUiHostApi;
    const reads: ReviewCommentProposalReadV1[] = [];
    function Probe({ entryUrl }: Readonly<{ entryUrl: string }>) {
      reads.push(useReviewCommentProposalsForEntry({
        linkedSessionIds: ['session-1'],
        entry: { kind: 'pullRequest', url: entryUrl },
      }));
      return null;
    }
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <PluginHostApiProvider hostApi={hostApi}>
          <Probe entryUrl="https://gitlab.com/group/project/-/merge_requests/42" />
        </PluginHostApiProvider>,
      );
    });
    await vi.waitFor(() => expect(reads.at(-1)?.status).toBe('ready'));

    act(() => {
      tree.update(
        <PluginHostApiProvider hostApi={hostApi}>
          <Probe entryUrl="https://gitlab.com/group/project/-/merge_requests/43" />
        </PluginHostApiProvider>,
      );
    });
    expect(reads.at(-1)).toEqual({ status: 'loading', proposals: [] });
    act(() => tree.unmount());
  });

  it('matches an issue by its required opaque id rather than a mutable provider URL', async () => {
    const issueProposal = {
      ...PROPOSAL,
      linkedRefs: [{
        kind: 'issue',
        id: ISSUE_ID,
        url: 'https://gitlab.com/group/project/-/issues/renamed-location',
      }],
    };
    const hostApi = {
      executeAction: vi.fn(async () => ({ items: [issueProposal], cursor: null })),
      readResource: vi.fn(async () => { throw new Error('not used'); }),
    } as unknown as PluginUiHostApi;
    const reads: ReviewCommentProposalReadV1[] = [];
    function Probe() {
      reads.push(useReviewCommentProposalsForEntry({
        linkedSessionIds: ['session-1'],
        entry: { kind: 'issue', id: ISSUE_ID },
      }));
      return null;
    }
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>);
    });
    await vi.waitFor(() => {
      expect(reads.at(-1)).toMatchObject({ status: 'ready', proposals: [{ id: 'comment-1' }] });
    });
    act(() => tree?.unmount());
  });

  it('does not scan Sessions when a pull-request projection has no exact URL identity', async () => {
    const executeAction = vi.fn();
    const hostApi = {
      executeAction,
      readResource: vi.fn(async () => { throw new Error('not used'); }),
    } as unknown as PluginUiHostApi;
    const reads: ReviewCommentProposalReadV1[] = [];
    function Probe() {
      reads.push(useReviewCommentProposalsForEntry({
        linkedSessionIds: ['session-1'],
        entry: { kind: 'pullRequest' },
      }));
      return null;
    }
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe /></PluginHostApiProvider>);
    });
    await vi.waitFor(() => expect(reads.at(-1)).toEqual({ status: 'ready', proposals: [] }));
    expect(executeAction).not.toHaveBeenCalled();
    act(() => tree?.unmount());
  });

  it('keeps proposals, loadMore, and result referentially stable across re-renders for the same Review window', async () => {
    const payload = new TextEncoder().encode(JSON.stringify({
      status: 'ready',
      comments: [PROPOSAL],
      cursor: 'next-page',
    }));
    const hostApi = {
      executeAction: vi.fn(async () => { throw new Error('not used'); }),
      readResource: vi.fn(async () => ({
        bytes: payload,
        mediaType: 'application/json',
        version: 'v1',
      })),
    } as unknown as PluginUiHostApi;
    const reads: ReviewCommentProposalReadV1[] = [];
    let effectRuns = 0;
    function Probe({ tick }: Readonly<{ tick: number }>) {
      const read = useReviewCommentProposalsForEntry({
        reviewId: 'review-1',
        linkedSessionIds: ['session-1'],
        entry: { kind: 'pullRequest', url: 'https://gitlab.com/group/project/-/merge_requests/42' },
      });
      React.useEffect(() => {
        effectRuns += 1;
      }, [read.proposals, read.loadMore]);
      reads.push(read);
      return tick >= 0 ? null : null;
    }
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(<PluginHostApiProvider hostApi={hostApi}><Probe tick={0} /></PluginHostApiProvider>);
    });
    await vi.waitFor(() => {
      expect(reads.at(-1)).toMatchObject({ status: 'ready', proposals: [{ id: 'comment-1' }] });
    });
    const settled = reads.at(-1)!;
    const effectsAfterSettle = effectRuns;
    await act(async () => {
      tree!.update(<PluginHostApiProvider hostApi={hostApi}><Probe tick={1} /></PluginHostApiProvider>);
    });
    const afterUpdate = reads.at(-1)!;
    expect(afterUpdate).toBe(settled);
    expect(afterUpdate.proposals).toBe(settled.proposals);
    expect(afterUpdate.loadMore).toBe(settled.loadMore);
    expect(effectRuns).toBe(effectsAfterSettle);
    act(() => tree?.unmount());
  });
});
