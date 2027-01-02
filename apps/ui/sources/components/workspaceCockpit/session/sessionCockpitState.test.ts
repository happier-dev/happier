import { describe, expect, it } from 'vitest';

import { resolveRightSidebarMobileSurface } from '@/components/appShell/rightSidebar/rightSidebarMobileProjection';
import { resolveRightSidebarTabs } from '@/components/appShell/rightSidebar/rightSidebarTabRegistry';
import {
    resolveSessionCockpitLandingSurface,
    resolveSessionCockpitLegacyLeafRedirect,
    resolveSessionMobileSurfaceIntent,
    resolveSessionCockpitRouteFromPathname,
    resolveSessionPaneIntentSurface,
    resolveSessionRoutePathForSurface,
    resolveSessionRightTabIdForSurface,
    shouldUseSessionCockpitExperience,
    shouldRouteSessionCockpitSurfacePressThroughUrl,
} from './sessionCockpitState';

describe('sessionCockpitState', () => {
    it('keeps a legacy Terminal URL until the Terminal decision settles', () => {
        const input = { leaf: 'terminal', sessionId: 's1', params: { serverId: 'home-b' }, terminalTabAvailable: false } as const;
        const pending = { ...input, terminalDecisionPending: true };
        expect(resolveSessionCockpitLegacyLeafRedirect(pending)).toBeNull();
        expect(resolveSessionCockpitLegacyLeafRedirect(input)).toContain('mobileSurface=chat');
        expect(resolveSessionCockpitLegacyLeafRedirect({ ...input, terminalTabAvailable: true })).toContain('mobileSurface=terminal');
    });

    it('opens the same Skills destination from retained pane state and an exact Home route', () => {
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', activeRightTabId: 'skills' })).toBe('skills');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'skills' })).toBe('skills');
        expect(resolveSessionRightTabIdForSurface('skills', false)).toBe('skills');
        expect(resolveSessionRoutePathForSurface('s1', 'skills', { serverId: 'home-a' }))
            .toBe('/session/s1?mobileSurface=skills&serverId=home-a');
    });
    it('lands a cockpit that mounts with the Session viewer presented on Chat, where it docks, whatever projection was retained', () => {
        expect(resolveSessionCockpitLandingSurface('browser', true)).toBe('chat');
        expect(resolveSessionCockpitLandingSurface('tabs', true)).toBe('chat');
        expect(resolveSessionCockpitLandingSurface('plugin:acme:panel', true)).toBe('chat');
        expect(resolveSessionCockpitLandingSurface('browser', false)).toBe('browser');
    });

    it('lets a URL that names its own surface win over the open sidebar tab it still carries', () => {
        // Show companion with Work open: `?right=agents&mobileSurface=companion` is a Companion request.
        expect(resolveSessionPaneIntentSurface({ rightTabId: 'agents' }, true, 'companion')).toBe('companion');
        expect(resolveSessionPaneIntentSurface({ rightTabId: 'browser' }, true, 'browser')).toBe('browser');
        expect(resolveSessionPaneIntentSurface({ rightTabId: 'agents' }, true, null)).toBe('agents');
        expect(resolveSessionPaneIntentSurface({ rightTabId: 'agents' }, true)).toBe('agents');
    });

    it('preserves Collaboration intent and exact Home through the root route', () => {
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'collaboration' })).toBe('collaboration');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', activeRightTabId: 'collaboration' })).toBe('collaboration');
        expect(resolveSessionRoutePathForSurface('same-id', 'collaboration', { serverId: 'other-home' }))
            .toBe('/session/same-id?mobileSurface=collaboration&serverId=other-home');
        expect(resolveSessionRightTabIdForSurface('collaboration', false)).toBe('collaboration');
    });

    it('gives phones the one Agents roster as a Session surface, reachable by route and from the sidebar tab (B18)', () => {
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'agents' })).toBe('agents');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', activeRightTabId: 'agents' })).toBe('agents');
        expect(resolveSessionRoutePathForSurface('s1', 'agents', { serverId: 'home-a' }))
            .toBe('/session/s1?mobileSurface=agents&serverId=home-a');
        expect(resolveSessionRightTabIdForSurface('agents', false)).toBe('agents');
        const agents = resolveRightSidebarTabs({ scope: 'session', presentation: 'mobile' }).find((tab) => tab.id === 'agents');
        expect(agents && resolveRightSidebarMobileSurface(agents, 'session')).toBe('agents');
    });

    it('maps legacy fullscreen subroutes to cockpit surfaces', () => {
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'files' })).toBe('browse');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'git' })).toBe('git');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'details' })).toBe('tabs');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'terminal', terminalTabAvailable: true })).toBe('terminal');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'terminal', terminalTabAvailable: false })).toBe('chat');
    });

    it('resolves index-route intent from live pane state before falling back to chat', () => {
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', activeRightTabId: 'git' })).toBe('git');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', activeRightTabId: 'files' })).toBe('browse');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', activeRightTabId: 'terminal', terminalTabAvailable: true })).toBe('terminal');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', activeRightTabId: 'browser' })).toBe('browser');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', activeRightTabId: 'services' })).toBe('services');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', activeRightTabId: 'navigation' })).toBe('navigation');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', detailsTargetPresent: true })).toBe('tabs');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index' })).toBe('chat');
    });

    it('lets persisted mobile surface state override the default chat fallback', () => {
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'tabs' })).toBe('tabs');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'browse' })).toBe('browse');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'browser' })).toBe('browser');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'services' })).toBe('services');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'navigation' })).toBe('navigation');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'companion' })).toBe('companion');
        expect(
            resolveSessionMobileSurfaceIntent({
                routeKind: 'index',
                activeRightTabId: 'terminal',
                persistedSurface: 'chat',
                terminalTabAvailable: true,
            }),
        ).toBe('chat');
    });

    it('admits the Companion route hint on every Home once the route resolves to an exact Session', () => {
        // Companion's first-party Session Summary is composed from Session facts
        // alone, so a Home that serves no Board still opens the destination; only
        // the Board content it can present follows `sessions.board`.
        expect(shouldUseSessionCockpitExperience({
            cockpitEnabled: false,
            explicitSurface: 'companion',
            sessionAddressQualified: true,
        })).toBe(true);
        // An unresolved route has no Session to summarise.
        expect(shouldUseSessionCockpitExperience({
            cockpitEnabled: false,
            explicitSurface: 'companion',
        })).toBe(false);
        expect(shouldUseSessionCockpitExperience({
            cockpitEnabled: false,
            explicitSurface: 'companion',
            sessionAddressQualified: false,
        })).toBe(false);
        // Other route hints retain the classic presentation.
        expect(shouldUseSessionCockpitExperience({
            cockpitEnabled: false,
            explicitSurface: 'chat',
            sessionAddressQualified: true,
        })).toBe(false);
        expect(shouldUseSessionCockpitExperience({
            cockpitEnabled: false,
            explicitSurface: 'unknown',
            sessionAddressQualified: true,
        })).toBe(false);
        expect(shouldUseSessionCockpitExperience({
            cockpitEnabled: true,
            explicitSurface: 'companion',
        })).toBe(true);
    });

    it('opens an addressed Browser surface from a classic Session route', () => {
        expect(shouldUseSessionCockpitExperience({
            cockpitEnabled: false,
            explicitSurface: 'browser',
            sessionAddressQualified: true,
        })).toBe(true);
        expect(shouldUseSessionCockpitExperience({
            cockpitEnabled: false,
            explicitSurface: 'browser',
        })).toBe(false);
    });

    it('falls back to chat when persisted mobile surface state is stale or unknown', () => {
        expect(
            resolveSessionMobileSurfaceIntent({
                routeKind: 'index',
                persistedSurface: 'preview',
                detailsTargetPresent: true,
                activeRightTabId: 'git',
            }),
        ).toBe('git');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'browser-preview' })).toBe('chat');
        expect(resolveSessionMobileSurfaceIntent({ routeKind: 'index', persistedSurface: 'plugin:' })).toBe('chat');
    });

    it('falls back to chat when the persisted terminal surface is unavailable', () => {
        expect(
            resolveSessionMobileSurfaceIntent({
                routeKind: 'index',
                persistedSurface: 'terminal',
                terminalTabAvailable: false,
                detailsTargetPresent: true,
                activeRightTabId: 'files',
            }),
        ).toBe('chat');
    });

    it('maps cockpit browseable surfaces back to shared right-tab ids', () => {
        expect(resolveSessionRightTabIdForSurface('browse', true)).toBe('files');
        expect(resolveSessionRightTabIdForSurface('git', true)).toBe('git');
        expect(resolveSessionRightTabIdForSurface('terminal', true)).toBe('terminal');
        expect(resolveSessionRightTabIdForSurface('terminal', false)).toBeNull();
        expect(resolveSessionRightTabIdForSurface('browser', true)).toBe('browser');
        expect(resolveSessionRightTabIdForSurface('services', true)).toBe('services');
        expect(resolveSessionRightTabIdForSurface('navigation', true)).toBe('navigation');
        expect(resolveSessionRightTabIdForSurface('chat', true)).toBeNull();
        expect(resolveSessionRightTabIdForSurface('tabs', true)).toBeNull();
        expect(resolveSessionRightTabIdForSurface('companion', true)).toBeNull();
    });

    // Owner 2026-11-17: every cockpit tab is a peer view of the one Session route, so a press moves only its
    // `mobileSurface` query (the retained cockpit stays mounted) and never a `/files|git|details|terminal` leaf.
    it('builds canonical session cockpit route paths for each surface on the Session route itself', () => {
        expect(resolveSessionRoutePathForSurface('session-1', 'chat')).toBe('/session/session-1?mobileSurface=chat');
        expect(resolveSessionRoutePathForSurface('session-1', 'browse')).toBe('/session/session-1?mobileSurface=browse');
        expect(resolveSessionRoutePathForSurface('session-1', 'git')).toBe('/session/session-1?mobileSurface=git');
        expect(resolveSessionRoutePathForSurface('session-1', 'tabs')).toBe('/session/session-1?mobileSurface=tabs');
        expect(resolveSessionRoutePathForSurface('session-1', 'terminal')).toBe('/session/session-1?mobileSurface=terminal');
        expect(resolveSessionRoutePathForSurface('session-1', 'browser')).toBe('/session/session-1?mobileSurface=browser');
        expect(resolveSessionRoutePathForSurface('session-1', 'services')).toBe('/session/session-1?mobileSurface=services');
        expect(resolveSessionRoutePathForSurface('session-1', 'navigation')).toBe('/session/session-1?mobileSurface=navigation');
        expect(resolveSessionRoutePathForSurface('session-1', 'companion')).toBe('/session/session-1?mobileSurface=companion');
    });

    it('preserves scoped route params when building cockpit route paths', () => {
        expect(resolveSessionRoutePathForSurface('session-1', 'chat', {
            serverId: 'server-b',
        })).toBe('/session/session-1?mobileSurface=chat&serverId=server-b');
        expect(resolveSessionRoutePathForSurface('session-1', 'git', {
            serverId: 'server-b',
        })).toBe('/session/session-1?mobileSurface=git&serverId=server-b');
        expect(resolveSessionRoutePathForSurface('session-1', 'tabs', {
            serverId: 'server-b',
            query: {
                details: 'file',
                path: 'src/index.ts',
            },
        })).toBe('/session/session-1/details?serverId=server-b&details=file&path=src%2Findex.ts');
    });

    it('reads an old cockpit tab link as a redirect to its surface on the Session route', () => {
        expect(resolveSessionCockpitLegacyLeafRedirect({ leaf: 'files', sessionId: 'session-1', params: { serverId: 'server-b', jumpSeq: '4' }, terminalTabAvailable: true }))
            .toBe('/session/session-1?mobileSurface=browse&serverId=server-b&jumpSeq=4');
        expect(resolveSessionCockpitLegacyLeafRedirect({ leaf: 'git', sessionId: 'session-1', params: {}, terminalTabAvailable: true }))
            .toBe('/session/session-1?mobileSurface=git');
        expect(resolveSessionCockpitLegacyLeafRedirect({ leaf: 'terminal', sessionId: 'session-1', params: {}, terminalTabAvailable: true }))
            .toBe('/session/session-1?mobileSurface=terminal');
        expect(resolveSessionCockpitLegacyLeafRedirect({ leaf: 'terminal', sessionId: 'session-1', params: {}, terminalTabAvailable: false }))
            .toBe('/session/session-1?mobileSurface=chat');
        expect(resolveSessionCockpitLegacyLeafRedirect({ leaf: 'details', sessionId: 'session-1', params: { serverId: 'server-b' }, terminalTabAvailable: true }))
            .toBe('/session/session-1?mobileSurface=tabs&serverId=server-b');
        // A Details link that names a page is that page's own destination, not the Tabs surface.
        expect(resolveSessionCockpitLegacyLeafRedirect({ leaf: 'details', sessionId: 'session-1', params: { details: 'file', path: 'a.ts' }, terminalTabAvailable: true }))
            .toBeNull();
        expect(resolveSessionCockpitLegacyLeafRedirect({ leaf: 'info', sessionId: 'session-1', params: {}, terminalTabAvailable: true })).toBeNull();
        expect(resolveSessionCockpitLegacyLeafRedirect({ leaf: 'index', sessionId: 'session-1', params: {}, terminalTabAvailable: true })).toBeNull();
    });

    it('falls back away from the terminal surface in route parsing when the terminal tab is unavailable', () => {
        expect(
            resolveSessionCockpitRouteFromPathname('/session/session-1/terminal', null, false),
        ).toEqual({
            sessionId: 'session-1',
            surface: 'chat',
        });
    });

    it('keeps cockpit routing active for nested legacy surface paths', () => {
        expect(resolveSessionCockpitRouteFromPathname('/session/session-1/files/browse')).toEqual({
            sessionId: 'session-1',
            surface: 'browse',
        });
        expect(resolveSessionCockpitRouteFromPathname('/session/session-1/git/diff')).toEqual({
            sessionId: 'session-1',
            surface: 'git',
        });
        expect(resolveSessionCockpitRouteFromPathname('/session/session-1/details/files')).toEqual({
            sessionId: 'session-1',
            surface: 'tabs',
        });
    });

    it('lets an explicit root-route surface hint override stale persisted surface state', () => {
        expect(
            resolveSessionCockpitRouteFromPathname('/session/session-1', 'terminal', true, 'chat'),
        ).toEqual({
            sessionId: 'session-1',
            surface: 'chat',
        });
        expect(
            resolveSessionCockpitRouteFromPathname('/session/session-1', 'git', true, 'browser'),
        ).toEqual({
            sessionId: 'session-1',
            surface: 'browser',
        });
        expect(
            resolveSessionCockpitRouteFromPathname('/session/session-1', 'browser', true, 'services'),
        ).toEqual({
            sessionId: 'session-1',
            surface: 'services',
        });
        expect(
            resolveSessionCockpitRouteFromPathname('/session/session-1', 'chat', true, 'navigation'),
        ).toEqual({
            sessionId: 'session-1',
            surface: 'navigation',
        });
    });

    it.each(['/session/session-1', '/session/session-1/files', '/session/session-1/git'])(
        'keeps the Session route %s when Tabs presents its empty scene', (pathname) => {
            expect(shouldRouteSessionCockpitSurfacePressThroughUrl({
                pathname, sessionId: 'session-1', surface: 'tabs',
                explicitRootSurfaceHint: 'chat',
            })).toBe(false);
        });

    it('keeps routes that already select the requested surface', () => {
        expect(shouldRouteSessionCockpitSurfacePressThroughUrl({
            pathname: '/session/session-1/files',
            sessionId: 'session-1',
            surface: 'browse',
        })).toBe(false);
        expect(shouldRouteSessionCockpitSurfacePressThroughUrl({
            pathname: '/session/session-1',
            sessionId: 'session-1',
            surface: 'browser',
            explicitRootSurfaceHint: 'browser',
        })).toBe(false);
    });
});
