/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@react-navigation/native', async () => await vi.importActual('@react-navigation/native'));
vi.mock('@react-navigation/native-stack', () => ({
    NativeStackView: (props: Readonly<{
        state: Readonly<{ index: number; routes: readonly Readonly<{ key: string }>[] }>;
        descriptors: Readonly<Record<string, Readonly<{ render: () => React.ReactNode }>>>;
    }>) => (
        <div data-testid="page-stack">
            {props.descriptors[props.state.routes[props.state.index]!.key]!.render()}
        </div>
    ),
}));

import { BaseNavigationContainer, DefaultTheme, PreventRemoveProvider } from '@react-navigation/native';
import { WebRouteModalPresenter } from './WebRouteModalPresenter';
import { splitWebRouteModalState } from './routeModalPresentation';
import { WebRouteModalStackView } from './WebRouteModalStackNavigator';

function installViewportBoundary(initialWidth: number) {
    let width = initialWidth;
    const queries = new Map<string, MediaQueryList>();
    const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => width });
    const matches = (query: string) => {
        const minimum = /min-width:\s*(\d+)px/.exec(query);
        const maximum = /max-width:\s*(\d+)px/.exec(query);
        return (!minimum || width >= Number(minimum[1])) && (!maximum || width <= Number(maximum[1]));
    };
    vi.stubGlobal('matchMedia', (query: string): MediaQueryList => {
        const previous = queries.get(query);
        if (previous) return previous;
        const target = new EventTarget();
        const mql = Object.assign(target, {
            media: query,
            matches: matches(query),
            onchange: null,
            // The platform boundary dispatches MediaQueryList change events through EventTarget.
            addListener: (listener: Parameters<MediaQueryList['addListener']>[0]) => {
                if (listener) target.addEventListener('change', listener as EventListener);
            },
            removeListener: (listener: Parameters<MediaQueryList['removeListener']>[0]) => {
                if (listener) target.removeEventListener('change', listener as EventListener);
            },
        }) satisfies MediaQueryList;
        Object.defineProperty(mql, 'matches', { get: () => matches(query) });
        queries.set(query, mql);
        return mql;
    });
    return {
        resize(next: number) {
            const previous = new Map([...queries].map(([query, mql]) => [query, mql.matches]));
            width = next;
            for (const [query, mql] of queries) {
                if (previous.get(query) === mql.matches) continue;
                const event = new Event('change');
                Object.defineProperty(event, 'matches', { value: mql.matches });
                mql.dispatchEvent(event);
            }
            window.dispatchEvent(new Event('resize'));
        },
        restore() {
            if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
            else Reflect.deleteProperty(window, 'innerWidth');
        },
    };
}

function StatefulRouteScreen() {
    const [selected, select] = React.useState(false);
    const [draft, setDraft] = React.useState('');
    return <div data-testid="route-screen">
        <button onClick={() => { select(true); setDraft('QA continuity'); }}>Choose Plan</button>
        {selected ? <input aria-label="Selected workflow input" value={draft} onChange={event => setDraft(event.target.value)} /> : null}
    </div>;
}

describe('web route-modal continuity', () => {
    let root: ReturnType<typeof createRoot>;
    let container: HTMLDivElement;
    let viewport: ReturnType<typeof installViewportBoundary>;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        viewport = installViewportBoundary(1440);
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });
    afterEach(async () => {
        await act(async () => { root.unmount(); });
        container.remove();
        viewport.restore();
        vi.unstubAllGlobals();
    });

    it('keeps the same route screen and local selection across desktop/sheet changes, but resets for a new route', async () => {
        const renderScreen = () => <StatefulRouteScreen />;
        const onDismiss = vi.fn();
        const render = (routeKey: string) => <WebRouteModalPresenter routeKey={routeKey}
            options={{ presentation: 'modal', title: 'New Session', gestureEnabled: true }} renderScreen={renderScreen}
            onDismiss={onDismiss} background="#fff" />;
        await act(async () => { root.render(render('new-session-route')); });
        const screen = document.querySelector('[data-testid="route-screen"]');
        expect(screen).not.toBeNull();
        expect(document.querySelector('[data-presentation]')?.getAttribute('data-presentation')).toBe('modal');
        await act(async () => { screen?.querySelector('button')?.click(); });
        const input = screen?.querySelector('input');
        expect(input?.value).toBe('QA continuity');

        for (const width of [390, 430, 1440]) {
            await act(async () => { viewport.resize(width); });
            expect(document.querySelector('[data-testid="route-screen"]')).toBe(screen);
            expect(screen?.querySelector('input')).toBe(input);
            expect(input?.value).toBe('QA continuity');
            expect(document.querySelector('[data-presentation]')?.getAttribute('data-presentation'))
                .toBe(width < 768 ? 'formSheet' : 'modal');
            const dialog = document.querySelector('[role="dialog"]');
            const titleId = dialog?.getAttribute('aria-labelledby');
            expect(titleId ? document.getElementById(titleId)?.textContent : null).toBe('New Session');
        }
        expect(onDismiss).not.toHaveBeenCalled();
        await act(async () => { root.render(render('another-route')); });
        expect(document.querySelector('[data-testid="route-screen"]')).not.toBe(screen);
        expect(document.querySelector('[data-testid="route-screen"] input')).toBeNull();
    });

    it('reuses state.routes without allocating when no modal route is open and isolates the page stack from modal-only updates', async () => {
        const homeRoute = { key: 'home-1', name: 'home' } as const;
        const modalRoute = { key: 'modal-1', name: 'picker' } as const;
        const baseRoutes = [homeRoute];
        const splitNoModal = splitWebRouteModalState(
            { routes: baseRoutes, index: 0 },
            () => ({}),
        );
        expect(splitNoModal.pageRoutes).toBe(baseRoutes);
        expect(splitNoModal.pageIndex).toBe(0);
        expect(splitNoModal.modalRoutes).toHaveLength(0);

        const homeRender = vi.fn(() => <div data-testid="home-page">Home</div>);
        const modalRender = vi.fn(() => <div data-testid="modal-page">Modal</div>);
        const fakeNav = {
            goBack: vi.fn(),
            dispatch: vi.fn(),
            isFocused: () => true,
            addListener: () => () => {},
            emit: () => ({ defaultPrevented: false }),
            getId: () => undefined,
            getParent: () => undefined,
            getState: () => ({ key: 'stack-1', index: 0, routeNames: ['home', 'picker'], routes: [homeRoute], stale: false, type: 'stack' }),
        } as unknown as React.ComponentProps<typeof WebRouteModalStackView>['navigation'];
        const homeDescriptor = {
            route: homeRoute,
            navigation: fakeNav,
            options: { headerShown: false },
            render: homeRender,
        };
        const makeModalDescriptor = (title: string) => ({
            route: modalRoute,
            navigation: fakeNav,
            options: { presentation: 'modal' as const, title },
            render: modalRender,
        });
        const describe = vi.fn();

        const renderStack = (
            routes: readonly (typeof homeRoute | typeof modalRoute)[],
            index: number,
            modalTitle?: string,
        ) => (
            <BaseNavigationContainer theme={DefaultTheme}>
                <PreventRemoveProvider>
                <WebRouteModalStackView
                    state={{
                        key: 'stack-1',
                        type: 'stack',
                        stale: false,
                        routeNames: ['home', 'picker'],
                        preloadedRoutes: [],
                        routes: [...routes],
                        index,
                    } as React.ComponentProps<typeof WebRouteModalStackView>['state']}
                    navigation={fakeNav}
                    descriptors={(modalTitle
                        ? { [homeRoute.key]: homeDescriptor, [modalRoute.key]: makeModalDescriptor(modalTitle) }
                        : { [homeRoute.key]: homeDescriptor }) as unknown as React.ComponentProps<typeof WebRouteModalStackView>['descriptors']}
                    describe={describe as unknown as React.ComponentProps<typeof WebRouteModalStackView>['describe']}
                />
                </PreventRemoveProvider>
            </BaseNavigationContainer>
        );

        await act(async () => { root.render(renderStack([homeRoute], 0)); });
        expect(homeRender).toHaveBeenCalledTimes(1);

        // Push a modal, update modal options twice, then pop the modal.
        // The underlying page stack routes & descriptor never changed, so Home must not re-render.
        await act(async () => { root.render(renderStack([homeRoute, modalRoute], 1, 'Select machine')); });
        await act(async () => { root.render(renderStack([homeRoute, modalRoute], 1, 'Select machine (2)')); });
        await act(async () => { root.render(renderStack([homeRoute, modalRoute], 1, 'Select machine (3)')); });
        await act(async () => { root.render(renderStack([homeRoute], 0)); });

        expect(homeRender).toHaveBeenCalledTimes(1);
    });
});
