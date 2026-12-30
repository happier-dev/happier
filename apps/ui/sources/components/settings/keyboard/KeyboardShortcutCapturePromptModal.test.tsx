import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { JSDOM } from 'jsdom';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.unmock('@/modal');
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsModuleMock();
});
vi.mock('@/modal/components/card/ModalCardFrame', () => ({
    ModalCardFrame: ({ children, footer }: { children?: React.ReactNode; footer?: React.ReactNode }) =>
        React.createElement('ModalCardFrame', null, children, footer),
}));

// Load the real runtime during collection rather than inside the behavior deadline.
await import('@/keyboard/KeyboardShortcutProvider');
await import('./KeyboardShortcutCapturePromptModal');

describe('KeyboardShortcutCapturePromptModal', () => {
    it('suppresses command dispatch while recording, then resumes when the capture dialog unmounts', async () => {
        const { KeyboardShortcutProvider, useKeyboardShortcutContextSnapshot } = await import('@/keyboard/KeyboardShortcutProvider');
        type Snapshot = ReturnType<typeof useKeyboardShortcutContextSnapshot>;
        const { KeyboardShortcutCapturePromptModal } = await import('./KeyboardShortcutCapturePromptModal');
        const dom = new JSDOM('<main></main>');
        vi.stubGlobal('window', dom.window);
        vi.stubGlobal('document', dom.window.document);
        vi.stubGlobal('navigator', { platform: 'MacIntel' });
        const run = vi.fn(() => true);
        let keyboardContext: Snapshot | undefined;
        function Caller() { keyboardContext = useKeyboardShortcutContextSnapshot(); return null; }
        const element = (recording: boolean) => <>
            <KeyboardShortcutProvider handlers={{ 'commandPalette.open': run }}><Caller /></KeyboardShortcutProvider>
            {recording ? <KeyboardShortcutCapturePromptModal title="Search by key" platform="macos" keyboardContext={keyboardContext} onResolve={vi.fn()} onClose={vi.fn()} /> : null}
        </>;
        const screen = await renderScreen(element(false));
        const press = () => dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true }));
        try {
            act(() => { press(); });
            expect(run).toHaveBeenCalledTimes(1);
            await screen.update(element(true));
            act(() => { press(); });
            expect(run).toHaveBeenCalledTimes(1);
            await screen.update(element(false));
            act(() => { press(); });
            expect(run).toHaveBeenCalledTimes(2);
        } finally {
            await screen.unmount();
            vi.unstubAllGlobals();
            dom.window.close();
        }
    });
    it.each(['normal', 'host removal'] as const)('resumes desktop capture after %s', async mode => {
        const { Modal, ModalProvider } = await import('@/modal');
        const { showKeyboardShortcutCapturePrompt } = await import('./showKeyboardShortcutCapturePrompt');
        const { recordDesktopCaptureShortcut } = await import('../desktop/desktopCapturePreferenceBinding');
        const phases: unknown[] = [];
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args: Record<string, unknown>) => {
            if (command === 'desktop_capture_shortcut_editing') phases.push(args.editing);
        } });
        const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
        try {
            let result: Promise<string | null> | undefined;
            await act(async () => {
                result = recordDesktopCaptureShortcut(() => showKeyboardShortcutCapturePrompt({ title: 'Set shortcut', platform: 'macos' }));
            });
            await vi.waitFor(() => expect(screen.findByTestId('keyboard-shortcut-capture-cancel')).toBeTruthy());
            if (mode === 'host removal') await act(async () => { Modal.hideAll(); });
            else await screen.pressByTestIdAsync('keyboard-shortcut-capture-cancel');
            await vi.waitFor(() => expect(phases).toEqual([true, false]));
            await expect(result).resolves.toBeNull();
        } finally {
            await screen.unmount();
            vi.unstubAllGlobals();
        }
    });

    it('names the current shortcut the way the list does and still saves the binding', async () => {
        const { KeyboardShortcutCapturePromptModal } = await import('./KeyboardShortcutCapturePromptModal');
        const onResolve = vi.fn();
        const screen = await renderScreen(<KeyboardShortcutCapturePromptModal title="Set shortcut" platform="linux"
            defaultValue="Mod+K" onResolve={onResolve} onClose={vi.fn()} />);
        expect(screen.findByTestId('keyboard-shortcut-capture-input')?.props.value).toBe('Ctrl+K');
        await screen.pressByTestIdAsync('keyboard-shortcut-capture-confirm');
        expect(onResolve).toHaveBeenCalledWith('Mod+K');
    });

    it('cancels Escape without binding it', async () => {
        const { KeyboardShortcutCapturePromptModal } = await import('./KeyboardShortcutCapturePromptModal');
        const onResolve = vi.fn();
        const onClose = vi.fn();
        const screen = await renderScreen(<KeyboardShortcutCapturePromptModal title="Set shortcut" platform="macos"
            onResolve={onResolve} onClose={onClose} />);
        act(() => screen.findByTestId('keyboard-shortcut-capture-input')?.props.onKeyDown({
            key: 'Escape', code: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn(),
        }));
        expect(onResolve).toHaveBeenCalledWith(null);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('cancels when the desktop window loses focus', async () => {
        const { KeyboardShortcutCapturePromptModal } = await import('./KeyboardShortcutCapturePromptModal');
        const browserWindow = new EventTarget();
        vi.stubGlobal('window', browserWindow);
        try {
            const onResolve = vi.fn();
            const onClose = vi.fn();
            await renderScreen(<KeyboardShortcutCapturePromptModal title="Set shortcut" platform="macos"
                onResolve={onResolve} onClose={onClose} />);
            act(() => { browserWindow.dispatchEvent(new Event('blur')); });
            expect(onResolve).toHaveBeenCalledWith(null);
            expect(onClose).toHaveBeenCalledTimes(1);
        } finally { vi.unstubAllGlobals(); }
    });

    it('captures pressed shortcuts into the input field without submitting the prompt', async () => {
        const { KeyboardShortcutCapturePromptModal } = await import('./KeyboardShortcutCapturePromptModal');
        const onClose = vi.fn();
        const onResolve = vi.fn();
        const preventDefault = vi.fn();
        const stopPropagation = vi.fn();

        const screen = await renderScreen(
            <KeyboardShortcutCapturePromptModal
                title="Set shortcut"
                message="Press a shortcut"
                placeholder="Alt+K"
                defaultValue="Alt+K"
                platform="macos"
                onClose={onClose}
                onResolve={onResolve}
            />,
        );

        const input = screen.findByTestId('keyboard-shortcut-capture-input');
        act(() => {
            input?.props.onKeyDown({
                key: 'h',
                code: 'KeyH',
                metaKey: true,
                preventDefault,
                stopPropagation,
            });
        });

        expect(preventDefault).toHaveBeenCalled();
        expect(stopPropagation).toHaveBeenCalled();
        // The field names the keys as the list does; the binding behind it is what Confirm saves.
        expect(screen.findByTestId('keyboard-shortcut-capture-input')?.props.value).toBe('Cmd+H');
        expect(onResolve).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('keyboard-shortcut-capture-confirm');
        expect(onResolve).toHaveBeenCalledWith('Mod+H');
    });

    it('leaves bare Tab available for focus navigation and keeps the recorded shortcut', async () => {
        const { KeyboardShortcutCapturePromptModal } = await import('./KeyboardShortcutCapturePromptModal');
        const onResolve = vi.fn();
        const screen = await renderScreen(<KeyboardShortcutCapturePromptModal title="Set shortcut" platform="macos"
            onResolve={onResolve} onClose={vi.fn()} />);
        const input = () => screen.findByTestId('keyboard-shortcut-capture-input');
        act(() => input()?.props.onKeyDown({ key: 'h', code: 'KeyH', metaKey: true }));
        expect(input()?.props.value).toBe('Cmd+H');

        const preventDefault = vi.fn();
        const stopPropagation = vi.fn();
        act(() => {
            input()?.props.onKeyPress({ nativeEvent: { key: 'Tab', code: 'Tab' }, preventDefault, stopPropagation });
            input()?.props.onKeyDown({ key: 'Tab', code: 'Tab', preventDefault, stopPropagation });
        });
        expect(preventDefault).not.toHaveBeenCalled();
        expect(stopPropagation).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('keyboard-shortcut-capture-confirm');
        expect(onResolve).toHaveBeenCalledWith('Mod+H');
    });

    it('confirms the captured shortcut when the user presses OK', async () => {
        const { KeyboardShortcutCapturePromptModal } = await import('./KeyboardShortcutCapturePromptModal');
        const onClose = vi.fn();
        const onResolve = vi.fn();

        const screen = await renderScreen(
            <KeyboardShortcutCapturePromptModal
                title="Set shortcut"
                message="Press a shortcut"
                placeholder="Alt+K"
                defaultValue="Alt+K"
                platform="macos"
                onClose={onClose}
                onResolve={onResolve}
            />,
        );

        act(() => {
            screen.findByTestId('keyboard-shortcut-capture-input')?.props.onKeyDown({
                key: 'Tab',
                code: 'Tab',
                shiftKey: true,
                preventDefault: vi.fn(),
                stopPropagation: vi.fn(),
            });
        });
        screen.pressByTestId('keyboard-shortcut-capture-confirm');

        expect(onResolve).toHaveBeenCalledWith('Shift+Tab');
        expect(onClose).toHaveBeenCalled();
    });
});
