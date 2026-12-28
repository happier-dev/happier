import { describe, expect, it } from 'vitest';

import { buildBrowserStreamSidebandControl, buildBrowserViewerInput } from './browserStreamSidebandControl';
import { MachineLiveStreamControlSidebandV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/controlV1';

const ids = { sourceId: 'browser-view:s:v', streamId: 'browser-live:m:s:v:tab', eventId: 'event_1' } as const;
// A 1000×500 viewer showing a 500×500 page `contain`-fitted: the page is drawn at x 250..750.
const geometry = { orientation: 'portrait', viewport: { width: 1000, height: 500 }, content: { x: 250, y: 0, width: 500, height: 500 } } as const;

describe('buildBrowserStreamSidebandControl', () => {
    it('preserves modified keys and modified right double clicks through the strict sideband consumer', () => {
        const key = buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'keyboard_key', key: 'Tab', modifiers: ['control', 'shift'] } });
        expect(key).toMatchObject({ kind: 'keyboard_key', key: 'Tab', modifiers: ['control', 'shift'] });
        expect(MachineLiveStreamControlSidebandV1Schema.safeParse(key).success).toBe(true);
        const click = buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'tap', point: { x: 0.5, y: 0.5 }, button: 'right', clickCount: 2, modifiers: ['meta'], ...geometry } });
        expect(click).toMatchObject({ kind: 'tap', button: 'right', clickCount: 2, modifiers: ['meta'] });
        expect(MachineLiveStreamControlSidebandV1Schema.safeParse(click).success).toBe(true);
    });

    it('maps held browser pointer input and native wheel and drag without dropping their coordinates', () => {
        expect(buildBrowserViewerInput({ kind: 'pointer', phase: 'down', point: { x: 0.5, y: 0.5 }, ...geometry }))
            .toMatchObject({ kind: 'pointer', action: 'down', x: 0.5, y: 0.5 });
        expect(buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'wheel', point: { x: 0.5, y: 0.5 }, deltaX: 4, deltaY: -10, ...geometry } }))
            .toMatchObject({ kind: 'wheel', x: 0.5, y: 0.5, deltaX: 4, deltaY: -10 });
        expect(buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'drag', from: { x: 0.5, y: 0.5 }, to: { x: 0.75, y: 1 }, ...geometry } }))
            .toMatchObject({ kind: 'drag', fromX: 0.5, fromY: 0.5, toX: 1, toY: 1 });
    });
    it('releases a held pointer on the inclusive right edge of a contained page', () => {
        const viewport = { width: 1200, height: 600 };
        const width = 1920 * (600 / 1080);
        const content = { x: (viewport.width - width) / 2, y: 0, width, height: 600 };
        const held = { kind: 'pointer', orientation: 'landscapeLeft', viewport, content } as const;
        const event = (phase: 'down' | 'up' | 'cancel', x: number) =>
            buildBrowserViewerInput({ ...held, phase, point: { x, y: 0.5 } });
        const edge = (content.x + width) / viewport.width;
        for (const release of ['up', 'cancel'] as const) {
            expect(event('down', 0.5)).toMatchObject({ action: 'down', x: 0.5, y: 0.5 });
            expect(event(release, edge)).toMatchObject({ action: release, x: 1, y: 0.5 });
        }
        expect(event('down', 1)).toBeNull();
    });

    it('normalizes hover within the drawn page and drops letterbox hover', () => {
        expect(buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'move', point: { x: 0.25, y: 0.2 }, ...geometry } }))
            .toEqual({ v: 1, ...ids, kind: 'move', x: 0, y: 0.2 });
        expect(buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'move', point: { x: 0.1, y: 0.2 }, ...geometry } }))
            .toBeNull();
    });
    it('sends a tap at the page point under the pointer, not the viewer point (letterboxed frame)', () => {
        // Viewer-normalized (0.5, 0.5) is the middle of the drawn page.
        expect(buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'tap', point: { x: 0.5, y: 0.5 }, ...geometry } }))
            .toEqual({ v: 1, ...ids, kind: 'tap', x: 0.5, y: 0.5 });
        // The left edge of the drawn page.
        expect(buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'tap', point: { x: 0.25, y: 0.2 }, ...geometry } }))
            .toMatchObject({ kind: 'tap', x: 0, y: 0.2 });
    });

    it('drops input that lands in the letterbox, outside the page', () => {
        expect(buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'tap', point: { x: 0.1, y: 0.5 }, ...geometry } }))
            .toBeNull();
    });

    it('maps a swipe to the scroll control and passes typed text and keys through', () => {
        expect(buildBrowserStreamSidebandControl({
            ...ids,
            gesture: { kind: 'swipe', from: { x: 0.5, y: 0.8 }, to: { x: 0.5, y: 0.2 }, ...geometry },
        })).toMatchObject({ kind: 'swipe', fromX: 0.5, fromY: 0.8, toX: 0.5, toY: 0.2 });
        expect(buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'keyboard_text', text: 'a' } }))
            .toEqual({ v: 1, ...ids, kind: 'keyboard_text', text: 'a' });
        expect(buildBrowserStreamSidebandControl({ ...ids, gesture: { kind: 'keyboard_key', key: 'Enter' } }))
            .toMatchObject({ kind: 'keyboard_key', key: 'Enter' });
    });

    it('sends nothing for gestures a browser page has no meaning for', () => {
        expect(buildBrowserStreamSidebandControl({
            ...ids,
            gesture: { kind: 'pinch', center: { x: 0.5, y: 0.5 }, startDistance: 10, endDistance: 40, ...geometry },
        })).toBeNull();
    });
});
