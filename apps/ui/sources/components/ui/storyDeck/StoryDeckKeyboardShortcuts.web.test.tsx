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
    repeat?: boolean;
    isComposing?: boolean;
    target?: unknown;
}>): FakeKeyboardEvent {
    return {
        key: input.key,
        repeat: input.repeat === true,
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

    it('allows a held navigation key to keep turning a tour', async () => {
        const { StoryDeckKeyboardShortcuts } = await import('./StoryDeckKeyboardShortcuts.web');
        const onAdvance = vi.fn();
        const fakeWindow = installFakeWindow();

        let tree: renderer.ReactTestRenderer | null = null;
        act(() => {
            tree = renderer.create(<StoryDeckKeyboardShortcuts onAdvance={onAdvance} />);
        });

        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowRight' }));
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowRight', repeat: true }));

        expect(onAdvance).toHaveBeenCalledTimes(2);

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

    it.each([
        ['a button', '<button><span>Close</span></button>'],
        ['a tab', '<div role="tab" tabindex="0"><span>List</span></div>'],
    ])('leaves Enter to %s in focus, and still turns with the arrows from there', async (_control, markup) => {
        const { JSDOM } = await import('jsdom');
        const { StoryDeckKeyboardShortcuts } = await import('./StoryDeckKeyboardShortcuts.web');
        const onAdvance = vi.fn();
        const fakeWindow = installFakeWindow();
        const document = new JSDOM(`<main tabindex="-1">${markup}</main>`).window.document;
        const control = document.querySelector('main')!.firstElementChild;

        let tree: renderer.ReactTestRenderer | null = null;
        act(() => { tree = renderer.create(<StoryDeckKeyboardShortcuts onAdvance={onAdvance} />); });

        const enter = createFakeKeyboardEvent({ key: 'Enter', target: control });
        fakeWindow.dispatch(enter);
        expect(onAdvance).not.toHaveBeenCalled();
        // The browser turns this key into the button's click; preventing it would leave the control dead.
        expect(enter.preventDefault).not.toHaveBeenCalled();

        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowRight', target: control }));
        expect(onAdvance).toHaveBeenCalledTimes(1);
        // The dialog itself holds focus as the deck opens: Enter turns the page there.
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'Enter', target: document.querySelector('main') }));
        expect(onAdvance).toHaveBeenCalledTimes(2);

        act(() => { tree?.unmount(); });
    });

    it('presses a host answer once by its own letter, and types that letter in a field', async () => {
        const { StoryDeckKeyboardShortcuts } = await import('./StoryDeckKeyboardShortcuts.web');
        const fix = vi.fn();
        const onAdvance = vi.fn();
        const fakeWindow = installFakeWindow();

        let tree: renderer.ReactTestRenderer | null = null;
        act(() => { tree = renderer.create(<StoryDeckKeyboardShortcuts onAdvance={onAdvance} keys={{ f: fix }} />); });

        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'f', target: { tagName: 'INPUT' } }));
        expect(fix).not.toHaveBeenCalled();
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'f' }));
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'f', repeat: true }));
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'x' }));
        expect(fix).toHaveBeenCalledTimes(1);
        expect(onAdvance).not.toHaveBeenCalled();

        act(() => { tree?.unmount(); });
    });

    it('answers with the arrows where the host gives them an answer', async () => {
        const { StoryDeckKeyboardShortcuts } = await import('./StoryDeckKeyboardShortcuts.web');
        const onAdvance = vi.fn();
        const fix = vi.fn();
        const fakeWindow = installFakeWindow();
        let tree: renderer.ReactTestRenderer | null = null;
        act(() => { tree = renderer.create(<StoryDeckKeyboardShortcuts onAdvance={onAdvance} keys={{ ArrowRight: fix }} />); });

        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowRight' }));
        fakeWindow.dispatch(createFakeKeyboardEvent({ key: 'ArrowRight', repeat: true }));
        expect(fix).toHaveBeenCalledTimes(1);
        expect(onAdvance).not.toHaveBeenCalled();

        act(() => { tree?.unmount(); });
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
