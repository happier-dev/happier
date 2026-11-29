import { describe, expect, it } from 'vitest';
import { createLiveStreamGestureMapper, fillViewTransform } from './gestureMapping.js';
import { HAPPIER_GESTURE_TIMING } from './inputGesture.js';

const geometry = { viewport: { width: 800, height: 400 }, content: { x: 0, y: 0, width: 800, height: 400 }, orientation: 'portrait' } as const;
const context = (mode: 'direct' | 'trackpad', pointer = true) => ({ ...geometry, mode, localZoom: true, supports: (kind: string) => pointer || kind !== 'pointer' });
const event = (phase: 'start' | 'move' | 'end' | 'cancel', x: number, y: number, at: number, touches?: readonly { x: number; y: number }[]) => ({ phase, point: { x, y }, at, touches });

describe('shared live stream gesture mapping', () => {
    it('serializes sub-millisecond motion positively without rounding a short hold into a drag', () => {
        const direct = createLiveStreamGestureMapper();
        direct.map(event('start', 80, 40, 0.125), context('direct'));
        direct.map(event('move', 140, 90, 0.25), context('direct'));
        expect(direct.map(event('end', 140, 90, 0.375), context('direct')).actions)
            .toMatchObject([{ kind: 'swipe', durationMs: 1 }]);
        const trackpad = createLiveStreamGestureMapper();
        trackpad.map(event('start', 80, 40, 0), context('trackpad', false));
        trackpad.map(event('move', 140, 90, HAPPIER_GESTURE_TIMING.longPressMs - 0.125), context('trackpad', false));
        expect(trackpad.map(event('end', 140, 90, HAPPIER_GESTURE_TIMING.longPressMs + 50), context('trackpad', false)).actions).toEqual([]);
    });
    it.each(['direct', 'trackpad'] as const)('%s maps taps at the finger or retained pointer respectively', mode => {
        const mapper = createLiveStreamGestureMapper();
        mapper.map(event('start', 80, 40, 0), context(mode));
        expect(mapper.map(event('end', 80, 40, 50), context(mode)).actions).toMatchObject([
            { kind: 'tap', point: mode === 'direct' ? { x: 0.1, y: 0.1 } : { x: 0.5, y: 0.5 } },
        ]);
    });

    it('keeps direct swipes while trackpad movement accelerates from precise to fast strokes', () => {
        const direct = createLiveStreamGestureMapper();
        direct.map(event('start', 80, 40, 0), context('direct'));
        direct.map(event('move', 160, 80, 100), context('direct'));
        expect(direct.map(event('end', 160, 80, 110), context('direct')).actions).toMatchObject([{ kind: 'swipe', from: { x: 0.1, y: 0.1 }, to: { x: 0.2, y: 0.2 } }]);
        const stroke = (elapsed: number) => {
            const mapper = createLiveStreamGestureMapper();
            mapper.map(event('start', 0, 0, 0), context('trackpad'));
            return mapper.map(event('move', 30, 0, elapsed), context('trackpad'));
        };
        const slow = stroke(300);
        const fast = stroke(10);
        expect(slow.actions).toMatchObject([{ kind: 'move' }]);
        expect(fast.pointer.x - 0.5).toBeGreaterThan(slow.pointer.x - 0.5);
    });

    it('holds the browser button during a long-press drag and releases on cancellation', () => {
        const mapper = createLiveStreamGestureMapper();
        mapper.map(event('start', 10, 10, 0), context('trackpad'));
        const jitter = mapper.map(event('move', 11, 10, 100), context('trackpad'));
        expect(mapper.map(event('move', 40, 10, 550), context('trackpad')).actions).toMatchObject([
            { kind: 'pointer', phase: 'down', point: jitter.pointer }, { kind: 'pointer', phase: 'move' },
        ]);
        expect(mapper.map(event('cancel', 40, 10, 600), context('trackpad')).actions).toMatchObject([{ kind: 'pointer', phase: 'cancel' }]);
    });

    it('previews native drag motion and commits the approved atomic drag only on release', () => {
        const mapper = createLiveStreamGestureMapper();
        mapper.map(event('start', 10, 10, 0), context('trackpad', false));
        const preview = mapper.map(event('move', 40, 10, 550), context('trackpad', false));
        expect(preview.actions).toEqual([]);
        expect(preview.trail).toHaveLength(2);
        expect(mapper.map(event('end', 40, 10, 600), context('trackpad', false)).actions).toMatchObject([{kind: 'drag', from: {x: 0.5, y: 0.5}, to: preview.trail[1]}]);
    });

    it('maps a two-finger tap to right click and two-finger translation to wheel without moving the pointer', () => {
        const mapper = createLiveStreamGestureMapper();
        const touches = [{ x: 50, y: 50 }, { x: 90, y: 50 }];
        mapper.map(event('start', 50, 50, 0, touches), context('trackpad'));
        expect(mapper.map(event('end', 50, 50, 30), context('trackpad')).actions).toMatchObject([{ kind: 'tap', button: 'right', point: { x: 0.5, y: 0.5 } }]);
        mapper.map(event('start', 50, 50, 100, touches), context('trackpad'));
        const scroll = mapper.map(event('move', 50, 80, 150, [{ x: 50, y: 80 }, { x: 90, y: 80 }]), context('trackpad'));
        expect(scroll.actions).toMatchObject([{ kind: 'wheel', deltaX: 0, deltaY: -30 }]);
        expect(scroll.pointer).toEqual({ x: 0.5, y: 0.5 });
        expect(mapper.map(event('end', 50, 80, 160), context('trackpad')).actions).toEqual([]);
    });

    it.each(['direct', 'trackpad'] as const)('%s pinch changes only the local viewport, and direct simulator pinch stays remote', mode => {
        const mapper = createLiveStreamGestureMapper();
        const start = event('start', 300, 200, 0, [{ x: 300, y: 200 }, { x: 500, y: 200 }]);
        const move = event('move', 200, 200, 50, [{ x: 200, y: 200 }, { x: 600, y: 200 }]);
        mapper.map(start, context(mode));
        const zoom = mapper.map(move, context(mode));
        expect(zoom.actions).toEqual([]);
        expect(zoom.transform.scale).toBe(2);
        expect(mapper.map(event('end', 200, 200, 60), context(mode)).actions).toEqual([]);
        mapper.resetZoom();
        mapper.map(event('start', 80, 40, 100), context('direct'));
        expect(mapper.map(event('end', 80, 40, 110), context('direct')).actions).toMatchObject([{kind: 'tap', point: {x: 0.1, y: 0.1}}]);
        const simulator = createLiveStreamGestureMapper();
        simulator.map(start, { ...context('direct'), localZoom: false });
        simulator.map(move, { ...context('direct'), localZoom: false });
        expect(simulator.map(event('end', 200, 200, 60), { ...context('direct'), localZoom: false }).actions).toMatchObject([{ kind: 'pinch' }]);
    });

    describe('a passive phone viewer filling its pane', () => {
        // A desktop-shaped page drawn whole (contain, from the top) in a phone pane: 375 × 234 of 375 × 700.
        const viewport = { width: 375, height: 700 };
        const content = { x: 0, y: 0, width: 375, height: 234 };
        // The page's own size: drawn at 375 wide it is well below it, so the fill never passes it.
        const page = { width: 1280, height: 800 };
        const fill = { viewport, content, orientation: 'portrait', mode: 'direct', localZoom: true, dragPans: true,
            supports: () => true } as const;
        const remote = (point: { x: number; y: number }) => ({
            x: (point.x * viewport.width - content.x) / content.width,
            y: (point.y * viewport.height - content.y) / content.height,
        });
        const tapAt = (mapper: ReturnType<typeof createLiveStreamGestureMapper>, x: number, y: number, at: number) => {
            mapper.map(event('start', x, y, at), fill);
            const [tap] = mapper.map(event('end', x, y, at + 30), fill).actions;
            if (tap?.kind !== 'tap') throw new Error('expected a tap');
            return remote(tap.point);
        };

        it('rests filling the pane height from the top-left corner', () => {
            expect(fillViewTransform(viewport, content, page)).toEqual({ scale: 700 / 234, x: 0, y: 0 });
            // A page already filling its pane (the controller sized it) has nothing to fill.
            expect(fillViewTransform(viewport, { x: 0, y: 0, width: 375, height: 700 }, page)).toEqual({ scale: 1, x: 0, y: 0 });
        });

        it('anchors a letterboxed picture at the pane\'s top-left corner', () => {
            const letterboxed = { x: 50, y: 200, width: 275, height: 300 };
            const view = fillViewTransform(viewport, letterboxed, { width: 1100, height: 1200 });
            expect(view.scale).toBeCloseTo(700 / 300);
            expect(letterboxed.x * view.scale + view.x).toBeCloseTo(0);
            expect(letterboxed.y * view.scale + view.y).toBeCloseTo(0);
        });

        it('never draws a small picture past its own size: it stays whole instead of filling', () => {
            // A 636x136 window shown at its own size (one picture pixel per point) on a phone pane.
            const small = { x: 28.5, y: 282, width: 318, height: 68 };
            expect(fillViewTransform(viewport, small, { width: 318, height: 68 })).toEqual({ scale: 1, x: 0, y: 0 });
            // Drawn at half its size, the cover fill (about 10x) would still pass its own size: whole picture.
            expect(fillViewTransform(viewport, small, { width: 636, height: 136 })).toEqual({ scale: 1, x: 0, y: 0 });
        });

        it('fills a phone stage with a page a little shorter than it, and keeps a tiny window whole, against device pixels', () => {
            // Observed on a 390-wide phone stage (DESIGN-ACCEPT-138): a 780x493 page drawn 390x246.5 needs a 2.07x fill.
            const stage = { width: 390, height: 511 };
            const page = { x: 0, y: 0, width: 390, height: 246.5 };
            const filled = fillViewTransform(stage, page, { width: 780, height: 493 }, 3);
            expect(filled.scale).toBeCloseTo(511 / 246.5);
            expect(filled.x).toBe(0);
            // A 636x136 window at three device pixels per point is drawn at most 212x45.3: an 11x fill stays whole.
            const tiny = { x: 89, y: 233, width: 212, height: 636 / 212 * 136 / 3 };
            expect(fillViewTransform(stage, tiny, { width: 212, height: tiny.height }, 3)).toEqual({ scale: 1, x: 0, y: 0 });
        });

        it('keeps a page laid out for the stage\'s width whole: filling by height would crop it (DESIGN-ACCEPT-142 6)', () => {
            // After a phone controlled the page, the page is 390 x 436 points, drawn whole across a 390 x 588 stage.
            // Filling by height (1.35x) cut its right 29 % ("1 la…"); its own width already fits, so it rests whole.
            const stage = { width: 390, height: 588 };
            const phonePage = { x: 0, y: 76, width: 390, height: 436 };
            expect(fillViewTransform(stage, phonePage, { width: 390, height: 436 }, 3)).toEqual({ scale: 1, x: 0, y: 0 });
        });

        it('maps taps to the same remote point at fill, panned, and with the whole page shown', () => {
            const scale = 700 / 234;
            const mapper = createLiveStreamGestureMapper();
            expect(mapper.setRestTransform(fillViewTransform(viewport, content, page)).transform).toEqual({ scale, x: 0, y: 0 });
            const atFill = tapAt(mapper, 187.5, 350, 0);
            expect(atFill.x).toBeCloseTo(187.5 / scale / 375);
            expect(atFill.y).toBeCloseTo(0.5);

            // A one-finger drag pans the picture locally and sends nothing to the page.
            mapper.map(event('start', 300, 350, 100), fill);
            mapper.map(event('move', 200, 350, 150), fill);
            const panned = mapper.map(event('end', 200, 350, 160), fill);
            expect(panned.actions).toEqual([]);
            expect(panned.transform).toEqual({ scale, x: -100, y: 0 });
            const afterPan = tapAt(mapper, 187.5, 350, 200);
            expect(afterPan.x).toBeCloseTo((187.5 + 100) / scale / 375);
            expect(afterPan.y).toBeCloseTo(0.5);

            // Pinching out shows the whole page; a tap then lands where it is drawn.
            mapper.map(event('start', 100, 350, 300, [{ x: 100, y: 350 }, { x: 300, y: 350 }]), fill);
            const whole = mapper.map(event('move', 200, 350, 350, [{ x: 190, y: 350 }, { x: 210, y: 350 }]), fill);
            mapper.map(event('end', 200, 350, 360), fill);
            expect(whole.transform).toEqual({ scale: 1, x: 0, y: 0 });
            const wholePage = tapAt(mapper, 187.5, 117, 400);
            expect(wholePage.x).toBeCloseTo(0.5);
            expect(wholePage.y).toBeCloseTo(0.5);

            // Reset returns to the fill, not to the letterboxed whole page.
            expect(mapper.resetZoom().transform).toEqual({ scale, x: 0, y: 0 });
        });

        it('never pans past the page into the empty pane below it', () => {
            const mapper = createLiveStreamGestureMapper();
            mapper.setRestTransform(fillViewTransform(viewport, content, page));
            mapper.map(event('start', 200, 600, 0), fill);
            mapper.map(event('move', 200, 100, 50), fill);
            expect(mapper.map(event('end', 200, 100, 60), fill).transform.y).toBe(0);
        });

        it('follows a new resting fill only while the viewer has not moved the picture', () => {
            const mapper = createLiveStreamGestureMapper();
            mapper.setRestTransform(fillViewTransform(viewport, content, page));
            const taller = { ...fill, content: { x: 0, y: 0, width: 375, height: 350 } };
            expect(mapper.setRestTransform(fillViewTransform(viewport, taller.content, page)).transform).toEqual({ scale: 2, x: 0, y: 0 });
            mapper.map(event('start', 300, 350, 0), taller);
            mapper.map(event('move', 250, 350, 50), taller);
            const moved = mapper.map(event('end', 250, 350, 60), taller).transform;
            expect(mapper.setRestTransform(fillViewTransform(viewport, content, page)).transform).toEqual(moved);
        });
    });

    it('pans zoomed content at the trackpad cursor edge and clamps the remote point to the picture', () => {
        const mapper = createLiveStreamGestureMapper();
        mapper.map(event('start', 300, 200, 0, [{ x: 300, y: 200 }, { x: 500, y: 200 }]), context('trackpad'));
        mapper.map(event('move', 200, 200, 50, [{ x: 200, y: 200 }, { x: 600, y: 200 }]), context('trackpad'));
        mapper.map(event('end', 200, 200, 60), context('trackpad'));
        mapper.map(event('start', 10, 10, 100), context('trackpad'));
        const moved = mapper.map(event('move', 700, 10, 110), context('trackpad'));
        expect(moved.transform.x).toBeLessThan(0);
        expect(moved.pointer.x).toBeLessThanOrEqual(1);
    });
    describe('the viewer\'s own control bar floating over the foot of a full-bleed picture', () => {
        // A controlled phone page across the whole stage, the bar's box covering its last 100 points.
        const stage = { viewport: { width: 390, height: 700 }, content: { x: 0, y: 0, width: 390, height: 700 }, orientation: 'portrait' } as const;
        const covered = (mode: 'direct' | 'trackpad', coveredBottom: number) => ({ ...stage, mode, localZoom: true, coveredBottom, supports: () => true });
        const twoFingersUp = (mapper: ReturnType<typeof createLiveStreamGestureMapper>, by: number, at: number, ctx: ReturnType<typeof covered>) => {
            mapper.map(event('start', 150, 500, at, [{ x: 150, y: 500 }, { x: 250, y: 500 }]), ctx);
            const moved = mapper.map(event('move', 150, 500 - by, at + 40, [{ x: 150, y: 500 - by }, { x: 250, y: 500 - by }]), ctx);
            return { moved, end: mapper.map(event('end', 150, 500 - by, at + 50), ctx) };
        };

        it('two fingers lift the picture\'s foot clear of the bar at 1×, never past it, and send nothing to the source', () => {
            const mapper = createLiveStreamGestureMapper();
            const lifted = twoFingersUp(mapper, 150, 0, covered('direct', 100));
            expect(lifted.moved.transform).toEqual({ scale: 1, x: 0, y: -100 });
            expect(lifted.end.actions).toEqual([]);
            // The lifted picture keeps taps on what the finger touches.
            mapper.map(event('start', 195, 550, 100), covered('direct', 100));
            expect(mapper.map(event('end', 195, 550, 110), covered('direct', 100)).actions)
                .toMatchObject([{ kind: 'tap', point: { x: 0.5, y: 650 / 700 } }]);
            // Reset (and every rest) is the full-bleed picture.
            expect(mapper.resetZoom().transform).toEqual({ scale: 1, x: 0, y: 0 });
            // Without a bar nothing covers the foot: the whole picture already shows.
            expect(twoFingersUp(createLiveStreamGestureMapper(), 150, 200, covered('direct', 0)).moved.transform).toEqual({ scale: 1, x: 0, y: 0 });
        });

        it('a zoomed picture\'s foot rises to the bar\'s top edge, never further', () => {
            const mapper = createLiveStreamGestureMapper();
            const ctx = covered('direct', 100);
            mapper.map(event('start', 195, 350, 0, [{ x: 95, y: 350 }, { x: 295, y: 350 }]), ctx);
            const zoomed = mapper.map(event('move', 195, 350, 40, [{ x: 45, y: 350 }, { x: 345, y: 350 }]), ctx).transform;
            mapper.map(event('end', 195, 350, 50), ctx);
            expect(zoomed.scale).toBe(1.5);
            const lifted = twoFingersUp(mapper, 1000, 100, ctx).moved.transform;
            expect(lifted.scale).toBe(1.5);
            expect(700 * lifted.scale + lifted.y).toBeCloseTo(600);
        });

        it('the trackpad pointer entering the covered foot carries the picture up with it, at 1× too', () => {
            const mapper = createLiveStreamGestureMapper();
            const ctx = covered('trackpad', 100);
            mapper.map(event('start', 195, 350, 0), ctx);
            const down = mapper.map(event('move', 195, 1000, 300), ctx);
            expect(down.pointer.y).toBe(1);
            // The pointer at the picture's foot stands on the bar's top edge, not under the bar.
            expect(down.transform).toEqual({ scale: 1, x: 0, y: -100 });
        });
    });

    it('a pinch out stops at the whole picture across the pane, never smaller, and a small window keeps its resting size', () => {
        // A passive phone viewer: a desktop page held at its own size (258×162 in a 390×588 pane) rests filled.
        const phone = { viewport: { width: 390, height: 588 }, content: { x: 66, y: 0, width: 258, height: 162 }, orientation: 'portrait' } as const;
        const watch = { ...phone, mode: 'direct' as const, localZoom: true, dragPans: true, supports: () => false };
        const mapper = createLiveStreamGestureMapper();
        mapper.setRestTransform(fillViewTransform(phone.viewport, phone.content, { width: 774, height: 486 }, 3));
        mapper.map(event('start', 195, 300, 0, [{ x: 55, y: 300 }, { x: 335, y: 300 }]), watch);
        const out = mapper.map(event('move', 195, 300, 40, [{ x: 175, y: 300 }, { x: 215, y: 300 }]), watch);
        expect(out.transform.scale * phone.content.width).toBeCloseTo(phone.viewport.width, 0);
        // A small shared window rests whole at its own pixels: pinching out never blows it up to the pane.
        const tiny = { viewport: { width: 390, height: 588 }, content: { x: 160, y: 270, width: 70, height: 15 }, orientation: 'portrait' } as const;
        const small = createLiveStreamGestureMapper();
        small.map(event('start', 195, 300, 0, [{ x: 55, y: 300 }, { x: 335, y: 300 }]), { ...tiny, mode: 'direct', localZoom: true, supports: () => false });
        expect(small.map(event('move', 195, 300, 40, [{ x: 175, y: 300 }, { x: 215, y: 300 }]), { ...tiny, mode: 'direct', localZoom: true, supports: () => false }).transform.scale).toBe(1);
    });
});
