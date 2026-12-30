import { describe, expect, it } from 'vitest';

import { resolveCockpitTrackFadePx, resolveCockpitTrackViewportWidth, resolveCockpitTrackRevealTarget, resolveCockpitTrackRevealX } from './cockpitTrackReveal';

describe('a scrolling phone bar keeps its selected tab in view', () => {
    const viewport = 300;
    const fade = 16;
    // A scrolled track starts on a whole tab (ARTIFACTS-STORAGE-ACCEPT-1120 fix 10): scrolled "just enough", the tab
    // before the selected one was cut through its glyph right after the fixed first tab and read as a broken icon.
    it('scrolls a selected tab cut off at the end into view, the track starting on a whole tab', () => {
        expect(resolveCockpitTrackRevealX({ x: 240, width: 60, offset: 0, viewport, fade })).toBe(60);
        expect(resolveCockpitTrackRevealX({ x: 300, width: 60, offset: 0, viewport, fade })).toBe(120);
    });
    // UI refinements 11-19 ruling (a): the selected tab is always fully visible. The track opens at its start unless
    // that shows the selected tab only partly; then it scrolls just enough to show it whole. At 390 four 50 px tabs sit
    // in a 175 px track (three whole and the next one's half): a selected end tab showing only its peek half scrolls.
    it('opens at its start while the selected tab is whole there', () => {
        expect(resolveCockpitTrackRevealX({ x: 100, width: 50, offset: 0, viewport: 175, fade })).toBeNull();
    });
    it('scrolls a selected end tab showing only its peek half one whole tab, never into the tab before it', () => {
        expect(resolveCockpitTrackRevealX({ x: 150, width: 50, offset: 0, viewport: 175, fade })).toBe(50);
    });
    it('scrolls back to a selected tab hidden before the start, onto a whole tab', () => {
        expect(resolveCockpitTrackRevealX({ x: 100, width: 50, offset: 120, viewport, fade })).toBe(50);
        expect(resolveCockpitTrackRevealX({ x: 0, width: 50, offset: 60, viewport, fade })).toBe(0);
    });
    // ORCH-TOP D2 ruling (11-29): fix 10's whole-tab start holds at rest. Scrolled to its end, the last tab sits flush
    // with the end and the tab before it peeks half under the start fade: no empty room follows the last tab.
    it('ends flush on the last tab, the tab before it peeking, while every earlier tab still starts on a whole tab', () => {
        const at = (x: number) => resolveCockpitTrackRevealX({ x, width: 50, offset: 0, viewport: 175, fade: 6, content: 200 });
        expect(at(150)).toBe(25);
        expect(at(100)).toBeNull();
        // A tab before the end still scrolls onto a whole-tab start.
        expect(resolveCockpitTrackRevealX({ x: 200, width: 50, offset: 0, viewport: 175, fade: 6, content: 300 })).toBe(100);
    });
    // The peek reads as a tab: the fade covers only a quarter of the glyph, so a half tab keeps glyph showing.
    it('fades less than the glyph a peeking half tab shows', () => {
        const tab = 50;
        const glyph = 24;
        const shown = tab / 2 - (tab - glyph) / 2;
        expect(resolveCockpitTrackFadePx({ glyph })).toBeLessThan(shown);
    });
    it('keeps the whole selected middle tab visible in a narrow track', () => {
        const x = 50;
        const width = 50;
        const viewport = 75;
        const revealedAt = resolveCockpitTrackRevealX({ x, width, offset: 75, viewport, fade: 6, content: 150 });
        expect(revealedAt).toBeGreaterThanOrEqual(x + width - viewport);
        expect(revealedAt).toBeLessThanOrEqual(x);
    });
    it('leaves a fully visible tab where it is', () => {
        expect(resolveCockpitTrackRevealX({ x: 100, width: 50, offset: 0, viewport, fade })).toBeNull();
    });
});

describe('what a scrolling phone bar brings into view', () => {
    const tabs = ['chat', 'files', 'git'] as const;
    it('reveals a selected tab in the track and leaves the fixed first tab alone', () => {
        expect(resolveCockpitTrackRevealTarget(tabs, 'files')).toBe('files');
        expect(resolveCockpitTrackRevealTarget(tabs, 'git')).toBe('git');
        expect(resolveCockpitTrackRevealTarget(tabs, 'chat')).toBeNull();
    });
    // Owner 11-10: More stands outside the track, always in view; nothing behind it moves the track.
    it('leaves the track alone when the selected item is behind More', () => {
        expect(resolveCockpitTrackRevealTarget(tabs, 'browser')).toBeNull();
    });
});

describe('a scrolling phone bar shows whole tabs at rest', () => {
    // MOBILE-FIX-1115 H1 (owner 11-15): a scrolling bar spaces its tabs like every other bar, at their own width; the
    // capsule takes back the remainder. Owner 11-18: the next tab visibly peeks, never a hard edge or a sliver.
    it('shows whole tabs plus the leading half of the next one, so the overflow visibly peeks (owner 11-18)', () => {
        // 390 wide with a pinned Bot: about 190 px of track for 50 px tabs held three whole tabs and hid the fourth.
        expect(resolveCockpitTrackViewportWidth({ room: 190, minWidth: 50 })).toBe(175);
        // 320 wide: 119 px of track showed two whole tabs and a 19 px stub; now one whole tab and a half-tab peek.
        expect(resolveCockpitTrackViewportWidth({ room: 119, minWidth: 50 })).toBe(75);
        expect(resolveCockpitTrackViewportWidth({ room: 125, minWidth: 50 })).toBe(125);
    });
    it('keeps one whole tab when the track has no room for a peek beside it', () => {
        expect(resolveCockpitTrackViewportWidth({ room: 70, minWidth: 50 })).toBe(50);
    });
    it('leaves the track at its own width until it is measured', () => {
        expect(resolveCockpitTrackViewportWidth({ room: 0, minWidth: 50 })).toBeNull();
    });
});
