/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { ESCAPE_LAYER_PRIORITIES, EscapeLayerProvider, useEscapeLayer } from './escape';
import { useBrowserKeyboardShortcuts } from '@/components/browser/useBrowserKeyboardShortcuts';
import { selectBrowserToolbarModel } from '@/sync/domains/browser/shell/selectors';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function EscapeLayerProbe(props: Readonly<{ onEscape: (event: unknown) => boolean | void }>) {
    useEscapeLayer({
        enabled: true,
        priority: ESCAPE_LAYER_PRIORITIES.popover,
        allowEditableTarget: true,
        onEscape: props.onEscape,
    });

    return <input data-testid="escape-target" />;
}

describe('useEscapeLayer', () => {
    it('leaves Escape on a live Collection row before closing its pane, while menus still dismiss first', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const closed: string[] = [];
        function Layers({ menu = false }: { menu?: boolean }) {
            useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.overlay + 1, onEscape: () => { closed.push('pane'); } });
            useEscapeLayer({ enabled: menu, priority: ESCAPE_LAYER_PRIORITIES.popover, onEscape: () => { closed.push('menu'); } });
            return <div data-happier-selection-mode="true"><div role="row"><button>Artifact</button></div><button>Toolbar</button></div>;
        }
        try {
            await act(async () => root.render(<Layers />));
            const row = container.querySelector('button')!;
            const received = vi.fn();
            row.addEventListener('keydown', received);
            row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            expect(received).toHaveBeenCalledOnce();
            expect(closed).toEqual([]);
            await act(async () => root.render(<Layers menu />));
            row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            expect(closed).toEqual(['menu']);
            await act(async () => root.render(<Layers />));
            container.querySelectorAll('button')[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            expect(closed).toEqual(['menu', 'pane']);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
    it('yields a claimed native-widget Escape to its target without dismissing or restoring the pane', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const closePane = vi.fn();
        const nativeDismiss = vi.fn();
        const focus = vi.fn();
        function Layers() {
            useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.overlay, allowEditableTarget: true, onEscape: closePane });
            useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.composerSuggestions, allowEditableTarget: true,
                focusReturnRef: { current: { focus } }, onEscape: () => 'defer-to-target' });
            return <input />;
        }
        try {
            await act(async () => root.render(<Layers />));
            const input = container.querySelector('input')!;
            input.addEventListener('keydown', nativeDismiss);
            const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            input.dispatchEvent(event);
            expect(nativeDismiss).toHaveBeenCalledOnce();
            expect(closePane).not.toHaveBeenCalled();
            expect(focus).not.toHaveBeenCalled();
            expect(event.defaultPrevented).toBe(false);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('orders nested layers inside their root, preserving a later unrelated modal above them', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const dismissed: string[] = [];
        function Layer({ name, priority, children }: React.PropsWithChildren<{ name: string; priority: number }>) {
            const layer = useEscapeLayer({ priority, allowEditableTarget: true, onEscape: () => { dismissed.push(name); } });
            return <EscapeLayerProvider layer={layer}>{children}</EscapeLayerProvider>;
        }
        const press = () => container.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        try {
            await act(async () => root.render(<Layer name="sheet" priority={ESCAPE_LAYER_PRIORITIES.modal}>
                <Layer name="menu" priority={ESCAPE_LAYER_PRIORITIES.popover}><input /></Layer>
            </Layer>));
            press();
            expect(dismissed).toEqual(['menu']);
            await act(async () => root.render(<>
                <Layer name="sheet" priority={ESCAPE_LAYER_PRIORITIES.modal}>
                    <Layer name="menu" priority={ESCAPE_LAYER_PRIORITIES.popover}><input /></Layer>
                </Layer>
                <Layer name="new-dialog" priority={ESCAPE_LAYER_PRIORITIES.modal}><input /></Layer>
            </>));
            press();
            expect(dismissed).toEqual(['menu', 'new-dialog']);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('stops a loading browser that has focus before its pane or Session navigation, while popovers still come first', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const handled: string[] = [];
        const pageRef: { current: HTMLDivElement | null } = { current: null };
        function Browser(props: Readonly<{ loading: boolean; popover: boolean }>) {
            useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.focusSessionSurface, onEscape: () => { handled.push('session'); } });
            useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.pane, onEscape: () => { handled.push('pane'); } });
            useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.popover, enabled: props.popover, onEscape: () => { handled.push('popover'); } });
            useBrowserKeyboardShortcuts({
                model: { ...selectBrowserToolbarModel(null), canStop: props.loading },
                containsTarget: (target) => pageRef.current?.contains(target as Node) === true,
                onFocusAddress() {}, onBack() {}, onForward() {}, onReload() {},
                onStop: () => { handled.push('stop'); },
            });
            return <>
                <div ref={pageRef} tabIndex={0} data-testid="page" />
                <div tabIndex={0} data-testid="elsewhere" />
            </>;
        }
        const press = (testId: string) => container.querySelector(`[data-testid="${testId}"]`)!
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        try {
            await act(async () => root.render(<Browser loading popover={false} />));
            press('page');
            expect(handled).toEqual(['stop']);
            // Focus elsewhere: the load is not what this Escape is about.
            press('elsewhere');
            expect(handled).toEqual(['stop', 'pane']);
            await act(async () => root.render(<Browser loading={false} popover={false} />));
            press('page');
            expect(handled).toEqual(['stop', 'pane', 'pane']);
            await act(async () => root.render(<Browser loading popover />));
            press('page');
            expect(handled).toEqual(['stop', 'pane', 'pane', 'popover']);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('handles Escape before older document-capture modal listeners observe it', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const modalDocumentCaptureListener = vi.fn();
        const onEscape = vi.fn(() => true);

        document.addEventListener('keydown', modalDocumentCaptureListener, true);

        try {
            await act(async () => {
                root.render(<EscapeLayerProbe onEscape={onEscape} />);
            });

            const target = container.querySelector('[data-testid="escape-target"]');
            expect(target).toBeInstanceOf(HTMLInputElement);

            const event = new KeyboardEvent('keydown', {
                key: 'Escape',
                bubbles: true,
                cancelable: true,
            });
            target!.dispatchEvent(event);

            expect(onEscape).toHaveBeenCalledTimes(1);
            expect(event.defaultPrevented).toBe(true);
            expect(modalDocumentCaptureListener).not.toHaveBeenCalled();
        } finally {
            document.removeEventListener('keydown', modalDocumentCaptureListener, true);
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });

    it('falls back to document when window does not expose DOM event listeners', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const onEscape = vi.fn(() => true);
        const windowAddEventListener = Object.getOwnPropertyDescriptor(window, 'addEventListener');
        const windowRemoveEventListener = Object.getOwnPropertyDescriptor(window, 'removeEventListener');
        const documentAddEventListener = vi.spyOn(document, 'addEventListener');
        const documentRemoveEventListener = vi.spyOn(document, 'removeEventListener');

        Object.defineProperty(window, 'addEventListener', {
            configurable: true,
            value: undefined,
        });
        Object.defineProperty(window, 'removeEventListener', {
            configurable: true,
            value: undefined,
        });

        try {
            await act(async () => {
                root.render(<EscapeLayerProbe onEscape={onEscape} />);
            });

            expect(documentAddEventListener).toHaveBeenCalledWith('keydown', expect.any(Function), true);
            const target = container.querySelector('[data-testid="escape-target"]');
            expect(target).toBeInstanceOf(HTMLInputElement);
            const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            target!.dispatchEvent(event);
            expect(onEscape).toHaveBeenCalledOnce();
            expect(event.defaultPrevented).toBe(true);

            const registration = documentAddEventListener.mock.calls.find(([type, , capture]) => type === 'keydown' && capture === true);
            expect(registration).toBeDefined();
            await act(async () => { root.render(null); });
            expect(documentRemoveEventListener).toHaveBeenCalledWith('keydown', registration![1], true);
            const afterUnmount = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            document.dispatchEvent(afterUnmount);
            expect(onEscape).toHaveBeenCalledOnce();
            expect(afterUnmount.defaultPrevented).toBe(false);
        } finally {
            if (windowAddEventListener) {
                Object.defineProperty(window, 'addEventListener', windowAddEventListener);
            }
            if (windowRemoveEventListener) {
                Object.defineProperty(window, 'removeEventListener', windowRemoveEventListener);
            }
            documentAddEventListener.mockRestore();
            documentRemoveEventListener.mockRestore();
            await act(async () => {
                root.unmount();
            });
            container.remove();
        }
    });
});
