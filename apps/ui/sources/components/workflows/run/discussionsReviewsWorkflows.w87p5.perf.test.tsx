import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const reviewFindingCodeRenders = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/components/reviews/finding/ReviewFindingBody', async () => {
    const ReactMod = await import('react');
    return {
        ReviewFindingCode: ReactMod.memo(function MockReviewFindingCode(props: any) {
            reviewFindingCodeRenders.count += 1;
            return ReactMod.createElement('ReviewFindingCode', { testID: `rfc-${props.path}` });
        }),
    };
});

vi.mock('@/components/reviews/ReviewCommentSnapshotView', async () => {
    const ReactMod = await import('react');
    return {
        ReviewCommentSnapshotView: ReactMod.memo(() => ReactMod.createElement('ReviewCommentSnapshotView')),
    };
});

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

function createCountingArrayProxy<T>(items: readonly T[], counter: { reads: number }): readonly T[] {
    return new Proxy(items as T[], {
        get(target, prop, receiver) {
            if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                counter.reads += 1;
            }
            return Reflect.get(target, prop, receiver);
        },
    });
}

describe('W87-P5 Corridor 2: Discussions, Reviews, and Workflows cost contracts', () => {
    describe('W6: workflowInvocationStructure WeakMap block index cache', () => {
        it('indexes immutable (definition, frozenChildren) once across N block & wait lookups with identical parity', async () => {
            const { resolveWorkflowInvocationBlockContext, projectUnconfirmedWorkflowWaitReview } = await import('./workflowInvocationStructure');

            const blockReads = { reads: 0 };
            const steps = Array.from({ length: 120 }, (_, i) => ({
                id: `step-${i}`,
                kind: 'wait' as const,
                title: `Wait ${i}`,
                document: `Doc ${i}`,
            }));
            const definition = {
                v: 1,
                title: 'Large Workflow',
                defaults: {},
                blocks: createCountingArrayProxy(steps, blockReads) as any,
            } as unknown as WorkflowDefinitionV1;
            const frozenChildren: Record<string, WorkflowDefinitionV1> = {};

            // 60 lookups across different steps on the same immutable (definition, frozenChildren).
            for (let i = 0; i < 60; i += 1) {
                const path: WorkflowInvocationPathV1 = { blockId: `step-${i * 2}`, scope: [] };
                const ctx = resolveWorkflowInvocationBlockContext({
                    definition,
                    frozenChildren,
                    sourceRef: 'saved:root',
                    invocationPath: path,
                });
                expect(ctx?.block.id).toBe(`step-${i * 2}`);
                expect(ctx?.sourceRef).toBe('saved:root');

                const wait = projectUnconfirmedWorkflowWaitReview({
                    definition,
                    frozenChildren,
                    invocation: { id: `inv-${i}`, attempt: 1, lifecycle: 'waiting_for_review' } as any,
                    structure: {
                        invocationId: `inv-${i}`,
                        blockId: `step-${i * 2}`,
                        nodeId: `step-${i * 2}`,
                        isFrame: false,
                        occurrence: [],
                        coverageKind: 'wait',
                    } as any,
                });
                expect(wait?.invocationPath.blockId).toBe(`step-${i * 2}`);
            }

            // Base HEAD traverses all 120 blocks on EVERY call: 120 * 120 = 14,400+ reads!
            // Cached index traverses the definition ONCE: <= 240 reads!
            expect(blockReads.reads).toBeLessThan(300);
        });
    });

    describe('W5: ReviewChangesHost ReviewEvidenceExcerpts memoization (N -> 0 re-renders)', () => {
        it('does not re-render unchanged ReviewFindingCode rows when parent re-renders with same comments', async () => {
            const { ReviewChangesUnavailable } = await import('@/components/reviews/ReviewChangesHost');
            reviewFindingCodeRenders.count = 0;

            const comments: any[] = Array.from({ length: 15 }, (_, i) => ({
                id: `c-${i}`,
                finding: { title: `Finding ${i}` },
                findingSeverity: 'warning',
                body: `Body ${i}`,
                anchor: { kind: 'line', filePath: `src/file-${i}.ts`, line: 10 + i },
                snapshot: {
                    kind: 'text',
                    source: 'diff',
                    beforeContext: ['const a = 1;'],
                    selectedLines: [`const x${i} = ${i};`],
                    afterContext: ['return a;'],
                },
            }));
            const onOpenComment = vi.fn();

            const screen = await renderScreen(
                <ReviewChangesUnavailable reason="Offline 1" comments={comments} onOpenComment={onOpenComment} />,
            );
            expect(reviewFindingCodeRenders.count).toBe(15);

            // Re-render 5 times with changed reason text, unchanged comments & onOpenComment.
            for (let i = 0; i < 5; i += 1) {
                await screen.update(
                    <ReviewChangesUnavailable reason={`Offline ${i + 2}`} comments={comments} onOpenComment={onOpenComment} />,
                );
            }

            // Base HEAD re-renders all 15 ReviewFindingCode rows on every update (90 total renders)!
            // With memoized ReviewEvidenceExcerpts + row, 0 additional renders (stays at 15)!
            expect(reviewFindingCodeRenders.count).toBe(15);
            await screen.unmount();
        });
    });

    describe('W4: DiscussionParticipantsPopover O(G) grant dedup & O(P+M+V) participant indexing', () => {
        it('deduplicates DiscussionRosterFaces grants in O(G) without quadratic Array.includes scans', async () => {
            const { collectDiscussionRosterPeopleAccountIds } = await import('@/components/discussions/DiscussionParticipantsPopover');

            const grants: any[] = Array.from({ length: 300 }, (_, i) => ({
                principal: { kind: 'account', accountId: `acct-${i % 180}` },
            }));
            const includesSpy = vi.spyOn(Array.prototype, 'includes');
            const ordered = collectDiscussionRosterPeopleAccountIds('acct-owner', grants, 'acct-5');
            const includesCalls = includesSpy.mock.calls.length;
            includesSpy.mockRestore();

            expect(ordered.length).toBe(181);
            expect(ordered[ordered.length - 1]).toBe('acct-5');
            expect(ordered[0]).toBe('acct-owner');
            // Zero Array.prototype.includes scans (Set-based O(G) dedup).
            expect(includesCalls).toBe(0);
        });
    });
});
