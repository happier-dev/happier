// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityDragItemV1, EntityDropAdmissionV1 } from '@happier-dev/protocol/plugins/ui';
import { isWorkspaceActionId } from '@happier-dev/protocol/actions/workspaceActionFamily';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installPanelCommonModuleMocks } from '@/components/ui/panels/panelTestHelpers';
import { createEntityDragDropRuntime } from '../entityDragDropRuntime';
import { useTreeDropRegistry } from '../registry/useTreeDropRegistry';
import { hitTestRowAtPointer } from '../geometry/hitTestRowAtPointer';
import { readWindowBounds } from '../registry/measureWindowBounds';
import { EntityDragCarriedPreview } from '../ui/EntityDragCarriedPreview';
import { useSplitCanvasDnD, type SplitCanvasEntityDrop } from '@/components/appShell/splitCanvas/hooks/useSplitCanvasDnD';
import { SplitCanvasHost } from '@/components/appShell/splitCanvas/components/SplitCanvasHost';
import { SplitCanvasDropOverlay } from '@/components/appShell/splitCanvas/components/SplitCanvasDropOverlay';
import { resolveCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createWorkspaceNavigationAdapter } from '@/components/appShell/workspace/workspaceNavigationAdapter';
import { createWorkspaceActionAdapter } from '@/components/appShell/workspace/workspaceActions';
import { createWorkspaceState, reduceWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { resolveWorkspaceEntityDrop, WORKSPACE_ENTITY_KINDS } from '@/components/appShell/workspace/workspaceEntityDrop';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { CollectionNavigationRow } from '@/components/ui/lists/collection/CollectionList';
import { ComposerEntityDropTarget } from '@/components/sessions/composer/ComposerEntityDropTarget';
import { resolveComposerEntityDrop } from '@/components/sessions/composer/composerEntityDrop';
import { useEntityDragDropRuntime } from '../entityDragDropHooks';
import { storage } from '@/sync/domains/state/storageStore';
import { createListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { PluginUiClientExecutableRegistration } from '@/components/plugins/reactNative/clientExecutableContributions';

installPanelCommonModuleMocks();

vi.mock('@/utils/web/reactDomCjs', () => ({
    requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }),
}));

const SCOPE = Object.freeze({ serverId: 'home-a', accountId: 'account-a' });

function createWorkspaceHarness() {
    let state = createWorkspaceState({
        id: 'anchor-session',
        target: { kind: 'session', params: { id: 'session-1', ...SCOPE } },
        pinned: false,
        preview: false,
    });
    const catalog = resolveCompactAppDestinations({
        pages: [],
        builtins: { externalSessions: false, inbox: true, discussions: true, workflows: true, friends: false },
    });
    let seq = 0;
    const navigation = createWorkspaceNavigationAdapter({
        getState: () => state,
        getCatalog: () => catalog,
        dispatch: (action) => { state = reduceWorkspaceState(state, action); },
        createId: () => `tab:${++seq}`,
        transport: { commit: () => {} },
        onChange: () => {},
    });
    const workspace: WorkspaceNavigationContextValue = {
        active: true,
        get state() { return state; },
        catalog,
        findOpenHref: navigation.findOpenHref,
        openHref: navigation.openHref,
        dispatch: navigation.dispatch,
        activateTab: navigation.activateTab,
        closeTab: navigation.closeTab,
        closeTabs: navigation.closeTabs,
        canGoBack: false,
        canGoForward: false,
        back: () => {},
        forward: () => {},
        navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
        registerBackStep: () => () => {},
        canvasControlsRef: {
            current: {
                readSplitMeasurement: () => ({ availableSizePx: 1400, minimumExistingSizePx: 400 }),
                resizeSplit: () => false,
            },
        },
    };
    const execute = createWorkspaceActionAdapter({
        getState: () => state,
        navigation,
        readCanvas: () => ({
            readSplitMeasurement: () => ({ availableSizePx: 1400, minimumExistingSizePx: 400 }),
            resizeSplit: () => false,
        }),
        createId: () => `split:${++seq}`,
    });
    return { workspace, catalog, execute, getState: () => state };
}

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe('W29-B Generic Entity Drag-and-Drop Parity & 100x Performance Cost Contracts', () => {
    describe('Part 1: Entity × Split-Pane Mixing & Composer Drop Parity Matrix', () => {
        it('supports mix-and-match split-pane drops across Sessions, Workflows, Boards, Discussions, Artifacts, and Session Board items', () => {
            const h = createWorkspaceHarness();
            const cases: ReadonlyArray<Readonly<{ label: string; item: EntityDragItemV1; placement: 'right' | 'down' | 'left' | 'up'; expectedKind: string }>> = [
                {
                    label: 'Session + Discussion split right',
                    item: { kind: 'destination', scope: SCOPE, href: `/discussions/disc-1?serverId=${SCOPE.serverId}` },
                    placement: 'right',
                    expectedKind: 'discussions',
                },
                {
                    label: 'Session + Workflow split down',
                    item: { kind: 'workflow', scope: SCOPE, workflowId: 'wf-deploy' },
                    placement: 'down',
                    expectedKind: 'workflow',
                },
                {
                    label: 'Session + Board split left',
                    item: { kind: 'destination', scope: SCOPE, href: '/boards/board-alpha' },
                    placement: 'left',
                    expectedKind: 'boards',
                },
                {
                    label: 'Session + Artifact/Doc split up',
                    item: { kind: 'artifact', scope: SCOPE, artifactId: 'doc-spec-1' },
                    placement: 'up',
                    expectedKind: 'artifacts',
                },
                {
                    label: 'Session + second Session split right',
                    item: { kind: 'session', scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: 'session-2' } },
                    placement: 'right',
                    expectedKind: 'session',
                },
            ];

            for (const entry of cases) {
                const sub = createWorkspaceHarness();
                expect(WORKSPACE_ENTITY_KINDS).toContain(entry.item.kind);
                const decision = resolveWorkspaceEntityDrop({
                    workspace: sub.workspace,
                    scope: SCOPE,
                    catalog: sub.catalog,
                    workspaceRefs: [],
                    item: entry.item,
                    target: { leafId: 'group:1', placement: entry.placement },
                    availableSizePx: 1400,
                    minimumExistingSizePx: 400,
                });
                expect(decision.status, entry.label).toBe('allowed');
                if (decision.status !== 'allowed' || !isWorkspaceActionId(decision.effect.actionId)) {
                    throw new Error(`Expected allowed workspace action for ${entry.label}`);
                }
                expect(sub.execute(decision.effect.actionId, decision.effect.input), entry.label).toEqual({ ok: true });
                expect(Object.keys(sub.getState().groups), entry.label).toHaveLength(2);
                const openedTabs = Object.values(sub.getState().tabs);
                expect(openedTabs.some(tab => tab.target.kind === 'session'), entry.label).toBe(true);
                expect(openedTabs.some(tab => tab.target.kind === entry.expectedKind), entry.label).toBe(true);
            }
            expect(h.getState().tabs['anchor-session']?.target.kind).toBe('session');
        });

        it('PARITY BUG #1: CollectionNavigationRow with multiSelection still wraps in WorkspaceDestinationRow when not in selection mode (owned Workflows draggable!)', async () => {
            const runtime = useEntityDragDropRuntime();
            const previousScope = storage.getState().profileScope;
            storage.setState({ profileScope: SCOPE });
            const h = createWorkspaceHarness();
            const selectionStore = createListMultiSelectionStore({
                scopeKey: 'workflows-test',
                visibleOrderedKeys: ['wf-owned-1'],
                eligibleKeys: ['wf-owned-1'],
            });
            try {
                const screen = await renderScreen(
                    <WorkspaceNavigationProvider value={h.workspace}>
                        <CollectionNavigationRow
                            testID="owned-workflow-row"
                            title="Deploy Pipeline"
                            href="/workflows/wf-owned-1"
                            selected={false}
                            multiSelection={{ store: selectionStore, key: 'wf-owned-1' }}
                            onPress={() => {}}
                        />
                    </WorkspaceNavigationProvider>,
                );
                // BEFORE (RED): CollectionList.tsx checked `props.href && !props.multiSelection`, so WorkspaceDestinationRow never mounted!
                const destinationRows = screen.findAllByType(WorkspaceDestinationRow);
                expect(destinationRows).toHaveLength(1);
                expect(destinationRows[0]!.props.dragSource).not.toBe(false);

                const host = document.createElement('div');
                screen.root.findAllByType('View')[0]!.props.ref(host);
                const drag = new Event('dragstart', { bubbles: true, cancelable: true });
                Object.defineProperty(drag, 'dataTransfer', { value: { setData: vi.fn(), effectAllowed: '' } });
                act(() => { host.dispatchEvent(drag); });
                expect(runtime.getSnapshot().phase).toBe('carrying');
                expect(runtime.getSnapshot().item).toEqual({
                    kind: 'workflow',
                    scope: SCOPE,
                    workflowId: 'wf-owned-1',
                });
                act(() => { runtime.cancel(); });

                // Entering selection mode disables drag without unmounting WorkspaceDestinationRow
                act(() => { selectionStore.toggle('wf-owned-1'); });
                const updatedRows = screen.findAllByType(WorkspaceDestinationRow);
                expect(updatedRows).toHaveLength(1);
                expect(updatedRows[0]!.props.dragSource).toBe(false);
            } finally {
                act(() => {
                    runtime.cancel();
                    storage.setState({ profileScope: previousScope });
                });
            }
        });

        it('PARITY BUG #2: resolveComposerEntityDrop admits plugin composerAttachment (Triage entry) on Discussion Composer without daemon referenceHost', () => {
            const dragSourceDef = {
                id: 'entry-reference',
                title: { key: 'triage.entry', fallback: 'Entry' },
                composerAttachment: 'entry-reference',
                referenceSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
                client: { artifactId: 'triage-dnd', exportName: 'activate' },
                platforms: ['web'] as const,
            };
            const dragSourceEntry = {
                id: 'happier.triage/entry-reference',
                pluginId: 'happier.triage',
                pluginVersion: '1.0.0',
                occurrenceId: 'occ-1',
                definition: dragSourceDef,
            } as unknown as NonNullable<PluginUiProjectionModel['dragSourcesById'][string]>;
            const dragSources = { 'happier.triage/entry-reference': dragSourceEntry };
            const controller = new AbortController();
            const registration = {
                right: { family: 'dragSources' as const },
                registration: {
                    family: 'dragSources' as const,
                    value: {
                        toComposerAttachment: (ref: unknown) => ({
                            key: (ref as { id: string }).id,
                            value: { v: 1, entryId: (ref as { id: string }).id },
                            presentation: { label: 'PR #42' },
                        }),
                        describe: () => ({ title: 'PR #42' }),
                    },
                },
                contribution: { pluginId: 'happier.triage', localId: 'entry-reference' },
                occurrenceId: 'occ-1',
                pluginVersion: '1.0.0',
                lifecycle: { isCurrent: () => true, signal: controller.signal },
            } as unknown as PluginUiClientExecutableRegistration;

            const discussionRef = { kind: 'discussion' as const, serverId: SCOPE.serverId, discussionId: 'disc-9' };
            const admission = resolveComposerEntityDrop(
                {
                    kind: 'plugin',
                    scope: SCOPE,
                    contribution: { pluginId: 'happier.triage', localId: 'entry-reference' },
                    reference: { id: 'pr-42' },
                },
                {
                    scope: SCOPE,
                    ref: discussionRef,
                    snapshot: {
                        revision: 3,
                        ref: discussionRef,
                        text: 'Take a look at ',
                        references: [],
                        attachments: [],
                        layout: 'wrap',
                        capabilities: { text: true, references: true, attachments: true, submit: true },
                        state: { focused: true, editable: true, submittable: true, submitting: false, running: false },
                    },
                    sessions: [],
                    workspace: null,
                    referenceHost: null, // Discussion Composer has no daemon referenceHost!
                    dragSources,
                    isDragSourcesCurrent: () => true,
                    platform: 'web',
                    dragSourceReader: { read: () => registration },
                    attachmentComposition: {
                        composerAttachmentsById: {
                            'happier.triage/entry-reference': {
                                id: 'happier.triage/entry-reference',
                                pluginId: 'happier.triage',
                                occurrenceId: 'occ-1',
                                identity: { pluginId: 'happier.triage', localId: 'entry-reference' },
                                valueValidator: () => true,
                            } as never,
                        },
                    },
                    preview: { glyph: 'add', verb: 'Mention here', target: 'Composer' },
                    reason: (code) => code,
                },
            );
            // BEFORE (RED): returned refused('referenceUnavailable') because referenceHost was null!
            expect(admission.status).toBe('allowed');
            if (admission.status === 'allowed') {
                expect(admission.effect.actionId).toBe('composer.transaction.apply');
            }
        });
    });

    describe('Part 2: 60-120fps Drag-and-Drop Cost Contracts', () => {
        it('COST CONTRACT #1 (useSplitCanvasDnD): 3 panes × 30 pointermove frames read bounds ONCE per leaf per pass (5x fewer forced layouts) and read split eligibility ONCE per hovered leaf per pass', async () => {
            const runtime = createEntityDragDropRuntime();
            runtime.registerSource({
                id: 'session-drag',
                scope: SCOPE,
                isCurrent: () => true,
                getItem: () => ({ kind: 'session', scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: 's-1' } }),
            });
            let splitOfferedCalls = 0;
            let boundsReads = 0;
            const entityDrop: SplitCanvasEntityDrop = {
                runtime,
                id: 'workspace',
                scope: SCOPE,
                acceptedKinds: ['session'],
                resolve: ({ target }) => ({
                    status: 'allowed',
                    effect: { actionId: 'workspace.tabs.open', input: target, preview: { verb: 'Open', target: target.leafId } },
                }),
                execute: async () => ({ status: 'applied' }),
            };
            const hook = await renderHook(() => useSplitCanvasDnD({
                entityDrop,
                isLeafCurrent: () => true,
                readSplitMeasurement: () => ({ availableSizePx: 800, minimumExistingSizePx: 300 }),
                isSplitOffered: () => { splitOfferedCalls++; return true; },
            }));
            const leafIds = ['pane-1', 'pane-2', 'pane-3'];
            act(() => {
                leafIds.forEach((leafId, index) => {
                    hook.getCurrent().registerLeafHost(leafId, {
                        getBoundingClientRect: () => {
                            boundsReads++;
                            return { left: index * 400, top: 0, width: 400, height: 600 };
                        },
                    });
                });
            });

            const carry = runtime.begin('session-drag', 'pointer');
            boundsReads = 0;
            splitOfferedCalls = 0;
            const FRAMES = 30;
            for (let frame = 0; frame < FRAMES; frame++) {
                // Sweep along the right edge band of pane-1 (x in [310..389])
                act(() => carry?.move({ x: 320 + (frame % 60), y: 200 + frame }));
            }

            // BEFORE (RED): 30 frames × 3 leaves × 5 placements = 450 getBoundingClientRect() calls!
            // AFTER (GREEN): 30 frames × 3 leaves × 1 read/pass = 90 getBoundingClientRect() calls (-80%)!
            expect(boundsReads).toBe(FRAMES * leafIds.length);
            // BEFORE (RED): 30 frames × 5 placements = 150+ isSplitOffered() calls!
            // AFTER (GREEN): 30 frames × 1 read/pass = 30 isSplitOffered() calls (-80%)!
            expect(splitOfferedCalls).toBe(FRAMES);
            act(() => carry?.cancel());
            await hook.unmount();
        });

        it('COST CONTRACT #2 (SplitCanvasHost): uses 1 runtime subscription per pane instead of 5 (5x fewer listeners) and avoids layout-thrashing CSS top/left/right/bottom transitions in SplitCanvasDropOverlay', async () => {
            const baseRuntime = createEntityDragDropRuntime();
            let activeSubscriptions = 0;
            let peakSubscriptions = 0;
            const instrumentedRuntime: typeof baseRuntime = {
                ...baseRuntime,
                subscribe: (listener) => {
                    activeSubscriptions++;
                    peakSubscriptions = Math.max(peakSubscriptions, activeSubscriptions);
                    const unsub = baseRuntime.subscribe(listener);
                    return () => { activeSubscriptions--; unsub(); };
                },
            };
            const entityDrop: SplitCanvasEntityDrop = {
                runtime: instrumentedRuntime,
                id: 'workspace',
                scope: SCOPE,
                acceptedKinds: ['session'],
                resolve: ({ target }) => ({
                    status: 'allowed',
                    effect: { actionId: 'workspace.tabs.open', input: target, preview: { verb: 'Open', target: target.leafId } },
                }),
                execute: async () => ({ status: 'applied' }),
            };
            const root = {
                kind: 'split' as const,
                id: 'split:1',
                axis: 'row' as const,
                ratio: 0.5,
                first: { kind: 'leaf' as const, leafKind: 'pane', id: 'leaf:1', payload: { id: 'leaf:1' } },
                second: {
                    kind: 'split' as const,
                    id: 'split:2',
                    axis: 'column' as const,
                    ratio: 0.5,
                    first: { kind: 'leaf' as const, leafKind: 'pane', id: 'leaf:2', payload: { id: 'leaf:2' } },
                    second: { kind: 'leaf' as const, leafKind: 'pane', id: 'leaf:3', payload: { id: 'leaf:3' } },
                },
            };
            const screen = await renderScreen(
                <SplitCanvasHost
                    state={{ root, focusedLeafId: 'leaf:1', maximizedLeafId: null }}
                    dispatch={() => {}}
                    renderLeaf={() => null}
                    entityDrop={entityDrop}
                />,
            );
            // 3 panes: 1 subscription for useSplitCanvasDnD native-begin + 1 per pane feedback = 4 total!
            // BEFORE (RED): 1 + (3 × 5) = 16 subscriptions!
            expect(peakSubscriptions).toBeLessThanOrEqual(4);
            await screen.unmount();

            // Check SplitCanvasDropOverlay uses compositor-only transitions (no top/right/bottom/left layout transition!)
            const overlayScreen = await renderScreen(
                <SplitCanvasDropOverlay target={{ leafId: 'leaf:1', placement: 'right' }} />,
            );
            const zoneNode = overlayScreen.findByTestId('split-canvas-drop-overlay-leaf:1-right');
            const flatStyles = ([] as Array<Record<string, unknown>>).concat(zoneNode!.props.style ?? []).filter(Boolean);
            const transitionProps = flatStyles.map(s => s?.transitionProperty).filter(Boolean);
            for (const prop of transitionProps) {
                expect(String(prop)).not.toMatch(/\b(top|right|bottom|left|width|height)\b/);
            }
        });

        it('COST CONTRACT #3 (useTreeDropRegistry + hitTestRowAtPointer + measureWindowBounds): 0 JSON.stringify on row/zone registration, cached geometry snapshot across 60 frames, and zero-Set fast path on DOM bounds', async () => {
            const stringifySpy = vi.spyOn(JSON, 'stringify');
            const hook = await renderHook(() => useTreeDropRegistry());
            for (let i = 0; i < 60; i++) {
                hook.getCurrent().registerRow({
                    id: `row-${i}`,
                    parentId: null,
                    containerId: 'root',
                    depth: 0,
                    kind: 'leaf',
                    bounds: { x: 0, y: i * 36, width: 280, height: 36 },
                });
            }
            // Re-registering identical rows should perform 0 JSON.stringify calls
            stringifySpy.mockClear();
            for (let i = 0; i < 60; i++) {
                hook.getCurrent().registerRow({
                    id: `row-${i}`,
                    parentId: null,
                    containerId: 'root',
                    depth: 0,
                    kind: 'leaf',
                    bounds: { x: 0, y: i * 36, width: 280, height: 36 },
                });
            }
            // BEFORE (RED): 120 JSON.stringify calls! AFTER (GREEN): 0!
            expect(stringifySpy).toHaveBeenCalledTimes(0);

            // Repeated getContentGeometry() across 60 frames must return the EXACT same cached object & arrays (0 Array.from allocations)
            const firstSnapshot = hook.getCurrent().getContentGeometry();
            for (let f = 0; f < 60; f++) {
                const nextSnapshot = hook.getCurrent().getContentGeometry();
                expect(nextSnapshot).toBe(firstSnapshot);
                expect(nextSnapshot.rows).toBe(firstSnapshot.rows);
                expect(nextSnapshot.dropZones).toBe(firstSnapshot.dropZones);
            }

            // hitTestRowAtPointer picks deepest, smallest area, respecting deprioritizedRowId
            const hit = hitTestRowAtPointer([
                { id: 'outer', depth: 0, bounds: { x: 0, y: 0, width: 300, height: 100 } },
                { id: 'source', depth: 1, bounds: { x: 0, y: 10, width: 280, height: 40 } },
                { id: 'sibling', depth: 1, bounds: { x: 0, y: 10, width: 280, height: 40 } },
            ], { x: 20, y: 20 }, 'source');
            expect(hit?.id).toBe('sibling');

            // readWindowBounds direct DOM fast path works cleanly
            const directNode = { getBoundingClientRect: () => ({ x: 10, y: 20, width: 200, height: 40 }) };
            expect(readWindowBounds(directNode)).toEqual({ x: 10, y: 20, width: 200, height: 40 });
            await hook.unmount();
        });

        it('COST CONTRACT #4 (ComposerEntityDropTarget): 60 off-target pointermove frames trigger 0 setDropCaret(null) calls (eliminating per-frame composer thrash)', async () => {
            const runtime = useEntityDragDropRuntime();
            const setDropCaret = vi.fn();
            const inputRef = { current: { offsetAtPoint: vi.fn(async () => 0), setDropCaret } };
            const composerRef = { kind: 'session' as const, serverId: SCOPE.serverId, sessionId: 's-1' };
            const previousScope = storage.getState().profileScope;
            storage.setState({ profileScope: SCOPE });

            const disposeSource = runtime.registerSource({
                id: 'sidebar-session',
                scope: SCOPE,
                isCurrent: () => true,
                getItem: () => ({ kind: 'session', scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: 's-2' } }),
            });
            try {
                const screen = await renderScreen(
                    <ComposerEntityDropTarget
                        id="composer-drop-1"
                        scope={SCOPE}
                        refValue={composerRef}
                        bounds={() => ({ x: 500, y: 500, width: 400, height: 100 })}
                        presented
                        editable
                        inputRef={inputRef}
                        kinds={['session', 'file']}
                    />,
                );
                setDropCaret.mockClear();
                const carry = runtime.begin('sidebar-session', 'pointer');
                for (let f = 0; f < 60; f++) {
                    // Pointer moves in the sidebar (x=50, far outside composer at x=500)
                    act(() => carry?.move({ x: 50, y: 20 + f * 4 }));
                }
                // BEFORE (RED): 60+ setDropCaret(null) calls!
                // AFTER (GREEN): 0 setDropCaret(null) calls when caret was never active!
                expect(setDropCaret).toHaveBeenCalledTimes(0);
                act(() => carry?.cancel());
                await screen.unmount();
            } finally {
                disposeSource();
                storage.setState({ profileScope: previousScope });
            }
        });

        it('COST CONTRACT #5 (EntityDragCarriedPreview): hovering across 20 rows inside the same target does NOT re-render the carried card position host or reset return animations', async () => {
            const runtime = createEntityDragDropRuntime();
            runtime.registerSource({
                id: 'row-source',
                scope: SCOPE,
                isCurrent: () => true,
                getItem: () => ({ kind: 'session', scope: SCOPE, address: { serverId: SCOPE.serverId, sessionId: 's-1' } }),
                describe: () => ({ title: 'Session Alpha' }),
            });
            let hoverIndex = 0;
            runtime.registerTarget({
                id: 'session-list-target',
                scope: SCOPE,
                acceptedKinds: ['session'],
                getBounds: () => ({ x: 0, y: 0, width: 300, height: 800 }),
                resolve: () => ({
                    status: 'allowed',
                    effect: {
                        actionId: 'session.organization.move',
                        input: { targetIndex: hoverIndex },
                        preview: { verb: `Move below Row ${hoverIndex}`, target: `Row ${hoverIndex}` },
                    },
                }),
                getDestinationKey: () => `row:${hoverIndex}`,
                execute: async () => ({ status: 'applied' }),
            });

            let sourceBoundsCalls = 0;
            let pointerSubscribes = 0;
            const origSubPointer = runtime.subscribePointer;
            const origGetSourceBounds = runtime.getSourceBounds;
            const wrappedRuntime = {
                ...runtime,
                subscribePointer: (listener: () => void) => {
                    pointerSubscribes++;
                    return origSubPointer(listener);
                },
                getSourceBounds: (sourceId: string) => {
                    sourceBoundsCalls++;
                    return origGetSourceBounds(sourceId);
                },
            };

            const screen = await renderScreen(<EntityDragCarriedPreview runtime={wrappedRuntime} testID="carried-perf" />);
            let carry: ReturnType<typeof runtime.begin> = null;
            act(() => {
                carry = runtime.begin('row-source', 'pointer');
                carry?.move({ x: 100, y: 60 });
            });
            pointerSubscribes = 0;
            sourceBoundsCalls = 0;
            for (let i = 1; i <= 20; i++) {
                hoverIndex = i;
                act(() => carry?.move({ x: 100, y: 60 + i * 20 }));
            }
            // CarriedCardPosition must NOT re-subscribe pointer listeners or touch return animation across 20 row hover changes on the same target!
            expect(pointerSubscribes).toBe(0);
            expect(sourceBoundsCalls).toBe(0);
            act(() => carry?.cancel());
            await screen.unmount();
        });

        it('COST CONTRACT #6 (WorkspaceDestinationRow): 10 re-renders with unchanged href do not re-parse URL/destination catalog on every render', async () => {
            const previousScope = storage.getState().profileScope;
            storage.setState({ profileScope: SCOPE });
            const h = createWorkspaceHarness();
            const urlSpy = vi.spyOn(globalThis, 'URL');
            try {
                function Harness(props: { tick: number }) {
                    return (
                        <WorkspaceNavigationProvider value={h.workspace}>
                            <WorkspaceDestinationRow href="/workflows/wf-1" existingMenu>
                                {React.createElement('View', { testID: `tick-${props.tick}` })}
                            </WorkspaceDestinationRow>
                        </WorkspaceNavigationProvider>
                    );
                }
                const screen = await renderScreen(<Harness tick={0} />);
                const afterMountCalls = urlSpy.mock.calls.length;
                for (let tick = 1; tick <= 10; tick++) {
                    await act(async () => {
                        await screen.update(<Harness tick={tick} />);
                    });
                }
                // BEFORE (RED): each re-render called getItem() -> resolveDestinationRefFromHref() -> new URL() (10+ extra URL parses)!
                // AFTER (GREEN): 0 extra URL parses across 10 re-renders with unchanged href!
                expect(urlSpy.mock.calls.length - afterMountCalls).toBe(0);
                await screen.unmount();
            } finally {
                storage.setState({ profileScope: previousScope });
            }
        });
    });
});
