import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import {
    createTranscriptRendererContentDemand,
    TranscriptContentDemandProvider,
    TranscriptRendererContentDemandProvider,
    TranscriptRendererRowContentDemandProvider,
    useTranscriptRowContentDemand,
} from './TranscriptRowContentDemand';

describe('TranscriptRowContentDemand', () => {
    it('re-renders only the 2 rows whose demand changed out of 100 mounted rows with 0 wrapper or unrelated row renders', async () => {
        const demand = createTranscriptRendererContentDemand();
        const rowIds = Array.from({ length: 100 }, (_, index) => `row-${index}`);

        const leafRendersByRow = new Map<string, number>();
        const siblingRendersByRow = new Map<string, number>();
        const plainRowProfilerCommits = new Map<string, number>();
        const lastDemandByRow = new Map<string, boolean>();

        const DemandLeaf = React.memo(function DemandLeaf({ rowId }: Readonly<{ rowId: string }>) {
            const demanded = useTranscriptRowContentDemand();
            leafRendersByRow.set(rowId, (leafRendersByRow.get(rowId) ?? 0) + 1);
            lastDemandByRow.set(rowId, demanded);
            return React.createElement('Text', null, demanded ? 'on' : 'off');
        });

        const StaticMarkdownSibling = React.memo(function StaticMarkdownSibling({ rowId }: Readonly<{ rowId: string }>) {
            siblingRendersByRow.set(rowId, (siblingRendersByRow.get(rowId) ?? 0) + 1);
            return React.createElement('View', null, rowId);
        });

        const TranscriptRow = React.memo(function TranscriptRow({ rowId, hasConsumer }: Readonly<{ rowId: string; hasConsumer: boolean }>) {
            const onRender = React.useCallback((id: string) => {
                plainRowProfilerCommits.set(id, (plainRowProfilerCommits.get(id) ?? 0) + 1);
            }, []);
            return (
                <React.Profiler id={rowId} onRender={onRender}>
                    <TranscriptRendererRowContentDemandProvider itemKey={rowId}>
                        <StaticMarkdownSibling rowId={rowId} />
                        {hasConsumer ? <DemandLeaf rowId={rowId} /> : null}
                    </TranscriptRendererRowContentDemandProvider>
                </React.Profiler>
            );
        });

        // Publish initial viewport: row-0..row-9 are viewable (row-0..row-49 have DemandLeaf, row-50..row-99 are plain text rows)
        demand.publish([...rowIds.slice(0, 10), 'row-50']);

        await renderScreen(
            <TranscriptContentDemandProvider enabled={true}>
                <TranscriptRendererContentDemandProvider demand={demand}>
                    {rowIds.map((rowId, index) => (
                        <TranscriptRow key={rowId} rowId={rowId} hasConsumer={index < 50} />
                    ))}
                </TranscriptRendererContentDemandProvider>
            </TranscriptContentDemandProvider>,
        );

        expect(lastDemandByRow.get('row-0')).toBe(true);
        expect(lastDemandByRow.get('row-9')).toBe(true);
        expect(lastDemandByRow.get('row-10')).toBe(false);
        expect(lastDemandByRow.get('row-49')).toBe(false);

        // Reset counters after initial mount
        leafRendersByRow.clear();
        siblingRendersByRow.clear();
        plainRowProfilerCommits.clear();

        // Scroll by 1 row: row-0 leaves, row-10 enters, row-50 (plain) leaves, row-51 (plain) enters
        await act(async () => {
            demand.publish([...rowIds.slice(1, 11), 'row-51']);
        });

        expect(lastDemandByRow.get('row-0')).toBe(false);
        expect(lastDemandByRow.get('row-10')).toBe(true);
        expect(lastDemandByRow.get('row-1')).toBe(true);
        expect(lastDemandByRow.get('row-49')).toBe(false);

        const rerenderedLeafRows = [...leafRendersByRow.keys()].sort();
        expect(rerenderedLeafRows).toEqual(['row-0', 'row-10']);
        expect(leafRendersByRow.get('row-0')).toBe(1);
        expect(leafRendersByRow.get('row-10')).toBe(1);

        // Sibling subtrees inside even the 2 changed rows must NOT re-render (no Context value churn!)
        expect(siblingRendersByRow.size).toBe(0);
        // Plain text rows (no demand leaf) must produce 0 React commits even when their viewability flips!
        // Only the 2 changed rows with an actual subscribed leaf may commit at all.
        expect([...plainRowProfilerCommits.keys()].sort()).toEqual(['row-0', 'row-10']);
    });

    it('supports direct useTranscriptRowContentDemand(rowId) selection without re-rendering unrelated rows', async () => {
        const demand = createTranscriptRendererContentDemand();
        const rowIds = Array.from({ length: 100 }, (_, index) => `row-${index}`);
        const rendersByRow = new Map<string, number>();
        const lastDemandByRow = new Map<string, boolean>();

        const DirectRow = React.memo(function DirectRow({ rowId }: Readonly<{ rowId: string }>) {
            const demanded = useTranscriptRowContentDemand(rowId);
            rendersByRow.set(rowId, (rendersByRow.get(rowId) ?? 0) + 1);
            lastDemandByRow.set(rowId, demanded);
            return React.createElement('Text', null, demanded ? 'on' : 'off');
        });

        demand.publish(['row-0', 'row-1', 'row-2']);

        await renderScreen(
            <TranscriptContentDemandProvider enabled={true}>
                <TranscriptRendererContentDemandProvider demand={demand}>
                    {rowIds.map((rowId) => (
                        <DirectRow key={rowId} rowId={rowId} />
                    ))}
                </TranscriptRendererContentDemandProvider>
            </TranscriptContentDemandProvider>,
        );

        expect(lastDemandByRow.get('row-0')).toBe(true);
        expect(lastDemandByRow.get('row-3')).toBe(false);

        rendersByRow.clear();

        await act(async () => {
            demand.publish(['row-1', 'row-2', 'row-3']);
        });

        expect([...rendersByRow.keys()].sort()).toEqual(['row-0', 'row-3']);
        expect(lastDemandByRow.get('row-0')).toBe(false);
        expect(lastDemandByRow.get('row-3')).toBe(true);
    });

    it('keeps offscreen rows at 0 renders when parent TranscriptContentDemandProvider toggles enabled', async () => {
        const demand = createTranscriptRendererContentDemand();
        const rowIds = Array.from({ length: 100 }, (_, index) => `row-${index}`);
        const leafRendersByRow = new Map<string, number>();
        const siblingRendersByRow = new Map<string, number>();
        const rowProfilerCommits = new Map<string, number>();
        const lastDemandByRow = new Map<string, boolean>();

        const DemandLeaf = React.memo(function DemandLeaf({ rowId }: Readonly<{ rowId: string }>) {
            const demanded = useTranscriptRowContentDemand();
            leafRendersByRow.set(rowId, (leafRendersByRow.get(rowId) ?? 0) + 1);
            lastDemandByRow.set(rowId, demanded);
            return React.createElement('Text', null, demanded ? 'on' : 'off');
        });

        const StaticSibling = React.memo(function StaticSibling({ rowId }: Readonly<{ rowId: string }>) {
            siblingRendersByRow.set(rowId, (siblingRendersByRow.get(rowId) ?? 0) + 1);
            return React.createElement('View', null, rowId);
        });

        const RowList = React.memo(function RowList() {
            const onRender = React.useCallback((id: string) => {
                rowProfilerCommits.set(id, (rowProfilerCommits.get(id) ?? 0) + 1);
            }, []);
            return (
                <>
                    {rowIds.map((rowId) => (
                        <React.Profiler key={rowId} id={rowId} onRender={onRender}>
                            <TranscriptRendererRowContentDemandProvider itemKey={rowId}>
                                <StaticSibling rowId={rowId} />
                                <DemandLeaf rowId={rowId} />
                            </TranscriptRendererRowContentDemandProvider>
                        </React.Profiler>
                    ))}
                </>
            );
        });

        // Only 2 rows are viewable; 98 rows are offscreen
        demand.publish(['row-4', 'row-5']);

        const renderTree = (enabled: boolean) => (
            <TranscriptContentDemandProvider enabled={enabled}>
                <TranscriptRendererContentDemandProvider demand={demand}>
                    <RowList />
                </TranscriptRendererContentDemandProvider>
            </TranscriptContentDemandProvider>
        );

        const screen = await renderScreen(renderTree(true));
        expect(lastDemandByRow.get('row-4')).toBe(true);
        expect(lastDemandByRow.get('row-5')).toBe(true);
        expect(lastDemandByRow.get('row-0')).toBe(false);

        leafRendersByRow.clear();
        siblingRendersByRow.clear();
        rowProfilerCommits.clear();

        // Screen loses focus -> only the 2 viewable leaves should transition true -> false (0 offscreen row commits!)
        await act(async () => {
            screen.update(renderTree(false));
        });

        expect(lastDemandByRow.get('row-4')).toBe(false);
        expect(lastDemandByRow.get('row-5')).toBe(false);
        expect([...leafRendersByRow.keys()].sort()).toEqual(['row-4', 'row-5']);
        expect([...rowProfilerCommits.keys()].sort()).toEqual(['row-4', 'row-5']);
        expect(siblingRendersByRow.size).toBe(0);

        leafRendersByRow.clear();

        // While hidden (enabled=false), viewability churn must trigger 0 renders
        await act(async () => {
            demand.publish(['row-6', 'row-7']);
        });
        expect(leafRendersByRow.size).toBe(0);

        // Screen regains focus -> only the newly viewable 2 rows (row-6, row-7) wake up
        await act(async () => {
            screen.update(renderTree(true));
        });
        expect(lastDemandByRow.get('row-6')).toBe(true);
        expect(lastDemandByRow.get('row-7')).toBe(true);
        expect(lastDemandByRow.get('row-4')).toBe(false);
        expect([...leafRendersByRow.keys()].sort()).toEqual(['row-6', 'row-7']);
        expect(siblingRendersByRow.size).toBe(0);
    });

    it('updates demand accurately when a row provider is recycled to a different itemKey', async () => {
        const demand = createTranscriptRendererContentDemand();
        demand.publish(['row-b']);

        let latestDemanded = false;
        const Leaf = React.memo(function Leaf() {
            latestDemanded = useTranscriptRowContentDemand();
            return React.createElement('Text', null, latestDemanded ? 'on' : 'off');
        });

        const renderSlot = (itemKey: string) => (
            <TranscriptContentDemandProvider enabled={true}>
                <TranscriptRendererContentDemandProvider demand={demand}>
                    <TranscriptRendererRowContentDemandProvider itemKey={itemKey}>
                        <Leaf />
                    </TranscriptRendererRowContentDemandProvider>
                </TranscriptRendererContentDemandProvider>
            </TranscriptContentDemandProvider>
        );

        const screen = await renderScreen(renderSlot('row-a'));
        expect(latestDemanded).toBe(false);

        // Recycle the same mounted provider slot to row-b (which is viewable)
        await act(async () => {
            screen.update(renderSlot('row-b'));
        });
        expect(latestDemanded).toBe(true);

        // Publish row-b leaving viewport -> recycled slot follows row-b, not row-a
        await act(async () => {
            demand.publish(['row-a']);
        });
        expect(latestDemanded).toBe(false);
    });
});
