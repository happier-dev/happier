/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FrameRect } from '@happier-dev/plugin-ui/presentation';
import type { EntityDragItemV1, EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';

import * as entityDragDropHooks from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { SideChatFloatingFrame } from './SideChatFloatingFrame.web';
import { sideChatFloatingDragLayer } from './sideChatPresentation';

const SCOPE: EntityDragScopeV1 = { serverId: 'home', accountId: 'acct-1' };
const SESSION_ITEM: EntityDragItemV1 = {
    kind: 'session',
    scope: SCOPE,
    address: { serverId: 'home', sessionId: 'dragged-session' },
};
const VIEWPORT: FrameRect = { x: 0, y: 0, width: 1440, height: 900 };

function allow(targetId: string) {
    return () => ({
        status: 'allowed' as const,
        effect: {
            actionId: 'composer.mention.insert',
            input: { targetId },
            preview: { verb: 'Drop', target: targetId },
        },
    });
}

/**
 * Mirrors ComposerEntityDropTarget's exact registration pattern (`useEntityDragDropRuntime().registerTarget(...)`)
 * with an explicit render counter to assert 0 re-renders on zOrder focus updates.
 */
const FloatingInnerTarget = React.memo(function FloatingInnerTarget(props: Readonly<{
    id: string;
    bounds: FrameRect;
    onExecute: () => Promise<{ status: 'applied' }>;
    onRender?: () => void;
    useHook?: boolean;
}>) {
    props.onRender?.();
    const runtime = entityDragDropHooks.useEntityDragDropRuntime();
    const boundsRef = React.useRef(props.bounds);
    boundsRef.current = props.bounds;
    const executeRef = React.useRef(props.onExecute);
    executeRef.current = props.onExecute;

    if (props.useHook) {
        entityDragDropHooks.useEntityDropTarget(runtime, {
            id: props.id,
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => boundsRef.current,
            resolve: allow(props.id),
            execute: () => executeRef.current(),
        });
    } else {
        React.useEffect(() => runtime.registerTarget({
            id: props.id,
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => boundsRef.current,
            resolve: allow(props.id),
            execute: () => executeRef.current(),
        }), [props.id, runtime]);
    }
    return <div data-testid={`inner-target-${props.id}`} />;
});

afterEach(() => {
    const runtime = entityDragDropHooks.useEntityDragDropRuntime();
    runtime.cancel('test-cleanup');
});

describe('SideChatFloatingFrame DOM occlusion & inner drop contracts (DND-1)', () => {
    it('Cases 1, 2, 3 & 4: occludes smaller background rows, depth-1 background targets, and captureKinds behind header/transcript while admitting drops onto real inner Side Chat targets', async () => {
        const runtime = entityDragDropHooks.useEntityDragDropRuntime();
        const disposeSource = runtime.registerSource({
            id: 'dom-session-source',
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => SESSION_ITEM,
            describe: () => ({ title: 'Session A' }),
        });

        const bgSmallRowExec = vi.fn(async () => ({ status: 'applied' as const }));
        const bgParentExec = vi.fn(async () => ({ status: 'applied' as const }));
        const bgNestedExec = vi.fn(async () => ({ status: 'applied' as const }));
        const bgCaptureExec = vi.fn(async () => ({ status: 'applied' as const }));
        const composerExec = vi.fn(async () => ({ status: 'applied' as const }));
        const hookTargetExec = vi.fn(async () => ({ status: 'applied' as const }));

        // Background targets at layer 0 (outside SideChatFloatingFrame):
        // 1) Smaller background row: 280 x 44 = 12,320 px^2
        const disposeBgSmall = runtime.registerTarget({
            id: 'bg-small-row',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 160, y: 400, width: 280, height: 44 }),
            resolve: allow('bg-small-row'),
            execute: bgSmallRowExec,
        });
        // 2) Nested background target: parentId, depth=1, 500 x 220 = 110,000 px^2
        const disposeBgParent = runtime.registerTarget({
            id: 'bg-parent',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 40, y: 40, width: 900, height: 760 }),
            resolve: allow('bg-parent'),
            execute: bgParentExec,
        });
        const disposeBgNested = runtime.registerTarget({
            id: 'bg-nested-depth1',
            parentId: 'bg-parent',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 80, y: 360, width: 500, height: 220 }),
            resolve: allow('bg-nested-depth1'),
            execute: bgNestedExec,
        });
        // 3) Background captureKinds target under the Side Chat header/transcript
        const disposeBgCapture = runtime.registerTarget({
            id: 'bg-capture-header',
            scope: SCOPE,
            acceptedKinds: ['session'],
            captureKinds: ['session'],
            getBounds: () => ({ x: 80, y: 60, width: 500, height: 240 }),
            resolve: allow('bg-capture-header'),
            execute: bgCaptureExec,
        });

        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);

        const frameRect: FrameRect = { x: 100, y: 80, width: 440, height: 520 };
        const composerRect: FrameRect = { x: 120, y: 380, width: 400, height: 180 }; // 72,000 px^2
        const hookTargetRect: FrameRect = { x: 120, y: 310, width: 400, height: 60 };

        function Harness() {
            const headerRef = React.useRef<HTMLDivElement>(null);
            return (
                <SideChatFloatingFrame
                    rect={frameRect}
                    viewport={VIEWPORT}
                    order={10}
                    collapsed={false}
                    minWidth={320}
                    minHeight={200}
                    headerHeight={40}
                    dragRegionRef={headerRef}
                    onFocus={() => {}}
                    onCommit={() => {}}
                >
                    <div ref={headerRef} data-testid="side-chat-header">Header</div>
                    <FloatingInnerTarget
                        id="side-chat-hook-target"
                        bounds={hookTargetRect}
                        onExecute={hookTargetExec}
                        useHook
                    />
                    <FloatingInnerTarget
                        id="side-chat-composer"
                        bounds={composerRect}
                        onExecute={composerExec}
                    />
                </SideChatFloatingFrame>
            );
        }

        try {
            await act(async () => root.render(<Harness />));

            // Case 3: pointer over Side Chat header/transcript (y=120) above bg-capture-header & bg-parent -> null!
            let carry = runtime.begin('dom-session-source', 'pointer')!;
            carry.move({ x: 250, y: 120 });
            expect(runtime.getSnapshot().targetId).toBeNull();
            expect(await carry.release()).toBeNull();
            expect(bgCaptureExec).toHaveBeenCalledTimes(0);
            expect(bgParentExec).toHaveBeenCalledTimes(0);

            // Cases 1 & 2 & 4: pointer over Side Chat composer (y=420) directly above BOTH bg-small-row (12,320 px^2)
            // AND bg-nested-depth1 (depth=1, 110,000 px^2) -> hits & executes Side Chat composer!
            carry = runtime.begin('dom-session-source', 'pointer')!;
            carry.move({ x: 300, y: 420 });
            expect(runtime.getSnapshot().targetId).toBe('side-chat-composer');
            expect(runtime.getSnapshot().admission?.status).toBe('allowed');
            const composerOutcome = await carry.release();
            expect(composerOutcome?.status).toBe('applied');
            expect(composerExec).toHaveBeenCalledTimes(1);
            expect(bgSmallRowExec).toHaveBeenCalledTimes(0);
            expect(bgNestedExec).toHaveBeenCalledTimes(0);

            // Case 4 (useEntityDropTarget hook inside SideChatFloatingFrame): admitted & executed cleanly!
            carry = runtime.begin('dom-session-source', 'pointer')!;
            carry.move({ x: 300, y: 340 });
            expect(runtime.getSnapshot().targetId).toBe('side-chat-hook-target');
            const hookOutcome = await carry.release();
            expect(hookOutcome?.status).toBe('applied');
            expect(hookTargetExec).toHaveBeenCalledTimes(1);
            expect(bgParentExec).toHaveBeenCalledTimes(0);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            disposeBgCapture();
            disposeBgNested();
            disposeBgParent();
            disposeBgSmall();
            disposeSource();
        }
    });

    it('Case 5: withdrawn, collapsed, unmounted, and overlapping floating Side Chats obey geometry and z-order with 0 inner re-renders on focus', async () => {
        const runtime = entityDragDropHooks.useEntityDragDropRuntime();
        const disposeSource = runtime.registerSource({
            id: 'dom-session-source-c5',
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => SESSION_ITEM,
            describe: () => ({ title: 'Session B' }),
        });

        const bgExec = vi.fn(async () => ({ status: 'applied' as const }));
        const chatAExec = vi.fn(async () => ({ status: 'applied' as const }));
        const chatBExec = vi.fn(async () => ({ status: 'applied' as const }));
        const disposeBg = runtime.registerTarget({
            id: 'bg-body-target',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 50, y: 50, width: 800, height: 600 }),
            resolve: allow('bg-body-target'),
            execute: bgExec,
        });

        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);

        const rectA: FrameRect = { x: 100, y: 100, width: 400, height: 480 };
        const composerA: FrameRect = { x: 120, y: 380, width: 360, height: 180 };
        const rectB: FrameRect = { x: 200, y: 140, width: 400, height: 480 };
        const composerB: FrameRect = { x: 220, y: 420, width: 360, height: 180 };

        let chatAComposerRenders = 0;
        const onRenderA = () => { chatAComposerRenders += 1; };

        function Scene(props: Readonly<{
            showA: boolean;
            orderA: number;
            collapsedA: boolean;
            withdrawnA: boolean;
            showB: boolean;
            orderB: number;
        }>) {
            const headerA = React.useRef<HTMLDivElement>(null);
            const headerB = React.useRef<HTMLDivElement>(null);
            return (
                <>
                    {props.showA ? (
                        <SideChatFloatingFrame
                            rect={rectA}
                            viewport={VIEWPORT}
                            order={props.orderA}
                            collapsed={props.collapsedA}
                            withdrawn={props.withdrawnA}
                            minWidth={320}
                            minHeight={200}
                            headerHeight={40}
                            dragRegionRef={headerA}
                            onFocus={() => {}}
                            onCommit={() => {}}
                        >
                            <div ref={headerA}>Header A</div>
                            {!props.collapsedA ? (
                                <FloatingInnerTarget
                                    id="chat-a-composer"
                                    bounds={composerA}
                                    onExecute={chatAExec}
                                    onRender={onRenderA}
                                />
                            ) : null}
                        </SideChatFloatingFrame>
                    ) : null}
                    {props.showB ? (
                        <SideChatFloatingFrame
                            rect={rectB}
                            viewport={VIEWPORT}
                            order={props.orderB}
                            collapsed={false}
                            minWidth={320}
                            minHeight={200}
                            headerHeight={40}
                            dragRegionRef={headerB}
                            onFocus={() => {}}
                            onCommit={() => {}}
                        >
                            <div ref={headerB}>Header B</div>
                            <FloatingInnerTarget
                                id="chat-b-composer"
                                bounds={composerB}
                                onExecute={chatBExec}
                            />
                        </SideChatFloatingFrame>
                    ) : null}
                </>
            );
        }

        try {
            // 1. Overlapping floating Side Chats: A (order=10) under B (order=20)
            await act(async () => root.render(
                <Scene showA orderA={10} collapsedA={false} withdrawnA={false} showB orderB={20} />,
            ));
            const rendersBeforeFocus = chatAComposerRenders;

            let carry = runtime.begin('dom-session-source-c5', 'pointer')!;
            // Over B's header/transcript (y=390) sitting on top of A's composer (y=380..560) -> occluded (null)!
            carry.move({ x: 300, y: 390 });
            expect(runtime.getSnapshot().targetId).toBeNull();
            // Over B's composer (y=460) overlapping A's composer -> B wins!
            carry.move({ x: 300, y: 460 });
            expect(runtime.getSnapshot().targetId).toBe('chat-b-composer');
            carry.cancel('done');

            // 2. Focus/raise A to order=30: 0 extra re-renders of memoized inner composer AND A now wins!
            await act(async () => root.render(
                <Scene showA orderA={30} collapsedA={false} withdrawnA={false} showB orderB={20} />,
            ));
            expect(chatAComposerRenders).toBe(rendersBeforeFocus);

            carry = runtime.begin('dom-session-source-c5', 'pointer')!;
            carry.move({ x: 300, y: 460 });
            expect(runtime.getSnapshot().targetId).toBe('chat-a-composer');
            carry.cancel('done');

            // 3. Collapse A (and unmount B): collapsed floating frame is bottom-anchored
            // (y = rectA.y + rectA.height - headerHeight = 100 + 480 - 40 = 540, height = 40 -> y=540..580).
            // Collapsed header (y=560) stays occluded; former top header (y=120) and body (y=260) hit background!
            await act(async () => root.render(
                <Scene showA orderA={30} collapsedA={true} withdrawnA={false} showB={false} orderB={20} />,
            ));
            carry = runtime.begin('dom-session-source-c5', 'pointer')!;
            carry.move({ x: 250, y: 560 });
            expect(runtime.getSnapshot().targetId).toBeNull();
            carry.move({ x: 250, y: 120 });
            expect(runtime.getSnapshot().targetId).toBe('bg-body-target');
            carry.move({ x: 250, y: 260 });
            expect(runtime.getSnapshot().targetId).toBe('bg-body-target');
            carry.cancel('done');

            // 4. Withdrawn A: even header area (y=120) no longer occludes background!
            await act(async () => root.render(
                <Scene showA orderA={30} collapsedA={false} withdrawnA={true} showB={false} orderB={20} />,
            ));
            carry = runtime.begin('dom-session-source-c5', 'pointer')!;
            carry.move({ x: 250, y: 120 });
            expect(runtime.getSnapshot().targetId).toBe('bg-body-target');
            carry.cancel('done');

            // 5. Unmounted A: background target reachable and executes cleanly!
            await act(async () => root.render(
                <Scene showA={false} orderA={30} collapsedA={false} withdrawnA={false} showB={false} orderB={20} />,
            ));
            carry = runtime.begin('dom-session-source-c5', 'pointer')!;
            carry.move({ x: 250, y: 120 });
            expect(runtime.getSnapshot().targetId).toBe('bg-body-target');
            const outcome = await carry.release();
            expect(outcome?.status).toBe('applied');
            expect(bgExec).toHaveBeenCalledTimes(1);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            disposeBg();
            disposeSource();
        }
    });

    it('Case 4b: portaled floating draft composer wrapped in EntityDragDropLayerProvider inherits floating layer and preserves canonical runtime identity', async () => {
        const runtime = entityDragDropHooks.useEntityDragDropRuntime();
        const disposeSource = runtime.registerSource({
            id: 'dom-session-source-draft',
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => SESSION_ITEM,
            describe: () => ({ title: 'Session Draft' }),
        });

        const bgExec = vi.fn(async () => ({ status: 'applied' as const }));
        const draftComposerExec = vi.fn(async () => ({ status: 'applied' as const }));
        const disposeBg = runtime.registerTarget({
            id: 'bg-under-draft',
            scope: SCOPE,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 160, y: 400, width: 280, height: 44 }),
            resolve: allow('bg-under-draft'),
            execute: bgExec,
        });

        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);

        const frameRect: FrameRect = { x: 100, y: 80, width: 440, height: 520 };
        const draftComposerRect: FrameRect = { x: 120, y: 380, width: 400, height: 180 };
        let capturedDraftRuntime: ReturnType<typeof entityDragDropHooks.useEntityDragDropRuntime> | null = null;
        let draftRenders = 0;

        const DraftComposerProbe = React.memo(function DraftComposerProbe() {
            draftRenders += 1;
            const layeredRuntime = entityDragDropHooks.useEntityDragDropRuntime();
            capturedDraftRuntime = layeredRuntime;
            React.useEffect(() => layeredRuntime.registerTarget({
                id: 'floating-draft-composer',
                scope: SCOPE,
                acceptedKinds: ['session'],
                getBounds: () => draftComposerRect,
                resolve: allow('floating-draft-composer'),
                execute: draftComposerExec,
            }), [layeredRuntime]);
            return <div data-testid="floating-draft-composer" />;
        });

        function DraftScene(props: Readonly<{ floating: boolean; order: number }>) {
            const headerRef = React.useRef<HTMLDivElement>(null);
            const [bodyHost, setBodyHost] = React.useState<HTMLDivElement | null>(null);
            return (
                <>
                    {props.floating ? (
                        <SideChatFloatingFrame
                            rect={frameRect}
                            viewport={VIEWPORT}
                            order={props.order}
                            collapsed={false}
                            minWidth={320}
                            minHeight={200}
                            headerHeight={40}
                            dragRegionRef={headerRef}
                            onFocus={() => {}}
                            onCommit={() => {}}
                        >
                            <div ref={headerRef}>New Side Chat</div>
                            <div ref={setBodyHost} />
                        </SideChatFloatingFrame>
                    ) : (
                        <div ref={setBodyHost} />
                    )}
                    <entityDragDropHooks.EntityDragDropLayerProvider
                        layer={props.floating ? sideChatFloatingDragLayer(props.order) : 0}
                    >
                        {bodyHost ? createPortal(<DraftComposerProbe />, bodyHost) : null}
                    </entityDragDropHooks.EntityDragDropLayerProvider>
                </>
            );
        }

        const consoleErrorSpy = vi.spyOn(console, 'error');
        try {
            // Also verify a background component calling useEntityDragDropRuntime() before, during, and after
            // a floating SideChat mounts/unmounts stays on realmRuntime with 0 hook errors or warnings.
            let bgObservedRuntime: ReturnType<typeof entityDragDropHooks.useEntityDragDropRuntime> | null = null;
            function BackgroundProbe(props: Readonly<{ tick: number }>) {
                bgObservedRuntime = entityDragDropHooks.useEntityDragDropRuntime();
                return <div data-testid={`bg-probe-${props.tick}`} />;
            }

            await act(async () => root.render(<BackgroundProbe tick={0} />));
            expect(bgObservedRuntime).toBe(runtime);

            await act(async () => root.render(<>
                <BackgroundProbe tick={1} />
                <DraftScene floating order={10} />
            </>));
            expect(bgObservedRuntime).toBe(runtime);
            expect(capturedDraftRuntime).not.toBeNull();
            expect(entityDragDropHooks.resolveCanonicalEntityDragDropRuntime(capturedDraftRuntime!)).toBe(runtime);

            const rendersBeforeOrderChange = draftRenders;
            await act(async () => root.render(<>
                <BackgroundProbe tick={2} />
                <DraftScene floating order={25} />
            </>));
            expect(draftRenders).toBe(rendersBeforeOrderChange);

            const carry = runtime.begin('dom-session-source-draft', 'pointer')!;
            carry.move({ x: 300, y: 420 });
            expect(runtime.getSnapshot().targetId).toBe('floating-draft-composer');
            const outcome = await carry.release();
            expect(outcome?.status).toBe('applied');
            expect(draftComposerExec).toHaveBeenCalledTimes(1);
            expect(bgExec).toHaveBeenCalledTimes(0);

            // Unmount floating SideChat and re-render background probe (1 -> 0 active layer transition)
            await act(async () => root.render(<BackgroundProbe tick={3} />));
            expect(bgObservedRuntime).toBe(runtime);
            expect(consoleErrorSpy).not.toHaveBeenCalled();
        } finally {
            consoleErrorSpy.mockRestore();
            await act(async () => root.unmount());
            container.remove();
            disposeBg();
            disposeSource();
        }
    });
});
