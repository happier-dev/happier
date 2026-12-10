// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { View } from 'react-native';
import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import { renderScreen, renderHook } from '@/dev/testkit';
import { installPanelCommonModuleMocks } from '@/components/ui/panels/panelTestHelpers';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { useTreeDropRegistry } from '@/components/ui/treeDragDrop/registry/useTreeDropRegistry';
import { useEntityDragChooser } from '@/components/ui/treeDragDrop/useEntityDragChooser';
import { EntityFlatReorderList, EntityFlatReorderRow, type EntityFlatReorderBinding } from './EntityFlatReorder';

installPanelCommonModuleMocks();

const SCOPE: EntityDragScopeV1 = { serverId: 'srv-1', accountId: 'acc-1' };

describe('W71 EntityFlatReorder & Drag Chooser perf/parity contracts', () => {
    it('does not wake destinationListeners when 60 flat rows register layout geometry while idle', async () => {
        const runtime = useEntityDragDropRuntime();
        const destinationSpy = vi.fn();
        expect(typeof runtime.subscribeDestinations).toBe('function');
        const unsubscribe = runtime.subscribeDestinations!(destinationSpy);

        const items = Array.from({ length: 60 }, (_, i) => ({
            id: `row-${i}`,
            title: `Row ${i}`,
        }));
        const binding: EntityFlatReorderBinding = {
            scope: SCOPE,
            kind: 'session',
            items,
            getItem: (id) => ({
                kind: 'session',
                scope: SCOPE,
                address: { serverId: SCOPE.serverId, sessionId: id },
            }),
            getSourceId: (item) => (item.kind === 'session' ? item.address.sessionId : null),
            resolve: () => ({ status: 'refused', reason: { code: 'noop', message: 'noop' } }),
            execute: async () => ({ status: 'applied' }),
        };

        const screen = await renderScreen(
            <EntityFlatReorderList testID="w71-flat-list" binding={binding}>
                {items.map((item) => (
                    <EntityFlatReorderRow key={item.id} id={item.id}>
                        {() => <View testID={`row-view-${item.id}`} />}
                    </EntityFlatReorderRow>
                ))}
            </EntityFlatReorderList>,
        );

        try {
            destinationSpy.mockClear();
            await act(async () => {
                for (let i = 0; i < items.length; i++) {
                    const rowHost = screen.findByProps({ testID: `row-view-${items[i]!.id}` }).parent;
                    expect(typeof rowHost?.props?.onLayout).toBe('function');
                    rowHost!.props.onLayout({
                        nativeEvent: { layout: { x: 0, y: i * 40, width: 320, height: 40 } },
                    });
                }
            });
            expect(destinationSpy).toHaveBeenCalledTimes(0);
        } finally {
            unsubscribe();
            await screen.unmount();
        }
    });

    it('exposes O(1) getRow lookup on useTreeDropRegistry', async () => {
        const hook = await renderHook(() => useTreeDropRegistry());
        try {
            const registry = hook.getCurrent();
            await act(async () => {
                for (let i = 0; i < 100; i++) {
                    registry.registerRow({
                        id: `item-${i}`,
                        parentId: null,
                        containerId: 'root',
                        depth: 0,
                        kind: 'leaf',
                        bounds: { x: 0, y: i * 32, width: 300, height: 32 },
                    });
                }
            });
            expect(typeof registry.getRow).toBe('function');
            expect(registry.getRow!('item-77')?.bounds.y).toBe(77 * 32);
            expect(registry.getRow!('missing')).toBeUndefined();
        } finally {
            await hook.unmount();
        }
    });

    it('surfaces unavailable-composer row in useEntityDragChooser when carrying an artifact (parity with ComposerEntityDropTarget)', async () => {
        const runtime = useEntityDragDropRuntime();
        const unregister = runtime.registerSource({
            id: 'src-artifact-1',
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => ({
                kind: 'artifact',
                scope: SCOPE,
                artifactId: 'art-1',
            }),
            getBounds: () => ({ x: 0, y: 0, width: 100, height: 32 }),
            describe: () => ({ title: 'Design Spec' }),
        });

        const hook = await renderHook(() => useEntityDragChooser(runtime, 'src-artifact-1'));
        try {
            await act(async () => {
                hook.getCurrent().onOpenChange(true);
            });
            expect(hook.getCurrent().destinations).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        targetId: 'unavailable-composer',
                    }),
                ]),
            );
        } finally {
            await hook.unmount();
            unregister();
        }
    });
});
