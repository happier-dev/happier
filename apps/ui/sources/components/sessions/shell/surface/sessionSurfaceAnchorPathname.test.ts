import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' } });
});

import {
    isOverlaySurfaceRoutePathname,
    resolveSurfaceRouteAnchor,
} from './sessionSurfaceAnchorPathname';

describe('sessionSurfaceAnchorPathname', () => {
    it('classifies overlay routes and their sub-routes, but not the routes they open over', () => {
        expect(isOverlaySurfaceRoutePathname('/new')).toBe(true);
        expect(isOverlaySurfaceRoutePathname('/new/')).toBe(true);
        expect(isOverlaySurfaceRoutePathname('/new?machine=m1')).toBe(true);
        expect(isOverlaySurfaceRoutePathname('/new/pick/machine')).toBe(true);
        expect(isOverlaySurfaceRoutePathname('/external/browse')).toBe(true);
        expect(isOverlaySurfaceRoutePathname('/direct/browse')).toBe(true);
        expect(isOverlaySurfaceRoutePathname('/zen/new')).toBe(true);
        expect(isOverlaySurfaceRoutePathname('/zen/view')).toBe(true);

        expect(isOverlaySurfaceRoutePathname('/')).toBe(false);
        expect(isOverlaySurfaceRoutePathname('/session/session-1')).toBe(false);
        expect(isOverlaySurfaceRoutePathname('/newsletter')).toBe(false);
        expect(isOverlaySurfaceRoutePathname('/external')).toBe(false);
        expect(isOverlaySurfaceRoutePathname('/zen')).toBe(false);
        expect(isOverlaySurfaceRoutePathname(null)).toBe(false);
    });

    it('holds the last non-overlay route while an overlay is open and hands the route back on close', () => {
        expect(resolveSurfaceRouteAnchor('/session/session-1', null).anchorPathname).toBe('/session/session-1');
        expect(resolveSurfaceRouteAnchor('/new', '/session/session-1').anchorPathname).toBe('/session/session-1');
        expect(resolveSurfaceRouteAnchor('/new/pick/machine', '/session/session-1').anchorPathname).toBe('/session/session-1');
        expect(resolveSurfaceRouteAnchor('/session/session-2', '/session/session-1').anchorPathname).toBe('/session/session-2');
    });

    it('uses the root stack Home anchor when a direct modal link has no observed background', () => {
        expect(resolveSurfaceRouteAnchor('/new', null).anchorPathname).toBe('/');
        expect(resolveSurfaceRouteAnchor('/new/pick/machine', null).anchorPathname).toBe('/');
    });

    it('keeps a surface active behind a link question', () => {
        for (const pathname of ['/share/tok-1', '/join/tok-1', '/terminal/connect']) {
            expect(resolveSurfaceRouteAnchor(pathname, null)).toEqual({ anchorPathname: '/', overlayRouteActive: true });
            expect(resolveSurfaceRouteAnchor(pathname, '/session/session-1').anchorPathname).toBe('/session/session-1');
        }
    });
});
