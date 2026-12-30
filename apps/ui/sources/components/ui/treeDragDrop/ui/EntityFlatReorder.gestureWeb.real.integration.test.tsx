import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { afterEach, expect, it, vi } from 'vitest';

import { resolveAnchoredListMoveV1 } from '@happier-dev/protocol/actions/anchoredListOrderV1';
import { TodoReorderInputV1Schema } from '@happier-dev/protocol/actions/listReorderAction';

import { useEntityDragDropRuntime } from '../entityDragDropHooks';
import { PopoverScrollSourceProvider } from '@/components/ui/popover/PopoverScrollSource';
import { installEntityDragCancellation } from '../entityDragCancellation';
import { isSecondaryEntityRowControl, useEntityDragDomBinding } from '../useEntityDragDomBinding';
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
    const buttons = type === 'pointerup' || type === 'lostpointercapture' ? 0 : 1;
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons });
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
    target.dispatchEvent(event);
}

function stubPointerCapture(node: HTMLElement) {
    Object.assign(node, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture() { return true; } });
}

it.each([
    { place: 'clipped portion of a row in a popover', hoverX: 70, x: 70, y: 58, order: null, clipped: true },
    { place: 'visible portion of the same row in a popover', hoverX: 70, x: 70, y: 89, order: ['a', 'c', 'b'], clipped: true },
    { place: 'last pixel of the first row', hoverX: 70, x: 70, y: 89, order: ['a', 'c', 'b'] },
    { place: 'first pixel of the second row', hoverX: 70, x: 70, y: 90, order: ['a', 'c', 'b'] },
    { place: 'outside the list', hoverX: 70, x: 351, y: 89, order: null },
    { place: 'first gap after leaving the list', hoverX: 351, x: 70, y: 89, order: ['a', 'c', 'b'] },
    { place: 'first row inside a draggable page', hoverX: 70, x: 70, y: 89, order: ['a', 'c', 'b'], nested: true },
])('settles a grip release at the $place with the shipped web pan recognizer', async ({ hoverX, x, y, order, nested, clipped }) => {
    const ids = ['a', 'b', 'c'];
    const items = ids.map(id => ({ id, title: id }));
    const scope = { serverId: 'home', accountId: 'account' };
    const writes: string[][] = [];
    const opened: string[] = [];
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
        const owner = useEntityDragDropRuntime();
        runtime = owner;
        const attachPageDrag = useEntityDragDomBinding({ runtime: owner, sourceId: 'page', enabled: nested === true,
            canStart: (event, host) => !isSecondaryEntityRowControl(event, host) });
        React.useEffect(() => installEntityDragCancellation(owner, window), [owner]);
        React.useEffect(() => owner.registerSource({ id: 'page', scope, isCurrent: () => true,
            getItem: () => ({ kind: 'workspace-tab', scope, tabId: 'page' }) }), [owner]);
        const list = <EntityFlatReorderList binding={binding} testID="queue" alwaysOrganizing>
            {ids.map(id => <EntityFlatReorderRow key={id} id={id}>
                {({ renderHandle }) => <>{renderHandle(`grip-${id}`)}
                    <button data-testid={`row-${id}`} onClick={() => opened.push(id)}>{id}</button>
                </>}
            </EntityFlatReorderRow>)}
        </EntityFlatReorderList>;
        const scroll = React.useRef<HTMLDivElement>(null);
        return <GestureHandlerRootView>{clipped ? <div ref={scroll} data-testid="popover-viewport">
            <PopoverScrollSourceProvider scrollSourceRef={scroll}>{list}</PopoverScrollSourceProvider>
        </div> : nested
            ? <View ref={attachPageDrag} testID="page"><View testID="page-chrome" />{list}</View>
            : list}</GestureHandlerRootView>;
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
    const viewport = container.querySelector('[data-testid="popover-viewport"]');
    if (viewport) rects.set(viewport, new DOMRect(50, 59, 300, 131));
    const grip = container.querySelector<HTMLElement>('[data-testid="grip-c"]');
    expect(grip).toBeTruthy();
    grip!.style.scale = 'none';
    let captured: HTMLElement | null = null;
    Object.assign(grip!, {
        setPointerCapture() { captured = grip!; },
        releasePointerCapture() { captured = null; },
        hasPointerCapture() { return captured === grip; },
    });
    vi.stubGlobal('DOMPoint', class {
        constructor(readonly x: number, readonly y: number) {}
    });
    vi.stubGlobal('DOMMatrix', class {
        inverse() { return this; }
        transformPoint(point: { x: number; y: number }) { return point; }
    });
    const page = container.querySelector<HTMLElement>('[data-testid="page"]');
    const startPageDrag = () => {
        const event = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 70, clientY: 165 });
        page!.dispatchEvent(event);
        return event;
    };
    await act(async () => {
        pointer(grip!, 'pointerdown', 70, 165);
        if (nested) {
            expect(page!.draggable).toBe(true);
            // A browser targets the draggable ancestor, even though the press hit the grip.
            expect(startPageDrag().defaultPrevented).toBe(true);
            expect(runtime!.getSnapshot().sourceId).toBeNull();
        }
        pointer(grip!, 'pointermove', 70, 125);
    });
    await act(async () => {
        pointer(grip!, 'pointermove', hoverX, 90);
        pointer(grip!, 'pointermove', hoverX, 89);
    });
    expect(runtime!.getSnapshot().admission?.status === 'allowed').toBe(hoverX === 70);
    const destination = container.querySelector<HTMLElement>('[data-testid="row-a"]')!;
    const release = () => {
        if (!nested) {
            pointer(grip!, 'pointerup', x, y);
            return;
        }
        // The browser delivers the off-grip release to its hit target unless the
        // grip owns capture, then implicitly releases capture after pointerup.
        const capturedGrip = captured;
        pointer(capturedGrip ?? destination, 'pointerup', x, y);
        if (capturedGrip) {
            captured = null;
            pointer(capturedGrip, 'lostpointercapture', x, y);
        }
    };
    await act(async () => { release(); });
    expect(writes).toEqual(order ? [order] : []);
    if (nested) {
        stubPointerCapture(destination);
        const clickRow = () => destination.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        await act(async () => { clickRow(); });
        expect(opened).toEqual([]);
        await act(async () => {
            pointer(destination, 'pointerdown', x, y);
            pointer(destination, 'pointerup', x, y);
            clickRow();
        });
        expect(opened).toEqual(['a']);
        await act(async () => {
            pointer(grip!, 'pointerdown', 70, 165);
            pointer(grip!, 'pointermove', 70, 125);
            pointer(grip!, 'pointermove', hoverX, 89);
        });
        expect(runtime!.getSnapshot()).toMatchObject({ phase: 'carrying', admission: { status: 'allowed' } });
        await act(async () => { release(); });
        expect(writes).toEqual([order, order]);
        await act(async () => {
            const chrome = container!.querySelector('[data-testid="page-chrome"]')!;
            pointer(chrome, 'pointerdown', 70, 165);
            expect(startPageDrag().defaultPrevented).toBe(false);
            expect(runtime!.getSnapshot().sourceId).toBe('page');
            page!.dispatchEvent(new MouseEvent('dragend', { bubbles: true }));
        });
    }
});

it('starts a Project row carry under its treeitem and leaves the row menu in control of its own gesture', async () => {
    const scope = { serverId: 'home', accountId: 'account' };
    let runtime: ReturnType<typeof useEntityDragDropRuntime> | undefined;
    function ProjectRow() {
        const owner = useEntityDragDropRuntime();
        runtime = owner;
        const attach = useEntityDragDomBinding({
            runtime: owner, sourceId: 'project-row', enabled: true,
            canStart: (event, host) => !isSecondaryEntityRowControl(event, host),
        });
        React.useEffect(() => owner.registerSource({ id: 'project-row', scope, isCurrent: () => true,
            getItem: () => ({ kind: 'destination', scope, href: '/projects/work' }) }), [owner]);
        return (
            <div role="tree">
                <div role="treeitem">
                    <div ref={attach}>
                        <button>work</button>
                        <button aria-haspopup="menu">Project actions</button>
                    </div>
                </div>
            </div>
        );
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<ProjectRow />));

    const host = container.querySelector<HTMLElement>('[draggable="true"]');
    const menu = container.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    expect(host).not.toBeNull();
    expect(menu).not.toBeNull();
    const dragStart = (target: HTMLElement) => target.dispatchEvent(
        new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 70, clientY: 165 }),
    );
    await act(async () => {
        expect(dragStart(menu!)).toBe(false);
        expect(runtime!.getSnapshot().sourceId).toBeNull();

        // Chromium dispatches dragstart to the draggable div itself for a drag from the row.
        expect(dragStart(host!)).toBe(true);
        expect(runtime!.getSnapshot()).toMatchObject({ phase: 'carrying', sourceId: 'project-row' });
        host!.dispatchEvent(new MouseEvent('dragend', { bubbles: true }));
    });
});
