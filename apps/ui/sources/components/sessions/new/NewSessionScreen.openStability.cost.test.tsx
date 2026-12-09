import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { NavigationContext } from 'expo-router/build/react-navigation/native/index';

const boundary = vi.hoisted(() => ({
    params: {} as Record<string, string>,
    push: vi.fn(),
    replace: vi.fn(),
    setParams: vi.fn(),
}));

vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        router: {
            push: boundary.push,
            replace: boundary.replace,
            setParams: boundary.setParams,
        },
        pathname: () => '/',
        params: () => boundary.params,
    }).module,
);

const {
    NewSessionEmbeddedHostProvider,
    useNewSessionHostNavigation,
} = await import('./navigation/newSessionHost');
const { AtmosphereSurfaceFrame } = await import('@/components/atmosphere/AtmosphereSurfaceFrame');

afterEach(() => {
    standardCleanup();
    boundary.params = {};
    vi.clearAllMocks();
});

describe('NewSession open-path stability cost contracts (W24-D)', () => {
    it('keeps useNewSessionHostNavigation identity stable when host draftId / draftOrigin settle on open', async () => {
        const nav = createNavigationPropMock();
        const setParams = vi.fn();
        const openDraft = vi.fn();
        const onHandedOff = vi.fn();
        let draftId: string | undefined;
        let draftOrigin: string | undefined;

        const makeHost = () => ({
            kind: 'docked' as const,
            params: {
                ...(draftId ? { draftId } : {}),
                ...(draftOrigin ? { draftOrigin } : {}),
            },
            setParams,
            openDraft,
            onHandedOff,
            demanded: true,
        });

        const hook = await renderHook(
            () => useNewSessionHostNavigation(),
            {
                wrapper: ({ children }) => (
                    <NavigationContext.Provider value={nav}>
                        <NewSessionEmbeddedHostProvider host={makeHost()}>
                            {children}
                        </NewSessionEmbeddedHostProvider>
                    </NavigationContext.Provider>
                ),
            },
        );
        const firstNav = hook.getCurrent();

        // Simulate NewSessionScreenReady writing the allocated draftId + draftOrigin on mount.
        draftId = '11111111-1111-4111-8111-111111111111';
        draftOrigin = 'ordinary';
        await hook.rerender();

        const secondNav = hook.getCurrent();
        // Cost contract: settling draftId/draftOrigin must NOT mint a fresh router/navigation/openDraft object
        // that breaks downstream React.memo / useCallback boundaries in NewSessionScreen!
        expect(secondNav).toBe(firstNav);
        expect(secondNav.openDraft).toBe(firstNav.openDraft);
        expect(secondNav.router).toBe(firstNav.router);

        // And imperative picker push still observes the latest hostDraftId via ref!
        secondNav.router.push({ pathname: '/new/pick/machine', params: {} } as never);
        expect(boundary.push).toHaveBeenCalledWith(
            expect.objectContaining({
                pathname: '/new/pick/machine',
                params: expect.objectContaining({ newSessionHostDraftId: draftId }),
            }),
            undefined,
        );
        await hook.unmount();
    });

    it('does not re-render AtmosphereSurfaceFrame when repeated onLayout measurements report identical geometry', async () => {
        const counter = createCommittedFiberRenderCounter();
        let root: ReturnType<typeof readTestRendererRoot> | undefined;
        const child = <React.Fragment />;
        let layoutCallback: (() => void) | undefined;
        const screen = await renderScreen(
            <React.Profiler id="atmosphere-frame-layout" onRender={() => { if (root) counter.onCommitRoot(root()); }}>
                <AtmosphereSurfaceFrame surface="new-session" focused visible showLook={false}>
                    {child}
                </AtmosphereSurfaceFrame>
            </React.Profiler>,
            {
                createNodeMock: () => ({
                    measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => cb(0, 0, 1000, 700),
                }),
            },
        );
        root = readTestRendererRoot(screen.tree.root);
        await vi.waitFor(() => {
            const view = screen.tree.root.find((node) => typeof node.props.onLayout === 'function');
            layoutCallback = view.props.onLayout as () => void;
            expect(layoutCallback).toBeTypeOf('function');
        });
        // Wait for initial mount measurement to settle.
        await vi.waitFor(() => expect(screen.findByTestId('surface-planet')).not.toBeNull());
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

        // Trigger 3 identical onLayout calls (simulating parent re-layout without geometry change).
        counter.start();
        await act(async () => {
            layoutCallback!();
            layoutCallback!();
            layoutCallback!();
            await new Promise((r) => setTimeout(r, 20));
        });
        const counts = counter.read();
        counter.stop();

        // Cost contract: identical measureInWindow geometry must NOT allocate a fresh geometry object or re-render AtmosphereSurfaceFrame!
        expect(counts.renders.get('AtmosphereSurfaceFrame') ?? 0).toBe(0);
    });
});
