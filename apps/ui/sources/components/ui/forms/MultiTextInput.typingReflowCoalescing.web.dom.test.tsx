/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installFormsCommonModuleMocks } from './formsTestHelpers';
import type { TiptapEditorHTMLElement } from '@tiptap/core';
import type { MultiTextInputHandle, MultiTextInputProps } from './MultiTextInput.web';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installFormsCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });

const diagnostics = vi.hoisted(() => vi.fn());
vi.mock('@/utils/system/userInteractionDiagnostics', () => ({ recordLargeTextInputDiagnostic: diagnostics }));

const { MultiTextInput } = await import('./MultiTextInput.web');
const { storage } = await import('@/sync/domains/state/storage');
const initialStorage = storage.getState();

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function installManualAnimationFrames() {
    let nextId = 1;
    const queued = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        const id = nextId++;
        queued.set(id, cb);
        return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
        queued.delete(id);
    });
    return {
        pendingCount: () => queued.size,
        flushAll: async () => {
            await act(async () => {
                while (queued.size > 0) {
                    const batch = [...queued.entries()];
                    queued.clear();
                    for (const [, cb] of batch) cb(performance.now());
                }
            });
        },
    };
}

function spyScrollHeight(host: HTMLElement, initialHeight: number) {
    let currentHeight = initialHeight;
    let reads = 0;
    Object.defineProperty(host, 'scrollHeight', {
        configurable: true,
        get: () => {
            reads += 1;
            return currentHeight;
        },
    });
    return {
        getReads: () => reads,
        resetReads: () => { reads = 0; },
        setHeight: (next: number) => { currentHeight = next; },
    };
}

async function renderInput(props: Partial<MultiTextInputProps> = {}) {
    const ref = React.createRef<MultiTextInputHandle>();
    let current: MultiTextInputProps = { value: '', onChangeText: () => {}, testID: 'input', ...props };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const draw = async () => {
        await act(async () => {
            root!.render(<MultiTextInput {...current} ref={ref} />);
        });
    };
    await draw();
    const host = container.querySelector<HTMLElement>('[data-composer-editor]');
    const input = container.querySelector<HTMLElement>('[data-testid="input"]');
    if (!host || !input) throw new Error('Missing MultiTextInput host or editor');
    return {
        ref,
        host,
        input,
        editor: (input as TiptapEditorHTMLElement).editor!,
        update: async (next: Partial<MultiTextInputProps>) => {
            current = { ...current, ...next };
            await draw();
        },
    };
}

beforeEach(() => {
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect(25, 35, 0, 18) });
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
});

afterEach(async () => {
    await act(async () => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    diagnostics.mockReset();
    storage.setState(initialStorage, true);
});

describe('MultiTextInput.web typing reflow coalescing (A8-a)', () => {
    it('coalesces 10 rapid keystrokes plus controlled value echoes into <= 1 scrollHeight read per animation frame', async () => {
        const raf = installManualAnimationFrames();
        const onContentHeightChange = vi.fn();
        const onChangeText = vi.fn();
        const onSubmitEditing = vi.fn();

        let latestValue = '';
        const ref = React.createRef<MultiTextInputHandle>();
        function ControlledHarness() {
            const [value, setValue] = React.useState('');
            latestValue = value;
            return (
                <MultiTextInput
                    ref={ref}
                    testID="input"
                    value={value}
                    // Mirror AgentInputTextField producing a fresh empty references array per keystroke.
                    references={[]}
                    maxHeight={160}
                    submitBehavior="submit"
                    onSubmitEditing={onSubmitEditing}
                    onContentHeightChange={onContentHeightChange}
                    onChangeText={(next) => {
                        onChangeText(next);
                        setValue(next);
                    }}
                />
            );
        }

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        await act(async () => { root!.render(<ControlledHarness />); });

        const host = container.querySelector<HTMLElement>('[data-composer-editor]')!;
        const input = container.querySelector<HTMLElement>('[data-testid="input"]')!;
        const editor = (input as TiptapEditorHTMLElement).editor!;
        await raf.flushAll();

        const spy = spyScrollHeight(host, 44);
        onContentHeightChange.mockClear();

        // Type 10 characters rapidly within one animation frame.
        const chars = 'abcdefghij';
        for (let i = 0; i < chars.length; i += 1) {
            spy.setHeight(44 + (i + 1) * 4);
            // eslint-disable-next-line no-await-in-loop
            await act(async () => {
                editor.view.dispatch(editor.state.tr.insertText(chars[i]!));
            });
        }

        // Zero synchronous forced layout reflows inside keystrokes or controlled echoes.
        expect(spy.getReads()).toBe(0);
        expect(latestValue).toBe(chars);
        expect(ref.current?.getText()).toBe(chars);
        expect(onChangeText).toHaveBeenLastCalledWith(chars);

        // Single animation frame performs at most 1 scrollHeight read and reports the exact final height.
        await raf.flushAll();
        expect(spy.getReads()).toBeLessThanOrEqual(1);
        expect(onContentHeightChange).toHaveBeenCalledTimes(1);
        expect(onContentHeightChange).toHaveBeenLastCalledWith(84);

        // Instant Enter-to-send still works synchronously with the exact typed text.
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        });
        expect(onSubmitEditing).toHaveBeenCalledOnce();
    });

    it('performs 0 synchronous scrollHeight reads during IME composition and reports committed text once', async () => {
        const raf = installManualAnimationFrames();
        const onContentHeightChange = vi.fn();
        const onChangeText = vi.fn();
        const view = await renderInput({ value: 'hi ', onChangeText, onContentHeightChange });
        await raf.flushAll();

        const spy = spyScrollHeight(view.host, 44);
        onContentHeightChange.mockClear();

        await act(async () => {
            view.input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
            view.editor.view.dispatch(view.editor.state.tr.insertText('n', 4));
            view.editor.view.dispatch(view.editor.state.tr.insertText('i', 5));
        });
        // Parent re-rendering with last confirmed value must not roll composition back or force reflow.
        await view.update({ value: 'hi ' });
        expect(spy.getReads()).toBe(0);
        expect(onChangeText).not.toHaveBeenCalled();
        expect(view.ref.current?.getText()).toBe('hi ni');

        spy.setHeight(64);
        await act(async () => {
            view.editor.view.dispatch(view.editor.state.tr.insertText('你', 4, 6));
            view.input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
            await Promise.resolve();
        });
        expect(spy.getReads()).toBe(0);
        expect(onChangeText.mock.calls).toEqual([['hi 你']]);

        await raf.flushAll();
        expect(spy.getReads()).toBe(1);
        expect(onContentHeightChange).toHaveBeenLastCalledWith(64);
    });

    it('performs 0 scrollHeight reads when onContentHeightChange is omitted, on selection moves, on unrelated re-renders, on ancestor-only ResizeObserver, or when hidden', async () => {
        const raf = installManualAnimationFrames();
        const observers: Array<{ callback: ResizeObserverCallback; elements: Set<Element> }> = [];
        vi.stubGlobal('ResizeObserver', class {
            elements = new Set<Element>();
            constructor(callback: ResizeObserverCallback) { observers.push({ callback, elements: this.elements }); }
            observe(el: Element) { this.elements.add(el); }
            disconnect() { this.elements.clear(); }
        });

        // 1. Omitted onContentHeightChange -> 0 scrollHeight reads across typing, updates, and ResizeObserver.
        const plain = await renderInput({ value: 'hello' });
        const plainSpy = spyScrollHeight(plain.host, 48);
        await act(async () => { plain.editor.view.dispatch(plain.editor.state.tr.insertText('!')); });
        await plain.update({ placeholder: 'Type here' });
        await act(async () => {
            observers
                .filter((o) => o.elements.has(container!))
                .forEach((o) => o.callback([{ target: plain.host } as unknown as ResizeObserverEntry], {} as ResizeObserver));
        });
        await raf.flushAll();
        expect(plainSpy.getReads()).toBe(0);

        await act(async () => root?.unmount());
        container?.remove();
        root = null;
        container = null;
        observers.length = 0;

        // 2. With onContentHeightChange: selection moves, unrelated re-renders, ancestor-only resize, and hidden host -> 0 reads.
        const onContentHeightChange = vi.fn();
        const measured = await renderInput({ value: 'steady prompt', maxHeight: 160, onContentHeightChange });
        await raf.flushAll();
        const spy = spyScrollHeight(measured.host, 54);
        onContentHeightChange.mockClear();

        await act(async () => { measured.ref.current?.setSelection({ start: 2, end: 5 }); });
        for (let i = 0; i < 6; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            await measured.update({
                placeholder: `Hint ${i}`,
                accessibilityLabel: `Composer ${i}`,
                onKeyPress: () => false,
                onFocus: () => {},
            });
        }
        const onCaret = vi.fn();
        const unsubscribeCaret = measured.ref.current!.subscribeCaretRect(onCaret);
        await act(async () => {
            observers
                .filter((o) => o.elements.has(container!))
                .forEach((o) => o.callback([{ target: container! } as unknown as ResizeObserverEntry], {} as ResizeObserver));
        });
        await raf.flushAll();
        expect(spy.getReads()).toBe(0);
        expect(onCaret).toHaveBeenCalledTimes(1);
        unsubscribeCaret();

        // Hidden retained pane -> 0 reads even when value changes.
        Object.defineProperty(measured.host, 'checkVisibility', { configurable: true, value: () => false });
        await measured.update({ value: 'changed while hidden' });
        await raf.flushAll();
        expect(spy.getReads()).toBe(0);

        // Visible again + layout prop change -> 1 coalesced read on rAF.
        Object.defineProperty(measured.host, 'checkVisibility', { configurable: true, value: () => true });
        spy.setHeight(96);
        await measured.update({ paddingTop: 14 });
        expect(spy.getReads()).toBe(0);
        await raf.flushAll();
        expect(spy.getReads()).toBe(1);
        expect(onContentHeightChange).toHaveBeenLastCalledWith(96);
    });
});
