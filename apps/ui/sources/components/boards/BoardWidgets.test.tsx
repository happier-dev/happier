import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Pressable, Text, View } from 'react-native';
import {
    buildWorkBoardItemKeyV1, buildWorkBoardWidgetKeyV1, createWorkBoardV1,
    WorkBoardsV1Schema, type BoardItemRefV1, type WorkBoardIntentV1, type WorkBoardV1, type WorkBoardWidgetPlacementV1,
} from '@happier-dev/protocol/boards/workBoardV1';
import { WorkBoardActionInputSchemasV1} from '@happier-dev/protocol/boards/actionsV1';
import { resolveConfiguredWidgetInputs, WidgetDefinitionV1Schema, widgetCandidateDefinitionV1, type WidgetInstanceV1 } from '@happier-dev/protocol/widgets';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkBoardArtifactBoundary } from '@/dev/testkit/harness/workBoardArtifactBoundary';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import { buildAccountWidgetAddSections } from '@/components/widgets/add/accountWidgetAddSections';
import type { WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { t } from '@/text';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { AppShellPluginUiProjectionValueProvider, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { UniversalSearchRuntimeProvider } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { NearViewportWindow } from '@/components/widgets/NearViewportWindow';
import { WidgetSetupPopover } from '@/components/widgets/add/WidgetSetupPopover';
import { createWidgetSnapshotCaptureSlot } from '@/components/widgets/definitions/widgetSnapshotCapture';
import { createPlainArtifactHomeFixture, seedAdmittedArtifactRows } from '@/dev/testkit/harness/artifactStoreBoundary';
import { TokenStorage } from '@/auth/storage/tokenStorage';

import { BoardByStatus } from './byStatus/BoardByStatus';
import { BoardCanvas, type BoardCanvasWidget, type BoardCanvasWidgetRender } from './canvas/BoardCanvas';
import { BoardWidgetCard } from './cards/BoardWidgetCard';
import { BoardWidgetFilters } from './header/BoardWidgetFilters';
import type { BoardCard } from './model/boardCards';
import { BOARD_CANVAS_METRICS } from './model/boardCanvasGeometry';
import { projectBoardMembership } from './model/boardMembership';
import { createWorkBoardAccountStore } from './model/workBoardAccountStore';
import { createWorkBoardUiActionPort } from './model/workBoardEntityDrop';
import type { WorkBoardEntityBinding } from './model/workBoardEntityBinding';
import { useAcknowledgedBoardWidgetArrivals } from './model/useBoardWidgetArrivals';

vi.mock('react-native', async () => {
    const native = await import('@/dev/testkit/mocks/reactNative');
    // Render the platform FlatList boundary; keep the actual shared row/control logic beneath it.
    const FlatList = React.forwardRef<unknown, { data: readonly unknown[];
        renderItem: (args: { item: unknown; index: number }) => React.ReactNode;
        keyExtractor: (item: unknown, index: number) => string; children?: React.ReactNode }>((props, ref) => {
        React.useImperativeHandle(ref, () => ({ scrollToIndex() {}, scrollToOffset() {}, scrollToEnd() {}, getScrollResponder: () => ({ scrollTo() {} }) }));
        return React.createElement('FlatList', props, props.data.map((item, index) =>
            <React.Fragment key={props.keyExtractor(item, index)}>{props.renderItem({ item, index })}</React.Fragment>));
    });
    return native.createReactNativeWebMock({ FlatList, Pressable: native.createFocusablePressableMock(() => {}, () => {}) });
});
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Board cards must not render markdown'); },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// The platform recycler is a native boundary; the Collection model and rows remain real.
vi.mock('@legendapp/list/react-native', async original => (await import('@/dev/testkit/mocks/legendList'))
    .createCapturingLegendListMock({ original: await original<Record<string, unknown>>() }).module);
// The real unmounted app-shell context admits no installed plugin. Core store
// subscriptions, descriptor lookup and card admission all remain real.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// The app entry loads the real Sync owner before visible Session cards demand content.
await import('@/sync/syncEngine');

const searchRuntime = { open: () => {}, buildCommands: () => [] };
function Wrapper({ children }: React.PropsWithChildren) {
    return <InjectedAuthProvider credentials={null}><UniversalSearchRuntimeProvider value={searchRuntime}>{children}</UniversalSearchRuntimeProvider></InjectedAuthProvider>;
}

afterEach(async () => {
    vi.useRealTimers();
    await standardCleanup();
});

/**
 * WorkBoard widgets (lab `dashboards` L1/L1p, G1): configured copies sit on the Board beside its work
 * cards, through the Board's one intent owner — added from the shared gallery, one or two card columns
 * wide, placed with the Canvas's keyboard controls, first in By status, and an arrival's Undo removes
 * exactly the copies that arrived.
 */
const scope = { serverId: 'home-a', accountId: 'account-a' } as const;
const surface = { ...scope, owner: { kind: 'workBoard', boardId: 'b1' } } as const;
const work: BoardItemRefV1 = { kind: 'session', qualifiedId: { serverId: 'home-a', id: 'checkout' } };
const CHECKS: WidgetCandidate = {
    sizeDeclaration: { sizes: ['medium', 'full'], defaultSize: 'medium' },
    surface: { pluginId: 'acme.ci', localId: 'checks' }, key: 'acme.ci/checks', title: 'Checks', pluginName: 'CI',
    sharedPluginName: false, icon: 'check-circle', homeDefault: 'available', target: 'app',
    inputs: { fields: [{ path: 'branch', title: 'Branch', widget: 'text' }] },
};
const NOTES: WidgetCandidate = {
    sizeDeclaration: { sizes: ['medium', 'full'], defaultSize: 'medium' },
    surface: { pluginId: 'acme.notes', localId: 'status' }, key: 'acme.notes/status', title: 'Notes', pluginName: 'Notes',
    sharedPluginName: false, icon: 'note', homeDefault: 'available', target: 'app',
};
const SUMMARY: WidgetCandidate = {
    sizeDeclaration: { sizes: ['medium', 'full'], defaultSize: 'medium' },
    surface: { pluginId: 'happier.sessions', localId: 'summary' }, key: 'happier.sessions/summary', title: 'Summary',
    pluginName: 'Sessions', sharedPluginName: false, icon: 'chat-circle', homeDefault: 'available', target: 'session',
    sessionInputPath: 'session', inputs: { fields: [{ path: 'session', title: 'Session', widget: 'json', required: true }] },
};

function copy(id: string, candidate: WidgetCandidate = CHECKS, branch?: string): WidgetInstanceV1 {
    return { v: 1, id, definition: widgetCandidateDefinitionV1(candidate), bindings: branch ? { branch: { kind: 'value', value: branch } } : {} };
}
function placement(instance: WidgetInstanceV1, columns: 1 | 2 = 1): WorkBoardWidgetPlacementV1 {
    return { kind: 'widget', ref: { surface, instanceId: instance.id }, instance, size: columns === 2 ? 'full' : 'medium' };
}
const keyOf = (placed: WorkBoardWidgetPlacementV1) => buildWorkBoardWidgetKeyV1(placed.ref);

function boardWith(widgets: readonly WorkBoardWidgetPlacementV1[], positions: Record<string, { x: number; y: number }> = {}): WorkBoardV1 {
    return WorkBoardsV1Schema.parse({ v: 1, boards: [{ ...createWorkBoardV1({ id: 'b1', name: 'Launch' }),
        source: { picked: [work] }, widgets, positionsByItemRef: positions }] }).boards[0]!;
}

/** Artifact CAS is the persistence boundary; the reducer, queue, projection and replay above it are real. */
function boardStore(board: WorkBoardV1) {
    const persistence = createWorkBoardArtifactBoundary({ v: 1, boards: [board] });
    const store = createWorkBoardAccountStore(persistence.transport, () => true);
    return { persistence, store, board: () => persistence.acknowledged().boards[0]! };
}

function workCard(): BoardCard {
    return { key: buildWorkBoardItemKeyV1(work), ref: work, picked: true, availability: 'ready', title: 'checkout',
        status: { state: 'working', attentionType: null, bucket: 'working', tone: 'neutral', word: 'working' }, body: { kind: 'none' } };
}

function canvasWidgets(board: WorkBoardV1): readonly BoardCanvasWidget[] {
    return (board.widgets ?? []).map(placed => ({ key: keyOf(placed), title: placed.instance.id, placement: placed }));
}

/** The Canvas host draws each widget's frame; here a stub that keeps the grip the Canvas hands it. */
const renderStub: BoardCanvasWidgetRender = (widget, state) => <View testID={`stub:${widget.placement.instance.id}`}>{state.grip}</View>;

function flatStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) return Object.assign({}, ...style.map(flatStyle));
    return style && typeof style === 'object' ? style as Record<string, unknown> : {};
}

describe('WorkBoard widgets', () => {
    it('adds and edits a shared Board widget with a viewer connection and saves only the Board filter', async () => {
        const candidate: WidgetCandidate = { ...CHECKS, inputs: { fields: [...CHECKS.inputs!.fields,
            { path: 'connection', title: 'Connection', widget: 'select', connectedAccountOptions: true },
        ] }, connectedAccountPurposeBindings: [{ path: 'connection', purpose: 'checks', consumer: CHECKS.surface! }] };
        const b = boardStore(boardWith([]));
        const row = b.persistence.rows.get('b1')!;
        b.persistence.rows.set('b1', { ...row, shared: true, othersCanWrite: false });
        const releaseBoard = b.store.retainView(() => () => {}, 'board:b1');
        onTestFinished(releaseBoard);
        await b.store.refresh();
        const audience = b.store.isBoardShared('b1') ? 'shared' : 'personal';
        const binding = { kind: 'viewer', purpose: 'checks' } as const;
        const sections = buildAccountWidgetAddSections({ candidates: [candidate], instances: [], scope: surface, audience,
            labels: { count: String, submit: 'Add' },
            addInstance: async instance => {
                const outcome = await b.store.queue.dispatch({ kind: 'widget_add', boardId: 'b1', ref: { surface, instanceId: instance.id }, instance });
                if (outcome.status !== 'applied') throw new Error(outcome.code);
            } });
        const setup = sections.flatMap(section => section.entries).find(entry => entry.id === `plugin-${candidate.key}`)!.setup!();
        expect(setup.initial.bindings).toEqual({ connection: binding });
        await expect(setup.submit({ bindings: { ...setup.initial.bindings, branch: { kind: 'context', slot: 'branch' } } }))
            .resolves.toEqual({ ok: true });

        const placed = b.board().widgets![0]!;
        const card = await renderScreen(<BoardWidgetCard boardId="b1" placement={placed} scope={surface} audience={audience}
            descriptor={candidate} size={placed.size} index={0} count={1} dispatch={b.store.queue.dispatch}
            active={false} testID="board-widget:shared" />, { wrapper: Wrapper });
        const menu = card.tree.findAll(node => (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID === 'board-widget:shared.menu').at(-1);
        const actions = menu!.props as { actions: ReadonlyArray<{ id: string; onPress: () => void }> };
        await act(async () => { actions.actions.find(action => action.id === 'editInputs')!.onPress(); });
        const edit = (card.findAllByType(WidgetSetupPopover).at(-1)!.props as React.ComponentProps<typeof WidgetSetupPopover>).setup();
        expect(edit.fields.find(field => field.field.path === 'connection')?.viewer).toEqual({ purpose: 'checks' });
        await act(async () => { await expect(edit.submit(edit.initial)).resolves.toEqual({ ok: true }); });
        await card.unmount();

        const filters = await renderScreen(<BoardWidgetFilters board={b.board()} scope={surface} candidates={[candidate]}
            audience={audience} dispatch={b.store.queue.dispatch} />, { wrapper: Wrapper });
        await filters.pressByTestIdAsync('board-filters:b1.branch');
        const filter = (filters.findAllByType(WidgetSetupPopover).at(-1)!.props as React.ComponentProps<typeof WidgetSetupPopover>).setup();
        expect(filter.fields.map(field => field.field.path)).toEqual(['branch']);
        await act(async () => { await expect(filter.submit({ bindings: { branch: { kind: 'value', value: 'release' } } })).resolves.toEqual({ ok: true }); });
        expect(b.board().context).toEqual({ branch: { kind: 'value', value: 'release' } });
        const saved = b.board();
        const instance = saved.widgets![0]!.instance;
        expect(instance.bindings.connection).toEqual(binding);
        for (const accountId of ['owner-connection', 'guest-connection']) {
            const connection = { service: { pluginId: 'acme.ci', localId: 'checks' }, accountId };
            expect(resolveConfiguredWidgetInputs({
                instance, descriptor: candidate, providedContext: { branch: ['release'] }, viewerValues: { connection },
            })).toMatchObject({ status: 'ready', input: { branch: 'release', connection } });
        }
    });

    it('lets only an editor go from About to a widget\'s inputs', async () => {
        const { WidgetAboutPanel } = await import('@/components/widgets/definitions/WidgetAboutPanel');
        // About speaks for the signed-in Account's own copy.
        const { getStorage } = await import('@/sync/domains/state/storage');
        const previous = getStorage().getState();
        onTestFinished(() => getStorage().setState(previous));
        getStorage().setState({ profileScope: scope });
        const placed = placement(copy('about', CHECKS, 'main'));
        const b = boardStore(boardWith([placed]));
        await b.store.refresh();
        const about = async (readOnly: boolean) => {
            const screen = await renderScreen(<BoardWidgetCard boardId="b1" placement={placed} scope={surface} descriptor={CHECKS}
                size={placed.size} index={0} count={1} dispatch={b.store.queue.dispatch} readOnly={readOnly} active={false}
                testID="board-widget:about" />, { wrapper: Wrapper });
            const menu = screen.tree.findAll(node => (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID === 'board-widget:about.menu').at(-1);
            const { actions } = menu!.props as { actions: ReadonlyArray<{ id: string; onPress: () => void }> };
            await act(async () => { actions.find(action => action.id === 'about')!.onPress(); });
            return { screen, inputs: screen.findByType(WidgetAboutPanel).props.inputs as React.ComponentProps<typeof WidgetAboutPanel>['inputs'] };
        };
        const viewer = await about(true);
        expect(viewer.inputs?.onEdit).toBeUndefined();
        await viewer.screen.unmount();
        const editor = await about(false);
        await act(async () => { editor.inputs!.onEdit!(); });
        expect(editor.screen.findAllByType(WidgetSetupPopover).at(-1)!.props.open).toBe(true);
    });

    it('offers the Board filter value to a following widget input', async () => {
        const placed = placement({ ...copy('filtered'), bindings: { branch: { kind: 'context', slot: 'branch' } } });
        const b = boardStore(boardWith([placed]));
        await b.store.refresh();
        const screen = await renderScreen(<BoardWidgetCard boardId="b1" placement={placed} scope={surface}
            boardContext={{ branch: { kind: 'value', value: 'release' } }} descriptor={CHECKS} size={placed.size}
            index={0} count={1} dispatch={b.store.queue.dispatch} active={false} testID="board-widget:filtered" />, { wrapper: Wrapper });
        const actions = (screen.tree.findAll(node => (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID === 'board-widget:filtered.menu')
            .at(-1)?.props as { actions: ReadonlyArray<{ id: string; onPress: () => void }> }).actions;
        await act(async () => { actions.find(action => action.id === 'editInputs')!.onPress(); });
        const popover = screen.tree.findAll(node => node.type === WidgetSetupPopover).at(-1);
        expect(popover).toBeDefined();
        const setup = (popover!.props as React.ComponentProps<typeof WidgetSetupPopover>).setup();
        expect(setup.resolve(setup.initial)).toMatchObject({ status: 'ready', input: { branch: 'release' } });
    });
    it.each([
        { scenario: 'using its own Branch', instance: copy('own-branch', CHECKS, 'main') },
        { scenario: 'following Board Branch', instance: { ...copy('filtered'), bindings: { branch: { kind: 'context', slot: 'branch' } } } satisfies WidgetInstanceV1 },
    ])('saves the first Board Branch through its chip with a widget $scenario', async ({ instance }) => {
        const placed = placement(instance);
        const b = boardStore(boardWith([placed]));
        await b.store.refresh();
        const screen = await renderScreen(<BoardWidgetFilters board={b.board()} scope={surface} candidates={[CHECKS]}
            dispatch={b.store.queue.dispatch} />, { wrapper: Wrapper });
        const chip = screen.findHostByTestId('board-filters:b1.branch');
        expect(chip?.props.accessibilityLabel).toBe('Branch');
        await screen.pressByTestIdAsync('board-filters:b1.branch');
        const popover = screen.tree.findAll(node => node.type === WidgetSetupPopover).at(-1);
        expect(popover).toBeDefined();
        const setup = (popover!.props as React.ComponentProps<typeof WidgetSetupPopover>).setup();
        await act(async () => { expect(await setup.submit({ bindings: { branch: { kind: 'value', value: 'release' } } })).toMatchObject({ ok: true }); });
        await vi.waitFor(() => expect(b.board().context).toEqual({ branch: { kind: 'value', value: 'release' } }));
        expect(b.board().widgets?.[0]?.instance.bindings).toEqual(placed.instance.bindings);
        await screen.unmount();
        const reopened = await renderScreen(<BoardWidgetFilters board={b.board()} scope={surface} candidates={[CHECKS]}
            dispatch={b.store.queue.dispatch} />, { wrapper: Wrapper });
        expect(reopened.findHostByTestId('board-filters:b1.branch')?.props.accessibilityLabel).toBe('Branch: release');
    });
    it('draws no chip for an input no widget has filled in or follows', async () => {
        const b = boardStore(boardWith([placement(copy('unset'))]));
        await b.store.refresh();
        const screen = await renderScreen(<BoardWidgetFilters board={b.board()} scope={surface} candidates={[CHECKS]}
            dispatch={b.store.queue.dispatch} />, { wrapper: Wrapper });
        expect(screen.findHostByTestId('board-filters:b1.branch')).toBeNull();
        expect(screen.findHostByTestId('board-filters:b1')).toBeNull();
    });
    it('gathers inputs without a value in one chip and names only the ones that are set', async () => {
        const wide: WidgetCandidate = { ...CHECKS, inputs: { fields: ['branch', 'author', 'stage'].map(path => ({ path, title: path, widget: 'text' as const })) } };
        const follows = Object.fromEntries(['branch', 'author', 'stage'].map(slot => [slot, { kind: 'context' as const, slot }]));
        const board = boardWith([placement({ ...copy('wide', wide), bindings: follows })]);
        const chips = async (context?: WorkBoardV1['context']) => {
            const b = boardStore({ ...board, ...(context ? { context } : {}) });
            await b.store.refresh();
            const screen = await renderScreen(<BoardWidgetFilters board={b.board()} scope={surface} candidates={[wide]}
                dispatch={b.store.queue.dispatch} />, { wrapper: Wrapper });
            const shown = ['branch', 'author', 'stage', 'more'].filter(slot => screen.findHostByTestId(`board-filters:b1.${slot}`) !== null);
            await screen.unmount();
            return shown;
        };
        expect(await chips()).toEqual(['more']);
        expect(await chips({ branch: { kind: 'value', value: 'main' } })).toEqual(['branch', 'more']);
    });
    it.each(['canvas', 'status'] as const)('windows a data-sized widget body on the physical %s Board', async view => {
        const placed = placement(copy('windowed'));
        const board = boardWith([placed], { [keyOf(placed)]: { x: 0, y: 0 } });
        const b = boardStore(board);
        await b.store.refresh();
        const widgets = canvasWidgets(board);
        const renderWidget: BoardCanvasWidgetRender = () => <>{Array.from({ length: 400 }, (_, index) =>
            <NearViewportWindow key={index} id={String(index)} testID={`shell:${index}`}
                pinned={false} estimatedTop={index * 200} estimatedHeight={200}>
                <View testID={`body:${index}`} />
            </NearViewportWindow>)}</>;
        const screen = await renderScreen(view === 'canvas'
            ? <BoardCanvas cards={[]} widgets={widgets} renderWidget={renderWidget}
                positionsByItemRef={board.positionsByItemRef} snap={false} binding={canvasBinding(b, [])} onOpen={() => {}} />
            : <BoardByStatus cards={[]} widgets={widgets} renderWidget={renderWidget} onOpen={() => {}} stacked />);
        try {
            if (view === 'canvas') {
                await act(async () => screen.findHostByTestId('board-canvas')!.props.onLayout({
                    nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 420 } },
                }));
            }
            expect(screen.findHostByTestId('body:0')).not.toBeNull();
            expect(screen.findHostByTestId('shell:399')).not.toBeNull();
            expect(screen.findHostByTestId('body:399')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('lends its capture slot to the mounted declarative body, so Send a digest and Download PDF read what the card shows', async () => {
        const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'signups', name: 'Weekly signups',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
            inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
            body: { kind: 'declarative', document: { version: 1, root: { kind: 'metric', label: 'Weekly signups',
                data: { kind: 'value', value: { count: 128 } }, value: { path: ['count'], type: 'number' } } } } });
        // An authored body mounts only for a signed-in Account; this Home admits one directly.
        const home = await createPlainArtifactHomeFixture('https://board-capture.test', { accountId: 'account-a' });
        try {
            const signedIn = { serverId: home.home.id, accountId: 'account-a', owner: { kind: 'workBoard', boardId: 'b1' } } as const;
            const placed: WorkBoardWidgetPlacementV1 = { kind: 'widget', ref: { surface: signedIn, instanceId: 'signups' },
                instance: { v: 1, id: 'signups', definition: { kind: 'inline', definition }, bindings: {} }, size: 'medium' };
            const b = boardStore(boardWith([placed]));
            await b.store.refresh();
            const slot = createWidgetSnapshotCaptureSlot();
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
            const download = vi.fn(async () => {});
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><UniversalSearchRuntimeProvider value={searchRuntime}>
                <BoardWidgetCard boardId="b1" placement={placed} scope={signedIn} descriptor={null} size={placed.size} onDownloadPdf={download}
                    index={0} count={1} dispatch={b.store.queue.dispatch} active snapshotSlot={slot} testID="board-widget:signups" />
            </UniversalSearchRuntimeProvider></InjectedAuthProvider>);
            await vi.waitFor(() => expect(slot.capture()?.document.root).toMatchObject({ kind: 'metric', value: { type: 'number' } }), { timeout: 10000 });
            const menu = screen.tree.findAll(node =>
                (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID === 'board-widget:signups.menu').at(-1)!;
            const actions = (menu.props as { actions: ReadonlyArray<{ id: string; onPress: () => void }> }).actions;
            await act(async () => { actions.find(action => action.id === 'downloadPdf')!.onPress(); });
            expect(download).toHaveBeenCalledWith('signups');
        } finally { await standardCleanup(); await home.dispose(); }
    });

    it('defers a retained placement until the Board supplies its admitted runtime scope', async () => {
        const placed = placement(copy('remote'));
        const b = boardStore(boardWith([placed]));
        await b.store.refresh();
        const screen = await renderScreen(<BoardWidgetCard boardId="b1" placement={placed} scope={null}
            descriptor={CHECKS} size={placed.size} index={0} count={1} dispatch={b.store.queue.dispatch}
            active testID="board-widget:remote" />, { wrapper: Wrapper });
        expect(screen.findHostByTestId('board-widget:remote.deferred')).not.toBeNull();
    });
    it('demands only nearby Canvas widget bodies and retains offscreen frames when scrolling', async () => {
        const top = placement(copy('top'));
        const bottom = placement(copy('bottom'));
        const board = boardWith([top, bottom], { [keyOf(top)]: { x: 0, y: 0 }, [keyOf(bottom)]: { x: 0, y: 4000 } });
        const b = boardStore(board);
        await b.store.refresh();
        const demanded = new Set<string>();
        function RuntimeBody({ id }: { id: string }) {
            React.useEffect(() => { demanded.add(id); return () => { demanded.delete(id); }; }, [id]);
            return <View testID={`demand:${id}`} />;
        }
        const render: BoardCanvasWidgetRender = (widget, state) => <View testID={`frame:${widget.placement.instance.id}`}>
            {state.active !== false ? <RuntimeBody id={widget.placement.instance.id} /> : null}{state.grip}
        </View>;
        const retainedLayout = { current: null };
        const canvasProps = { cards: [], widgets: canvasWidgets(board), renderWidget: render,
            positionsByItemRef: board.positionsByItemRef, snap: true, binding: canvasBinding(b, []), onOpen: () => {}, retainedLayout };
        const screen = await renderScreen(<BoardCanvas {...canvasProps} />);
        await act(async () => {
            screen.findHostByTestId('board-canvas')!.props.onLayout({ nativeEvent: { layout: { width: 900, height: 200 } } });
            for (const placed of [top, bottom]) {
                let node = screen.findHostByTestId(`board-canvas-widget:${keyOf(placed)}`)!;
                while (!node.props.onLayout) node = node.parent!;
                node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 100 } } });
            }
        });
        expect([...demanded]).toEqual(['top']);
        expect(screen.findHostByTestId('frame:bottom')).not.toBeNull();
        // Phone replaces Canvas with By status. On returning, retained visible
        // bodies must render before another asynchronous layout event; distant
        // bodies must remain suspended under the same viewport policy.
        await screen.update(<></>);
        expect([...demanded]).toEqual([]);
        await screen.update(<BoardCanvas {...canvasProps} />);
        expect([...demanded]).toEqual(['top']);
        // Keyboard focus continues demanding its card, even while its frame is outside the window.
        await act(async () => { screen.findHostByTestId(`board-canvas-organize:${keyOf(bottom)}`)!.props.onFocus(); });
        expect([...demanded]).toEqual(['top', 'bottom']);
        await act(async () => { screen.findHostByTestId(`board-canvas-organize:${keyOf(bottom)}`)!.props.onBlur(); });
        expect([...demanded]).toEqual(['top']);
        await act(async () => {
            screen.findHostByTestId('board-canvas')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 4000 } } });
        });
        expect([...demanded]).toEqual(['bottom']);
        expect(screen.findHostByTestId('frame:top')).not.toBeNull();
    });

    it('lays widgets out beside retained work cards, a two-card widget across two columns', async () => {
        const board = boardWith([placement(copy('c1')), placement(copy('c2', CHECKS, 'web'), 2)]);
        const b = boardStore(board);
        await b.store.refresh();
        const binding = canvasBinding(b, []);
        const screen = await renderScreen(<BoardCanvas cards={[workCard()]} widgets={canvasWidgets(board)} renderWidget={renderStub}
            positionsByItemRef={{}} snap binding={binding} onOpen={() => {}} />);
        const layout = (width: number) => act(async () => {
            screen.findHostByTestId('board-canvas')?.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 900 } } });
        });
        const twoCards = BOARD_CANVAS_METRICS.cardWidthPx * 2 + BOARD_CANVAS_METRICS.gapPx;
        const widthsAround = (testID: string) => {
            const host = screen.findHostByTestId(testID);
            expect(host).not.toBeNull();
            return screen.tree.findAll(node => node.findAll(child => child === host).length > 0)
                .map(node => flatStyle((node.props as { style?: unknown }).style).width).filter(width => typeof width === 'number');
        };
        await layout(1440);
        expect(screen.findHostByTestId(`board-canvas-card:${buildWorkBoardItemKeyV1(work)}`)).not.toBeNull();
        expect(screen.findHostByTestId('stub:c1')).not.toBeNull();
        expect(widthsAround(`board-canvas-widget:${keyOf(board.widgets![1]!)}`)).toContain(twoCards);
        // A one-card widget keeps the work card's column width.
        expect(widthsAround(`board-canvas-widget:${keyOf(board.widgets![0]!)}`)).not.toContain(twoCards);
        // A Canvas one column wide draws it one card wide; its saved width is untouched.
        await layout(BOARD_CANVAS_METRICS.cardWidthPx + BOARD_CANVAS_METRICS.paddingPx * 2);
        expect(widthsAround(`board-canvas-widget:${keyOf(board.widgets![1]!)}`)).not.toContain(twoCards);
        expect(b.board().widgets?.[1]?.size).toBe('full');
    });

    it('titles an unnamed installed copy by its kind once the projection has settled without its plugin, and only a pending projection shows the loading line', async () => {
        const { widgetProjectionOf } = await import('@/dev/testkit/fixtures/pluginWidgetProjectionFixtures');
        const placed = placement(copy('gone'));
        const b = boardStore(boardWith([placed]));
        await b.store.refresh();
        const base = { pluginUiProjection: widgetProjectionOf([]), pluginBrowserProjection: null, interactionEnabled: true, machineId: null,
            serverId: scope.serverId, platform: 'web' as const, accountLifetime: captureActiveServerAccountScopeLifetime(),
            clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} };
        const titleOf = async (phase: AppShellPluginUiProjectionValue['phase']) => {
            const screen = await renderScreen(
                <AppShellPluginUiProjectionValueProvider value={{ ...base, phase } satisfies AppShellPluginUiProjectionValue}>
                    <BoardWidgetCard boardId="b1" placement={placed} scope={null} descriptor={null} size={placed.size}
                        index={0} count={1} dispatch={b.store.queue.dispatch} active testID="board-widget:gone" />
                </AppShellPluginUiProjectionValueProvider>, { wrapper: Wrapper });
            const loading = screen.findAll(node => node.props?.accessibilityLabel === t('common.loading')).length > 0;
            const title = screen.findAllByType(WidgetFrame)[0]!.props.title;
            await act(async () => { screen.tree.unmount(); });
            return { loading, title };
        };
        const settled = await titleOf('current');
        expect(settled.loading).toBe(false);
        expect(settled.title).toBe(t('projects.widgets.pluginNotSetUp'));
        const pending = await titleOf('establishing');
        expect(pending.loading).toBe(true);
    });

    it('places a widget with the shared grip keyboard and accessibility controls, saving its qualified key and keeping the work card', async () => {
        const placed = placement(copy('c1'));
        const board = boardWith([placed], { [keyOf(placed)]: { x: 48, y: 24 } });
        const b = boardStore(board);
        await b.store.refresh();
        const commits: Record<string, { x: number; y: number }>[] = [];
        const binding = canvasBinding(b, commits);
        // As the Board screen does, the Canvas draws the positions its store holds.
        const canvas = () => <BoardCanvas cards={[workCard()]} widgets={canvasWidgets(b.board())} renderWidget={renderStub}
            positionsByItemRef={b.board().positionsByItemRef} snap binding={binding} onOpen={() => {}} />;
        const screen = await renderScreen(canvas());
        const grip = screen.findHostByTestId(`board-canvas-organize:${keyOf(placed)}`);
        const press = (key: string) => act(async () => { grip?.props.onKeyDown?.({ key, preventDefault: () => {}, stopPropagation: () => {} }); });
        await press(' ');
        await press('ArrowRight');
        await press('ArrowDown');
        await press('Enter');
        const step = BOARD_CANVAS_METRICS.gridStepPx;
        expect(commits).toEqual([{ [keyOf(placed)]: { x: 48 + step, y: 24 + step } }]);
        expect(grip?.props.accessibilityActions).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'moveLeft' }), expect.objectContaining({ name: 'moveDown' }),
        ]));
        await act(async () => { screen.tree.update(canvas()); });
        await act(async () => { screen.findHostByTestId(`board-canvas-organize:${keyOf(placed)}`)?.props
            .onAccessibilityAction?.({ nativeEvent: { actionName: 'moveLeft' } }); });
        expect(commits).toEqual([
            { [keyOf(placed)]: { x: 48 + step, y: 24 + step } },
            { [keyOf(placed)]: { x: 48, y: 24 + step } },
        ]);
        expect(b.board().source.picked).toEqual([work]);
        expect(b.board().widgets?.map(widget => widget.instance.id)).toEqual(['c1']);
    });

    it('offers "Tell me when…" only on the widget whose saved Data View supplies a period series', async () => {
        const { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_WIDGET_ID } = await import('@happier-dev/protocol/artifacts/artifactActionIdsV1');
        const { Modal } = await import('@/modal');
        // The window loads with the first press; here it is loaded before, so the press alone is timed.
        await import('@/components/workflows/checks/ViewCheckSheet');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('check');
        onTestFinished(() => show.mockRestore());
        const ORDERS: WidgetCandidate = { ...NOTES, surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID },
            key: `${ANALYTICS_VIEWS_PLUGIN_ID}/${ANALYTICS_VIEW_WIDGET_ID}`, title: 'Data View' };
        const { encodeAnalyticsViewArtifact } = await import('@happier-dev/database-protocol/v1');
        const { storage } = await import('@/sync/domains/state/storage');
        const rowsBefore = Object.values(storage.getState().artifacts);
        onTestFinished(() => seedAdmittedArtifactRows(rowsBefore, storage));
        const input = { serverId: 'home-a', environmentId: 'prod', since: 0, until: 3_600_000 };
        const view = (id: string, query: Extract<Parameters<typeof encodeAnalyticsViewArtifact>[0]['source'], { kind: 'product-analytics' }>['query']) => ({
            ...encodeAnalyticsViewArtifact({ title: id, source: { kind: 'product-analytics', query }, presentation: { kind: 'chart', measure: 'events' } }),
            id, title: id, ownerAccountId: 'account-a', access: 'owner' as const, publicAudience: 'none' as const,
            isDecrypted: true as const, seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1,
        });
        seedAdmittedArtifactRows([
            view('daily-orders', { operation: 'trend', input: { ...input, bucketMs: 3_600_000 } }),
            view('order-sources', { operation: 'breakdown', input: { ...input, dimension: { kind: 'referrer' }, limit: 10 } }),
        ], storage);
        const orders = placement({ ...copy('orders', ORDERS), displayName: 'Orders', bindings: { artifactId: { kind: 'value', value: 'daily-orders' } } });
        const sources = placement({ ...copy('sources', ORDERS), displayName: 'Sources', bindings: { artifactId: { kind: 'value', value: 'order-sources' } } });
        const notes = placement(copy('notes', NOTES));
        const b = boardStore(boardWith([orders, sources, notes]));
        await b.store.refresh();
        const screen = await renderScreen(<>
            <BoardWidgetCard boardId="b1" placement={orders} scope={surface} descriptor={ORDERS} size={orders.size} index={0} count={3} dispatch={b.store.queue.dispatch} active={false} testID="board-widget:orders" />
            <BoardWidgetCard boardId="b1" placement={sources} scope={surface} descriptor={ORDERS} size={sources.size} index={1} count={3} dispatch={b.store.queue.dispatch} active={false} testID="board-widget:sources" />
            <BoardWidgetCard boardId="b1" placement={notes} scope={surface} descriptor={NOTES} size={notes.size} index={2} count={3} dispatch={b.store.queue.dispatch} active={false} testID="board-widget:notes" />
        </>, { wrapper: Wrapper });
        expect(screen.findHostByTestId('board-widget:notes.bell')).toBeNull();
        expect(screen.findHostByTestId('board-widget:sources.bell')).toBeNull();
        await screen.pressByTestIdAsync('board-widget:orders.bell');
        await vi.waitFor(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: { artifactId: 'daily-orders', name: 'Orders' } })));
    });

    it('edits one copy from its ⋯ — two cards wide, then removed — leaving its sibling and the work card', async () => {
        const first = placement(copy('c1', CHECKS, 'main'));
        const second = placement(copy('c2', CHECKS, 'web'));
        const b = boardStore(boardWith([first, second]));
        await b.store.refresh();
        const screen = await renderScreen(<>
            <BoardWidgetCard boardId="b1" placement={first} scope={surface} descriptor={CHECKS} size={first.size} index={0} count={2} dispatch={b.store.queue.dispatch} active={false} testID="board-widget:c1" />
            <BoardWidgetCard boardId="b1" placement={second} scope={surface} descriptor={CHECKS} size={second.size} index={1} count={2} dispatch={b.store.queue.dispatch} active={false} testID="board-widget:c2" />
        </>, { wrapper: Wrapper });
        const actions = (testID: string) => (screen.tree.findAll(node =>
            (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID === `${testID}.menu`
            && Array.isArray((node.props as { actions?: unknown }).actions)).at(-1)?.props as { actions: ReadonlyArray<{ id: string; selected?: boolean; disabled?: boolean; onPress: () => void }> }).actions;
        expect(actions('board-widget:c1').map(action => action.id)).toEqual(expect.arrayContaining(['rename', 'size-medium', 'size-full', 'moveDown', 'remove']));
        expect(actions('board-widget:c1').find(action => action.id === 'size-medium')?.selected).toBe(true);
        // The first card has no "earlier" entry to show disabled: a step that does nothing is absent.
        expect(actions('board-widget:c1').find(action => action.id === 'moveUp')).toBeUndefined();
        expect(actions('board-widget:c1').at(-1)?.id).toBe('remove');

        await act(async () => { actions('board-widget:c1').find(action => action.id === 'size-full')!.onPress(); });
        await vi.waitFor(() => expect(b.board().widgets?.map(widget => [widget.instance.id, widget.size])).toEqual([['c1', 'full'], ['c2', 'medium']]));

        await act(async () => { actions('board-widget:c1').find(action => action.id === 'remove')!.onPress(); });
        await vi.waitFor(() => expect(b.board().widgets?.map(widget => widget.instance.id)).toEqual(['c2']));
        expect(b.board().widgets?.[0]?.instance.bindings).toEqual(second.instance.bindings);
        expect(b.board().source.picked).toEqual([work]);
    });

    it('adds from the shared Add surface through the Board intent: another copy from its pane, a Session asked for, never borrowed', async () => {
        const b = boardStore(boardWith([placement(copy('c1', CHECKS, 'main'))]));
        await b.store.refresh();
        const added: WidgetInstanceV1[] = [];
        const sections = buildAccountWidgetAddSections({
            candidates: [CHECKS, NOTES, SUMMARY],
            instances: (b.board().widgets ?? []).map(widget => widget.instance),
            scope: surface,
            labels: { count: count => `on the board ×${count}`, submit: 'Add to board' },
            addInstance: async (instance) => {
                added.push(instance);
                const outcome = await b.store.queue.dispatch({ kind: 'widget_add', boardId: 'b1', ref: { surface, instanceId: instance.id }, instance });
                if (outcome.status !== 'applied') throw new Error(outcome.code);
            },
        });
        const entry = (key: string) => sections.flatMap(section => section.entries).find(candidate => candidate.id === `plugin-${key}`)!;
        // A copy is already here: counted, and still offered for another.
        expect(entry(CHECKS.key).count).toBe('on the board ×1');
        const checks = entry(CHECKS.key).setup!();
        await expect(checks.submit(checks.initial)).resolves.toEqual({ ok: true });
        expect(b.board().widgets?.map(widget => widget.instance.id)).toEqual(['c1', added[0]!.id]);
        expect(added[0]!.id).not.toBe('c1');
        expect(b.board().source.picked).toEqual([work]);

        // A Board has no Session of its own: Summary asks for one instead of borrowing.
        const summary = entry(SUMMARY.key).setup!();
        expect(summary.resolve!(summary.initial).status).toBe('selection_required');
        // Even without inputs, useful size variants are chosen in the same pane.
        expect(entry(NOTES.key).setup!().sizeChoices?.sizes.length).toBeGreaterThan(1);
    });

    it('By status leads with the Board’s widgets, in Board order, before the work status groups', async () => {
        const board = boardWith([placement(copy('c2')), placement(copy('c1'))]);
        const screen = await renderScreen(<BoardByStatus cards={[workCard()]} widgets={canvasWidgets(board)} renderWidget={renderStub}
            onOpen={() => {}} stacked />, { wrapper: Wrapper });
        const widgets = screen.findHostByTestId('board-by-status:column:widgets');
        const working = screen.findHostByTestId('board-by-status:column:working');
        expect(widgets).not.toBeNull();
        expect(working).not.toBeNull();
        const order = screen.tree.findAll(node => typeof node.props.testID === 'string'
            && /^(board-by-status:column:|stub:)/.test(node.props.testID as string)).map(node => node.props.testID as string);
        const unique = order.filter((id, index) => order.indexOf(id) === index);
        expect(unique).toEqual(['board-by-status:column:widgets', 'stub:c2', 'stub:c1', 'board-by-status:column:working']);
    });

    it('keeps configured By status widget controls independent and its edited body mounted across work updates', async () => {
        let mounts = 0;
        const menu = vi.fn();
        const onOpen = vi.fn();
        function Notes() {
            const [draft, setDraft] = React.useState('Initial note');
            React.useEffect(() => { mounts += 1; }, []);
            return <WidgetFrame testID="board-notes" frameStyle="card" placement="board" title="Notes" bodyHeight="content"
                menu={<Pressable testID="board-notes-menu" onPress={menu}><Text>Configure</Text></Pressable>}
                body={{ kind: 'content', children: <Pressable testID="board-notes-edit" onPress={() => setDraft('Edited note')}><Text>{draft}</Text></Pressable> }} />;
        }
        const board = boardWith([placement(copy('notes', NOTES))]);
        const widgets = canvasWidgets(board);
        const renderWidget: BoardCanvasWidgetRender = () => <Notes />;
        const render = (title: string) => <BoardByStatus cards={[{ ...workCard(), title }]} widgets={widgets}
            renderWidget={renderWidget} onOpen={onOpen} stacked />;
        const screen = await renderScreen(render('Checkout'), { wrapper: Wrapper });
        const control = screen.findHostByTestId('board-notes-edit');
        await screen.pressByTestIdAsync('board-notes-edit');
        await screen.pressByTestIdAsync('board-notes-menu');
        await screen.update(render('Checkout updated'));
        expect(screen.findHostByTestId('board-notes-edit')).toBe(control);
        expect(screen.getTextContent()).toContain('Edited note');
        expect(mounts).toBe(1);
        expect(menu).toHaveBeenCalledOnce();
        expect(onOpen).not.toHaveBeenCalled();
    });

    it.each([
        { status: 'unknown', code: 'board_write_unknown' },
        { status: 'refused', code: 'action_unavailable' },
        { status: 'refused', code: 'widget_area_unavailable' },
    ] as const)('offers Undo again for the arrivals a save lost as $status $code left on the Board', async (lostOutcome) => {
        const agentA = placement(copy('agent-a', NOTES));
        const agentB = placement(copy('agent-b', NOTES));
        const b = boardStore(boardWith([]));
        onTestFinished(b.store.retainView(() => () => {}, 'board:b1'));
        await b.store.refresh();
        let lost = true;
        const dispatch = (intent: WorkBoardIntentV1) => lost && intent.kind === 'widget_remove' && intent.ref.instanceId === 'agent-a'
            ? Promise.resolve(lostOutcome) : b.store.queue.dispatch(intent);
        const ownAdds = new Set<string>();
        const hook = await renderHook(() => {
            const acknowledged = React.useSyncExternalStore(b.store.subscribe, b.store.getBoards, b.store.getBoards);
            return useAcknowledgedBoardWidgetArrivals('b1', acknowledged.boards[0] ?? null, ownAdds, dispatch);
        });
        const external = createWorkBoardAccountStore(b.persistence.transport, () => true);
        await external.refresh();
        for (const placed of [agentA, agentB]) {
            await external.queue.dispatch({ kind: 'widget_add', boardId: 'b1', ref: placed.ref, instance: placed.instance });
        }
        await act(async () => { await b.store.refresh(); });
        await act(async () => { await hook.getCurrent().undo(); });
        expect(b.board().widgets?.map(widget => widget.instance.id)).toEqual(['agent-a']);
        expect(hook.getCurrent().pending.map(widget => widget.instance.id)).toEqual(['agent-a']);
        lost = false;
        await act(async () => { await hook.getCurrent().undo(); });
        expect(b.board().widgets ?? []).toEqual([]);
        expect(hook.getCurrent().pending).toEqual([]);
    });

    it.each(['rename', 'inputs', 'size', 'frame', 'order', 'position'] as const)(
        'mounted arrival Undo preserves an acknowledged %s edit and removes the untouched arrivals', async (edit) => {
        const mine = placement(copy('mine', CHECKS, 'main'));
        const agentA = placement(copy('agent-a', CHECKS, 'main'));
        const agentB = placement(copy('agent-b', NOTES));
        const agentC = placement(copy('agent-c', NOTES));
        const old = placement(copy('old', NOTES));
        const b = boardStore(boardWith([old]));
        const releaseView = b.store.retainView(() => () => {}, 'board:b1');
        onTestFinished(releaseView);
        await b.store.refresh();
        const ownAdds = new Set(['mine']);
        const hook = await renderHook(() => {
            const acknowledged = React.useSyncExternalStore(b.store.subscribe, b.store.getBoards, b.store.getBoards);
            return useAcknowledgedBoardWidgetArrivals('b1', acknowledged.boards[0] ?? null, ownAdds, b.store.queue.dispatch);
        });
        expect(hook.getCurrent().pending).toEqual([]);
        // Another device's Artifact write becomes arrival news only once this Board acknowledges it.
        const external = createWorkBoardAccountStore(b.persistence.transport, () => true);
        await external.refresh();
        for (const placed of [mine, agentA, agentB, agentC]) {
            await external.queue.dispatch({ kind: 'widget_add', boardId: 'b1', ref: placed.ref, instance: placed.instance });
        }
        expect(hook.getCurrent().pending).toEqual([]);
        await act(async () => { await b.store.refresh(); });
        expect(hook.getCurrent().pending.map(widget => widget.instance.id)).toEqual(['agent-a', 'agent-b', 'agent-c']);
        expect([...hook.getCurrent().arrived]).toEqual(['agent-a', 'agent-b', 'agent-c']);
        const target = { boardId: 'b1', ref: agentA.ref };
        const edits: Record<typeof edit, WorkBoardIntentV1> = {
            rename: { ...target, kind: 'widget_rename', displayName: 'Mine now' },
            inputs: { ...target, kind: 'widget_inputs', bindings: { branch: { kind: 'value', value: 'changed' } } },
            size: { ...target, kind: 'widget_size', size: 'full' },
            frame: { ...target, kind: 'widget_frame', frameStyle: 'plain' },
            order: { ...target, kind: 'widget_move', nativeIndex: 0 },
            position: { kind: 'set_positions', boardId: 'b1', positionsByItemRef: { [keyOf(agentA)]: { x: 48, y: 24 } } },
        };
        await act(async () => {
            expect((await b.store.queue.dispatch(edits[edit])).status).toBe('applied');
        });
        const edited = b.board().widgets?.find(widget => widget.instance.id === 'agent-a');
        const position = b.board().positionsByItemRef[keyOf(agentA)];
        const fresh = hook.getCurrent().arrived;
        await act(async () => { await hook.getCurrent().undo(); });
        expect(b.board().widgets?.map(widget => widget.instance.id)).toEqual(['old', 'mine', 'agent-a']);
        expect(b.board().widgets?.find(widget => widget.instance.id === 'agent-a')).toEqual(edited);
        expect(b.board().positionsByItemRef[keyOf(agentA)]).toEqual(position);
        expect(b.board().source.picked).toEqual([work]);
        expect(hook.getCurrent().pending).toEqual([]);
        expect(hook.getCurrent().arrived).toBe(fresh);
    });
});

function canvasBinding(b: ReturnType<typeof boardStore>, commits: Record<string, { x: number; y: number }>[]): WorkBoardEntityBinding {
    const getContext = () => {
        const current = b.board();
        return { scope, board: current, widgetSurface: surface, membership: projectBoardMembership(current, { isHomeMounted: () => true, sections: {}, filtered: null }), isHomeMounted: () => true };
    };
    const port = createWorkBoardUiActionPort(getContext, b.store.queue, b.store.readBoardAccess);
    return { runtime: createEntityDragDropRuntime(), scope, isCurrent: () => true, getContext, execute: async effect => {
        const { intent } = WorkBoardActionInputSchemasV1['boards.apply'].parse(effect.input);
        const saved = await port.apply(intent);
        commits.push({ ...saved.boards[0]!.positionsByItemRef });
        return { status: 'applied' };
    } };
}
