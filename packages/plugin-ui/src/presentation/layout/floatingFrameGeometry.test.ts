import { describe, expect, it } from 'vitest';
import {
    resolveFloatingFrameRect,
    resolveFloatingFrameResizeRect,
    resolveFloatingWindowRect,
} from './floatingFrameGeometry.js';

describe('measured floating frame placement', () => {
    it('grows to newly measured controls when they fit', () => {
        // The real Session Watch frame measures its controls after its first placement.
        const input = {
            rect: { x: 136, y: 397, width: 384, height: 280 },
            availableRect: { x: 16, y: 16, width: 914, height: 665 },
            aspectRatio: 1.6, chromeHeight: 40,
        };
        expect(resolveFloatingFrameRect(input).rect.width).toBe(384);
        const measured = resolveFloatingFrameRect({ ...input, minWidth: 453 });
        expect(measured.fits).toBe(true);
        expect(measured.rect.width).toBe(453);
        expect(measured.rect.width / (measured.rect.height - 40)).toBeCloseTo(1.6);
        expect(measured.rect.y + measured.rect.height).toBeLessThanOrEqual(681);

        // Growth still goes through placement: a newly overlapped obstacle moves the frame.
        const obstacle = { x: 550, y: 300, width: 300, height: 381 };
        const moved = resolveFloatingFrameRect({ ...input, minWidth: 453, avoidRects: [obstacle] });
        expect(moved.fits).toBe(true);
        expect(moved.rect.width).toBe(453);
        expect(moved.rect.x + moved.rect.width).toBeLessThanOrEqual(obstacle.x);

        // Room narrower than the controls shrinks the frame to the room; it is never refused.
        const narrow = resolveFloatingFrameRect({ ...input, minWidth: 915 });
        expect(narrow.fits).toBe(true);
        expect(narrow.rect.width).toBe(914);
        expect(narrow.rect.x + narrow.rect.width).toBeLessThanOrEqual(930);
    });
    it('resizes the leading-bottom grip around the trailing edge with aspect, chrome and measured limits', () => {
        const input = {
            rect: { x: 100, y: 50, width: 200, height: 165 },
            availableRect: { x: 10, y: 20, width: 800, height: 600 },
            aspectRatio: 1.6, chromeHeight: 40, minWidth: 180,
        };
        expect(resolveFloatingFrameResizeRect({ ...input, translationX: -80 })).toEqual({
            x: 20, y: 50, width: 280, height: 215,
        });
        expect(resolveFloatingFrameResizeRect({ ...input, translationX: 100 })).toEqual({
            x: 120, y: 50, width: 180, height: 152.5,
        });
        const short = resolveFloatingFrameResizeRect({ ...input, translationX: -500,
            availableRect: { x: 10, y: 20, width: 800, height: 200 } });
        expect(short.width / (short.height - 40)).toBeCloseTo(1.6);
        expect(short.y + short.height).toBeLessThanOrEqual(220);
        expect(short.x + short.width).toBe(300);
    });
    it('settles a native or web throw at its projected position through aspect and obstacle constraints', () => {
        const input = {
            rect: { x: 40, y: 50, width: 200, height: 165 },
            availableRect: { x: 10, y: 20, width: 800, height: 600 },
            projectedPoint: { x: 650, y: 500 },
            aspectRatio: 1.6, chromeHeight: 40, minWidth: 180,
            avoidRects: [{ x: 610, y: 455, width: 200, height: 165 }],
        };
        expect(resolveFloatingFrameRect(input)).toEqual({
            rect: { x: 610, y: 290, width: 200, height: 165 }, fits: true,
        });
        // A released picture stays where the person put it; only its bounds may clamp it.
        expect(resolveFloatingFrameRect({ ...input, projectedPoint: { x: 330, y: 200 }, avoidRects: [] })).toEqual({
            rect: { x: 330, y: 200, width: 200, height: 165 }, fits: true,
        });
    });
    it('keeps the closest unobstructed placement inside the measured available rect', () => {
        const result = resolveFloatingFrameRect({
            rect: { x: 810, y: 600, width: 180, height: 120 },
            availableRect: { x: 10, y: 70, width: 980, height: 650 },
            avoidRects: [{ x: 850, y: 610, width: 140, height: 110 }],
        });
        expect(result).toEqual({ rect: { x: 810, y: 490, width: 180, height: 120 }, fits: true });
    });

    it('finds a usable pocket among several measured obstacles regardless of their order', () => {
        const input = {
            rect: { x: 100, y: 100, width: 80, height: 60 },
            availableRect: { x: 0, y: 0, width: 300, height: 200 },
            avoidRects: [
                { x: 0, y: 0, width: 220, height: 130 },
                { x: 0, y: 130, width: 300, height: 70 },
            ],
        };
        const result = resolveFloatingFrameRect(input);
        expect(result.fits).toBe(true);
        expect(result.rect.x).toBe(220);
        expect(resolveFloatingFrameRect({ ...input, avoidRects: [...input.avoidRects].reverse() })).toEqual(result);
    });

    it('clips measured viewport size with the supplied aspect ratio and reports no usable space', () => {
        expect(resolveFloatingFrameRect({
            rect: { x: 0, y: 0, width: 600, height: 400 },
            availableRect: { x: 16, y: 60, width: 358, height: 120 }, aspectRatio: 1.5,
        })).toEqual({ rect: { x: 16, y: 60, width: 180, height: 120 }, fits: true });
        expect(resolveFloatingFrameRect({
            rect: { x: 0, y: 0, width: 80, height: 60 },
            availableRect: { x: 0, y: 0, width: 100, height: 100 },
            avoidRects: [{ x: 0, y: 0, width: 100, height: 100 }],
        }).fits).toBe(false);
    });

    it('keeps the body aspect outside the chrome when the space is short and shrinks below the controls minimum instead of refusing', () => {
        // A 400-wide frame with 40 px of chrome above a 1.6 body asks for 290 px; only 120 px is free.
        const short = resolveFloatingFrameRect({
            rect: { x: 0, y: 0, width: 400, height: 290 },
            availableRect: { x: 0, y: 0, width: 600, height: 120 },
            aspectRatio: 1.6, chromeHeight: 40,
        });
        expect(short.fits).toBe(true);
        expect(short.rect.width).toBeCloseTo(128);
        expect(short.rect.width / (short.rect.height - 40)).toBeCloseTo(1.6);

        // The viewport decides: a minimum the room cannot hold still yields the clamped frame.
        const squeezed = resolveFloatingFrameRect({
            rect: { x: 0, y: 0, width: 400, height: 290 },
            availableRect: { x: 0, y: 0, width: 600, height: 120 },
            aspectRatio: 1.6, chromeHeight: 40, minWidth: 240,
        });
        expect(squeezed.fits).toBe(true);
        expect(squeezed.rect.width).toBeCloseTo(128);
        // No body height at all never fits.
        expect(resolveFloatingFrameRect({
            rect: { x: 0, y: 0, width: 400, height: 290 },
            availableRect: { x: 0, y: 0, width: 600, height: 36 },
            aspectRatio: 1.6, chromeHeight: 40,
        }).fits).toBe(false);
    });
});

describe('freeform floating window placement', () => {
    const viewport = { x: 16, y: 24, width: 800, height: 600 };
    const windowGeometry = {
        rect: { x: 150, y: 180, width: 420, height: 400 },
        availableRect: viewport,
        minWidth: 310,
        minHeight: 230,
        headerHeight: 36,
    };

    it('moves freely across the viewport and keeps the header reachable at its edges', () => {
        expect(resolveFloatingWindowRect({
            ...windowGeometry,
            gesture: { kind: 'move', deltaX: 120, deltaY: 210 },
        })).toEqual({ x: 270, y: 390, width: 420, height: 400 });
        expect(resolveFloatingWindowRect({
            ...windowGeometry,
            gesture: { kind: 'move', deltaX: 700, deltaY: 600 },
        })).toEqual({ x: 396, y: 588, width: 420, height: 400 });
    });

    it('resizes width and height independently with the caller’s usable layout floor', () => {
        expect(resolveFloatingWindowRect({
            ...windowGeometry,
            gesture: { kind: 'resize', deltaX: 70, deltaY: -40 },
        })).toEqual({ x: 150, y: 180, width: 490, height: 360 });
        expect(resolveFloatingWindowRect({
            ...windowGeometry,
            gesture: { kind: 'resize', deltaX: -300, deltaY: -300 },
        })).toEqual({ x: 150, y: 180, width: 310, height: 230 });
    });

    it('resizes from any edge or corner, keeping the opposite edges where they were', () => {
        const resize = (edge: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw', deltaX: number, deltaY: number) =>
            resolveFloatingWindowRect({ ...windowGeometry, gesture: { kind: 'resize', edge, deltaX, deltaY } });
        // A side edge changes one axis only, whatever the pointer does on the other.
        expect(resize('e', 60, 90)).toEqual({ x: 150, y: 180, width: 480, height: 400 });
        expect(resize('s', 60, -50)).toEqual({ x: 150, y: 180, width: 420, height: 350 });
        // The leading and top edges move the window so its right and bottom edges stay put.
        expect(resize('w', -40, 90)).toEqual({ x: 110, y: 180, width: 460, height: 400 });
        expect(resize('n', 30, 50)).toEqual({ x: 150, y: 230, width: 420, height: 350 });
        expect(resize('nw', 20, -30)).toEqual({ x: 170, y: 150, width: 400, height: 430 });
        expect(resize('sw', -10, 20)).toEqual({ x: 140, y: 180, width: 430, height: 420 });
        expect(resize('ne', 10, 20)).toEqual({ x: 150, y: 200, width: 430, height: 380 });
        // The layout floor holds from every side, and the anchored edge still stays put.
        expect(resize('w', 400, 0)).toEqual({ x: 260, y: 180, width: 310, height: 400 });
        expect(resize('n', 0, 400)).toEqual({ x: 150, y: 350, width: 420, height: 230 });
        // Growing past the viewport's leading or top edge stops there, so the header stays reachable.
        expect(resize('w', -400, 0)).toEqual({ x: 16, y: 180, width: 554, height: 400 });
        expect(resize('n', 0, -400)).toEqual({ x: 150, y: 24, width: 420, height: 556 });
    });

    it('keeps an oversized restored window reachable when the viewport shrinks', () => {
        const input = {
            ...windowGeometry,
            rect: { x: 502, y: 600, width: 530, height: 540 },
            availableRect: { x: 20, y: 44, width: 340, height: 220 },
        };
        const restored = resolveFloatingWindowRect(input);
        // Wider than the viewport, the header slides between both edges; taller, the window shrinks to the viewport.
        expect(restored).toEqual({ x: 20, y: 228, width: 530, height: 220 });
        expect(resolveFloatingWindowRect({
            ...input,
            rect: restored,
            gesture: { kind: 'move', deltaX: -900, deltaY: -900 },
        })).toEqual({ x: -170, y: 44, width: 530, height: 220 });
    });

    it('grows upward when its content needs more room than it has below, and stays where a person moved it', () => {
        const bottom = viewport.y + viewport.height;
        const rect = { ...windowGeometry.rect, y: bottom - 300, height: 280 };
        // A question arrives above the message box: its answer button must not end up under the screen's edge.
        const asked = resolveFloatingWindowRect({ ...windowGeometry, rect, minHeight: 400 });
        expect(asked.height).toBe(400);
        expect(asked.y + asked.height).toBe(bottom);
        // A window moved partly below the edge on purpose is not pulled back while its content still fits.
        const lowered = { ...rect, y: bottom - 100 };
        expect(resolveFloatingWindowRect({ ...windowGeometry, rect: lowered })).toEqual(lowered);
    });

    it('never grows taller than the viewport, so the bottom resize control is reachable once the header is at the top', () => {
        const grown = resolveFloatingWindowRect({ ...windowGeometry, gesture: { kind: 'resize', deltaX: 0, deltaY: 900 } });
        expect(grown.height).toBe(viewport.height);
        const atTop = resolveFloatingWindowRect({ ...windowGeometry, rect: grown, gesture: { kind: 'move', deltaX: 0, deltaY: -900 } });
        expect(atTop.y + atTop.height).toBeLessThanOrEqual(viewport.y + viewport.height);

        // A viewport shorter than the layout floor still wins: the control stays on screen.
        const short = { ...viewport, height: 180 };
        const squeezed = resolveFloatingWindowRect({ ...windowGeometry, availableRect: short });
        expect(squeezed.height).toBe(180);
        expect(resolveFloatingWindowRect({ ...windowGeometry, availableRect: short, rect: { ...squeezed, y: short.y } }).y + squeezed.height)
            .toBeLessThanOrEqual(short.y + short.height);
    });
});
