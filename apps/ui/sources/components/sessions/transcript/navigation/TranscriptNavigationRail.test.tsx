import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { GlassPanel } from '@/components/ui/glass/GlassPanel';
import { TRANSCRIPT_NAVIGATION_RAIL_SOFT_EXIT_MS } from './useTranscriptNavigationRailSoftPresence';
import { TranscriptNavigationRailPreview } from './TranscriptNavigationRailPreview';

import {
    clearTranscriptNavigationVisibilityStore,
    getTranscriptNavigationVisibilityStore,
} from '@/components/sessions/transcript/viewport/visibility/transcriptNavigationVisibilityStore';

import type { TranscriptNavigationEntry } from './transcriptNavigationTypes';
import type { TranscriptNavigationRailEntry } from './TranscriptNavigationRail';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

async function waitForSoftExit() {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(TRANSCRIPT_NAVIGATION_RAIL_SOFT_EXIT_MS);
    });
}

type StyleRecord = Readonly<Record<string, unknown>>;

function entry(overrides: Partial<TranscriptNavigationEntry> & Pick<TranscriptNavigationEntry, 'id' | 'kind' | 'label'>): TranscriptNavigationEntry {
    const { id, kind, label, ...rest } = overrides;
    return {
        createdAtMs: null,
        id,
        kind,
        label,
        loaded: true,
        pinned: false,
        pinnedAtMs: null,
        promptPreview: null,
        responsePreview: null,
        role: 'unknown',
        routeMessageId: null,
        seq: null,
        transcriptBlockIndex: null,
        sessionId: 'session-1',
        ...rest,
    };
}

function buildEntries(count: number): readonly TranscriptNavigationEntry[] {
    return Array.from({ length: count }, (_, index) => entry({
        id: `turn-${index + 1}`,
        kind: 'user-turn',
        label: `Prompt ${index + 1}`,
        promptPreview: `Prompt preview ${index + 1}`,
        role: 'user',
        routeMessageId: `server:message-${index + 1}`,
        seq: index + 1,
    }));
}

function flattenStyle(style: unknown): StyleRecord {
    if (Array.isArray(style)) {
        return style.reduce<StyleRecord>((accumulator, item) => ({
            ...accumulator,
            ...flattenStyle(item),
        }), {});
    }
    if (!style || typeof style !== 'object') return {};
    return style as StyleRecord;
}

function readStyleNumber(style: unknown, key: string): number {
    const value = flattenStyle(style)[key];
    return typeof value === 'number' ? value : Number.NaN;
}

const entries: readonly TranscriptNavigationEntry[] = [
    entry({
        id: 'turn-1',
        kind: 'user-turn',
        label: 'First prompt',
        promptPreview: 'First prompt preview',
        responsePreview: 'First response preview',
        role: 'user',
        routeMessageId: 'server:user-1',
        seq: 10,
    }),
    entry({
        id: 'pin-a',
        kind: 'pinned-assistant',
        label: 'Pinned answer',
        promptPreview: 'Pinned answer preview',
        pinned: true,
        pinnedAtMs: 200,
        role: 'assistant',
        routeMessageId: 'server:assistant-1',
        seq: 11,
    }),
    entry({
        id: 'turn-2',
        kind: 'user-turn',
        label: 'Second prompt',
        promptPreview: 'Second prompt preview',
        role: 'user',
        routeMessageId: 'server:user-2',
        seq: 12,
    }),
];

const RAIL_SESSION_ID = 'session-1';

function baseProps(onJump = vi.fn()) {
    return {
        entries,
        onJumpToEntry: onJump,
        paneHeightPx: 800,
        paneWidthPx: 1000,
        platformOS: 'web' as const,
        sessionId: RAIL_SESSION_ID,
        transcriptContentWidthPx: 800,
    };
}

describe('TranscriptNavigationRail', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        // The rail reads its position from the ONE navigation visibility store,
        // not from a host-published prop, so the store is the test's input.
        getTranscriptNavigationVisibilityStore(RAIL_SESSION_ID).set({
            currentAnchorId: 'turn-1',
            visibleAnchorIds: ['turn-1'],
        });
    });

    afterEach(() => {
        act(() => {
            clearTranscriptNavigationVisibilityStore(RAIL_SESSION_ID);
        });
        vi.useRealTimers();
    });

    it('uses the canonical navigation entry contract for rail activation', () => {
        expectTypeOf<TranscriptNavigationRailEntry>().toEqualTypeOf<TranscriptNavigationEntry>();
    });

    it('renders on wide web and hides on narrow/native or with fewer than two entries', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const wide = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        expect(wide.findByTestId('transcript-navigation-rail')).toBeTruthy();

        const narrow = await renderScreen(
            <TranscriptNavigationRail {...baseProps()} paneWidthPx={700} />,
        );
        expect(narrow.findByTestId('transcript-navigation-rail')).toBeNull();

        const native = await renderScreen(
            <TranscriptNavigationRail {...baseProps()} platformOS="ios" />,
        );
        expect(native.findByTestId('transcript-navigation-rail')).toBeNull();

        const singleton = await renderScreen(
            <TranscriptNavigationRail {...baseProps()} entries={[entries[0]]} />,
        );
        expect(singleton.findByTestId('transcript-navigation-rail')).toBeNull();
    });

    it('requests history only during hover or keyboard focus on the visible rail', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const onHistoryDemandChange = vi.fn();
        const props = { ...baseProps(), onHistoryDemandChange };
        const screen = await renderScreen(<TranscriptNavigationRail {...props} />);
        const rail = screen.findByTestId('transcript-navigation-rail');
        const tabStop = screen.findByTestId('transcript-navigation-rail.roving-tabstop');
        const pointer = (pointerType: 'touch' | 'mouse') => ({ nativeEvent: { pointerType } });

        await act(async () => rail?.props.onPointerEnter(pointer('touch')));
        expect(onHistoryDemandChange).not.toHaveBeenCalled();
        await act(async () => rail?.props.onPointerEnter(pointer('mouse')));
        expect(onHistoryDemandChange.mock.calls).toEqual([[true]]);

        await act(async () => tabStop?.props.onFocus({}));
        await act(async () => rail?.props.onPointerLeave(pointer('mouse')));
        expect(onHistoryDemandChange.mock.calls).toEqual([[true]]);
        await act(async () => tabStop?.props.onBlur({}));
        expect(onHistoryDemandChange.mock.calls).toEqual([[true], [false]]);

        await act(async () => tabStop?.props.onFocus({}));
        await screen.update(<TranscriptNavigationRail {...props} paneWidthPx={700} />);
        await screen.update(<TranscriptNavigationRail {...props} />);
        expect(onHistoryDemandChange.mock.calls).toEqual([[true], [false], [true], [false]]);
    });

    it('keeps the keyboard jump on the selected entry when older history is prepended', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const onJump = vi.fn();
        const props = baseProps(onJump);
        const screen = await renderScreen(<TranscriptNavigationRail {...props} />);
        const key = async (name: string) => {
            await act(async () => screen.findByTestId('transcript-navigation-rail.roving-tabstop')?.props.onKeyDown({
                key: name, preventDefault: vi.fn(),
            }));
        };

        await key('ArrowDown');
        const older = entry({ id: 'older', kind: 'user-turn', label: 'Older prompt', seq: 1 });
        await screen.update(<TranscriptNavigationRail {...props} entries={[older, ...entries]} />);
        await key('Enter');
        expect(onJump).toHaveBeenCalledWith(entries[1], expect.objectContaining({ source: 'rail' }));
    });

    it('calls the jump callback with the selected entry and alignment when a marker is pressed', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const onJump = vi.fn();

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps(onJump)} />);
        await screen.pressByTestIdAsync('transcript-navigation-rail.marker:pin-a');

        expect(onJump).toHaveBeenCalledWith(entries[1], {
            align: 'center',
            scope: { kind: 'main', sessionId: 'session-1' },
            source: 'rail',
            target: {
                kind: 'route-message-id',
                routeMessageId: 'server:assistant-1',
                seqHint: 11,
                transcriptBlockIndex: null,
                role: 'assistant',
            },
        });
        expect(onJump.mock.calls[0]?.[0]).toMatchObject({
            sessionId: 'session-1',
            seq: 11,
            routeMessageId: 'server:assistant-1',
            kind: 'pinned-assistant',
            role: 'assistant',
            loaded: true,
        });
    });

    it('uses one tab stop and keyboard arrows to rove focus before Enter activates the focused marker', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const onJump = vi.fn();

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps(onJump)} />);
        const tabStop = screen.findByTestId('transcript-navigation-rail.roving-tabstop');
        expect(tabStop?.props.tabIndex).toBe(0);
        expect(screen.findByTestId('transcript-navigation-rail.marker:turn-1')?.props.tabIndex).toBe(-1);
        expect(screen.findByTestId('transcript-navigation-rail.marker:pin-a')?.props.tabIndex).toBe(-1);

        await act(async () => {
            tabStop?.props.onKeyDown?.({ key: 'ArrowDown', preventDefault: vi.fn() });
            tabStop?.props.onKeyDown?.({ key: 'Enter', preventDefault: vi.fn() });
        });

        expect(onJump).toHaveBeenCalledWith(entries[1], {
            align: 'center',
            scope: { kind: 'main', sessionId: 'session-1' },
            source: 'rail',
            target: {
                kind: 'route-message-id',
                routeMessageId: 'server:assistant-1',
                seqHint: 11,
                transcriptBlockIndex: null,
                role: 'assistant',
            },
        });
    });

    it('shows an accessible preview for the focused marker and ignores touch hover activation', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        const marker = screen.findByTestId('transcript-navigation-rail.marker:pin-a');

        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'touch' } });
        });
        expect(screen.findByTestId('transcript-navigation-rail.preview')).toBeNull();

        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });

        expect(screen.findByTestId('transcript-navigation-rail.preview')).toBeTruthy();
        expect(screen.getTextContent()).toContain('Pinned answer preview');
    });

    it('renders a bold one-line title over the multi-line message text on a glass surface', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        const marker = screen.findByTestId('transcript-navigation-rail.marker:turn-1');

        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });

        // Short bold title line: the turn's prompt, clamped to one line.
        const title = screen.findByTestId('transcript-navigation-rail.preview.title');
        expect(title?.props.numberOfLines).toBe(1);
        expect(screen.getTextContent()).toContain('First prompt preview');

        // Below it, the actual message text in regular weight, clamped to a few lines.
        const body = screen.findByTestId('transcript-navigation-rail.preview.body');
        expect(body).toBeTruthy();
        expect(body?.props.numberOfLines).toBeGreaterThanOrEqual(2);
        expect(body?.props.numberOfLines).toBeLessThanOrEqual(3);
        expect(screen.getTextContent()).toContain('First response preview');
        expect(screen.findAllByType(GlassPanel).some((panel) => panel.props.testID === 'transcript-navigation-rail.preview.glass')).toBe(true);
    });

    it('omits the message-text row when the entry has no secondary text', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        const marker = screen.findByTestId('transcript-navigation-rail.marker:turn-2');

        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });
        expect(screen.findByTestId('transcript-navigation-rail.preview.title')).toBeTruthy();
        expect(screen.findByTestId('transcript-navigation-rail.preview.body')).toBeNull();
    });

    it('fades the preview out on dismissal before unmounting it', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        const marker = screen.findByTestId('transcript-navigation-rail.marker:pin-a');

        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });
        await act(async () => { await vi.advanceTimersByTimeAsync(20); });
        expect(screen.findByType(TranscriptNavigationRailPreview).props.shown).toBe(true);

        await act(async () => {
            screen.findByTestId('transcript-navigation-rail')?.props.onKeyDown?.({ key: 'Escape', preventDefault: vi.fn() });
        });

        // Soft exit: hidden and hover-inert immediately, unmounted after the fade window.
        const fading = screen.findByTestId('transcript-navigation-rail.preview');
        expect(fading).toBeTruthy();
        expect(flattenStyle(fading?.props.style).pointerEvents).toBe('none');
        expect(screen.findByType(TranscriptNavigationRailPreview).props.shown).toBe(false);

        await waitForSoftExit();
        expect(screen.findByTestId('transcript-navigation-rail.preview')).toBeNull();
    });

    it('dismisses pointer-triggered preview with Escape from the rail container', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        const rail = screen.findByTestId('transcript-navigation-rail');
        const marker = screen.findByTestId('transcript-navigation-rail.marker:pin-a');

        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });
        expect(screen.findByTestId('transcript-navigation-rail.preview')).toBeTruthy();

        await act(async () => {
            rail?.props.onKeyDown?.({ key: 'Escape', preventDefault: vi.fn() });
        });

        await waitForSoftExit();
        expect(screen.findByTestId('transcript-navigation-rail.preview')).toBeNull();
    });

    it('keeps the hover preview open while hovered and dismisses after leaving rail and preview', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        const rail = screen.findByTestId('transcript-navigation-rail');
        const marker = screen.findByTestId('transcript-navigation-rail.marker:pin-a');

        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });
        const preview = screen.findByTestId('transcript-navigation-rail.preview');
        expect(preview).toBeTruthy();

        await act(async () => {
            preview?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
            rail?.props.onPointerLeave?.({ nativeEvent: { pointerType: 'mouse' } });
        });
        expect(screen.findByTestId('transcript-navigation-rail.preview')).toBeTruthy();

        await act(async () => {
            screen.findByTestId('transcript-navigation-rail.preview')?.props.onPointerLeave?.({
                nativeEvent: { pointerType: 'mouse' },
            });
        });

        await waitForSoftExit();
        expect(screen.findByTestId('transcript-navigation-rail.preview')).toBeNull();
    });

    it('updates long-rail fades and preview placement from internal scroll offset', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const longEntries = buildEntries(120);

        const screen = await renderScreen(
            <TranscriptNavigationRail
                {...baseProps()}
                entries={longEntries}
                paneHeightPx={240}
            />,
        );
        expect(screen.findByTestId('transcript-navigation-rail.edge.top')).toBeNull();
        expect(screen.findByTestId('transcript-navigation-rail.edge.bottom')).toBeTruthy();

        // A marker the 192 px rail viewport shows: off-viewport markers are not mounted to hover.
        const marker = screen.findByTestId('transcript-navigation-rail.marker:turn-12');
        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });
        const topBeforeScroll = readStyleNumber(
            screen.findByTestId('transcript-navigation-rail.preview')?.props.style,
            'top',
        );

        await act(async () => {
            screen.findByTestId('transcript-navigation-rail.scroll')?.props.onScroll?.({
                nativeEvent: { contentOffset: { y: 300 } },
            });
        });

        const topAfterScroll = readStyleNumber(
            screen.findByTestId('transcript-navigation-rail.preview')?.props.style,
            'top',
        );
        const topFade = screen.findByTestId('transcript-navigation-rail.edge.top');
        expect(topFade).toBeTruthy();
        // Overflow fades are real gradients, not solid overlay blocks.
        expect(topFade?.findAll((node) => String(node.type) === 'LinearGradient').length).toBeGreaterThan(0);
        expect(topAfterScroll).toBeLessThan(topBeforeScroll);

        await act(async () => {
            screen.findByTestId('transcript-navigation-rail.scroll')?.props.onScroll?.({
                nativeEvent: { contentOffset: { y: 2000 } },
            });
        });

        expect(screen.findByTestId('transcript-navigation-rail.edge.bottom')).toBeNull();
    });

    it('magnifies the focused marker and tapers its neighbours through React state', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        const marker = screen.findByTestId('transcript-navigation-rail.marker:pin-a');

        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });

        const focusedLine = screen.findByTestId('transcript-navigation-rail.marker-line:pin-a');
        expect(readStyleNumber(focusedLine?.props.style, 'width')).toBe(16);
        expect(readStyleNumber(focusedLine?.props.style, 'opacity')).toBeGreaterThanOrEqual(0.7);

        // Neighbors taper instead of jumping to full focus width.
        const neighborLine = screen.findByTestId('transcript-navigation-rail.marker-line:turn-2');
        const neighborWidth = readStyleNumber(neighborLine?.props.style, 'width');
        expect(neighborWidth).toBeGreaterThan(3);
        expect(neighborWidth).toBeLessThan(16);

        await act(async () => {
            screen.findByTestId('transcript-navigation-rail')?.props.onKeyDown?.({ key: 'Escape', preventDefault: vi.fn() });
        });
        expect(readStyleNumber(
            screen.findByTestId('transcript-navigation-rail.marker-line:pin-a')?.props.style,
            'width',
        )).toBe(3);
    });

    // Scrollspy while the reader scrolls: the rail must follow the ONE visibility
    // store rather than a prop the transcript host re-renders to hand it.
    it('follows the navigation visibility store when the current anchor changes', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        const readSelected = (anchorId: string) => screen
            .findByTestId(`transcript-navigation-rail.marker:${anchorId}`)
            ?.props.accessibilityState?.selected;

        expect(readSelected('turn-1')).toBe(true);
        expect(readSelected('turn-2')).toBe(false);

        await act(async () => {
            getTranscriptNavigationVisibilityStore(RAIL_SESSION_ID).set({
                currentAnchorId: 'turn-2',
                visibleAnchorIds: ['turn-2'],
            });
        });

        expect(readSelected('turn-1')).toBe(false);
        expect(readSelected('turn-2')).toBe(true);
    });

    // A transcript scroll moves the visible set every few frames while the current turn stays put:
    // only the markers whose visibility changed may redraw, never the rail and its scroller.
    it('redraws only the markers whose visibility changed while the transcript scrolls', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const { TranscriptNavigationRailMarker } = await import('./TranscriptNavigationRailMarker');
        const counts = createCommittedFiberRenderCounter();
        let readRoot: (() => ReturnType<ReturnType<typeof readTestRendererRoot>>) | null = null;
        const many = buildEntries(40);
        const store = getTranscriptNavigationVisibilityStore(RAIL_SESSION_ID);
        act(() => { store.set({ currentAnchorId: 'turn-1', visibleAnchorIds: ['turn-1', 'turn-2'] }); });
        const screen = await renderScreen(<React.Profiler id="rail" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
            <TranscriptNavigationRail {...baseProps()} entries={many} />
        </React.Profiler>);
        readRoot = readTestRendererRoot(screen.tree.root);
        counts.start();
        for (let step = 2; step <= 11; step += 1) {
            await act(async () => {
                store.set({ currentAnchorId: 'turn-1', visibleAnchorIds: [`turn-${step}`, `turn-${step + 1}`] });
            });
        }
        counts.stop();
        const read = counts.read();
        expect(read.rendersFor(TranscriptNavigationRail)).toBe(0);
        // Each step hides one marker and shows another.
        expect(read.rendersFor(TranscriptNavigationRailMarker)).toBe(20);
        expect(readStyleNumber(screen.findByTestId('transcript-navigation-rail.marker-line:turn-12')?.props.style, 'opacity'))
            .toBeGreaterThan(readStyleNumber(screen.findByTestId('transcript-navigation-rail.marker-line:turn-2')?.props.style, 'opacity'));
    });

    // On a thread of short turns the current anchor changes at scroll rate: the rail follows it,
    // but its edge chrome (gradients, chevrons) has nothing new to draw.
    it('keeps the edge chrome out of a current-anchor change', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const { TranscriptNavigationRailEdgeAffordance } = await import('./TranscriptNavigationRailEdgeAffordance');
        const counts = createCommittedFiberRenderCounter();
        let readRoot: (() => ReturnType<ReturnType<typeof readTestRendererRoot>>) | null = null;
        const many = buildEntries(200);
        const store = getTranscriptNavigationVisibilityStore(RAIL_SESSION_ID);
        act(() => { store.set({ currentAnchorId: 'turn-1', visibleAnchorIds: ['turn-1'] }); });
        const screen = await renderScreen(<React.Profiler id="rail" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
            <TranscriptNavigationRail {...baseProps()} entries={many} />
        </React.Profiler>);
        readRoot = readTestRendererRoot(screen.tree.root);
        expect(screen.findByTestId('transcript-navigation-rail.edge.bottom')).toBeTruthy();
        counts.start();
        for (let step = 2; step <= 6; step += 1) {
            await act(async () => {
                store.set({ currentAnchorId: `turn-${step}`, visibleAnchorIds: [`turn-${step}`] });
            });
        }
        counts.stop();
        const read = counts.read();
        expect(read.rendersFor(TranscriptNavigationRail)).toBeGreaterThan(0);
        expect(read.rendersFor(TranscriptNavigationRailEdgeAffordance)).toBe(0);
    });

    it('fades the rail out softly when it drops below the width threshold', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
        expect(screen.findByTestId('transcript-navigation-rail')).toBeTruthy();

        await act(async () => {
            screen.update(<TranscriptNavigationRail {...baseProps()} paneWidthPx={700} />);
        });

        // Soft exit: still mounted for the fade, hidden and pointer-inert.
        // (Unmount after the fade window is covered by the presence hook's
        // fake-timer unit tests.)
        const fadingRail = screen.findByTestId('transcript-navigation-rail');
        expect(fadingRail).toBeTruthy();
        const fadingStyle = flattenStyle(fadingRail?.props.style);
        expect(fadingStyle.opacity).toBe(0);
        expect(fadingStyle.pointerEvents).toBe('none');
    });

    it('hides the rail instantly on threshold crossings under reduced motion', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} reducedMotion />);
        expect(screen.findByTestId('transcript-navigation-rail')).toBeTruthy();

        await act(async () => {
            screen.update(<TranscriptNavigationRail {...baseProps()} paneWidthPx={700} reducedMotion />);
        });

        expect(screen.findByTestId('transcript-navigation-rail')).toBeNull();
    });

    it('disables width morphing but keeps instant opacity emphasis under reduced motion', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} reducedMotion />);
        const marker = screen.findByTestId('transcript-navigation-rail.marker:pin-a');

        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });

        const focusedLine = screen.findByTestId('transcript-navigation-rail.marker-line:pin-a');
        expect(readStyleNumber(focusedLine?.props.style, 'width')).toBe(3);
        expect(readStyleNumber(focusedLine?.props.style, 'opacity')).toBeGreaterThanOrEqual(0.7);
    });

    it('dismisses a hover preview with Escape at the document level without rail keyboard focus', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const listeners = new Map<string, (event: unknown) => void>();
        const documentStub = {
            addEventListener: vi.fn((type: string, listener: (event: unknown) => void) => {
                listeners.set(type, listener);
            }),
            removeEventListener: vi.fn((type: string) => {
                listeners.delete(type);
            }),
        };
        const hadDocument = 'document' in globalThis;
        const previousDocument = (globalThis as { document?: unknown }).document;
        (globalThis as { document?: unknown }).document = documentStub;

        try {
            const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);
            const marker = screen.findByTestId('transcript-navigation-rail.marker:pin-a');

            await act(async () => {
                marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
            });
            expect(screen.findByTestId('transcript-navigation-rail.preview')).toBeTruthy();
            const keydown = listeners.get('keydown');
            expect(keydown).toBeTruthy();

            await act(async () => {
                keydown?.({ key: 'Escape' });
            });
            await waitForSoftExit();
            expect(screen.findByTestId('transcript-navigation-rail.preview')).toBeNull();
        } finally {
            if (hadDocument) {
                (globalThis as { document?: unknown }).document = previousDocument;
            } else {
                delete (globalThis as { document?: unknown }).document;
            }
        }
    });

    it('clamps the hover preview inside the pane using its measured height', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const longEntries = buildEntries(120);

        const screen = await renderScreen(
            <TranscriptNavigationRail
                {...baseProps()}
                entries={longEntries}
                paneHeightPx={240}
            />,
        );

        // The last marker the 192 px rail viewport shows at rest.
        const marker = screen.findByTestId('transcript-navigation-rail.marker:turn-16');
        await act(async () => {
            marker?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
        });

        const topBeforeMeasure = readStyleNumber(
            screen.findByTestId('transcript-navigation-rail.preview')?.props.style,
            'top',
        );

        await act(async () => {
            screen.findByTestId('transcript-navigation-rail.preview')?.props.onLayout?.({
                nativeEvent: { layout: { height: 120, width: 220 } },
            });
        });

        const topAfterMeasure = readStyleNumber(
            screen.findByTestId('transcript-navigation-rail.preview')?.props.style,
            'top',
        );
        // Pane height 240 with a 24px viewport offset leaves at most
        // 240 - 24 - 120 - 8 = 88px for a 120px-tall preview.
        expect(topAfterMeasure).toBeLessThan(topBeforeMeasure);
        expect(topAfterMeasure).toBeLessThanOrEqual(88);
    });

    // Ported from 0.2 #864: the rail remounts per Session and its entries grow with loaded and
    // remote turns, so mounting one marker per entry made its cost follow the transcript length.
    it('mounts only the markers within reach of the rail viewport and follows the rail scroll', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const screen = await renderScreen(
            <TranscriptNavigationRail {...baseProps()} entries={buildEntries(400)} paneHeightPx={800} />,
        );
        const markerIds = () => new Set(screen
            .findAll((node) => typeof node.type === 'string'
                && /^transcript-navigation-rail\.marker:/.test(String(node.props?.testID ?? '')))
            .map((node) => String(node.props.testID)));
        const mountedAtTop = markerIds();
        // A 640 px rail viewport at a 12 px pitch shows ~54 markers, plus half a viewport of overscan.
        expect(mountedAtTop.size).toBeGreaterThanOrEqual(54);
        expect(mountedAtTop.size).toBeLessThanOrEqual(81);
        expect(mountedAtTop.has('transcript-navigation-rail.marker:turn-1')).toBe(true);
        expect(mountedAtTop.has('transcript-navigation-rail.marker:turn-300')).toBe(false);

        await act(async () => {
            screen.findByTestId('transcript-navigation-rail.scroll')?.props.onScroll?.({
                nativeEvent: { contentOffset: { y: 3_588 } },
            });
        });
        const mountedAfterScroll = markerIds();
        expect(mountedAfterScroll.has('transcript-navigation-rail.marker:turn-300')).toBe(true);
        // The window plus the active marker, which stays mounted wherever it is.
        expect(mountedAfterScroll.size).toBeLessThanOrEqual(108);
        expect(mountedAfterScroll.has('transcript-navigation-rail.marker:turn-1')).toBe(true);
    });

    it('keeps mounted marker press handlers stable when entries append', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');
        const onJump = vi.fn();
        const screen = await renderScreen(
            <TranscriptNavigationRail {...baseProps(onJump)} entries={buildEntries(20)} />,
        );
        const before = screen.findByTestId('transcript-navigation-rail.marker:turn-3')?.props.onClick;
        await act(async () => {
            screen.update(<TranscriptNavigationRail {...baseProps(onJump)} entries={buildEntries(21)} />);
        });
        const marker = screen.findByTestId('transcript-navigation-rail.marker:turn-3');
        expect(marker?.props.onClick).toBe(before);
        await act(async () => {
            marker?.props.onClick?.();
        });
        expect(onJump).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'turn-3' }),
            expect.objectContaining({ source: 'rail' }),
        );
    });

    it('renders a quiet pinned marker distinction separate from the active state', async () => {
        const { TranscriptNavigationRail } = await import('./TranscriptNavigationRail');

        const screen = await renderScreen(<TranscriptNavigationRail {...baseProps()} />);

        expect(screen.findByTestId('transcript-navigation-rail.marker-pin:pin-a')).toBeTruthy();
        expect(screen.findByTestId('transcript-navigation-rail.marker-pin:turn-1')).toBeNull();
    });
});
