import { describe, expect, it } from 'vitest';

import { isWorkspacePageOverlayRoute } from './workspacePageOverlayRoutes';

const overlays = (pathname: string, platformOs: 'web' | 'ios' = 'web', mode: 'modal' | 'screen' = 'modal') =>
    isWorkspacePageOverlayRoute({ pathname, mode, platformOs });

describe('addresses that stand over the workspace page', () => {
    it('holds New Session and the three link questions on the web', () => {
        for (const pathname of ['/new', '/new/pick/machine', '/share/tok-1', '/join/tok-1', '/terminal/connect', '/terminal/connect/']) {
            expect(overlays(pathname), pathname).toBe(true);
        }
        for (const pathname of ['/', '/share', '/share/artifact/lookup-1', '/join', '/terminal', '/restore/manual', '/teams/t/sign-in']) {
            expect(overlays(pathname), pathname).toBe(false);
        }
        expect(overlays('/new', 'web', 'screen')).toBe(false);
    });

    it('leaves the link pages alone on a native device', () => {
        expect(overlays('/share/tok-1', 'ios')).toBe(false);
        expect(overlays('/terminal/connect', 'ios')).toBe(false);
    });
});
