/**
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { installModalComponentCommonModuleMocks } from './modalComponentTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installModalComponentCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        const nativeWeb = await vi.importActual<typeof import('react-native-web')>('react-native-web');
        return createReactNativeWebMock({
            Platform: {
                OS: 'web',
                select: <T,>(values: { web?: T; default?: T }) => values.web ?? values.default,
            },
            // Real RNW preserves dataSet card boundaries, including clicks inside nested sheets.
            View: nativeWeb.View,
            // The scrim's Animated host is that same View; the stub's string host hands jsdom a style array.
            Animated: { View: nativeWeb.View },
        });
    },
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub, createUseLocalSettingMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useLocalSetting: createUseLocalSettingMock(),
    });
});

// The modal receives default persisted appearance settings in this browser-only fixture.
vi.mock('@/sync/domains/state/storageStore', async () => {
    const { createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
    const storage = createStorageStoreMock({});
    return { storage, getStorage: () => storage, useStorage: storage };
});

vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsRealModule } = await import('@/dev/testkit/mocks/radixCjs');
    return await createRadixCjsRealModule();
});

vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) => (
        React.createElement('div', props, props.children)
    ),
}));

// Prepare the real modal graph after its SDK boundaries, outside the behavioral budget.
const { BaseModal } = await import('./BaseModal');
const { dispatchBrowserBackToLayerStack, hasBrowserBackLayer } = await import('@/keyboard/escape');
const { bindWorkspaceBrowserHistory, createWorkspaceBrowserTransport } = await import('@/components/appShell/workspace/workspaceBrowserTransport');
const { PopoverScrollSourceProvider, usePopoverScrollSourceRef } = await import('@/components/ui/popover/PopoverScrollSource');

describe('BaseModal (web focus)', () => {
    it('keeps Escape, focus containment, and thumbnail focus return when the stage owns motion', async () => {
        const trigger = document.createElement('button');
        document.body.appendChild(trigger);
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const close = vi.fn();
        try {
            trigger.focus();
            await act(async () => root.render(<BaseModal visible motion="none" placement="fullscreen" showBackdrop={false}
                focusReturnRef={{ current: trigger }} onClose={close}><button>Photo</button></BaseModal>));
            expect(document.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true);
            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });
            expect(close).toHaveBeenCalledOnce();
            await act(async () => root.unmount());
            expect(document.activeElement).toBe(trigger);
        } finally {
            await act(async () => root.unmount());
            trigger.remove(); container.remove();
        }
    });
    it('stays open when the finger whose long press opened it lifts, and closes on the next tap beside it', async () => {
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const close = vi.fn();
        try {
            await act(async () => root.render(<BaseModal visible placement="bottom" motion="none" showBackdrop={false} onClose={close}>
                <button>Reactions</button></BaseModal>));
            const shell = document.querySelector<HTMLElement>('[role="dialog"]')!;
            // The browser sends the lifted finger's click to what is under it now: this dialog, which never saw the press.
            await act(async () => { shell.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
            expect(close).not.toHaveBeenCalled();
            await act(async () => {
                shell.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
                shell.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
            });
            expect(close).toHaveBeenCalledOnce();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
    it('steps back on Escape when the sheet pushed a view inside itself, without closing it', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const close = vi.fn();
        const back = vi.fn();
        try {
            await act(async () => root.render(<BaseModal visible placement="bottom" onClose={close} onBack={back}>
                <button>Direct</button></BaseModal>));
            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });
            expect(back).toHaveBeenCalledOnce();
            expect(close).not.toHaveBeenCalled();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it.each([true, false])('dismisses the phone sheet before browser Back leaves its page (workspace bound: %s, QB79)', async (bound) => {
        const originalHref = window.location.href;
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        let nextId = 0;
        const accept = vi.fn(() => true);
        const transport = createWorkspaceBrowserTransport({
            history: window.history,
            getHref: () => window.location.pathname,
            accept,
            mirror: () => {},
            createId: () => `qb79:${++nextId}`,
        });
        const unbind = bindWorkspaceBrowserHistory({ ...(bound ? transport : {}), hasBrowserBackLayer, dispatchBrowserBackToLayerStack });
        function Page() {
            const [open, setOpen] = React.useState(false);
            return <>
                <button onClick={() => setOpen(true)}>Filters</button>
                <BaseModal visible={open} placement="bottom" motion="none" onClose={() => setOpen(false)}>
                    <button>Open issues only</button>
                </BaseModal>
            </>;
        }
        try {
            transport.enterHref('/before-filters', true);
            transport.enterHref('/with-filters', false);
            await act(async () => root.render(<Page />));
            const opener = container.querySelector('button')!;
            await act(async () => { opener.focus(); opener.click(); });
            expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Open issues only');
            window.history.back();
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(document.querySelector('[role="dialog"]')).toBeNull();
            });
            expect(window.location.pathname).toBe('/with-filters');
            expect(document.activeElement).toBe(opener);
            expect(accept).not.toHaveBeenCalled();

            window.history.back();
            await vi.waitFor(() => expect(window.location.pathname).toBe('/before-filters'));
            if (bound) expect(accept).toHaveBeenCalledWith('/before-filters');
            expect(window.location.pathname).toBe('/before-filters');
        } finally {
            await act(async () => root.unmount());
            unbind();
            window.history.replaceState(null, '', originalHref);
            container.remove();
        }
    });

    it.each(['back', 'control'] as const)('closes a nested sheet by %s without leaving a stray browser entry', async (method) => {
        const originalHref = window.location.href;
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const unbind = bindWorkspaceBrowserHistory({ hasBrowserBackLayer, dispatchBrowserBackToLayerStack });
        function Page() {
            const [outer, setOuter] = React.useState(false);
            const [inner, setInner] = React.useState(false);
            return <>
                <button onClick={() => setOuter(true)}>Open modal</button>
                <BaseModal visible={outer} motion="none" onClose={() => setOuter(false)}>
                    <button data-testid="inner-opener" onClick={() => setInner(true)}>Filters</button>
                    <BaseModal visible={inner} placement="bottom" motion="none" onClose={() => setInner(false)}>
                        <button data-testid="inner-close" onClick={() => setInner(false)}>Close filters</button>
                    </BaseModal>
                </BaseModal>
            </>;
        }
        try {
            window.history.replaceState({ id: 'nested-before' }, '', '/before-nested');
            window.history.pushState({ id: 'nested-page' }, '', '/nested');
            await act(async () => root.render(<Page />));
            await act(async () => { container.querySelector('button')!.focus(); container.querySelector('button')!.click(); });
            const opener = document.querySelector<HTMLButtonElement>('[data-testid="inner-opener"]')!;
            await act(async () => { opener.focus(); opener.click(); });
            expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
            if (method === 'back') window.history.back();
            else await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="inner-close"]')!.click());
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
            });
            expect(document.activeElement).toBe(opener);
            expect(window.location.pathname).toBe('/nested');
            window.history.back();
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(document.querySelector('[role="dialog"]')).toBeNull();
            });
            expect(window.location.pathname).toBe('/nested');
            window.history.back();
            await vi.waitFor(() => expect(window.location.pathname).toBe('/before-nested'));
        } finally {
            await act(async () => root.unmount());
            unbind();
            window.history.replaceState(null, '', originalHref);
            container.remove();
        }
    });

    it('returns focus to the pre-open trigger when its portal dialog unmounts', async () => {
        const backgroundButton = document.createElement('button');
        backgroundButton.textContent = 'Background';
        document.body.appendChild(backgroundButton);

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        try {
            backgroundButton.focus();
            await act(async () => {
                root.render(
                    <BaseModal visible closeOnBackdrop={false}>
                        <button data-testid="dialog-action">Action</button>
                    </BaseModal>,
                );
            });

            expect(document.activeElement).toBe(document.querySelector('[role="dialog"]'));

            await act(async () => {
                root.unmount();
            });

            expect(document.activeElement).toBe(backgroundButton);
        } finally {
            await act(async () => { root.unmount(); });
            container.remove();
            backgroundButton.remove();
        }
    });

    it('keeps Tab and Shift+Tab focus traversal inside the active dialog', async () => {
        const backgroundButton = document.createElement('button');
        backgroundButton.textContent = 'Background';
        document.body.appendChild(backgroundButton);

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        try {
            backgroundButton.focus();
            await act(async () => {
                root.render(
                    <BaseModal visible closeOnBackdrop={false}>
                        <button data-testid="first-dialog-action">First</button>
                        <button data-testid="last-dialog-action">Last</button>
                    </BaseModal>,
                );
            });

            const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
            const firstAction = document.querySelector<HTMLButtonElement>('[data-testid="first-dialog-action"]');
            const lastAction = document.querySelector<HTMLButtonElement>('[data-testid="last-dialog-action"]');
            expect(dialog).not.toBeNull();
            expect(firstAction).not.toBeNull();
            expect(lastAction).not.toBeNull();
            expect(dialog?.contains(document.activeElement)).toBe(true);

            lastAction?.focus();
            document.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Tab',
                bubbles: true,
                cancelable: true,
            }));
            expect(document.activeElement).toBe(firstAction);

            firstAction?.focus();
            document.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Tab',
                shiftKey: true,
                bubbles: true,
                cancelable: true,
            }));
            expect(document.activeElement).toBe(lastAction);
        } finally {
            await act(async () => {
                root.unmount();
            });
            container.remove();
            backgroundButton.remove();
        }
    });
    // L77: a modal opened from a scrolling page is not scrolled by that page. A list inside it follows the modal's
    // own scroller (overlay host) or, when its content owns the scrolling, none - never the page behind.
    it.each([
        ['overlay', 'dialog'],
        ['body', null],
    ] as const)('replaces the page scroll source for its content with the %s scroller', async (scrollHost, expected) => {
        const pageScroller = { page: true };
        let seen: React.RefObject<unknown> | null | undefined;
        function SourceProbe() { seen = usePopoverScrollSourceRef(); return null; }
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => {
                root.render(
                    <PopoverScrollSourceProvider scrollSourceRef={{ current: pageScroller }}>
                        <BaseModal visible closeOnBackdrop={false} scrollHost={scrollHost} placement="bottom">
                            <SourceProbe />
                        </BaseModal>
                    </PopoverScrollSourceProvider>,
                );
            });
            const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
            expect(dialog).not.toBeNull();
            expect(seen?.current ?? null).toBe(expected === 'dialog' ? dialog : null);
        } finally {
            await act(async () => { root.unmount(); });
            container.remove();
        }
    });
});
