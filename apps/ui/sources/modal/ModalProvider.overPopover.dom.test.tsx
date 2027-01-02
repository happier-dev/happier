/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { CustomModalInjectedProps } from './types';
import { installModalComponentCommonModuleMocks } from './components/modalComponentTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installModalComponentCommonModuleMocks({ reactNative: async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    // The package-name RNW request has a Node shim; its absolute entry is the real DOM boundary.
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
}, text: async () => await vi.importActual('@/text') });
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsRealModule } = await import('@/dev/testkit/mocks/radixCjs');
    return await createRadixCjsRealModule();
});
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { KeyboardAvoidingView: View };
});

// Resolve the real component graph during collection, outside behavior-test deadlines.
const { ModalProvider } = await import('./ModalProvider');
const { Modal } = await import('./ModalManager');
const { Popover } = await import('@/components/ui/popover/Popover');
const { InputBrowseButton } = await import('@/components/ui/buttons/InputBrowseButton');
const { PresentationNoticeHost } = await import('@/components/sessions/presentation/PresentationNoticeHost');
const { publishPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');

it('puts a global modal opened from a retained popover above it and delivers pointer events without dismissing its opener', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const receivedPointer = vi.fn();
    const closePopover = vi.fn();
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 180, height: 40, top: 100, left: 100, right: 280, bottom: 140, toJSON: () => ({}),
    });
    function Dialog() {
        return <button data-testid="modal-save" onPointerDown={receivedPointer}>Save</button>;
    }
    function Harness() {
        const anchorRef = React.useRef<HTMLButtonElement>(null);
        return <ModalProvider>
            <button ref={anchorRef}>Gallery</button>
            <Popover open anchorRef={anchorRef} portal={{ web: true }} backdrop={false} onRequestClose={closePopover}>
                {() => <button data-testid="rename" onClick={() => Modal.show({ component: Dialog })}>Rename</button>}
            </Popover>
        </ModalProvider>;
    }
    try {
        await act(async () => root.render(<Harness />));
        await vi.waitFor(() => expect(document.querySelector('[data-testid="rename"]')).not.toBeNull());
        await act(async () => document.querySelector('[data-testid="rename"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
        const rename = document.querySelector<HTMLElement>('[data-testid="rename"]')!;
        const popover = rename.closest<HTMLElement>('[id^="popover-"]')!;
        expect(dialog).not.toBeNull();
        expect(popover).not.toBeNull();
        expect(Number(window.getComputedStyle(dialog).zIndex)).toBeGreaterThan(Number(window.getComputedStyle(popover).zIndex));
        const save = document.querySelector('[data-testid="modal-save"]')!;
        await act(async () => save.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
        expect(receivedPointer).toHaveBeenCalledOnce();
        expect(closePopover).not.toHaveBeenCalled();
        await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        await vi.waitFor(() => expect(document.querySelector('[data-testid="modal-save"]')).toBeNull());
        expect(closePopover).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
});

it.each([false, true])('completes a stationary browse press through a popover move and cancels a drag (drag: %s)', async (drag) => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 180, 40));
    const { Dimensions } = await import('react-native');
    const viewport = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    function FolderDialog() {
        return <span data-testid="folder-dialog">Folders</span>;
    }
    function Harness({ anchorTop }: { anchorTop: number }) {
        return <ModalProvider>
            <Popover
                open
                anchor={{ kind: 'rect', rect: { left: 100, top: anchorTop, width: 180, height: 40 } }}
                placement="bottom"
                portal={{ web: { target: 'body' } }}
                backdrop={false}
                onRequestClose={() => {}}
            >
                {() => <InputBrowseButton testID="browse-folders" accessibilityLabel="Browse folders"
                    onPress={() => { Modal.show({ component: FolderDialog }); }} />}
            </Popover>
        </ModalProvider>;
    }
    const pointer = (type: string, y: number) => Object.assign(
        new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 120, clientY: y }),
        { pointerId: 1, pointerType: 'mouse', isPrimary: true },
    );
    try {
        await act(async () => root.render(<Harness anchorTop={100} />));
        const browse = document.querySelector<HTMLElement>('[data-testid="browse-folders"]')!;
        const panel = browse.closest<HTMLElement>('[id^="popover-"]')!;
        const firstTop = Number.parseFloat(panel.style.top);
        expect(firstTop).toBeGreaterThan(100);

        // jsdom delegates layout and pointer capture to this platform boundary.
        // An uncaptured release after the picker moves has a different hit target.
        let captured = false;
        Object.assign(browse, {
            getBoundingClientRect: () => new DOMRect(100, Number.parseFloat(panel.style.top), 36, 36),
            setPointerCapture: () => { captured = true; },
            hasPointerCapture: () => captured,
            releasePointerCapture: () => { captured = false; },
        });
        await act(async () => browse.dispatchEvent(pointer('pointerdown', firstTop + 18)));
        await act(async () => root.render(<Harness anchorTop={180} />));
        expect(Number.parseFloat(panel.style.top)).toBe(firstTop + 80);
        await act(async () => {
            if (drag) (captured ? browse : panel).dispatchEvent(pointer('pointermove', firstTop + 70));
            const clickTarget = captured ? browse : panel;
            const y = firstTop + (drag ? 70 : 18);
            clickTarget.dispatchEvent(pointer('pointerup', y));
            captured = false;
            clickTarget.dispatchEvent(pointer('click', y));
        });

        const dialog = document.querySelector('[data-testid="folder-dialog"]');
        if (drag) expect(dialog).toBeNull();
        else expect(dialog).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        viewport.mockRestore();
        container.remove();
    }
});

it('puts a body-level menu opened from inside a modal above that modal', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 180, height: 40, top: 100, left: 100, right: 280, bottom: 140, toJSON: () => ({}),
    });
    function Dialog() {
        const anchorRef = React.useRef<HTMLButtonElement>(null);
        return <>
            <button ref={anchorRef}>All registries</button>
            <Popover open anchorRef={anchorRef} portal={{ web: { target: 'body' } }} onRequestClose={() => {}}>
                {() => <button data-testid="menu-action">Manage registries</button>}
            </Popover>
        </>;
    }
    try {
        await act(async () => root.render(<ModalProvider><span /></ModalProvider>));
        await act(async () => { Modal.show({ component: Dialog }); });
        await vi.waitFor(() => expect(document.querySelector('[data-testid="menu-action"]')).not.toBeNull());
        const action = document.querySelector<HTMLElement>('[data-testid="menu-action"]')!;
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
        const popover = action.closest<HTMLElement>('[id^="popover-"]')!;
        expect(popover).not.toBeNull();
        expect(dialog.contains(popover)).toBe(false);
        expect(Number(window.getComputedStyle(popover).zIndex)).toBeGreaterThan(Number(window.getComputedStyle(dialog).zIndex));
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
});

it('keeps a notice and its Undo above an open modal', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    function Dialog() {
        return <button>Name</button>;
    }
    try {
        await act(async () => root.render(<ModalProvider><PresentationNoticeHost /></ModalProvider>));
        await act(async () => { Modal.show({ component: Dialog }); });
        await act(async () => {
            publishPresentationNotice({ key: 'layer-test', message: 'Renamed', severity: 'info', undo: { label: 'Undo', run: () => {} } });
        });
        const undo = document.querySelector<HTMLElement>('[data-testid="current-session-presentation-notice-undo"]')!;
        const noticeStack = undo.closest<HTMLElement>('[data-testid="presentation-notice-stack"]')!;
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
        expect(Number(window.getComputedStyle(noticeStack).zIndex)).toBeGreaterThan(Number(window.getComputedStyle(dialog).zIndex));
        await act(async () => { retirePresentationNotice('layer-test'); });
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it.each(['escape', 'confirm', 'remove'] as const)('restores focus after %s in an imperative modal', async (dismissal) => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    function Harness() {
        const [hasOpener, setHasOpener] = React.useState(true);
        const showDialog = () => {
            function Dialog({ onClose }: CustomModalInjectedProps) {
                return <input autoFocus aria-label="Destination" onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    if (dismissal === 'remove') setHasOpener(false);
                    onClose();
                }} />;
            }
            Modal.show({ component: Dialog });
        };
        return <ModalProvider>
            <div tabIndex={0} role="region" aria-label="Actions list">
                {hasOpener && <button onClick={showDialog}>Choose destination</button>}
                <button>Remaining action</button>
            </div>
        </ModalProvider>;
    }

    try {
        await act(async () => root.render(<Harness />));
        const region = container.querySelector<HTMLElement>('[role="region"]')!;
        const opener = region.querySelector<HTMLButtonElement>('button')!;
        await act(async () => { opener.focus(); opener.click(); });
        const input = document.querySelector<HTMLInputElement>('input[aria-label="Destination"]')!;
        expect(input).not.toBeNull();
        expect(document.activeElement).toBe(input);
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', {
                key: dismissal === 'escape' ? 'Escape' : 'Enter', bubbles: true, cancelable: true,
            }));
        });
        await vi.waitFor(() => expect(document.querySelector('input[aria-label="Destination"]')).toBeNull());
        expect(opener.isConnected).toBe(dismissal !== 'remove');
        expect(document.activeElement).toBe(dismissal === 'remove' ? region : opener);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
