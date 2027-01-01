/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { View } from 'react-native';
import { isWorkspaceActionId } from '@happier-dev/protocol/actions/workspaceActionFamily';
import type { EntityDragItemV1 } from '@happier-dev/protocol/plugins/ui';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import { useEntityDragDomBinding } from '@/components/ui/treeDragDrop/useEntityDragDomBinding';
import { resolveCompactAppDestinations, resolveDestinationRefFromHref } from '../../destinations/compactAppDestinationCatalog';
import { buildMachineAddHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { createWorkspaceNavigationAdapter } from '../../workspace/workspaceNavigationAdapter';
import { createWorkspaceActionAdapter } from '../../workspace/workspaceActions';
import { createWorkspaceState, reduceWorkspaceState } from '../../workspace/workspaceState';
import type { WorkspaceNavigationContextValue } from '../../workspace/WorkspaceNavigationContext';
import { resolveWorkspaceEntityDrop, WORKSPACE_ENTITY_KINDS } from '../../workspace/workspaceEntityDrop';
import { presentPaneDropAdmission } from '../presentation/paneDropPresentation';
import { SplitCanvasHost, type SplitCanvasHostControls } from './SplitCanvasHost';
import { KeyboardShortcutProvider } from '@/keyboard';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { createSplitCanvasState, splitCanvasReduce } from '../model/splitCanvasReducer';
import type { SplitCanvasLeafNode, SplitCanvasState } from '../model/splitCanvasTypes';

// RNW supplies the real DOM hosts and drag delivery. Theme/native OS facilities are boundaries.
vi.mock('react-native', () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { StyleSheet } = await vi.importActual<typeof import('react-native')>('react-native-web');
    return createUnistylesMock({ styleSheet: { absoluteFill: StyleSheet.absoluteFill } });
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const scope = { serverId: 'home', accountId: 'account' };
const scratch: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of scratch.splice(0)) await dispose(); vi.unstubAllGlobals(); });

async function harness(width = 1400) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // jsdom has no layout engine. This boundary supplies one pane's viewport measurement;
    // actual RNW rendering, source delivery, target registration, admission and reducers run.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return new DOMRect(this.dataset.testid?.includes('drag-source') ? 0 : 100, 80, width, 600);
    });
    scratch.push(async () => { vi.restoreAllMocks(); });
    const runtime = createEntityDragDropRuntime();
    let state = createWorkspaceState({ id: 'anchor', target: { kind: 'session', params: { id: 'existing', ...scope } }, pinned: false, preview: false });
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: true, friends: false } });
    let sequence = 0;
    const navigation = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => catalog, getScope: () => scope,
        dispatch: action => { state = reduceWorkspaceState(state, action); }, createId: () => `id:${++sequence}`,
        transport: { commit: () => {} }, onChange: () => {} });
    const workspace: WorkspaceNavigationContextValue = { active: true, get state() { return state; }, catalog,
        ...navigation, canGoBack: false, canGoForward: false,
        back: () => navigation.step(-1), forward: () => navigation.step(1),
        navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }), registerBackStep: () => () => {} };
    const controlsRef: { current: SplitCanvasHostControls | null } = { current: null };
    const execute = createWorkspaceActionAdapter({ getState: () => state, navigation, readCanvas: () => controlsRef.current, createId: () => `id:${++sequence}` });
    let item: EntityDragItemV1 = { kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 'new-session' } };
    runtime.registerSource({ id: 'source', scope, getItem: () => item, isCurrent: () => true });
    function Source() {
        const ref = useEntityDragDomBinding({ runtime, sourceId: 'source', enabled: true });
        return <View ref={ref} testID="drag-source" />;
    }
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container);
    scratch.push(async () => { await act(async () => root.unmount()); container.remove(); });
    const tree = () => <><Source /><SplitCanvasHost
        state={{ root: state.root, focusedLeafId: state.focusedGroupId, maximizedLeafId: null }}
        dispatch={() => {}} controlsRef={controlsRef} keyboardEnabled={false}
        getLeafMinimumSizePx={() => ({ width: 400, height: 100 })}
        renderLeafHeader={() => <View testID="pane-header" />}
        retainedLeafContents={[{ id: 'anchor', leafId: 'group:1', isActive: true, render: () => <View testID="transcript" /> }]}
        entityDrop={{ runtime, id: 'workspace', scope, acceptedKinds: WORKSPACE_ENTITY_KINDS,
            resolve: input => presentPaneDropAdmission(resolveWorkspaceEntityDrop({ ...input, workspace, scope, catalog, workspaceRefs: [] }),
                { paneId: input.target.leafId, paneTitle: null, locateTab: () => null }),
            execute: async effect => {
                if (!isWorkspaceActionId(effect.actionId)) throw new Error('Expected workspace action');
                const result = await execute(effect.actionId, effect.input);
                return result.ok ? { status: 'applied' } : { status: 'refused', reason: { code: result.errorCode, message: result.error } };
            },
        }} /></>;
    await act(async () => { root.render(tree()); });
    const host = container.querySelector<HTMLElement>('[data-testid="split-canvas-host"]')!;
    // RNW's onLayout is driven by ResizeObserver in a browser. Supply its layout
    // observation here, since jsdom cannot produce that OS measurement.
    const onLayout = Reflect.get(host, '__reactLayoutHandler') as (event: unknown) => void;
    await act(async () => { onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } } }); });
    const slot = container.querySelector<HTMLElement>('[data-testid="split-canvas-content-slot-group:1"]')!;
    const onSlotLayout = Reflect.get(slot, '__reactLayoutHandler') as (event: unknown) => void;
    await act(async () => { onSlotLayout({ nativeEvent: { layout: { x: 0, y: 40, width, height: 560 } } }); });
    const event = async (type: string, x: number, y: number) => {
        const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true });
        await act(async () => { (type === 'dragstart' ? container.querySelector('[data-testid="drag-source"]')! : host).dispatchEvent(e); });
    };
    return { container, runtime, workspace, navigation, setItem: (next: EntityDragItemV1) => { item = next; },
        begin: () => event('dragstart', 20, 380), move: (x: number, y = 380) => event('dragover', x, y),
        drop: (x: number, y = 380) => event('drop', x, y) };
}

it('focuses the visible right neighbor after the viewport clamps the saved divisions', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    scratch.push(async () => { await act(async () => root.unmount()); container.remove(); });
    const leaf = (id: string): SplitCanvasLeafNode<string> => ({ kind: 'leaf', id, leafKind: 'test', payload: id });
    const initial: SplitCanvasState<string> = {
        root: { kind: 'split', id: 'root', axis: 'row', ratio: 0.5,
            first: { kind: 'split', id: 'left', axis: 'column', ratio: 0.8, first: leaf('left-top'), second: leaf('left-bottom') },
            second: { kind: 'split', id: 'right', axis: 'column', ratio: 0.2, first: leaf('right-top'), second: leaf('right-bottom') },
        },
        focusedLeafId: 'left-top', maximizedLeafId: null,
    };
    function Canvas() {
        const [state, dispatch] = React.useReducer(splitCanvasReduce<string>, initial);
        return <>
            <SplitCanvasHost state={state} dispatch={dispatch} renderLeaf={() => null}
                getLeafMinimumSizePx={node => ({ width: 100, height: node.id === 'right-top' ? 440 : 60 })} />
            <output data-testid="focused">{state.focusedLeafId}</output>
        </>;
    }
    await act(async () => root.render(<Canvas />));
    await act(async () => {
        for (const [id, width] of [['host', 1200], ['split-root', 1200], ['split-left', 595], ['split-right', 595]] as const) {
            const node = container.querySelector(`[data-testid="split-canvas-${id}"]`)!;
            Reflect.get(node, '__reactLayoutHandler')({ nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } } });
        }
    });
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true, altKey: true }));
    });
    expect(container.querySelector('[data-testid="focused"]')?.textContent).toBe('right-top');
});

describe('keyboard ownership across retained Details', () => {
    it.each(['registry', 'fallback'] as const)('gives the outer canvas Maximize while Details is hidden via %s', async (delivery) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        scratch.push(async () => { await act(async () => root.unmount()); container.remove(); });
        const leaf = (id: string): SplitCanvasLeafNode<string> => ({ kind: 'leaf', id, leafKind: 'test', payload: id });
        const outerStart = createSplitCanvasState<string>({ root: leaf('outer'), focusedLeafId: 'outer' });
        const innerStart: SplitCanvasState<string> = {
            root: { kind: 'split', id: 'details', axis: 'row', ratio: 0.5, first: leaf('left'), second: leaf('right') },
            focusedLeafId: 'left',
            maximizedLeafId: null,
        };
        const renderLeaf = () => null;
        function Canvases({ overlayOpen }: { overlayOpen: boolean }) {
            const [outer, dispatchOuter] = React.useReducer(splitCanvasReduce<string>, outerStart);
            const [inner, dispatchInner] = React.useReducer(splitCanvasReduce<string>, innerStart);
            return <>
                <SplitCanvasHost keyboardEnabled={delivery === 'registry' || !overlayOpen} state={outer} dispatch={dispatchOuter} renderLeaf={renderLeaf} />
                <output data-testid="outer-maximized">{outer.maximizedLeafId}</output>
                <RetainedPanelSurface isActive={overlayOpen} testID="details-overlay">
                    <SplitCanvasHost state={inner} dispatch={dispatchInner} renderLeaf={renderLeaf} />
                    <output data-testid="inner-maximized">{inner.maximizedLeafId}</output>
                    <output data-testid="inner-focused">{inner.focusedLeafId}</output>
                </RetainedPanelSurface>
            </>;
        }
        const render = async (overlayOpen: boolean) => {
            const canvases = <Canvases overlayOpen={overlayOpen} />;
            await act(async () => root.render(delivery === 'registry'
                ? <KeyboardShortcutProvider handlers={{}}>{canvases}</KeyboardShortcutProvider> : canvases));
        };
        const key = (init: KeyboardEventInit) => act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
        });
        const find = (id: string) => container.querySelector(`[data-testid="${id}"]`);
        const maximize = { key: 'm', code: 'KeyM', altKey: true };

        await render(false);
        await render(true);
        const overlay = find('details-overlay');
        await key(maximize);
        expect(find('inner-maximized')?.textContent).toBe('left');
        expect(find('outer-maximized')?.textContent).toBe('');

        await render(false);
        expect(find('details-overlay')).toBe(overlay);
        await key(maximize);
        expect(find('outer-maximized')?.textContent).toBe('outer');
        expect(find('inner-maximized')?.textContent).toBe('left');

        await render(true);
        await key(maximize);
        await key(delivery === 'registry'
            ? { key: 'L', code: 'KeyL', ctrlKey: true, altKey: true, shiftKey: true }
            : { key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true, altKey: true });
        expect(find('inner-maximized')?.textContent).toBe('');
        expect(find('inner-focused')?.textContent).toBe('right');
        expect(find('outer-maximized')?.textContent).toBe('outer');
    });
});

it('previews and settles a divider drag only when both pane minimums fit', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    scratch.push(async () => { await act(async () => root.unmount()); container.remove(); });
    const leaf = (id: string): SplitCanvasLeafNode<string> => ({ kind: 'leaf', id, leafKind: 'test', payload: id });
    const initial: SplitCanvasState<string> = {
        root: { kind: 'split', id: 'resize', axis: 'row', ratio: 0.5, first: leaf('left'), second: leaf('right') },
        focusedLeafId: 'left', maximizedLeafId: null,
    };
    function Canvas() {
        const [state, dispatch] = React.useReducer(splitCanvasReduce<string>, initial);
        return <SplitCanvasHost state={state} dispatch={dispatch} keyboardEnabled={false} renderLeaf={() => null}
            getLeafMinimumSizePx={() => ({ width: 400, height: 100 })} />;
    }
    await act(async () => root.render(<Canvas />));
    const find = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const layout = (width: number) => act(async () => {
        for (const id of ['split-canvas-host', 'split-canvas-split-resize']) {
            Reflect.get(find(id), '__reactLayoutHandler')({ nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } } });
        }
    });
    const ratio = () => Number(getComputedStyle(find('split-canvas-pane-first-resize')).flexGrow);
    const drag = (from: number, to: number) => act(async () => {
        find('split-canvas-divider-handle-resize').dispatchEvent(new MouseEvent('pointerdown', { clientX: from, bubbles: true }));
        window.dispatchEvent(new MouseEvent('pointermove', { clientX: to }));
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    const release = (x: number) => act(async () => { window.dispatchEvent(new MouseEvent('pointerup', { clientX: x })); });
    await layout(760);
    expect(ratio()).toBe(0.5);
    await drag(380, 450);
    expect(ratio()).toBe(0.5);
    await release(450);
    expect(ratio()).toBe(0.5);

    await layout(1000);
    await drag(500, 570);
    expect(ratio()).toBeGreaterThan(0.5);
    await release(570);
    expect(ratio()).toBeGreaterThan(0.5);
});

describe('the place of retained tabs in the page', () => {
    type Tab = Readonly<{ id: string; pane: string; active?: boolean }>;
    async function openPanes(initial: readonly Tab[]) {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        scratch.push(async () => { await act(async () => root.unmount()); container.remove(); });
        const leaf = (id: string): SplitCanvasLeafNode<null> => ({ kind: 'leaf', id, leafKind: 'tabs', payload: null });
        const show = (tabs: readonly Tab[]) => act(async () => root.render(<SplitCanvasHost dispatch={() => {}} keyboardEnabled={false}
            state={{ root: { kind: 'split', id: 'split', axis: 'row', ratio: 0.5, first: leaf('left'), second: leaf('right') }, focusedLeafId: 'left', maximizedLeafId: null }}
            getLeafMinimumSizePx={() => ({ width: 100, height: 100 })} renderLeafHeader={() => <View style={{ height: 40 }} />}
            retainedLeafContents={tabs.map(tab => ({ id: tab.id, leafId: tab.pane, isActive: tab.active === true,
                render: () => <button data-tab={tab.id} /> }))} />));
        await show(initial);
        const layout = (testId: string, width: number, y = 0) => act(async () => {
            const node = container.querySelector(`[data-testid="${testId}"]`)!;
            Reflect.get(node, '__reactLayoutHandler')({ nativeEvent: { layout: { x: 0, y, width, height: 600 } } });
        });
        await layout('split-canvas-host', 1200);
        for (const pane of ['left', 'right']) await layout(`split-canvas-content-slot-${pane}`, 595, 40);
        /** What the Tab key and a screen reader meet, in order. */
        const order = () => [...container.querySelectorAll<HTMLElement>('[data-tab]')].map(node => node.dataset.tab);
        const moved: string[] = [];
        const observer = new MutationObserver(records => { for (const record of records) for (const node of record.removedNodes) {
            const tab = node instanceof HTMLElement ? node.querySelector<HTMLElement>('[data-tab]')?.dataset.tab : undefined;
            if (tab) moved.push(tab);
        } });
        observer.observe(container, { childList: true, subtree: true });
        /** A frame that leaves the page for a moment loads again, so its page would start anew. */
        const movedTabs = async () => { await Promise.resolve(); return moved.splice(0); };
        return { show, order, movedTabs };
    }

    it('leaves the pages of a pane where they are when its tabs are dragged into another order', async () => {
        const { show, order, movedTabs } = await openPanes([{ id: 'prices', pane: 'left', active: true }, { id: 'letter', pane: 'left' }, { id: 'notes', pane: 'right', active: true }]);
        await show([{ id: 'prices', pane: 'left' }, { id: 'letter', pane: 'left', active: true }, { id: 'notes', pane: 'right', active: true }]);
        await movedTabs();
        await show([{ id: 'letter', pane: 'left', active: true }, { id: 'prices', pane: 'left' }, { id: 'notes', pane: 'right', active: true }]);
        expect(await movedTabs()).toEqual([]);
        expect(order()).toEqual(['prices', 'letter', 'notes']);
    });

    it('goes pane by pane, also when the second pane showed its tabs first', async () => {
        const { show, order, movedTabs } = await openPanes([{ id: 'prices', pane: 'left' }, { id: 'notes', pane: 'right', active: true }]);
        await show([{ id: 'prices', pane: 'left', active: true }, { id: 'notes', pane: 'right', active: true }]);
        expect(order()).toEqual(['prices', 'notes']);
        await show([{ id: 'prices', pane: 'left' }, { id: 'letter', pane: 'left', active: true }, { id: 'notes', pane: 'right', active: true }]);
        expect(order()).toEqual(['prices', 'letter', 'notes']);
        expect(await movedTabs()).toEqual([]);
        await show([{ id: 'letter', pane: 'left', active: true }, { id: 'prices', pane: 'right' }, { id: 'notes', pane: 'right', active: true }]);
        expect(order()).toEqual(['letter', 'notes', 'prices']);
        expect(await movedTabs()).toEqual(['prices']);
    });
});

describe('pane DOM carry through workspace owners', () => {
    it('presents an addressed tab when a hidden webview has layout but has not delivered onLayout', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        // The hidden Linux webview already has a real viewport. Supply those platform
        // measurements without delivering the ResizeObserver notification.
        vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
            return this.parentElement;
        });
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(840);
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(717);
        vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
            return this.dataset.testid?.startsWith('split-canvas-content-slot-') ? 40 : 0;
        });
        scratch.push(async () => { vi.restoreAllMocks(); });

        const href = `${buildMachineAddHref({ path: 'thisComputer' })}&intent=connect`;
        const catalog = resolveCompactAppDestinations({
            pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false },
        });
        const target = resolveDestinationRefFromHref(catalog, href);
        expect(target?.params).toMatchObject({ path: 'thisComputer', intent: 'connect' });
        if (!target) throw new Error('Expected the machine-add route to be admitted');
        const tab = { id: 'machine-draft', target, pinned: false, preview: true };
        const state = createWorkspaceState(tab);
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        scratch.push(async () => { await act(async () => root.unmount()); container.remove(); });

        await act(async () => root.render(<SplitCanvasHost
            state={{ root: state.root, focusedLeafId: state.focusedGroupId, maximizedLeafId: null }}
            dispatch={() => {}}
            renderLeafHeader={() => <View style={{ height: 40 }} />}
            retainedLeafContents={[{ id: tab.id, leafId: state.focusedGroupId, isActive: true,
                render: () => <View testID="addressed-tab-body" /> }]}
        />));
        const frame = container.querySelector<HTMLElement>('[data-testid="split-canvas-retained-content-machine-draft"]');
        expect(frame?.querySelector('[data-testid="addressed-tab-body"]')).toBeTruthy();
        expect(frame?.style.top).toBe('40px');
    });

    it('paints pane feedback above the retained transcript', async () => {
        const h = await harness();
        await h.begin(); await h.move(1450);
        const zone = h.container.querySelector<HTMLElement>('[data-testid="split-canvas-drop-overlay-group:1-right"]')!;
        expect(zone).not.toBeNull();
        const transcript = h.container.querySelector('[data-testid="split-canvas-retained-content-anchor"]')!;
        expect(transcript.querySelector('[data-testid="transcript"]')).not.toBeNull();
        expect(Boolean(transcript.compareDocumentPosition(zone) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    });

    it.each([
        { placement: 'left', x: 125, y: 380, mode: 'splitLeft' },
        { placement: 'right', x: 1450, y: 380, mode: 'splitRight' },
        { placement: 'up', x: 800, y: 90, mode: 'splitUp' },
        { placement: 'down', x: 800, y: 670, mode: 'splitDown' },
    ] as const)('splits throughout the painted $placement zone', async ({ placement, x, y, mode }) => {
        const h = await harness();
        await h.begin(); await h.move(x, y);
        const zone = h.container.querySelector<HTMLElement>(`[data-testid="split-canvas-drop-overlay-group:1-${placement}"]`)!;
        expect(zone).not.toBeNull();
        // Release near the inside of the painted band, not only at the pointer that selected it.
        const style = getComputedStyle(zone);
        const left = Number.parseFloat(style.left) / 100;
        const right = 1 - Number.parseFloat(style.right) / 100;
        const top = Number.parseFloat(style.top) / 100;
        const bottom = 1 - Number.parseFloat(style.bottom) / 100;
        const releaseX = 100 + 1400 * (left + (right - left) * (placement === 'left' ? 0.875 : placement === 'right' ? 0.125 : 0.5));
        const releaseY = 80 + 600 * (top + (bottom - top) * (placement === 'up' ? 0.875 : placement === 'down' ? 0.125 : 0.5));
        await h.move(releaseX, releaseY);
        expect(h.runtime.getSnapshot().admission).toMatchObject({ status: 'allowed', effect: { input: { mode } } });
        await h.drop(releaseX, releaseY);
        expect(h.workspace.state.root.kind).toBe('split');
        expect(Object.values(h.workspace.state.tabs).map(tab => tab.target.params.id)).toEqual(['existing', 'new-session']);
    });

    it('keeps centre tabs, moves an open Session to its own pane at an edge and leaves an own-pane tab in place', async () => {
        const h = await harness();
        await h.begin(); await h.move(800); await h.drop(800);
        expect(h.workspace.state.root.kind).toBe('leaf');
        expect(h.workspace.state.groups['group:1'].tabIds).toHaveLength(2);
        expect(Object.values(h.workspace.state.tabs).every(tab => !tab.preview)).toBe(true);
        await h.begin(); await h.move(1450); await h.drop(1450);
        // An edge drop of an already-open Session splits that tab out beside its pane instead of opening a copy.
        expect(h.workspace.state.groups['group:1'].tabIds).toEqual(['anchor']);
        expect(Object.keys(h.workspace.state.groups)).toHaveLength(2);
        expect(Object.keys(h.workspace.state.tabs)).toHaveLength(2);
        const before = h.workspace.state;
        h.setItem({ kind: 'workspace-tab', scope, tabId: 'anchor' });
        await h.begin(); await h.move(800);
        expect(h.runtime.getSnapshot().admission).toMatchObject({ status: 'refused', reason: { code: 'workspace_tab_already_here' } });
        await h.drop(800);
        expect(h.workspace.state).toBe(before);
    });

    it('folds an undersized edge into centre without advertising a split', async () => {
        const h = await harness(600);
        await h.begin(); await h.move(680);
        expect(h.runtime.getSnapshot().admission).toMatchObject({ status: 'allowed', effect: { input: { mode: 'newTab' } } });
        expect(h.container.querySelector('[data-testid="split-canvas-drop-overlay-group:1-right"]')).toBeNull();
        await h.drop(680);
        expect(h.workspace.state.root.kind).toBe('leaf');
    });
});
