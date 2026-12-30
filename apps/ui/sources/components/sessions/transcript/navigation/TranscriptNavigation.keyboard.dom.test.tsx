/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TranscriptNavigationEntryList } from './TranscriptNavigationEntryList';
import { TranscriptNavigationRail } from './TranscriptNavigationRail';
import type { TranscriptNavigationEntry } from './transcriptNavigationTypes';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());

const entries = ['first', 'second', 'third'].map((id, index): TranscriptNavigationEntry => ({
    id,
    sessionId: 'keyboard-session',
    seq: index + 1,
    routeMessageId: `server:${id}`,
    transcriptBlockIndex: null,
    kind: 'user-turn',
    role: 'user',
    label: id,
    promptPreview: id,
    responsePreview: null,
    createdAtMs: null,
    pinned: false,
    pinnedAtMs: null,
    loaded: true,
}));

async function pressKey(target: Element, key: string): Promise<void> {
    await act(async () => {
        const runDefault = target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        // jsdom omits the native button's default keyboard click.
        if (runDefault && key === 'Enter' && target instanceof HTMLButtonElement) target.click();
        target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
    });
}

describe('transcript navigation web keyboard', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    function element(testId: string): HTMLElement {
        const target = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
        if (!target) throw new Error(`Missing navigation element ${testId}`);
        return target;
    }

    it('reveals and focuses the next timeline entry so Enter opens it', async () => {
        const onEntryPress = vi.fn();
        // jsdom provides the real focus/event path but has no layout or scroll-into-view engine.
        vi.stubGlobal('ResizeObserver', class {
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 400, 45));
        await act(async () => root.render(
            <div style={{ height: 45, display: 'flex', flexDirection: 'column' }}>
                <TranscriptNavigationEntryList
                    activeEntryId={null}
                    entries={entries}
                    newestEntryId="third"
                    onEntryPress={onEntryPress}
                    testIDPrefix="nav"
                />
            </div>,
        ));

        const first = element('nav-entry:third');
        const next = element('nav-entry:second');
        const scrollIntoView = vi.fn();
        first.scrollIntoView = () => {};
        next.scrollIntoView = scrollIntoView;
        await act(async () => first.focus());
        expect(document.activeElement).toBe(first);

        await pressKey(first, 'ArrowDown');
        expect(document.activeElement).toBe(next);
        expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

        await pressKey(next, 'Enter');
        expect(onEntryPress.mock.calls).toEqual([[entries[1]]]);
    });

    it('moves one rail marker per ArrowDown and makes one jump per Enter and Space', async () => {
        const onJumpToEntry = vi.fn();
        await act(async () => root.render(
            <TranscriptNavigationRail
                entries={entries}
                onJumpToEntry={onJumpToEntry}
                paneHeightPx={800}
                paneWidthPx={1000}
                reducedMotion
                sessionId="keyboard-session"
                transcriptContentWidthPx={800}
            />,
        ));

        const tabStop = element('transcript-navigation-rail.roving-tabstop');
        expect(tabStop.tabIndex).toBe(0);
        expect(element('transcript-navigation-rail.marker:first').tabIndex).toBe(-1);
        await act(async () => tabStop.focus());
        await pressKey(tabStop, 'ArrowDown');
        await pressKey(tabStop, 'Enter');
        expect(onJumpToEntry.mock.calls.map(([entry]) => entry.id)).toEqual(['second']);
        await pressKey(tabStop, ' ');
        expect(onJumpToEntry.mock.calls.map(([entry]) => entry.id)).toEqual(['second', 'second']);
    });
});
