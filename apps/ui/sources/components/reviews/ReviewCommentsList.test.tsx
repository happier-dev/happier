import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { renderScreen, reviewCommentLabelsFixture } from '@/dev/testkit';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';

import { ReviewCommentsList } from './ReviewCommentsList';
import { ReviewCommentThreadRow } from './ReviewCommentThread';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';

// Native recycler layout is the boundary; the list, threads and cards remain real.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

vi.mock('@/components/ui/text/Text', async () => {
    const { createUiTextModuleMock } = await import('@/dev/testkit/mocks/uiText');
    return createUiTextModuleMock();
});

function comment(overrides: Partial<ReviewCommentV1> = {}): ReviewCommentV1 {
    return {
        v: 1,
        id: overrides.id ?? 'comment-1',
        accountId: 'account-1',
        projectId: 'project-1',
        anchor: overrides.anchor ?? { kind: 'file', filePath: 'src/a.ts' },
        snapshot: { kind: 'too_large', filePath: 'src/a.ts', sizeBytes: 2, capBytes: 1, capturedAt: 1 },
        body: overrides.body ?? 'Fix this.',
        bodyVersion: 1,
        edits: [],
        author: overrides.author ?? { kind: 'plugin', pluginId: 'review-coderabbit' },
        state: overrides.state ?? 'open',
        flags: overrides.flags ?? {},
        dispositions: {},
        threadId: overrides.threadId ?? overrides.id ?? 'comment-1',
        transitions: [
            {
                transitionId: 'transition-1',
                toState: overrides.state ?? 'open',
                transitionedAt: 1,
                transitionedBy: { kind: 'plugin', pluginId: 'review-coderabbit' },
                serverRevision: 1,
            },
        ],
        createdAt: 1,
        updatedAt: 1,
        serverRevision: 1,
        ...overrides,
    };
}

const labels = reviewCommentLabelsFixture;

describe('ReviewCommentsList', () => {
    it('renders only the expanded thread row and still refreshes changed comments', async () => {
        const comments = ['first', 'second', 'third'].map(id => comment({ id, body: `${id}\n\nSummary.\n\nDetail for ${id}.` }));
        const counter = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const render = (rows: readonly ReviewCommentV1[]) => <React.Profiler id="comments" onRender={() => {
            if (readRoot) counter.onCommitRoot(readRoot());
        }}><ReviewCommentsList comments={rows} labels={labels} /></React.Profiler>;
        const screen = await renderScreen(render(comments));
        readRoot = readTestRendererRoot(screen.tree.root);
        counter.start();
        await screen.pressByTestIdAsync('review-comment-first-fold');
        expect(screen.getTextContent()).toContain('Detail for first.');
        expect(counter.read().rendersFor(ReviewCommentThreadRow)).toBe(1);
        counter.start();
        await screen.update(render(comments.map(row => row.id === 'second' ? { ...row, body: 'Updated second comment' } : row)));
        expect(screen.getTextContent()).toContain('Updated second comment');
        expect(screen.getTextContent()).toContain('Detail for first.');
        expect(counter.read().rendersFor(ReviewCommentThreadRow)).toBe(1);
        await screen.unmount();
    });
    it('renders durable comments and redacted history state', async () => {
        const screen = await renderScreen(
            <ReviewCommentsList
                comments={[
                    comment({ id: 'c1', state: 'open', body: 'Fix this.', engineId: 'review-deepsec', flags: { stale: true } }),
                    comment({ id: 'c2', state: 'resolved', body: '', flags: { redacted: true } }),
                ]}
                labels={labels}
            />,
        );

        expect(screen.getTextContent()).toContain('Fix this.');
        expect(screen.getTextContent()).toContain('Open');
        expect(screen.getTextContent()).toContain(resolveAgentCatalogTitle('review-deepsec'));
        expect(screen.getTextContent()).toContain('Stale');
        expect(screen.getTextContent()).toContain('Redacted');
        expect(screen.getTextContent()).not.toContain('Proposals only');
        expect(screen.getTextContent()).not.toContain('Direct write enabled');
    });
});
