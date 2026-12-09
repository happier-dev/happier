import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pressable } from 'react-native';

import { renderHook, renderScreen } from '@/dev/testkit';
import { buildCodeLinesFromFile } from '@/components/ui/code/model/buildCodeLinesFromFile';
import { buildCodeLinesFromUnifiedDiff } from '@/components/ui/code/model/buildCodeLinesFromUnifiedDiff';
import { computeLineContentHash } from '@/utils/text/lineContentHash';
import { storage } from '@/sync/domains/state/storage';
import * as diffHunks from '@happier-dev/protocol/diff/hunks';
import * as foldModule from '@/components/ui/code/diff/happier/collapseUnifiedDiffContext';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { publishMountedDiscussionChanges } from '@/sync/domains/discussions/discussionChangeWatch';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return await createReactNativeWebMock({
        View: ({ children, ...props }: any) => React.createElement('View', props, children),
        Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
        Text: ({ children, ...props }: any) => React.createElement('Text', props, children),
        TextInput: (props: any) => React.createElement('TextInput', props),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return await createUnistylesMock();
});

vi.mock('@/components/ui/code/view/CodeLinesView', () => ({
    CodeLinesView: (props: any) => React.createElement('CodeLinesView', {
        testID: 'mock-code-lines-view',
        lineCount: props.lines.length,
        lines: props.lines,
    }),
}));

const MOCK_SYNTAX_HIGHLIGHTING = Object.freeze({ mode: 'off', language: null, maxBytes: 0, maxLines: 0, maxLineLength: 0 });
const MOCK_INTRA_LINE_DIFF = Object.freeze({ enabled: false, maxLines: 0, maxLineLength: 0, maxPairs: 0 });

vi.mock('@/components/ui/code/highlighting/useCodeLinesSyntaxHighlighting', () => ({
    useCodeLinesSyntaxHighlighting: () => MOCK_SYNTAX_HIGHLIGHTING,
}));

vi.mock('@/components/ui/code/diff/useIntraLineWordDiffConfig', () => ({
    useIntraLineWordDiffConfig: () => MOCK_INTRA_LINE_DIFF,
}));

const initialSettings = storage.getState().settings;

beforeEach(() => {
    storage.setState({
        settings: {
            ...initialSettings,
            filesDiffFoldingEnabled: true,
            filesDiffFoldingContextThreshold: 4,
            filesDiffFoldingContextRadius: 1,
        },
    });
});

afterEach(() => {
    storage.setState({ settings: initialSettings });
    vi.restoreAllMocks();
});

function makeSavedComment(id: string, filePath: string, line: number, text: string): ReviewCommentV1 {
    return {
        v: 1,
        id,
        reviewId: 'review-1',
        roundOrdinal: 1,
        parentCommentId: null,
        author: { kind: 'user', userId: 'alice' },
        state: 'open',
        anchor: {
            kind: 'line',
            filePath,
            side: 'after',
            line,
            lineHash: computeLineContentHash(text),
        },
        snapshot: { kind: 'none', capturedAt: 1 },
        body: { t: 'plain', v: { v: 1, text: `Note ${id}` } },
        bodyVersion: 1,
        flags: { stale: false, outdated: false, redacted: false },
        serverRevision: 1,
        createdAt: 1,
        updatedAt: 1,
    } as unknown as ReviewCommentV1;
}

describe('W26-P UI Review Diff & Discussion Loop Cost Contracts', () => {
    it('indexes diff/file coordinates once across 100 anchors (O(L+C)) and keeps renderAfterLine stable across unrelated-file comment updates', async () => {
        const { resolveCodeLineAnchor } = await import('./resolveCodeLineAnchor');
        const { useSavedReviewCommentLines } = await import('./savedReviewComments');

        const rawLines = buildCodeLinesFromFile({
            text: Array.from({ length: 400 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join('\n'),
        });
        let coordinateReads = 0;
        const lines = rawLines.map((line) => ({
            ...line,
            get newLine() {
                coordinateReads += 1;
                return line.newLine;
            },
        }));

        for (let i = 1; i <= 100; i += 1) {
            const lineNum = i * 3;
            const res = resolveCodeLineAnchor({
                filePath: 'src/target.ts',
                source: 'file',
                lines,
                anchor: {
                    kind: 'line',
                    filePath: 'src/target.ts',
                    line: lineNum,
                    lineHash: computeLineContentHash(`const line_${lineNum} = ${lineNum};`),
                },
            });
            expect(res.status).toBe('exact');
        }
        // BEFORE: 100 * 400 = 40,000 coordinate reads (O(C * L)).
        // AFTER: 1 index build = 400 coordinate reads (O(L + C)).
        expect(coordinateReads).toBeLessThanOrEqual(lines.length);

        const diffLines = buildCodeLinesFromUnifiedDiff({
            unifiedDiff: [
                '@@ -1,3 +1,3 @@',
                ' const a = 1;',
                '-const b = 2;',
                '+const b = 3;',
                ' const c = 4;',
            ].join('\n'),
        });
        const ownComment = makeSavedComment('c-own', 'src/target.ts', 2, 'const b = 3;');
        const otherComment1 = makeSavedComment('c-other-1', 'src/other.ts', 1, 'other 1');
        const otherComment2 = makeSavedComment('c-other-2', 'src/other.ts', 2, 'other 2');

        let comments: readonly ReviewCommentV1[] = [ownComment, otherComment1];
        const hook = await renderHook(() =>
            useSavedReviewCommentLines({
                comments,
                filePath: 'src/target.ts',
                source: 'diff',
                lines: diffLines,
            }),
        );
        const firstRenderAfterLine = hook.getCurrent();
        expect(firstRenderAfterLine).toBeTypeOf('function');

        comments = [ownComment, otherComment1, otherComment2];
        await hook.rerender();
        // Unrelated comment on another file must preserve renderAfterLine identity for this file.
        expect(hook.getCurrent()).toBe(firstRenderAfterLine);
    });

    it('isolates inline review comment typing so 20 keystrokes cause 0 parent/sibling diff line re-renders', async () => {
        const { useCodeLinesReviewComments } = await import('./useCodeLinesReviewComments');
        const lines = buildCodeLinesFromUnifiedDiff({
            unifiedDiff: [
                '@@ -1,12 +1,12 @@',
                ...Array.from({ length: 10 }, (_, i) => ` const ctx_${i} = ${i};`),
                '-const oldVal = 1;',
                '+const newVal = 2;',
            ].join('\n'),
        });
        const targetLine = lines.find((line) => line.kind === 'add')!;
        let parentRenders = 0;
        let siblingRowRenders = 0;
        let lastRenderAfterLine: unknown = null;
        let renderAfterLineChangesDuringTyping = 0;

        const SiblingRow = React.memo(function SiblingRow(_props: Readonly<{ renderAfterLine: unknown; lineId: string }>) {
            siblingRowRenders += 1;
            return null;
        });

        function DiffHarness() {
            parentRenders += 1;
            const controls = useCodeLinesReviewComments({
                enabled: true,
                filePath: 'src/a.ts',
                source: 'diff',
                lines,
                drafts: [],
                onUpsertDraft: vi.fn(),
            })!;
            if (lastRenderAfterLine !== null && lastRenderAfterLine !== controls.renderAfterLine) {
                renderAfterLineChangesDuringTyping += 1;
            }
            lastRenderAfterLine = controls.renderAfterLine;
            return (
                <>
                    <Pressable testID="open-comment" onPress={() => controls.onPressAddComment(targetLine)} />
                    {lines.map((line) => (
                        <React.Fragment key={line.id}>
                            <SiblingRow lineId={line.id} renderAfterLine={controls.renderAfterLine} />
                            {controls.renderAfterLine(line)}
                        </React.Fragment>
                    ))}
                </>
            );
        }

        const screen = await renderScreen(<DiffHarness />);
        await screen.pressByTestIdAsync('open-comment');

        const parentRendersBeforeTyping = parentRenders;
        const siblingRendersBeforeTyping = siblingRowRenders;
        renderAfterLineChangesDuringTyping = 0;

        const input = screen.findAllByType('TextInput' as any)[0]!;
        for (let i = 1; i <= 20; i += 1) {
            await act(async () => {
                input.props.onChangeText('a'.repeat(i));
            });
        }

        // BEFORE: 20 keystrokes = 20 parent renders + 20 * 13 = 260 sibling row renders.
        // AFTER: 0 parent renders, 0 sibling row renders, 0 renderAfterLine identity changes!
        expect(parentRenders - parentRendersBeforeTyping).toBe(0);
        expect(siblingRowRenders - siblingRendersBeforeTyping).toBe(0);
        expect(renderAfterLineChangesDuringTyping).toBe(0);
    });

    it('avoids redundant collapseUnifiedDiffContext recomputation on Find stepping and redundant parseUnifiedDiffHunks on review separators', async () => {
        const { HappierUnifiedDiffViewer } = await import('@/components/ui/code/diff/happier/HappierUnifiedDiffViewer');
        const unifiedDiff = [
            '@@ -1,3 +1,3 @@ function alpha()',
            ' const a1 = 1;',
            '-const a2 = 2;',
            '+const a2 = 20;',
            ' const a3 = 3;',
            '@@ -25,14 +25,14 @@ function beta()',
            ...Array.from({ length: 12 }, (_, i) => ` const b_${i} = ${i};`),
            '-const bOld = 1;',
            '+const bNew = 2;',
        ].join('\n');

        const precomputedLines = buildCodeLinesFromUnifiedDiff({ unifiedDiff, hideFilePrelude: true });
        const parseSpy = vi.spyOn(diffHunks, 'parseUnifiedDiffHunks');
        const foldSpy = vi.spyOn(foldModule, 'collapseUnifiedDiffContext');

        const visibleTargets = precomputedLines.filter((line) => line.kind === 'add' || line.kind === 'remove');
        expect(visibleTargets.length).toBeGreaterThanOrEqual(4);

        const screen = await renderScreen(
            <HappierUnifiedDiffViewer
                mode="unified"
                unifiedDiff={unifiedDiff}
                precomputedLines={precomputedLines}
                lineInfoSeparators
                virtualized={false}
            />,
        );

        // applyReviewSeparators must NOT re-parse the whole unifiedDiff string when header lines already exist.
        expect(parseSpy).toHaveBeenCalledTimes(0);

        foldSpy.mockClear();
        // Step through 10 Find matches that are already visible (outside collapsed folds).
        for (let step = 0; step < 10; step += 1) {
            const target = visibleTargets[step % visibleTargets.length]!;
            await screen.update(
                <HappierUnifiedDiffViewer
                    mode="unified"
                    unifiedDiff={unifiedDiff}
                    precomputedLines={precomputedLines}
                    lineInfoSeparators
                    virtualized={false}
                    findActive
                    scrollToLineId={target.id}
                    findRangesByLineId={new Map([[target.id, [{ start: 0, end: 5, current: true }]]])}
                />,
            );
        }

        // BEFORE: 2 * 10 = 20 full collapseUnifiedDiffContext passes.
        // AFTER: 0 extra collapseUnifiedDiffContext passes because ordinaryFolded is cached and matches are already visible!
        expect(foldSpy).toHaveBeenCalledTimes(0);
    });

    it('does not refetch Discussion participants or clear retained roster on read-state-only AccountChange pushes', async () => {
        const { useDiscussionParticipantManagement } = await import('@/components/discussions/useDiscussionParticipantManagement');
        const participantsCalls = vi.fn(async () => ({
            kind: 'succeeded' as const,
            value: {
                discussionId: 'disc-1',
                ownerAccountId: 'alice',
                access: 'owner' as const,
                grants: [],
                participants: [],
            },
        }));
        const repository = {
            participants: participantsCalls,
            getSnapshot: () => ({ threads: {} }),
        } as any;
        const accountLifetime = {
            scope: { serverId: 'server-1', accountId: 'alice' },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        } as any;

        const hook = await renderHook(() => {
            const mgmt = useDiscussionParticipantManagement({
                accountLifetime,
                discussionId: 'disc-1',
                repository,
                enabled: true,
                summary: null,
            });
            React.useEffect(() => mgmt.watchRoster(), [mgmt.watchRoster]);
            return mgmt;
        });

        await act(async () => {
            await Promise.resolve();
        });
        expect(participantsCalls).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent().roster?.discussionId).toBe('disc-1');

        // Simulate 10 read-cursor updates (user scrolling/reading messages in the Discussion).
        for (let cursor = 1; cursor <= 10; cursor += 1) {
            await act(async () => {
                publishMountedDiscussionChanges({
                    serverId: 'server-1',
                    accountId: 'alice',
                    afterCursor: cursor - 1,
                    changes: [
                        {
                            cursor,
                            kind: 'discussion',
                            entityId: 'disc-1',
                            changedAt: cursor,
                            hint: { v: 1, discussions: true, changes: { readState: true } },
                        } as any,
                    ],
                });
                await Promise.resolve();
            });
        }

        // BEFORE: 1 initial + 10 redundant GET /participants refetches = 11 calls!
        // AFTER: 1 initial + 0 redundant refetches = 1 call!
        expect(participantsCalls).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent().roster?.discussionId).toBe('disc-1');

        // Real-change control: an actual resource change (policy/access/membership) MUST still refresh the roster.
        await act(async () => {
            publishMountedDiscussionChanges({
                serverId: 'server-1',
                accountId: 'alice',
                afterCursor: 10,
                changes: [
                    {
                        cursor: 11,
                        kind: 'discussion',
                        entityId: 'disc-1',
                        changedAt: 11,
                        hint: { v: 1, discussions: true, changes: { resource: true } },
                    } as any,
                ],
            });
            await Promise.resolve();
        });
        expect(participantsCalls).toHaveBeenCalledTimes(2);
    });
});
