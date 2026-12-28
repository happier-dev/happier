import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { afterEach, expect, it, vi } from 'vitest';

import { resolveAnchoredListMoveV1 } from '@happier-dev/protocol/actions/anchoredListOrderV1';
import { TodoReorderInputV1Schema } from '@happier-dev/protocol/actions/listReorderAction';

import { useEntityDragDropRuntime } from '../entityDragDropHooks';
import { EntityFlatReorderList, EntityFlatReorderRow, entityReorderPreview, type EntityFlatReorderBinding } from './EntityFlatReorder';

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await import('react-native-web');
    const mock = createReanimatedModuleMock();
    return { ...mock, default: { ...mock.default, View: native.View, Text: native.Text } };
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement | undefined;
afterEach(async () => {
    await act(async () => root?.unmount());
    container?.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function pointer(target: Element, type: string, x: number, y: number) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
    target.dispatchEvent(event);
}

it.each([
    { place: 'last pixel of the first row', hoverX: 70, x: 70, y: 89, order: ['a', 'c', 'b'] },
    { place: 'first pixel of the second row', hoverX: 70, x: 70, y: 90, order: ['a', 'c', 'b'] },
    { place: 'outside the list', hoverX: 70, x: 351, y: 89, order: null },
    { place: 'first gap after leaving the list', hoverX: 351, x: 70, y: 89, order: ['a', 'c', 'b'] },
])('settles a grip release at the $place with the shipped web pan recognizer', async ({ hoverX, x, y, order }) => {
    const ids = ['a', 'b', 'c'];
    const items = ids.map(id => ({ id, title: id }));
    const scope = { serverId: 'home', accountId: 'account' };
    const writes: string[][] = [];
    const binding: EntityFlatReorderBinding = {
        kind: 'todo', scope, items,
        getItem: id => ({ kind: 'todo', scope, todoId: id }),
        getSourceId: item => item.kind === 'todo' ? item.todoId : null,
        resolve: (sourceId, position) => ({
            status: 'allowed', effect: { actionId: 'tasks.internal.reorder', input: { scope, sourceId, position },
                preview: entityReorderPreview(position, items) },
        }),
        execute: async effect => {
            const input = TodoReorderInputV1Schema.parse(effect.input);
            const next = resolveAnchoredListMoveV1(ids, input.sourceId, input.position);
            if (!next) throw new Error('Invalid reorder effect');
            writes.push([...next]);
            return { status: 'applied' };
        },
    };
    let runtime: ReturnType<typeof useEntityDragDropRuntime> | undefined;
    function Queue() {
        runtime = useEntityDragDropRuntime();
        return <GestureHandlerRootView><EntityFlatReorderList binding={binding} testID="queue" alwaysOrganizing>
            {ids.map(id => <EntityFlatReorderRow key={id} id={id}>
                {({ renderHandle }) => <>{renderHandle(`grip-${id}`)}<View testID={`row-${id}`} /></>}
            </EntityFlatReorderRow>)}
        </EntityFlatReorderList></GestureHandlerRootView>;
    }
    // Browser layout and pointer capture are outside jsdom. Keep the actual recognizer
    // and DOM hit testing in the path with known window coordinates for each row.
    const rects = new WeakMap<Element, DOMRect>();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return rects.get(this) ?? new DOMRect(50, 40, 300, 150);
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<Queue />));
    for (const [index, id] of ids.entries()) {
        const row = container.querySelector(`[data-testid="row-${id}"]`)?.parentElement;
        expect(row).toBeTruthy();
        rects.set(row!, new DOMRect(50, 40 + index * 50, 300, 50));
    }
    const grip = container.querySelector<HTMLElement>('[data-testid="grip-c"]');
    expect(grip).toBeTruthy();
    grip!.style.scale = 'none';
    Object.assign(grip!, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture() { return true; } });
    vi.stubGlobal('DOMPoint', class {
        constructor(readonly x: number, readonly y: number) {}
    });
    vi.stubGlobal('DOMMatrix', class {
        inverse() { return this; }
        transformPoint(point: { x: number; y: number }) { return point; }
    });
    await act(async () => {
        pointer(grip!, 'pointerdown', 70, 165);
        pointer(grip!, 'pointermove', 70, 125);
    });
    await act(async () => {
        pointer(grip!, 'pointermove', hoverX, 90);
        pointer(grip!, 'pointermove', hoverX, 89);
    });
    expect(runtime!.getSnapshot().admission?.status === 'allowed').toBe(hoverX === 70);
    await act(async () => { pointer(grip!, 'pointerup', x, y); });
    expect(writes).toEqual(order ? [order] : []);
});
