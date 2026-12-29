// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    focusRegisteredWebTranscriptKeyboardViewport,
    registerWebTranscriptKeyboardOwner,
} from './webTranscriptKeyboardOwner';

describe('webTranscriptKeyboardOwner', () => {
    afterEach(() => {
        document.body.replaceChildren();
    });

    it.each([
        ['PageUp', false, 'toward-start'],
        ['ArrowUp', false, 'toward-start'],
        ['Home', false, 'toward-start'],
        [' ', true, 'toward-start'],
        ['PageDown', false, 'toward-end'],
        ['ArrowDown', false, 'toward-end'],
        ['End', false, 'toward-end'],
        [' ', false, 'toward-end'],
        ['Spacebar', false, 'toward-end'],
    ] as const)('classifies %s (shift=%s) as %s before browser movement', (
        key,
        shiftKey,
        expectedDirection,
    ) => {
        const scroller = document.createElement('div');
        document.body.append(scroller);
        const onViewportKeyboardInput = vi.fn();
        const unregister = registerWebTranscriptKeyboardOwner({
            document,
            onViewportKeyboardInput,
            resolveScroller: () => scroller,
        });

        scroller.dispatchEvent(new KeyboardEvent('keydown', {
            bubbles: true,
            key,
            shiftKey,
        }));

        expect(onViewportKeyboardInput).toHaveBeenCalledWith(expectedDirection);
        unregister();
    });

    it.each([
        ['input', () => document.createElement('input')],
        ['textarea', () => document.createElement('textarea')],
        ['select', () => document.createElement('select')],
        ['contenteditable', () => {
            const element = document.createElement('div');
            element.setAttribute('contenteditable', 'true');
            return element;
        }],
        ['textbox', () => {
            const element = document.createElement('div');
            element.setAttribute('role', 'textbox');
            return element;
        }],
        ['dialog', () => {
            // A closed dialog isn't shown, so nothing in it can hold the focus.
            const element = document.createElement('dialog');
            element.open = true;
            return element;
        }],
        ['menu', () => {
            const element = document.createElement('div');
            element.setAttribute('role', 'menu');
            return element;
        }],
        ['listbox', () => {
            const element = document.createElement('div');
            element.setAttribute('role', 'listbox');
            return element;
        }],
        ['combobox', () => {
            const element = document.createElement('div');
            element.setAttribute('role', 'combobox');
            return element;
        }],
    ])('does not claim transcript keyboard scrolling from a %s', (_name, createExcludedElement) => {
        const scroller = document.createElement('div');
        const excludedElement = createExcludedElement();
        scroller.append(excludedElement);
        document.body.append(scroller);
        const onViewportKeyboardInput = vi.fn();
        const unregister = registerWebTranscriptKeyboardOwner({
            document,
            onViewportKeyboardInput,
            resolveScroller: () => scroller,
        });

        excludedElement.dispatchEvent(new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'PageDown',
        }));
        expect(onViewportKeyboardInput).not.toHaveBeenCalled();

        excludedElement.setAttribute('tabindex', '0');
        excludedElement.focus();
        expect(document.activeElement).toBe(excludedElement);
        document.body.dispatchEvent(new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'PageDown',
        }));
        expect(onViewportKeyboardInput).not.toHaveBeenCalled();

        unregister();
    });

    it('leaves Space on a focused transcript button and keeps paging available', () => {
        const scroller = document.createElement('div');
        const button = document.createElement('button');
        button.textContent = 'Copy';
        scroller.append(button);
        document.body.append(scroller);
        const onViewportKeyboardInput = vi.fn();
        const unregister = registerWebTranscriptKeyboardOwner({
            document, onViewportKeyboardInput, resolveScroller: () => scroller,
        });
        try {
            button.focus();
            for (const key of [' ', 'Spacebar']) {
                const press = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key });
                expect(button.dispatchEvent(press)).toBe(true);
            }
            expect(onViewportKeyboardInput).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(button);

            button.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'PageDown' }));
            expect(onViewportKeyboardInput).toHaveBeenCalledExactlyOnceWith('toward-end');
        } finally {
            unregister();
        }
    });

    it('resolves each registered scroller once per press, however deep the pressed element sits', () => {
        // Each retained Session tab registers a transcript; resolving a scroller searches the DOM with computed
        // styles, so a press must not repeat that search for every ancestor of its target.
        const scrollers = [0, 1, 2].map(() => document.createElement('div'));
        document.body.append(...scrollers);
        let target: HTMLElement = scrollers[1]!;
        for (let depth = 0; depth < 20; depth += 1) {
            const child = document.createElement('div');
            target.append(child);
            target = child;
        }
        const calls = [0, 0, 0];
        const inputs = scrollers.map(() => vi.fn());
        const unregisters = scrollers.map((scroller, index) => registerWebTranscriptKeyboardOwner({
            document,
            onViewportKeyboardInput: inputs[index]!,
            resolveScroller: () => { calls[index]! += 1; return scroller; },
        }));

        target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        const perPress = [...calls];
        document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'PageDown' }));

        expect({ perPress, input: inputs.map((input) => input.mock.calls.length) })
            .toEqual({ perPress: [1, 1, 1], input: [0, 1, 0] });
        for (const unregister of unregisters) unregister();
    });

    it('scrolls the transcript that was clicked when the click focuses the pane around it', () => {
        const pane = document.createElement('section');
        pane.tabIndex = -1;
        const control = document.createElement('button');
        const scrollers = [document.createElement('div'), document.createElement('div')];
        pane.append(control, ...scrollers);
        document.body.append(pane);
        const inputs = scrollers.map(() => vi.fn());
        const unregisters = scrollers.map((scroller, index) => registerWebTranscriptKeyboardOwner({
            document,
            onViewportKeyboardInput: inputs[index]!,
            resolveScroller: () => scroller,
        }));

        scrollers[1]!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        pane.focus();
        pane.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'PageUp' }));
        expect(inputs.map((input) => input.mock.calls)).toEqual([[], [['toward-start']]]);
        expect(document.activeElement).toBe(scrollers[1]);

        control.focus();
        control.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ' }));
        expect(inputs[1]).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(control);
        for (const unregister of unregisters) unregister();
    });

    it('returns focus only to the exact mounted, registered transcript scroller', () => {
        const scroller = document.createElement('div');
        const unrelatedScroller = document.createElement('div');
        document.body.append(scroller, unrelatedScroller);
        const unregister = registerWebTranscriptKeyboardOwner({
            document,
            onViewportKeyboardInput: vi.fn(),
            resolveScroller: () => scroller,
        });

        expect(focusRegisteredWebTranscriptKeyboardViewport({
            document,
            scroller: unrelatedScroller,
        })).toBe(false);
        expect(focusRegisteredWebTranscriptKeyboardViewport({ document, scroller })).toBe(true);
        expect(document.activeElement).toBe(scroller);
        expect(scroller.getAttribute('tabindex')).toBe('-1');

        unregister();
    });
});
