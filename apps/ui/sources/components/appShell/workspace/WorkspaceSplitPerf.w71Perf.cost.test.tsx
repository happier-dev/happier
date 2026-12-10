// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { View } from 'react-native';
import { renderScreen } from '@/dev/testkit';
import { installPanelCommonModuleMocks } from '@/components/ui/panels/panelTestHelpers';
import { SplitCanvasHost } from '@/components/appShell/splitCanvas/components/SplitCanvasHost';
import type { SplitCanvasNode, SplitCanvasState } from '@/components/appShell/splitCanvas/model/splitCanvasTypes';
import { HorizontalSafeAreaProvider, useHorizontalSafeArea } from '@/components/navigation/safeArea/HorizontalSafeArea';
import * as workspaceShellModule from './WorkspaceShell';

installPanelCommonModuleMocks();

function buildBalancedSplitTree(depth: number, prefix = 'leaf'): SplitCanvasNode<{ label: string }> {
    if (depth === 0) {
        return { id: prefix, kind: 'leaf', leafKind: 'session', payload: { label: prefix } };
    }
    return {
        id: `split-${prefix}`,
        kind: 'split',
        axis: depth % 2 === 0 ? 'row' : 'column',
        ratio: 0.5,
        first: buildBalancedSplitTree(depth - 1, `${prefix}-0`),
        second: buildBalancedSplitTree(depth - 1, `${prefix}-1`),
    };
}

describe('W71 Mixed Split-Pane Workspace perf contracts', () => {
    it('keeps WorkspaceLeafSafeArea context value identity stable across parent re-renders with unchanged edges', async () => {
        const WorkspaceLeafSafeArea = (workspaceShellModule as unknown as {
            WorkspaceLeafSafeArea?: React.ComponentType<Readonly<{
                touchesLeftEdge: boolean;
                touchesRightEdge: boolean;
                children: React.ReactNode;
            }>>;
        }).WorkspaceLeafSafeArea;
        expect(typeof WorkspaceLeafSafeArea).toBe('function');
        const SafeArea = WorkspaceLeafSafeArea!;

        let consumerRenders = 0;
        const SafeAreaConsumer = React.memo(function SafeAreaConsumer() {
            useHorizontalSafeArea();
            consumerRenders += 1;
            return <View />;
        });

        const baseArea = Object.freeze({ left: 16, right: 16, padded: true });
        function Harness({ tick }: Readonly<{ tick: number }>) {
            return (
                <HorizontalSafeAreaProvider value={baseArea}>
                    <View data-tick={tick}>
                        <SafeArea touchesLeftEdge touchesRightEdge={false}>
                            <SafeAreaConsumer />
                        </SafeArea>
                    </View>
                </HorizontalSafeAreaProvider>
            );
        }

        const screen = await renderScreen(<Harness tick={0} />);
        try {
            expect(consumerRenders).toBe(1);
            for (let tick = 1; tick <= 5; tick++) {
                await act(async () => {
                    await screen.update(<Harness tick={tick} />);
                });
            }
            expect(consumerRenders).toBe(1);
        } finally {
            await screen.unmount();
        }
    });

    it('computes 16-leaf SplitCanvasHost subtree minimums in O(K) instead of O(K log K) * 2 passes', async () => {
        const root = buildBalancedSplitTree(4); // 16 leaves, 15 splits
        const state: SplitCanvasState<{ label: string }> = {
            root,
            focusedLeafId: 'leaf-0-0-0-0',
            maximizedLeafId: null,
        };
        const getLeafMinimumSizePx = vi.fn(() => ({ width: 200, height: 160 }));
        const dispatch = vi.fn();

        const screen = await renderScreen(
            <SplitCanvasHost
                state={state}
                dispatch={dispatch}
                getLeafMinimumSizePx={getLeafMinimumSizePx}
                renderLeaf={() => <View />}
            />,
        );

        try {
            getLeafMinimumSizePx.mockClear();
            await act(async () => {
                const host = screen.findByProps({ testID: 'split-canvas-host' });
                host.props.onLayout?.({
                    nativeEvent: { layout: { x: 0, y: 0, width: 4000, height: 2400 } },
                });
            });
            // Single O(K) bottom-up pass computes minimums once per leaf (16 leaves),
            // instead of re-walking subtrees at every split node across two full rect passes (128+ calls).
            expect(getLeafMinimumSizePx.mock.calls.length).toBeLessThanOrEqual(48);
        } finally {
            await screen.unmount();
        }
    });
});
