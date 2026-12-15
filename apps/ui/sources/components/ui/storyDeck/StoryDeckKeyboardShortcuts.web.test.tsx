import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

type FakeKeyboardEvent = KeyboardEvent & Readonly<{
    key: string;
    defaultPrevented: boolean;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    isComposing?: boolean;
    target?: unknown;
}>;

function createFakeKeyboardEvent(input: Readonly<{
    key: string;
    isComposing?: boolean;
    target?: unknown;
}>): FakeKeyboardEvent {
    return {
        key: input.key,
        defaultPrevented: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        isComposing: input.isComposing === true,
        target: input.target,
        preventDefault: vi.fn(),
    } as unknown as FakeKeyboardEvent;
}

function installFakeWindow(): {
    dispatch: (event: FakeKeyboardEvent) => void;
} {
    let keydownListener: ((event: FakeKeyboardEvent) => void) | null = null;
    vi.stubGlobal('window', {
        addEventListener: (type: string, listener: (event: FakeKeyboardEvent) => void) => {
            if (type === 'keydown') keydownListener = listener;
        },
        removeEventListener: (type: string, listener: (event: FakeKeyboardEvent) => void) => {
            if (type === 'keydown' && keydownListener === listener) keydownListener = null;
        },
    });
    return {
        dispatch: (event) => keydownListener?.(event),
    };
}

describe('StoryDeckKeyboardShortcuts (web)', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('advances with navigation keys when focus is outside editable surfaces', async () => {
        const { StoryDeckKeyboardShortcuts } = await import('./StoryDeckKeyboardShortcuts.web');
        const onAdvance = vi.fn();
        const fakeWindow = installFakeWindow();

        let tree: renderer.ReactTestRenderer | null = null;
        act(() => {
            tree = renderer.create(<StoryDeckKeyboardShortcuts onAdvance={onAdvance} />);
        });

        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowRight' }));

        expect(onAdvance).toHaveBeenCalledTimes(1);

        act(() => {
            tree?.unmount();
        });
    });

    it('does not advance from text inputs', async () => {
        const { StoryDeckKeyboardShortcuts } = await import('./StoryDeckKeyboardShortcuts.web');
        const onAdvance = vi.fn();
        const fakeWindow = installFakeWindow();
        const input = { tagName: 'INPUT' };

        let tree: renderer.ReactTestRenderer | null = null;
        act(() => {
            tree = renderer.create(<StoryDeckKeyboardShortcuts onAdvance={onAdvance} />);
        });

        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'Enter', target: input }));

        expect(onAdvance).not.toHaveBeenCalled();

        act(() => {
            tree?.unmount();
        });
    });

    it('does not advance from inside a code editor, whose typing target is a textbox rather than a field', async () => {
        const { JSDOM } = await import('jsdom');
        const { StoryDeckKeyboardShortcuts } = await import('./StoryDeckKeyboardShortcuts.web');
        const onAdvance = vi.fn();
        const fakeWindow = installFakeWindow();
        // Monaco on Chromium types through EditContext: its focus target is a plain div with role="textbox".
        const line = new JSDOM('<div role="textbox" tabindex="0"><span>select 1</span></div>').window.document.querySelector('span');

        let tree: renderer.ReactTestRenderer | null = null;
        act(() => {
            tree = renderer.create(<StoryDeckKeyboardShortcuts onAdvance={onAdvance} />);
        });

        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'Enter', target: line }));

        expect(onAdvance).not.toHaveBeenCalled();

        act(() => {
            tree?.unmount();
        });
    });

    it('does not advance while text composition owns the key event', async () => {
        const { StoryDeckKeyboardShortcuts } = await import('./StoryDeckKeyboardShortcuts.web');
        const onAdvance = vi.fn();
        const fakeWindow = installFakeWindow();

        let tree: renderer.ReactTestRenderer | null = null;
        act(() => {
            tree = renderer.create(<StoryDeckKeyboardShortcuts onAdvance={onAdvance} />);
        });

        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowRight', isComposing: true }));

        expect(onAdvance).not.toHaveBeenCalled();

        act(() => {
            tree?.unmount();
        });
    });

    it('leaves the keys alone while another dialog is in front of the deck', async () => {
        const { StoryDeckKeyboardShortcuts } = await import('./StoryDeckKeyboardShortcuts.web');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const onAdvance = vi.fn();
        const onBack = vi.fn();
        const fakeWindow = installFakeWindow();
        const deck = (inFront: boolean) => (
            <PluginSurfaceFocusEligibilityProvider active={inFront}>
                <StoryDeckKeyboardShortcuts onAdvance={onAdvance} onBack={onBack} />
            </PluginSurfaceFocusEligibilityProvider>
        );

        let tree: renderer.ReactTestRenderer | null = null;
        act(() => { tree = renderer.create(deck(false)); });
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowRight' }));
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowLeft' }));
        expect(onAdvance).not.toHaveBeenCalled();
        expect(onBack).not.toHaveBeenCalled();

        act(() => { tree!.update(deck(true)); });
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowRight' }));
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowLeft' }));
        expect(onAdvance).toHaveBeenCalledTimes(1);
        expect(onBack).toHaveBeenCalledTimes(1);

        act(() => { tree?.unmount(); });
    });
});
