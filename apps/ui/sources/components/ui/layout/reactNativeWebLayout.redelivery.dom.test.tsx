// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * react-native-web's `onLayout` owner (`useElementLayout`, patched in patches/react-native-web@0.21.2.patch).
 * A retained pane revealed again (React reconnects its layout effects, so the shared ResizeObserver observes
 * every View again) gets an initial observation for each View. React Native reports onLayout only when the
 * layout changes, so a View whose box is the same as its last report must not report it again.
 */
const observerCallbacks: ResizeObserverCallback[] = [];
const observed = new Set<Element>();
class TestResizeObserver implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) { observerCallbacks.push(callback); }
    disconnect(): void { observed.clear(); }
    observe(target: Element): void { observed.add(target); }
    unobserve(target: Element): void { observed.delete(target); }
}
vi.stubGlobal('ResizeObserver', TestResizeObserver);

const { View } = await import('react-native-web');

function deliver(targets: readonly Element[]): void {
    const entries = targets.map(target => ({ target }) as unknown as ResizeObserverEntry);
    for (const callback of observerCallbacks) callback(entries, {} as ResizeObserver);
}
function setBox(node: Element, width: number, height: number): void {
    Object.defineProperty(node, 'offsetWidth', { configurable: true, get: () => width });
    Object.defineProperty(node, 'offsetHeight', { configurable: true, get: () => height });
}

describe('react-native-web onLayout after a reveal', () => {
    let container: HTMLDivElement;
    let root: Root;
    beforeEach(() => {
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });
    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.useRealTimers();
    });

    it('reports a View again only when its box changed since its last report', () => {
        const reports: string[] = [];
        act(() => root.render(<View>{[0, 1, 2].map(index => <View key={index} testID={`v-${index}`}
            onLayout={event => reports.push(`${index}:${event.nativeEvent.layout.width}`)} />)}</View>));
        const targets = [...observed].filter(node => (node as HTMLElement).dataset.testid?.startsWith('v-'));
        for (const node of targets) setBox(node, 100, 20);
        act(() => { deliver(targets); vi.runOnlyPendingTimers(); });
        const first = [...reports];
        reports.length = 0;

        // The pane is shown again: every View is re-observed with the box it already reported.
        act(() => { deliver(targets); vi.runOnlyPendingTimers(); });
        const unchanged = [...reports];
        reports.length = 0;
        setBox(targets[1]!, 140, 20);
        act(() => { deliver(targets); vi.runOnlyPendingTimers(); });

        expect({ first, unchanged, changed: reports }).toEqual({ first: ['0:100', '1:100', '2:100'], unchanged: [], changed: ['1:140'] });
    });
});
