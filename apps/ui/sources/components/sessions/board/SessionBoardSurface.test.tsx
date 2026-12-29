import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import {
    createSessionSurfaceNoteDocumentV1,
    SessionBoardMutationV1Schema,
    SessionBoardLayoutV1Schema,
    SessionSurfaceItemV1Schema,
    type SessionBoardLayoutV1,
    type SessionSurfaceItemV1,
} from '@happier-dev/protocol/sessions/board';

import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { renderScreen } from '@/dev/testkit';
import { describeEntityDropOutcome, describeEntityDropSettled } from '@/components/ui/treeDragDrop/ui/entityDropOutcome';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import {
    projectSessionBoard,
    type SessionBoardActionsPort,
    type SessionBoardSnapshot,
} from '@/sync/domains/session/board';

import {
    PaneHeaderSlotProvider,
    PaneHeaderSlotScope,
    usePublishedPaneHeaderContent,
} from '@/components/appShell/panes/paneHeaderSlot';
import { SessionBoardSurface } from './SessionBoardSurface';
import { resolveSessionCompanionEntityDrop } from './sessionSurfaceEntityDrop';
import { SessionBoardContinuityProvider } from './SessionBoardContinuity';
import { useSessionBoardController } from './useSessionBoardController';
import { realBoardActions } from './sessionBoardActionsTestkit';
import { SessionSurfaceEntityDragHandle, SessionSurfaceEntityTargetFeedback } from './SessionSurfaceEntityDrag';

vi.mock('react-native', async () => {
    // The mock factory, not the testkit index: the index's graph imports react-native, so loading it here
    // waits on this very factory and module collection never finishes.
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

// The popover's portal/window-measurement boundary renders the open Add chooser inline; the chooser is real.
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});

/**
 * The shared Board surface, rendered.
 *
 * These are the failures a person meets rather than a type checker: an Add button
 * that only exists while the Board is empty, a selected view that shows nothing and
 * says nothing, an item stranded off every view with no way back, and controls for
 * sources this build cannot actually create.
 */

function note(title: string): SessionSurfaceItemV1 {
    return {
        v: 1,
        title,
        frame: 'card',
        height: { mode: 'auto', fallback: 'regular' },
        source: { kind: 'declarative', document: createSessionSurfaceNoteDocumentV1(`${title} body`) },
    } as SessionSurfaceItemV1;
}

function layoutViewTab(screen: Awaited<ReturnType<typeof renderScreen>>, viewId: string, x: number): void {
    const tab = screen.findHostByTestId(`session-board-views-view-${viewId}`);
    let layoutOwner = tab?.parent ?? null;
    // The strip measures the outer native View; the shared pressable owns its hit-area geometry.
    while (layoutOwner && !(Object.is(layoutOwner.type, 'View') && typeof layoutOwner.props.onLayout === 'function')) {
        layoutOwner = layoutOwner.parent;
    }
    if (!layoutOwner) throw new Error(`No measured Board view tab: ${viewId}`);
    layoutOwner.props.onLayout({ nativeEvent: { layout: { x, y: 0, width: 100, height: 40 } } });
}

const ADDRESS = { serverId: 'home-1', sessionId: 'session-1' };
const REVISION = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
const NEXT_REVISION = 'ssr1.AAAACHN5c3JlY18xAAAAAg';
const OK_ACTIONS = realBoardActions(async () => new Response(null, { status: 404 }), undefined, ADDRESS);

function snapshot(input: Readonly<{
    layout?: SessionBoardLayoutV1 | null;
    items?: ReadonlyArray<Readonly<{ itemId: string; item: SessionSurfaceItemV1 }>>;
    canEdit?: boolean;
    incomplete?: boolean;
}>): SessionBoardSnapshot {
    return projectSessionBoard({
        layout: input.layout
            ? { revision: REVISION, outcome: { status: 'ready', value: input.layout } }
            : undefined,
        items: new Map((input.items ?? []).map(({ itemId, item }) => [itemId, {
            revision: REVISION,
            outcome: { status: 'ready' as const, value: item },
        }] as const)),
        capabilities: { readTranscript: true, editSessionRecords: input.canEdit ?? true },
        freshness: 'fresh',
        reachability: 'reachable',
        loading: 'idle',
        incomplete: input.incomplete ?? false,
    });
}

function Harness(props: Readonly<{
    snapshot: SessionBoardSnapshot;
    serverId?: string;
    actions?: SessionBoardActionsPort | null;
    companionItemIds?: ReadonlySet<string>;
    onAddToCompanion?: (itemId: string) => void;
    onRemoveFromCompanion?: (itemId: string) => void;
    onPrepareEncryption?: () => void;
    refresh?: () => void | Promise<void>;
    host?: 'details' | 'mobileCockpit';
    navigationOnly?: boolean;
    onAskAgent?: () => void;
}>): React.ReactElement {
    const controller = useSessionBoardController({
        sessionId: 'session-1',
        serverId: props.serverId ?? 'home-1',
        binding: { status: 'ready', snapshot: props.snapshot, refresh: props.refresh ?? (() => {}) },
        actions: props.actions === undefined ? OK_ACTIONS : props.actions,
        ...(props.onAskAgent ? { onAskAgent: props.onAskAgent } : {}),
        ...(props.onPrepareEncryption ? { onPrepareEncryption: props.onPrepareEncryption } : {}),
    });
    return (
        <SessionBoardSurface
            sessionId="session-1"
            serverId={props.serverId ?? 'home-1'}
            controller={controller}
            host={props.host ?? 'details'}
            density="full"
            layout={props.host === 'mobileCockpit' ? 'single' : 'grid'}
            {...(props.navigationOnly ? { navigationOnly: true } : {})}
            {...(props.companionItemIds ? { companionItemIds: props.companionItemIds } : {})}
            {...(props.onAddToCompanion ? { onAddToCompanion: props.onAddToCompanion } : {})}
            {...(props.onRemoveFromCompanion ? { onRemoveFromCompanion: props.onRemoveFromCompanion } : {})}
        />
    );
}

/** The one pane header a real host draws, reading what the Board published into its slot. */
function PublishedHeader() {
    const content = usePublishedPaneHeaderContent('board');
    const line = content?.line?.segments.map((segment) => (typeof segment === 'string' ? segment : segment.text)).join(' · ') ?? '';
    return React.createElement('View', { testID: 'pane-header' }, React.createElement('Text', { testID: 'pane-header-line' }, line), content?.action ?? null);
}

/** The compact sidebar (read-only monitor) or the phone Board, inside a header-owning pane. */
function PaneHarness(props: Readonly<{
    snapshot: SessionBoardSnapshot;
    host: 'sidebar' | 'mobileCockpit';
    onOpenBoardDetails?: () => void;
    onOpenItemHere?: (itemId: string) => void;
    onAskAgent?: () => void;
    companionItemIds?: ReadonlySet<string>;
}>): React.ReactElement {
    const controller = useSessionBoardController({
        sessionId: 'session-1',
        serverId: 'home-1',
        binding: { status: 'ready', snapshot: props.snapshot, refresh: () => {} },
        actions: OK_ACTIONS,
        ...(props.onAskAgent ? { onAskAgent: props.onAskAgent } : {}),
    });
    return (
        <PaneHeaderSlotProvider>
            <PublishedHeader />
            <PaneHeaderSlotScope slotKey="board">
                <SessionBoardSurface
                    sessionId="session-1"
                    controller={controller}
                    host={props.host}
                    density={props.host === 'sidebar' ? 'compact' : 'full'}
                    layout="single"
                    {...(props.host === 'sidebar' ? { navigationOnly: true } : {})}
                    {...(props.onOpenBoardDetails ? { onOpenBoardDetails: props.onOpenBoardDetails } : {})}
                    {...(props.onOpenItemHere ? { onOpenItemHere: props.onOpenItemHere } : {})}
                    {...(props.companionItemIds ? { companionItemIds: props.companionItemIds } : {})}
                />
            </PaneHeaderSlotScope>
        </PaneHeaderSlotProvider>
    );
}

/**
 * The operation set one card publishes. The overflow is a person's only route to
 * these, so its contents are the card's contract rather than an internal detail.
 */
function publishedActionIds(
    screen: Awaited<ReturnType<typeof renderScreen>>,
    overflowTriggerTestID: string,
): readonly string[] {
    const owner = screen.tree.root.findAll(
        (node) => Array.isArray((node.props as { actions?: unknown }).actions)
            && (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID === overflowTriggerTestID,
        { deep: true },
    );
    const actions = (owner.at(-1)?.props as { actions?: ReadonlyArray<{ id: string }> } | undefined)?.actions ?? [];
    return actions.map((action) => action.id);
}

/** Opens the Board's Add popover and returns what it offers (its sections and ask entry). */
async function openAddPopover(
    screen: Awaited<ReturnType<typeof renderScreen>>,
    triggerTestID: string,
): Promise<Readonly<{
    sections: ReadonlyArray<Readonly<{ id: string; entries: ReadonlyArray<Readonly<{ id: string; onPick: () => void }>> }>>;
    ask?: Readonly<{ onPick: () => void }>;
}>> {
    await act(async () => { screen.pressByTestId(triggerTestID); });
    const popover = screen.tree.root.findAll(
        (node) => Array.isArray((node.props as { sections?: unknown }).sections)
            && typeof (node.props as { searchPlaceholder?: unknown }).searchPlaceholder === 'string',
        { deep: true },
    ).at(-1);
    if (!popover) throw new Error('Expected the Add popover to be open');
    return popover.props as never;
}

const POPULATED: SessionBoardLayoutV1 = {
    v: 1,
    tabs: [{ id: 'overview', title: 'Overview', items: [{ itemId: 'note-1', width: 'medium' }] }],
} as SessionBoardLayoutV1;

const MOVABLE: SessionBoardLayoutV1 = {
    v: 1,
    tabs: [{
        id: 'overview',
        title: 'Overview',
        items: [
            { itemId: 'note-1', width: 'medium' },
            { itemId: 'note-2', width: 'medium' },
        ],
    }],
} as SessionBoardLayoutV1;

function mutableLayout(layout: SessionBoardLayoutV1) {
    return {
        v: 1 as const,
        tabs: layout.tabs.map((tab) => ({
            id: tab.id,
            title: tab.title,
            items: tab.items.map((item) => ({ ...item })),
        })),
    };
}

describe('SessionBoardSurface', () => {
    it('restores Board view scroll without another native content size event', async () => {
        const scrollTo = vi.fn();
        const screen = await renderScreen(
            <SessionBoardContinuityProvider {...ADDRESS}>
                <Harness snapshot={snapshot({
                    layout: { v: 1, tabs: [
                        { id: 'overview', title: '', items: [{ itemId: 'note-1', width: 'medium' }] },
                        { id: 'research', title: 'Research', items: [{ itemId: 'note-2', width: 'medium' }] },
                    ] },
                    items: [{ itemId: 'note-1', item: note('Plan') }, { itemId: 'note-2', item: note('Research') }],
                })} />
            </SessionBoardContinuityProvider>,
            { createNodeMock: () => ({ scrollTo }) },
        );
        const scrollToOffset = async (y: number) => {
            await act(async () => screen.findByTestId('session-board-scroll')?.props.onScroll({
                nativeEvent: { contentOffset: { x: 0, y }, layoutMeasurement: { width: 800, height: 600 }, contentSize: { width: 800, height: 1500 } },
            }));
        };

        await scrollToOffset(240);
        scrollTo.mockClear();
        await screen.pressByTestIdAsync('session-board-views-view-research');
        expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
        await scrollToOffset(120);

        await screen.pressByTestIdAsync('session-board-views-view-overview');
        expect(scrollTo).toHaveBeenLastCalledWith({ y: 240, animated: false });
        await screen.pressByTestIdAsync('session-board-views-view-research');
        expect(scrollTo).toHaveBeenLastCalledWith({ y: 120, animated: false });
    });

    it('opens Add and rerenders the split Board without an uncached external-store snapshot', async () => {
        const report = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const populated = snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] });
            const screen = await renderScreen(<Harness snapshot={populated} />);
            await openAddPopover(screen, 'session-board-add-trigger');
            await screen.update(<Harness snapshot={populated} />);
            expect(report.mock.calls.filter(args => args.some(value => String(value).includes('getSnapshot should be cached')))).toEqual([]);
            await screen.unmount();
        } finally { report.mockRestore(); }
    });

    it('does not claim a last loaded version before any Board item has loaded', async () => {
        const initial = snapshot({});
        const screen = await renderScreen(
            <Harness snapshot={{ ...initial, freshness: 'stale', loading: 'refreshing' }} />,
        );
        expect(screen.findByTestId('session-board-freshness')).toBeNull();
    });

    it('keeps retained widgets at full strength under the shared freshness line when stale', async () => {
        const populated = snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] });
        const screen = await renderScreen(<Harness snapshot={{ ...populated, freshness: 'stale' }} />);
        expect(screen.findByTestId('session-board-freshness-text')?.props.children).toBe(t('sessionBoard.board.stale'));
        // It takes the place of the Board's own line: over the cards it would hide their titles and menus.
        expect(screen.findByTestId('session-board-line')?.findAllByProps({ testID: 'session-board-freshness-text' }).length).toBeGreaterThan(0);
        expect(screen.findHostByTestId('session-board-item-note-1')).not.toBeNull();
    });

    it('explains reconnection when offline before any Board content has loaded', async () => {
        const initial = snapshot({});
        const screen = await renderScreen(
            <Harness snapshot={{ ...initial, reachability: 'offline', freshness: 'stale' }} />,
        );
        // Nothing retained: a state card that names the cause, never a stale line over an empty body.
        expect(screen.findByTestId('session-board-freshness')).toBeNull();
        expect(screen.findHostByTestId('session-board-empty')).toBeNull();
        expect(screen.findHostByTestId('session-board-offline')).not.toBeNull();
    });

    it.each([true, false])('reconciles an Add with a lost reply when placement exists: %s', async (placed) => {
        let written: Extract<ReturnType<typeof SessionBoardMutationV1Schema.parse>, { operation: 'upsert_item' }> | undefined;
        const actions = realBoardActions(async (_path, init) => {
            if (init?.method !== 'PUT') return Response.json({ record: null });
            const mutation = SessionBoardMutationV1Schema.parse(JSON.parse(String(init.body)));
            if (mutation.operation !== 'upsert_item') throw new Error('Expected item upsert');
            written = mutation;
            return new Response('acknowledgement lost');
        }, undefined, ADDRESS);
        const initial = snapshot({});
        const refresh = vi.fn();
        const screen = await renderScreen(<Harness snapshot={initial} actions={actions} refresh={refresh} />);
        const popover = await openAddPopover(screen, 'session-board-add-trigger');
        const walkthrough = popover.sections.flatMap(section => section.entries).find(entry => entry.id === 'walkthrough');
        expect(walkthrough).toBeDefined();
        await act(async () => { walkthrough?.onPick(); });
        const mutation = written;
        if (mutation?.itemContent.t !== 'plain' || mutation.placement?.layoutContent.t !== 'plain') {
            throw new Error('Expected the Add to submit a card and placement');
        }
        const item = SessionSurfaceItemV1Schema.parse(mutation.itemContent.v);
        expect(item.destination).toBe('board');
        expect(refresh).toHaveBeenCalledOnce();
        const observed = snapshot({
            layout: placed ? SessionBoardLayoutV1Schema.parse(mutation.placement.layoutContent.v) : null,
            items: [{ itemId: mutation.itemId, item }],
        });
        await screen.update(<Harness snapshot={{ ...initial, freshness: 'stale', loading: 'refreshing' }} actions={actions} refresh={refresh} />);
        await screen.update(<Harness snapshot={observed} actions={actions} refresh={refresh} />);
        expect(Boolean(screen.findByTestId('session-board-mutation-recovery'))).toBe(!placed);
    });

    it('keeps an ambiguous mutation visible and blocked until refresh enables a deliberate retry', async () => {
        let attempts = 0;
        const actions = realBoardActions(async (_path, init) => {
            if (init?.method !== 'PUT') return Response.json({ record: {
                id: 'layout-row', address: { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' },
                content: { t: 'plain', v: mutableLayout(POPULATED) }, revision: REVISION,
                createdAt: '2026-09-26T00:00:00.000Z', updatedAt: '2026-09-26T00:00:00.000Z',
            } });
            const mutation = SessionBoardMutationV1Schema.parse(JSON.parse(String(init.body)));
            expect(mutation.operation).toBe('update_layout');
            attempts += 1;
            // The server may have committed; losing only the acknowledgement
            // exercises the adapter's canonical outcome-unknown classification.
            return attempts === 1 ? new Response('acknowledgement lost') : Response.json({
                operation: 'update_layout', outcome: 'updated', layoutRevision: NEXT_REVISION,
            });
        }, undefined, ADDRESS);
        const refresh = vi.fn();
        const initial = snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] });
        const screen = await renderScreen(
            <Harness snapshot={initial} actions={actions} refresh={refresh} />,
        );
        const menu = screen.tree.root.findAll(
            (node) => (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID
                === 'session-board-item-note-1-actions',
            { deep: true },
        ).at(-1)?.props as { actions?: ReadonlyArray<{ id: string; onPress: () => void }> } | undefined;

        await act(async () => {
            await menu?.actions?.find((action) => action.id === 'resize-full')?.onPress();
        });
        expect(refresh).toHaveBeenCalledOnce();
        expect(screen.findByTestId('session-board-mutation-recovery')).not.toBeNull();
        expect(screen.findByTestId('session-board-mutation-recovery-retry')).toBeNull();

        // A completed repository refresh with unchanged canonical state cannot
        // prove whether the first request ran. It may expose retry, but must not
        // replay the mutation itself.
        await screen.update(
            <Harness
                snapshot={{ ...initial, freshness: 'stale', loading: 'refreshing' }}
                actions={actions}
                refresh={refresh}
            />,
        );
        await screen.update(
            <Harness
                snapshot={snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] })}
                actions={actions}
                refresh={refresh}
            />,
        );
        expect(attempts).toBe(1);
        const retry = screen.findByTestId('session-board-mutation-recovery-retry');
        expect(retry).not.toBeNull();

        await act(async () => { await retry?.props.onPress?.(); });
        expect(attempts).toBe(2);
        expect(screen.findByTestId('session-board-mutation-recovery')).toBeNull();
    });

    it.each(['details', 'mobileCockpit'] as const)(
        'moves focus to the mounted nearest Board view after the selected view is removed in the %s layout',
        async (host) => {
            const initial = snapshot({
                layout: {
                    v: 1,
                    tabs: [
                        { id: 'planning', title: 'Planning', items: [] },
                        { id: 'research', title: 'Research', items: [] },
                        { id: 'decisions', title: 'Decisions', items: [] },
                    ],
                } as SessionBoardLayoutV1,
            });
            const afterRemoval = snapshot({
                layout: {
                    v: 1,
                    tabs: [
                        { id: 'planning', title: 'Planning', items: [] },
                        { id: 'decisions', title: 'Decisions', items: [] },
                    ],
                } as SessionBoardLayoutV1,
            });
            const focusByTestId = new Map<string, ReturnType<typeof vi.fn>>();
            const screen = await renderScreen(<Harness host={host} snapshot={initial} />, {
                createNodeMock: (element) => {
                    const testID = (element.props as { testID?: string }).testID;
                    if (typeof testID !== 'string' || !testID.startsWith('session-board-views-view-')) return {};
                    let focus = focusByTestId.get(testID);
                    if (!focus) {
                        focus = vi.fn();
                        focusByTestId.set(testID, focus);
                    }
                    return { focus };
                },
            });

            await act(async () => {
                screen.findByTestId('session-board-views-view-research')?.props.onPress?.();
            });
            screen.findByTestId('session-board-views-view-research')?.props.onFocus?.();
            await screen.update(<Harness host={host} snapshot={afterRemoval} />);

            expect(focusByTestId.get('session-board-views-view-decisions')).toHaveBeenCalledOnce();
            expect(screen.findByTestId('session-board-views-view-decisions')?.props.accessibilityState).toMatchObject({
                selected: true,
            });
            expect(screen.findHostByTestId('session-board-scroll')?.props.accessibilityLabelledBy).toBe(
                screen.findByTestId('session-board-views-view-decisions')?.props.nativeID,
            );
        },
    );

    it('keeps placed and recovered items reachable in one filtered mobile Board', async () => {
        const screen = await renderScreen(
            <Harness
                host="mobileCockpit"
                snapshot={snapshot({
                    layout: POPULATED,
                    items: [
                        { itemId: 'note-1', item: note('Release plan') },
                        { itemId: 'recovered-1', item: note('Meeting notes') },
                    ],
                })}
            />,
        );

        expect(screen.getTextContent()).toContain('Release plan');
        expect(screen.getTextContent()).toContain('Meeting notes');
        await act(async () => {
            screen.findByTestId('session-board-search')?.props.onChangeText?.('meeting');
        });
        expect(screen.getTextContent()).not.toContain('Release plan');
        expect(screen.getTextContent()).toContain('Meeting notes');
        expect(screen.root.findAllByProps({ testID: 'session-board-scroll' })).toHaveLength(1);
    });

    it('offers the mounted encryption recovery action when the shared layout is locked', async () => {
        const onPrepareEncryption = vi.fn();
        const locked = projectSessionBoard({
            layout: { revision: 'rev-layout', outcome: { status: 'locked' } },
            items: new Map(),
            capabilities: { readTranscript: true, editSessionRecords: true },
            freshness: 'fresh',
            reachability: 'reachable',
            loading: 'idle',
            incomplete: false,
        });
        const screen = await renderScreen(
            <Harness snapshot={locked} onPrepareEncryption={onPrepareEncryption} />,
        );

        const action = screen.findByTestId('session-board-state-action');
        expect(action?.props.accessibilityLabel).toBeTruthy();
        // The press is a real interaction: the recovery control renders its own
        // pressed feedback, so committing it outside `act` left that state update
        // unobserved and reported as a warning rather than being asserted on.
        await act(async () => { await action?.props.onPress?.(); });
        expect(onPrepareEncryption).toHaveBeenCalledTimes(1);
    });

    it('routes an existing Board widget through the viewer-local Companion action', async () => {
        const add = vi.fn();
        const remove = vi.fn();
        const populated = snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] });

        const addScreen = await renderScreen(
            <Harness snapshot={populated} onAddToCompanion={add} onRemoveFromCompanion={remove} />,
        );
        const addActions = (addScreen.tree.root.findAll(
            (node) => (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID === 'session-board-item-note-1-actions',
            { deep: true },
        ).at(-1)?.props as { actions?: ReadonlyArray<{ id: string; onPress: () => void }> } | undefined)?.actions ?? [];
        addActions.find((action) => action.id === 'add-to-companion')?.onPress();
        expect(add).toHaveBeenCalledWith('note-1');

        const removeScreen = await renderScreen(
            <Harness
                snapshot={populated}
                companionItemIds={new Set(['note-1'])}
                onAddToCompanion={add}
                onRemoveFromCompanion={remove}
            />,
        );
        const removeActions = (removeScreen.tree.root.findAll(
            (node) => (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID === 'session-board-item-note-1-actions',
            { deep: true },
        ).at(-1)?.props as { actions?: ReadonlyArray<{ id: string; onPress: () => void }> } | undefined)?.actions ?? [];
        removeActions.find((action) => action.id === 'remove-from-companion')?.onPress();
        expect(remove).toHaveBeenCalledWith('note-1');
    });

    it('keeps one Add chooser reachable after the Board has content', async () => {
        const onAskAgent = vi.fn();
        const screen = await renderScreen(
            <Harness snapshot={snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] })} onAskAgent={onAskAgent} />,
        );

        expect(screen.findByTestId('session-board-add-trigger')).not.toBeNull();
        expect(screen.findHostByTestId('session-board-add-note')).toBeNull();
        const popover = await openAddPopover(screen, 'session-board-add-trigger');
        // Both built-in producers are available; no installed or hosted source exists here.
        expect(popover.sections.flatMap((section) => section.entries.map((entry) => entry.id))).toEqual(['note', 'walkthrough']);
        expect(popover.ask).toBeDefined();
        await act(async () => { popover.ask?.onPick(); });
        expect(onAskAgent).toHaveBeenCalledOnce();
        expect(screen.findHostByTestId('session-board-empty')).toBeNull();
    });

    it('starts direct manipulation only from a visible move handle', async () => {
        const serverUrl = 'https://board-drag.example.test';
        const serverId = 'srv_board_drag';
        await upsertServerProfile({ serverUrl, name: 'Board drag Home' });
        await setServerProfileIdentityForUrl(serverUrl, serverId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, {
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'board-editor' })).toString('base64url')}.signature`,
        })).toBe(true);
        const screen = await renderScreen(
            <Harness snapshot={snapshot({
                layout: MOVABLE,
                items: [
                    { itemId: 'note-1', item: note('Plan') },
                    { itemId: 'note-2', item: note('Review') },
                ],
            })} serverId={serverId} />,
        );
        try {
            await vi.waitFor(() => { expect(screen.findHostByTestId('session-board-item-note-1-move-handle')).not.toBeNull(); });
            const firstHandle = screen.findHostByTestId('session-board-item-note-1-move-handle');
            const secondHandle = screen.findHostByTestId('session-board-item-note-2-move-handle');
            expect(firstHandle).not.toBeNull();
            expect(secondHandle).not.toBeNull();
            expect(firstHandle?.props.accessibilityLabel).toBe(t('entityDragDrop.organize.grip', { item: 'Plan' }));
            expect(secondHandle?.props.accessibilityLabel).toBe(t('entityDragDrop.organize.grip', { item: 'Review' }));
            expect(firstHandle?.props.accessibilityHint).toBe(t('entityDragDrop.keyboard.hintsA11y'));
            expect(firstHandle?.props['aria-haspopup']).toBe('menu');
            expect(screen.findHostByTestId('session-board-item-note-1-body')?.props.gesture).toBeUndefined();
            await screen.pressByTestIdAsync('session-board-item-note-1-move-handle');
            // The canonical DropdownMenu opens on its scheduled interaction frame.
            await vi.waitFor(() => {
                expect(screen.findHostByTestId('session-board-item-note-1-move-handle')?.props.accessibilityState.expanded).toBe(true);
            });
        } finally { await screen.unmount(); }
    });

    it('names a card one way for its ghost and for every drop place that describes it: the title the card shows', async () => {
        const serverUrl = 'https://board-title.example.test';
        const serverId = 'srv_board_title';
        await upsertServerProfile({ serverUrl, name: 'Board title Home' });
        await setServerProfileIdentityForUrl(serverUrl, serverId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, {
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'board-editor' })).toString('base64url')}.signature`,
        })).toBe(true);
        const screen = await renderScreen(<Harness serverId={serverId} snapshot={snapshot({
            layout: MOVABLE,
            items: [
                { itemId: 'note-1', item: { ...note('counter'), source: { kind: 'widget', instance: {
                    v: 1, id: 'note-1', displayName: 'Directory count', definition: { kind: 'builtin', id: 'machine_vitals' }, bindings: {},
                } } } },
                { itemId: 'note-2', item: note('Review') },
            ],
        })} />);
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('session-board-item-note-1-title')?.props.children).toBe('Directory count'));
            const handles = screen.tree.root.findAllByType(SessionSurfaceEntityDragHandle);
            const drags = handles.map(handle => handle.props.drag as React.ComponentProps<typeof SessionSurfaceEntityDragHandle>['drag']);
            const widget = drags[0]!;
            const other = drags[1]!;
            expect(widget.runtime.describeSource(widget.sourceId)?.title).toBe('Directory count');
            const labels = widget.runtime.getDestinations(other.sourceId).map(destination => destination.label ?? '');
            expect(labels).toContain(t('entityDragDrop.preview.moveAbove', { target: 'Directory count' }));
            // Measured wide enough for two cards in a row, the neighbour stands beside: neither above nor below it.
            await act(async () => { screen.findHostByTestId('session-board-items')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 400 } } }); });
            const besideLabels = widget.runtime.getDestinations(other.sourceId).map(destination => destination.label ?? '');
            expect(besideLabels).toContain(t('entityDragDrop.preview.moveBefore', { target: 'Directory count' }));
            expect(besideLabels).not.toContain(t('entityDragDrop.preview.moveAbove', { target: 'Directory count' }));
            expect(labels.some(label => label.includes('Directory count'))).toBe(true);
            expect(labels.some(label => label.includes('counter'))).toBe(false);
        } finally { await screen.unmount(); }
    });

    it('admits a configured Board widget over the opposite visible view tab without waiting on transfer preflight', async () => {
        const serverUrl = 'https://board-view-drop.example.test';
        const serverId = 'srv_board_view_drop';
        await upsertServerProfile({ serverUrl, name: 'Board view drop Home' });
        await setServerProfileIdentityForUrl(serverUrl, serverId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, {
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'board-editor' })).toString('base64url')}.signature`,
        })).toBe(true);
        const screen = await renderScreen(<Harness serverId={serverId} snapshot={snapshot({
            layout: { v: 1, tabs: [
                { id: 'research', title: 'Research', items: [{ itemId: 'note-1', width: 'medium' }] },
                { id: 'overview', title: '', items: [] },
            ] }, items: [{ itemId: 'note-1', item: {
                ...note('Plan'), source: { kind: 'widget', instance: {
                    v: 1, id: 'note-1', definition: { kind: 'builtin', id: 'machine_vitals' }, bindings: {},
                } },
            } }],
        })} />, { createNodeMock: (element) => {
            const { children } = element.props as { children?: React.ReactNode };
            const card = React.Children.toArray(children).some(child => React.isValidElement(child)
                && child.type === SessionSurfaceEntityTargetFeedback);
            return { getBoundingClientRect: () => card
                ? { x: 100, y: 200, width: 400, height: 200 }
                : { x: 100, y: 100, width: 400, height: 50 }, measure: () => {} };
        } });
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('session-board-item-note-1-move-handle')).not.toBeNull());
            const drag = screen.tree.root.findByType(SessionSurfaceEntityDragHandle).props.drag as React.ComponentProps<typeof SessionSurfaceEntityDragHandle>['drag'];
            await act(async () => {
                layoutViewTab(screen, 'research', 0);
                layoutViewTab(screen, 'overview', 110);
                const carry = drag.runtime.begin(drag.sourceId, 'pointer');
                expect(carry).not.toBeNull();
                carry!.move({ x: 250, y: 120 });
            });
            expect(drag.runtime.getSnapshot().admission).toMatchObject({ status: 'allowed', effect: {
                preview: { target: t('sessionBoard.views.overview') },
                actionId: 'session.board.layout.update', input: { operation: { op: 'item.move', fromTabId: 'research', toTabId: 'overview' } },
            } });
            await act(async () => { drag.runtime.cancel('test-end'); });
        } finally { await screen.unmount(); }
    });

    describe('a card carried onto another view tab', () => {
        const TWO_VIEWS: SessionBoardLayoutV1 = { v: 1, tabs: [
            { id: 'overview', title: 'Overview', items: [{ itemId: 'note-1', width: 'medium' }] },
            { id: 'research', title: 'Research', items: [] },
        ] };
        it('stages an adjacent Board view before Companion when the source has one card', async () => {
            const serverId = await signIn('board-keyboard-view');
            const board = snapshot({ layout: TWO_VIEWS, items: [{ itemId: 'note-1', item: note('Plan') }] });
            const screen = await renderScreen(<Harness serverId={serverId} snapshot={board} />);
            try {
                await vi.waitFor(() => expect(screen.findHostByTestId('session-board-item-note-1-move-handle')).not.toBeNull());
                const drag = screen.tree.root.findByType(SessionSurfaceEntityDragHandle).props.drag as React.ComponentProps<typeof SessionSurfaceEntityDragHandle>['drag'];
                const target = drag.getBoardTarget();
                if (!target) throw new Error('Expected a mounted Board target');
                const scope = { serverId: target.surface.serverId, accountId: target.surface.accountId };
                const release = drag.runtime.registerTarget({
                    id: 'companion', scope, acceptedKinds: ['session-board-item'], getBounds: () => null,
                    listDestinations: () => [{ destination: { keep: true }, label: t('sessionCompanion.drop.keepBesideChat'),
                        group: t('sessionBoard.companion.title') }],
                    resolve: ({ item }) => resolveSessionCompanionEntityDrop({
                        item, scope, address: { serverId, sessionId: 'session-1' }, board, items: [], ready: true,
                        preview: { verb: t('sessionCompanion.drop.keepBesideChat'), target: t('sessionBoard.companion.title') },
                    }),
                    execute: async () => { throw new Error('Staging should not write'); },
                });
                try {
                    const view = drag.keyboardDestination('in', null);
                    expect(view).toMatchObject({ destination: { viewId: 'research' }, admission: { status: 'allowed' } });
                    expect(drag.keyboardDestination('in', view)?.targetId).toBe('companion');
                } finally { release(); }
            } finally { await screen.unmount(); }
        });

        /** Where the browser shows each tab now; it reports no layout for one that only moved. */
        const tabPlaces = new Map<string, number>();
        const tabMock = (element: { props: { children?: React.ReactNode } }) => {
            const card = React.Children.toArray(element.props.children).some(child => React.isValidElement(child)
                && child.type === SessionSurfaceEntityTargetFeedback);
            return { getBoundingClientRect: () => card
                ? { x: 100, y: 200, width: 400, height: 200 }
                : { x: 100, y: 100, width: 400, height: 50 },
            measure: (callback: (x: number, y: number, width: number, height: number) => void) => {
                const tab = React.Children.toArray(element.props.children).find(child => React.isValidElement<{ testID?: string }>(child)
                    && child.props.testID?.startsWith('session-board-views-view-')) as React.ReactElement<{ testID: string }> | undefined;
                const x = tab && tabPlaces.get(tab.props.testID.slice('session-board-views-view-'.length));
                if (x !== undefined) callback(x, 0, 100, 40);
            } };
        };
        async function signIn(name: string) {
            const serverUrl = `https://${name}.example.test`;
            const serverId = `srv_${name.replace(/-/g, '_')}`;
            await upsertServerProfile({ serverUrl, name });
            await setServerProfileIdentityForUrl(serverUrl, serverId);
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, {
                token: `e30.${Buffer.from(JSON.stringify({ sub: 'board-editor' })).toString('base64url')}.signature`,
            })).toBe(true);
            return serverId;
        }
        async function carryOverResearch(screen: Awaited<ReturnType<typeof renderScreen>>) {
            await vi.waitFor(() => expect(screen.findHostByTestId('session-board-item-note-1-move-handle')).not.toBeNull());
            const drag = screen.tree.root.findByType(SessionSurfaceEntityDragHandle).props.drag as React.ComponentProps<typeof SessionSurfaceEntityDragHandle>['drag'];
            let carry: ReturnType<typeof drag.runtime.begin> = null;
            await act(async () => {
                layoutViewTab(screen, 'overview', 0);
                layoutViewTab(screen, 'research', 110);
                carry = drag.runtime.begin(drag.sourceId, 'pointer');
                expect(carry).not.toBeNull();
                carry!.move({ x: 250, y: 120 });
            });
            return { drag, carry: carry! };
        }

        it('moves on release, not waiting on the card’s plugin content to be executable', async () => {
            const serverId = await signIn('board-view-release');
            const puts: unknown[] = [];
            const actions = realBoardActions(async (_path, init) => {
                if (init?.method !== 'PUT') return Response.json({ record: {
                    id: 'layout-row', address: { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' },
                    content: { t: 'plain', v: mutableLayout(TWO_VIEWS) }, revision: REVISION,
                    createdAt: '2026-09-26T00:00:00.000Z', updatedAt: '2026-09-26T00:00:00.000Z',
                } });
                puts.push(SessionBoardMutationV1Schema.parse(JSON.parse(String(init.body))));
                return Response.json({ operation: 'update_layout', outcome: 'updated', layoutRevision: NEXT_REVISION });
            }, undefined, ADDRESS);
            // An installed widget whose plugin is not projected here: its body is paused ("not available here yet").
            const screen = await renderScreen(<Harness serverId={serverId} actions={actions} snapshot={snapshot({
                layout: TWO_VIEWS,
                items: [{ itemId: 'note-1', item: { ...note('Plan'), source: { kind: 'widget', instance: {
                    v: 1, id: 'note-1', definition: { kind: 'installed', surface: { pluginId: 'acme.review', localId: 'status' } }, bindings: {},
                } } } }],
            })} />, { createNodeMock: tabMock });
            try {
                const { drag, carry } = await carryOverResearch(screen);
                expect(drag.runtime.getSnapshot().admission).toMatchObject({ status: 'allowed', effect: {
                    actionId: 'session.board.layout.update', input: { operation: { op: 'item.move', fromTabId: 'overview', toTabId: 'research' } },
                } });
                await act(async () => { await carry.release(); });
                await vi.waitFor(() => expect(puts).toHaveLength(1));
                expect(JSON.stringify(puts[0])).toContain('research');
            } finally { await screen.unmount(); }
        });

        it('drops onto a tab where it stands after the one before it is gone', async () => {
            const serverId = await signIn('board-view-moved');
            const render = (layout: SessionBoardLayoutV1) => <Harness serverId={serverId}
                snapshot={snapshot({ layout, items: [{ itemId: 'note-1', item: note('Plan') }] })} />;
            const screen = await renderScreen(render({ ...TWO_VIEWS, tabs: [
                { id: 'empty', title: 'Empty', items: [] }, ...TWO_VIEWS.tabs,
            ] }), { createNodeMock: tabMock });
            try {
                await act(async () => {
                    layoutViewTab(screen, 'empty', 0);
                    layoutViewTab(screen, 'overview', 110);
                    layoutViewTab(screen, 'research', 220);
                });
                await screen.update(render(TWO_VIEWS));
                tabPlaces.set('overview', 0).set('research', 110);
                await vi.waitFor(() => expect(screen.findHostByTestId('session-board-item-note-1-move-handle')).not.toBeNull());
                const drag = screen.tree.root.findByType(SessionSurfaceEntityDragHandle).props.drag as React.ComponentProps<typeof SessionSurfaceEntityDragHandle>['drag'];
                const carry = drag.runtime.begin(drag.sourceId, 'pointer')!;
                await act(async () => { carry.move({ x: 250, y: 120 }); });
                expect(drag.runtime.getSnapshot().admission).toMatchObject({ status: 'allowed', effect: {
                    input: { operation: { op: 'item.move', fromTabId: 'overview', toTabId: 'research' } },
                } });
                await act(async () => { carry.move({ x: 370, y: 120 }); });
                expect(drag.runtime.getSnapshot().admission?.status).not.toBe('allowed');
                carry.cancel();
            } finally { tabPlaces.clear(); await screen.unmount(); }
        });

        it('drops onto the surviving view after an empty tab is removed', async () => {
            const serverId = await signIn('board-view-removed');
            const removedLayout: SessionBoardLayoutV1 = { ...TWO_VIEWS, tabs: [
                { id: 'empty', title: 'Empty', items: [] }, ...TWO_VIEWS.tabs,
            ] };
            const puts: unknown[] = [];
            const actions = realBoardActions(async (_path, init) => {
                if (init?.method !== 'PUT') return Response.json({ record: {
                    id: 'layout-row', address: { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' },
                    content: { t: 'plain', v: mutableLayout(TWO_VIEWS) }, revision: REVISION,
                    createdAt: '2026-09-26T00:00:00.000Z', updatedAt: '2026-09-26T00:00:00.000Z',
                } });
                puts.push(SessionBoardMutationV1Schema.parse(JSON.parse(String(init.body))));
                return Response.json({ operation: 'update_layout', outcome: 'updated', layoutRevision: NEXT_REVISION });
            }, undefined, ADDRESS);
            const render = (layout: SessionBoardLayoutV1) => <Harness serverId={serverId} actions={actions}
                snapshot={snapshot({ layout, items: [{ itemId: 'note-1', item: note('Plan') }] })} />;
            const screen = await renderScreen(render(removedLayout), { createNodeMock: tabMock });
            try {
                await act(async () => {
                    layoutViewTab(screen, 'empty', 0);
                    layoutViewTab(screen, 'overview', 110);
                    layoutViewTab(screen, 'research', 220);
                });
                await screen.update(render(TWO_VIEWS));
                await vi.waitFor(() => expect(screen.findHostByTestId('session-board-item-note-1-move-handle')).not.toBeNull());
                const drag = screen.tree.root.findByType(SessionSurfaceEntityDragHandle).props.drag as React.ComponentProps<typeof SessionSurfaceEntityDragHandle>['drag'];
                const carry = drag.runtime.begin(drag.sourceId, 'pointer')!;
                expect(carry).not.toBeNull();
                await act(async () => { carry.move({ x: 150, y: 120 }); });
                const beforeLayout = drag.runtime.getSnapshot().admission?.status;
                await act(async () => { layoutViewTab(screen, 'research', 0); });
                expect(beforeLayout).not.toBe('allowed');
                expect(drag.runtime.getSnapshot().admission).toMatchObject({ status: 'allowed', effect: {
                    input: { operation: { op: 'item.move', fromTabId: 'overview', toTabId: 'research' } },
                } });
                await act(async () => { await carry.release(); });
                await vi.waitFor(() => expect(puts).toHaveLength(1));
                expect(JSON.stringify(puts[0])).toContain('research');
            } finally { await screen.unmount(); }
        });

        it('says why an offline Board will not take it instead of showing no verdict at all', async () => {
            const serverId = await signIn('board-view-offline');
            const base = snapshot({ layout: TWO_VIEWS, items: [{ itemId: 'note-1', item: note('Plan') }] });
            const screen = await renderScreen(<Harness serverId={serverId} snapshot={{ ...base, reachability: 'offline' }} />, { createNodeMock: tabMock });
            try {
                const { drag } = await carryOverResearch(screen);
                const verdict = drag.runtime.getSnapshot();
                expect(verdict.targetId).not.toBeNull();
                expect(verdict.admission).toMatchObject({ status: 'refused', reason: { message: t('sessionBoard.mutation.offline') } });
                await act(async () => { drag.runtime.cancel('test-end'); });
            } finally { await screen.unmount(); }
        });
    });

    it('offers the available built-in sources on an empty Board without advertising unavailable sources', async () => {
        const screen = await renderScreen(<Harness snapshot={snapshot({})} />);

        // The empty-state shortcut still creates a note; the chooser offers both producers.
        expect(screen.findByTestId('session-board-empty-action')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('sessionBoard.empty.editor.addNote'));
        const popover = await openAddPopover(screen, 'session-board-add-trigger');
        expect(popover.sections.flatMap((section) => section.entries.map((entry) => entry.id))).toEqual(['note', 'walkthrough']);
        expect(screen.getTextContent()).not.toContain(t('sessionBoard.add.interactiveView'));
    });

    it('draws no move handle for a viewer who cannot edit, nor on the read-only sidebar monitor', async () => {
        const serverUrl = 'https://board-monitor.example.test';
        const serverId = 'srv_board_monitor';
        await upsertServerProfile({ serverUrl, name: 'Board monitor Home' });
        await setServerProfileIdentityForUrl(serverUrl, serverId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, {
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'board-editor' })).toString('base64url')}.signature`,
        })).toBe(true);
        const items = [{ itemId: 'note-1', item: note('Plan') }, { itemId: 'note-2', item: note('Review') }];
        const editable = await renderScreen(<Harness snapshot={snapshot({ layout: MOVABLE, items })} serverId={serverId} />);
        await vi.waitFor(() => expect(editable.findHostByTestId('session-board-item-note-1-move-handle')).not.toBeNull());
        const monitor = await renderScreen(<Harness snapshot={snapshot({ layout: MOVABLE, items })} serverId={serverId} navigationOnly />);
        await vi.waitFor(() => expect(monitor.getTextContent()).toContain('Plan'));
        expect(monitor.findHostByTestId('session-board-item-note-1-move-handle')).toBeNull();
        const viewer = await renderScreen(<Harness snapshot={snapshot({ layout: MOVABLE, items, canEdit: false })} serverId={serverId} />);
        await vi.waitFor(() => expect(viewer.getTextContent()).toContain('Plan'));
        expect(viewer.findHostByTestId('session-board-item-note-1-move-handle')).toBeNull();
    });

    it('offers no editing chrome at all to a viewer who cannot edit', async () => {
        const screen = await renderScreen(
            <Harness snapshot={snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }], canEdit: false })} />,
        );

        expect(screen.findByTestId('session-board-add-trigger')).toBeNull();
        // Not one editing control, and no menu to hide them in either.
        expect(screen.findHostByTestId('session-board-item-note-1-actions')).toBeNull();
        expect(screen.findHostByTestId('session-board-item-note-1-move-handle')).toBeNull();
        // The content itself stays fully readable.
        expect(screen.getTextContent()).toContain('Plan');
    });

    it('offers current phone card destinations whose admitted move reaches the strict Board writer', async () => {
        const serverUrl = 'https://board-phone-chooser.example.test';
        const serverId = 'srv_board_phone_chooser';
        await upsertServerProfile({ serverUrl, name: 'Board chooser Home' });
        await setServerProfileIdentityForUrl(serverUrl, serverId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, {
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'board-editor' })).toString('base64url')}.signature`,
        })).toBe(true);
        const puts: unknown[] = [];
        const actions = realBoardActions(async (_path, init) => {
            if (init?.method !== 'PUT') return Response.json({ record: {
                id: 'layout-row', address: { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' },
                content: { t: 'plain', v: mutableLayout(MOVABLE) }, revision: REVISION,
                createdAt: '2026-09-26T00:00:00.000Z', updatedAt: '2026-09-26T00:00:00.000Z',
            } });
            puts.push(SessionBoardMutationV1Schema.parse(JSON.parse(String(init.body))));
            return Response.json({ operation: 'update_layout', outcome: 'updated', layoutRevision: NEXT_REVISION });
        }, undefined, ADDRESS);
        const screen = await renderScreen(<Harness serverId={serverId} actions={actions} host="mobileCockpit" snapshot={snapshot({
            layout: MOVABLE, items: [{ itemId: 'note-1', item: note('Plan') }, { itemId: 'note-2', item: note('Review') }],
        })} />);
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('session-board-item-note-2-move-handle')).not.toBeNull());
            const handle = screen.tree.root.findAllByType(SessionSurfaceEntityDragHandle)
                .find(node => node.props.testID === 'session-board-item-note-2-move-handle')!;
            const drag = handle.props.drag as React.ComponentProps<typeof SessionSurfaceEntityDragHandle>['drag'];
            const destinations = drag.runtime.getDestinations(drag.sourceId);
            const destination = destinations.find(row => row.admission.status === 'allowed');
            expect(destination).toBeDefined();
            let outcome: unknown;
            await act(async () => { outcome = await drag.runtime.perform(drag.sourceId, destination!.targetId, destination!.destination); });
            expect(outcome).toEqual({ status: 'applied' });
            expect(puts).toHaveLength(1);
            expect(puts[0]).toMatchObject({ operation: 'update_layout', layoutContent: { t: 'plain', v: {
                tabs: [{ items: [{ itemId: 'note-2' }, { itemId: 'note-1' }] }],
            } } });
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('reports only a failed Board drop after an Ask decision of %s', async (confirmed) => {
        const serverUrl = 'https://board-ask-drop.example.test';
        const serverId = 'srv_board_ask_drop';
        await upsertServerProfile({ serverUrl, name: 'Board Ask drop Home' });
        await setServerProfileIdentityForUrl(serverUrl, serverId);
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, {
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'board-editor' })).toString('base64url')}.signature`,
        })).toBe(true);
        const confirm = vi.fn(async () => confirmed);
        const put = vi.fn(async () => Response.json({ error: 'session_board_forbidden' }, { status: 403 }));
        const actions = realBoardActions(async (_path, init) => {
            if (init?.method === 'PUT') return put();
            return Response.json({ record: {
                id: 'layout-row', address: { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' },
                content: { t: 'plain', v: mutableLayout(MOVABLE) }, revision: REVISION,
                createdAt: '2026-09-26T00:00:00.000Z', updatedAt: '2026-09-26T00:00:00.000Z',
            } });
        }, undefined, ADDRESS, confirm);
        const screen = await renderScreen(<Harness serverId={serverId} actions={actions} snapshot={snapshot({
            layout: MOVABLE, items: [{ itemId: 'note-1', item: note('Plan') }, { itemId: 'note-2', item: note('Review') }],
        })} />);
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('session-board-item-note-2-move-handle')).not.toBeNull());
            const handle = screen.tree.root.findAllByType(SessionSurfaceEntityDragHandle)
                .find(node => node.props.testID === 'session-board-item-note-2-move-handle')!;
            const drag = handle.props.drag as React.ComponentProps<typeof SessionSurfaceEntityDragHandle>['drag'];
            const destination = drag.runtime.getDestinations(drag.sourceId).find(row => row.admission.status === 'allowed');
            if (!destination) throw new Error('Expected an admitted Board move');
            await act(async () => { await drag.runtime.perform(drag.sourceId, destination.targetId, destination.destination); });
            expect(confirm).toHaveBeenCalledOnce();
            expect(put).toHaveBeenCalledTimes(confirmed ? 1 : 0);
            const verdict = drag.runtime.getSnapshot();
            expect(verdict.phase).toBe('settled');
            if (confirmed) {
                expect(describeEntityDropOutcome(verdict)).toMatchObject({ tone: 'refused' });
                expect(describeEntityDropSettled(verdict)).toMatchObject({ kind: 'refused' });
            } else {
                expect(describeEntityDropOutcome(verdict)).toBeNull();
                expect(describeEntityDropSettled(verdict)).toBeNull();
            }
        } finally { await screen.unmount(); }
    });

    it('offers a view move only toward a neighbour that can anchor it', async () => {
        // The layout Action silently returns when there is nothing to anchor
        // against, so an "earlier" entry on the first view is a control the
        // person can press with no observable result.
        const screen = await renderScreen(
            <Harness
                snapshot={snapshot({
                    layout: {
                        v: 1,
                        tabs: [
                            { id: 'overview', title: 'Overview', items: [] },
                            { id: 'research', title: 'Research', items: [] },
                        ],
                    } as SessionBoardLayoutV1,
                    items: [],
                })}
            />,
        );

        const owner = screen.tree.root.findAll(
            (node) => Array.isArray((node.props as { actions?: unknown }).actions)
                && (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID === 'session-board-view-actions',
            { deep: true },
        ).at(-1);
        const ids = ((owner?.props as { actions: { id: string }[] } | undefined)?.actions ?? [])
            .map((action) => action.id);

        expect(ids).toContain('view-move-after');
        expect(ids).not.toContain('view-move-before');
    });

    it('explains a selected view that has no placements', async () => {
        const screen = await renderScreen(
            <Harness
                snapshot={snapshot({
                    layout: {
                        v: 1,
                        tabs: [
                            { id: 'overview', title: 'Overview', items: [] },
                            { id: 'research', title: 'Research', items: [{ itemId: 'note-1', width: 'medium' }] },
                        ],
                    } as SessionBoardLayoutV1,
                    items: [{ itemId: 'note-1', item: note('Plan') }],
                })}
            />,
        );

        expect(screen.findHostByTestId('session-board-empty-view')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Nothing in this view');
    });

    it('labels the active tabpanel with the selected Board view', async () => {
        const screen = await renderScreen(
            <Harness
                snapshot={snapshot({
                    layout: {
                        v: 1,
                        tabs: [
                            { id: 'overview', title: 'Overview', items: [] },
                            { id: 'research notes', title: 'Research', items: [] },
                        ],
                    } as SessionBoardLayoutV1,
                    items: [],
                })}
            />,
        );

        const selectedTab = screen.findByTestId('session-board-views-view-overview');
        const panel = screen.findHostByTestId('session-board-scroll');
        // `tabpanel` is an ARIA role, carried by `role`; React Native's
        // `accessibilityRole` union has no such member.
        expect(panel?.props.role).toBe('tabpanel');
        expect(panel?.props.nativeID).toBeTruthy();
        expect(panel?.props['aria-labelledby']).toBe(selectedTab?.props.nativeID);
        expect(panel?.props.accessibilityLabelledBy).toBe(selectedTab?.props.nativeID);
    });

    it('surfaces an item the shared layout places nowhere, with a way back onto the Board', async () => {
        const screen = await renderScreen(
            <Harness
                snapshot={snapshot({
                    layout: POPULATED,
                    items: [
                        { itemId: 'note-1', item: note('Plan') },
                        { itemId: 'orphan-1', item: note('Stranded') },
                    ],
                })}
            />,
        );

        expect(screen.findHostByTestId('session-board-recovered')).not.toBeNull();
        expect(screen.findByTestId('session-board-recovered-pin-orphan-1')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Stranded');
    });

    // Resize, reorder, Move to view and Remove from this view all address a
    // placement. A recovered item has none, so every one of them would be
    // answered `session_board_item_not_found` by the layout owner.
    it('publishes no placement-scoped operations on a recovered item', async () => {
        const screen = await renderScreen(
            <Harness
                snapshot={snapshot({
                    layout: {
                        v: 1,
                        tabs: [
                            { id: 'overview', title: 'Overview', items: [{ itemId: 'note-1', width: 'medium' }] },
                            { id: 'research', title: 'Research', items: [] },
                        ],
                    } as SessionBoardLayoutV1,
                    items: [
                        { itemId: 'note-1', item: note('Plan') },
                        { itemId: 'orphan-1', item: note('Stranded') },
                    ],
                })}
            />,
        );

        const placedIds = publishedActionIds(screen, 'session-board-item-note-1-actions');
        const recoveredIds = publishedActionIds(screen, 'session-board-item-orphan-1-actions');

        // The placed card is the control: it keeps the full geometry/movement set.
        expect(placedIds).toContain('resize-medium');
        expect(placedIds).toContain('move-view-research');

        expect(recoveredIds.filter((id) => id.startsWith('resize-'))).toEqual([]);
        expect(recoveredIds.filter((id) => id.startsWith('move-'))).toEqual([]);
        expect(recoveredIds).not.toContain('unpin');
        // Pin back onto the Board and delete the shared record both still work.
        expect(screen.findByTestId('session-board-recovered-pin-orphan-1')).not.toBeNull();
        expect(recoveredIds).toContain('remove');
    });

    it('renders one item full-content on its expanded route instead of the grid', async () => {
        function FocusedHarness(): React.ReactElement {
            const controller = useSessionBoardController({
                sessionId: 'session-1',
                serverId: 'home-1',
                binding: {
                    status: 'ready',
                    snapshot: snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] }),
                },
                actions: OK_ACTIONS,
            });
            return (
                <SessionBoardSurface
                    sessionId="session-1"
                    controller={controller}
                    host="details"
                    density="full"
                    layout="grid"
                    focusedItemId="note-1"
                    onLeaveFocusedItem={() => undefined}
                />
            );
        }

        const screen = await renderScreen(<FocusedHarness />);
        expect(screen.findHostByTestId('session-board-focused')).not.toBeNull();
        expect(screen.findByTestId('session-board-focused-back')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Plan');
    });

    it('names the tab an item is opened large in after the item', async () => {
        const setDetailTitle = vi.fn();
        function FocusedHarness(): React.ReactElement {
            const controller = useSessionBoardController({
                sessionId: 'session-1', serverId: 'home-1', actions: OK_ACTIONS,
                binding: { status: 'ready', snapshot: snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] }) },
            });
            return (
                <NavigationTitleChromeProvider showsTitle={false} publisher={{ setDetailTitle }}>
                    <SessionBoardSurface sessionId="session-1" controller={controller} host="details" density="full" layout="grid" focusedItemId="note-1" />
                </NavigationTitleChromeProvider>
            );
        }
        const screen = await renderScreen(<FocusedHarness />);
        expect(setDetailTitle).toHaveBeenLastCalledWith('Plan');
        await screen.unmount();
        expect(setDetailTitle).toHaveBeenLastCalledWith(null);
    });

    it('keeps an exact removed item route in its focused shell instead of falling back to the Board', async () => {
        function RemovedFocusedHarness(): React.ReactElement {
            const controller = useSessionBoardController({
                sessionId: 'session-1',
                serverId: 'home-1',
                binding: { status: 'ready', snapshot: snapshot({ layout: POPULATED, items: [] }) },
                actions: OK_ACTIONS,
            });
            return (
                <SessionBoardSurface
                    sessionId="session-1"
                    controller={controller}
                    host="details"
                    density="full"
                    layout="grid"
                    focusedItemId="removed-note"
                    onLeaveFocusedItem={() => undefined}
                />
            );
        }

        const screen = await renderScreen(<RemovedFocusedHarness />);
        expect(screen.findHostByTestId('session-board-focused')).not.toBeNull();
        expect(screen.findByTestId('session-board-focused-back')).not.toBeNull();
        expect(screen.findHostByTestId('session-board-item-removed-note-state')).not.toBeNull();
        expect(screen.findHostByTestId('session-board-scroll')).toBeNull();
    });

    it('keeps an unresolved exact item route loading while the Board inventory is incomplete', async () => {
        function LoadingFocusedHarness(): React.ReactElement {
            const controller = useSessionBoardController({
                sessionId: 'session-1',
                serverId: 'home-1',
                binding: {
                    status: 'ready',
                    snapshot: snapshot({ layout: POPULATED, items: [], incomplete: true }),
                },
                actions: OK_ACTIONS,
            });
            return (
                <SessionBoardSurface
                    sessionId="session-1"
                    controller={controller}
                    host="details"
                    density="full"
                    layout="grid"
                    focusedItemId="pending-note"
                    onLeaveFocusedItem={() => undefined}
                />
            );
        }

        const screen = await renderScreen(<LoadingFocusedHarness />);
        expect(screen.findHostByTestId('session-board-focused')).not.toBeNull();
        expect(screen.findHostByTestId('session-board-item-pending-note-state-loading-spinner')).not.toBeNull();
        expect(screen.findHostByTestId('session-board-scroll')).toBeNull();
    });

    it('keeps the note editor visible inside the expanded Details composition', async () => {
        function FocusedEditorHarness(): React.ReactElement {
            const controller = useSessionBoardController({
                sessionId: 'session-1',
                serverId: 'home-1',
                binding: {
                    status: 'ready',
                    snapshot: snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] }),
                },
                actions: OK_ACTIONS,
            });
            return (
                <SessionBoardSurface
                    sessionId="session-1"
                    controller={controller}
                    host="details"
                    density="full"
                    layout="grid"
                    focusedItemId="note-1"
                    editor={<View testID="note-editor-content" />}
                />
            );
        }

        const screen = await renderScreen(<FocusedEditorHarness />);
        expect(screen.findHostByTestId('session-board-focused-editor')).not.toBeNull();
        expect(screen.findHostByTestId('note-editor-content')).not.toBeNull();
    });

    it('draws no write affordance while no Board Action producer is bound', async () => {
        const screen = await renderScreen(
            <Harness
                snapshot={snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] })}
                actions={null}
            />,
        );

        expect(screen.findByTestId('session-board-add-trigger')).toBeNull();
        expect(screen.findHostByTestId('session-board-item-note-1-actions')).toBeNull();
    });

    it('tells the sidebar pane header who sees the Board and how much is on it, with Open board as its one action', async () => {
        const openBoard = vi.fn();
        const screen = await renderScreen(
            <PaneHarness
                host="sidebar"
                snapshot={snapshot({ layout: MOVABLE, items: [
                    { itemId: 'note-1', item: note('Plan') },
                    { itemId: 'note-2', item: note('Risks') },
                ] })}
                onOpenBoardDetails={openBoard}
            />,
        );

        expect(screen.findByTestId('pane-header-line')?.props.children).toBe(
            `${t('sessionBoard.sidebar.sharedWithEveryone')} · ${t('sessionBoard.sidebar.widgetCount', { count: 2 })}`,
        );
        // The action moved into the header: the body no longer draws its own Open row.
        expect(screen.findHostByTestId('session-board-open-details')).toBeNull();
        await screen.pressByTestIdAsync('session-board-header-open-board');
        expect(openBoard).toHaveBeenCalledOnce();
    });

    it('says who sees the Board and how much is on it on the Details tab itself, which has no pane header', async () => {
        const screen = await renderScreen(
            <Harness snapshot={snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] })} />,
        );

        const textOf = (node: unknown): string => typeof node === 'string' ? node
            : Array.isArray(node) ? node.map(textOf).join('')
            : node && typeof node === 'object' && 'props' in node ? textOf((node as { props: { children?: unknown } }).props.children) : '';
        // The line keeps its separators as no-break spaces; they read as spaces.
        expect(textOf(screen.findByTestId('session-board-line.subtitle')?.props.children).replaceAll('\u00A0', ' ').trim()).toBe(
            `${t('sessionBoard.sidebar.sharedWithEveryone')} · ${t('sessionBoard.sidebar.widgetCount', { count: 1 })}`,
        );
    });

    it('opens a tapped sidebar card on the Details board and keeps Companion membership out of its header', async () => {
        const openItem = vi.fn();
        const screen = await renderScreen(
            <PaneHarness
                host="sidebar"
                snapshot={snapshot({ layout: MOVABLE, items: [
                    { itemId: 'note-1', item: note('Plan') },
                    { itemId: 'note-2', item: note('Risks') },
                ] })}
                onOpenItemHere={openItem}
                companionItemIds={new Set(['note-1'])}
            />,
        );

        expect(screen.findHostByTestId('session-board-item-note-1-companion-mark')).toBeNull();
        expect(screen.findHostByTestId('session-board-item-note-2-companion-mark')).toBeNull();
        expect(screen.findHostByTestId('session-board-item-note-1-title')).not.toBeNull();
        await screen.pressByTestIdAsync('session-board-item-note-2-open');
        expect(openItem).toHaveBeenCalledWith('note-2');
    });

    it('offers Ask the agent on an empty Board, even in the read-only sidebar, and it only drafts', async () => {
        const onAskAgent = vi.fn();
        const screen = await renderScreen(
            <PaneHarness host="sidebar" snapshot={snapshot({})} onAskAgent={onAskAgent} />,
        );

        expect(screen.findHostByTestId('session-board-empty')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('sessionBoard.empty.editor.title'));
        // The sidebar writes nothing to the Board, so the Add chooser stays out of it.
        expect(screen.findByTestId('session-board-add-trigger')).toBeNull();
        await screen.pressByTestIdAsync('session-board-empty-action');
        expect(onAskAgent).toHaveBeenCalledOnce();
    });

    it('leads an empty editable Board with Ask the agent and keeps Add a note as the quiet second way', async () => {
        const onAskAgent = vi.fn();
        const screen = await renderScreen(
            <Harness snapshot={snapshot({})} onAskAgent={onAskAgent} />,
        );

        await screen.pressByTestIdAsync('session-board-empty-action');
        expect(onAskAgent).toHaveBeenCalledOnce();
        expect(screen.findHostByTestId('session-board-empty-secondary-action')).not.toBeNull();
    });

    it('offers Add a widget on an empty sidebar Board and opens the Board gallery where the Board can add', async () => {
        const openDetails = vi.fn();
        const sidebar = <PaneHarness host="sidebar" snapshot={snapshot({})} onAskAgent={() => {}} onOpenBoardDetails={openDetails} />;
        const screen = await renderScreen(<SessionBoardContinuityProvider sessionId="session-1" serverId="home-1">{sidebar}</SessionBoardContinuityProvider>);
        // The read-only sidebar draws no Add chooser of its own; its empty card hands Add to Details.
        expect(screen.findByTestId('session-board-add-trigger')).toBeNull();
        expect(screen.findByTestId('session-board-add-popover')).toBeNull();
        await screen.pressByTestIdAsync('session-board-empty-secondary-action');
        expect(openDetails).toHaveBeenCalledOnce();
        // The Board then opens in Details, the one placement that adds, with the same gallery already open.
        await act(async () => screen.update(<SessionBoardContinuityProvider sessionId="session-1" serverId="home-1">
            {sidebar}
            <Harness snapshot={snapshot({})} />
        </SessionBoardContinuityProvider>));
        expect(screen.findByTestId('session-board-add-popover')).not.toBeNull();
    });

    it('counts only what is on the Board, not the replies that stay in the conversation', async () => {
        const reply = { ...note('Usage today'), destination: 'transcript' } as SessionSurfaceItemV1;
        const screen = await renderScreen(
            <PaneHarness
                host="sidebar"
                snapshot={snapshot({ layout: POPULATED, items: [
                    { itemId: 'note-1', item: note('Plan') },
                    { itemId: 'reply-1', item: reply },
                    { itemId: 'reply-2', item: reply },
                ] })}
            />,
        );

        expect(screen.findByTestId('pane-header-line')?.props.children).toBe(
            `${t('sessionBoard.sidebar.sharedWithEveryone')} · ${t('sessionBoard.sidebar.widgetCount', { count: 1 })}`,
        );
    });

    it('keeps the phone Board empty until a transcript visual is placed', async () => {
        const items = [{ itemId: 'note-1', item: { ...note('Usage today'), destination: 'transcript' } as SessionSurfaceItemV1 }];
        const screen = await renderScreen(<PaneHarness host="mobileCockpit" snapshot={snapshot({ items })} onAskAgent={() => {}} />);
        expect(screen.findHostByTestId('session-board-empty')).not.toBeNull();
        expect(screen.findByTestId('session-board-empty-action')).not.toBeNull();
        expect(screen.findByTestId('session-board-search')).toBeNull();

        await act(async () => screen.update(<PaneHarness host="mobileCockpit" snapshot={{ ...snapshot({ items }), freshness: 'stale', reachability: 'offline' }} />));
        expect(screen.findHostByTestId('session-board-offline')).not.toBeNull();
        expect(screen.findByTestId('session-board-freshness-text')).toBeNull();

        await act(async () => screen.update(<PaneHarness host="mobileCockpit" snapshot={snapshot({ items, layout: POPULATED })} />));
        expect(screen.findHostByTestId('session-board-empty')).toBeNull();
        expect(screen.findByTestId('session-board-search')).not.toBeNull();
    });

    it('puts the phone Board\'s Add chooser in the pane header', async () => {
        const screen = await renderScreen(
            <PaneHarness host="mobileCockpit" snapshot={snapshot({ layout: POPULATED, items: [{ itemId: 'note-1', item: note('Plan') }] })} />,
        );

        const header = screen.findByTestId('pane-header');
        expect(header?.findAll((node) => node.props.testID === 'session-board-add-trigger').length).toBeGreaterThan(0);
        expect(screen.findByTestId('pane-header-line')?.props.children).toBe(
            `${t('sessionBoard.sidebar.sharedWithEveryone')} · ${t('sessionBoard.sidebar.widgetCount', { count: 1 })}`,
        );
    });
});
