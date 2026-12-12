import type { BrowserEventV1 } from '@happier-dev/protocol/browser/events/v1';
import { describe, expect, it } from 'vitest';

import { buildBrowserAdapterCapabilities } from '../adapters/capabilities';
import { readChromeTabEnd } from './chromeTabEnd';
import { applyBrowserControlEvent, createBrowserControlState } from './reducer';

const identity = { browserSessionId: 'session_1', viewId: 'chrome_tab' };

function opened(adapterKind: 'userBrowserExtension' | 'chromiumSidecar', eventId = 'opened'): BrowserEventV1 {
    return { kind: 'viewOpened', eventId, occurredAt: 1, ...identity, platform: 'web', currentUrl: 'https://example.com/login',
        target: { kind: 'streamedBrowser', targetId: 'chrome-source', streamId: 'chrome-source' }, adapterKind, engineKind: 'streamedSurface',
        adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind, supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'] }) };
}

function ended(adapterKind: 'userBrowserExtension' | 'chromiumSidecar', reasonCode: string): BrowserEventV1 {
    return { kind: 'adapterUnavailable', eventId: 'ended', occurredAt: 2, ...identity, adapterKind, reasonCode };
}

const reduce = (...events: readonly BrowserEventV1[]) => events
    .reduce(applyBrowserControlEvent, createBrowserControlState()).viewsById[identity.viewId];

describe('a Chrome tab that ended', () => {
    it.each([
        ['extension_disconnected', 'offline'], ['tab_closed', 'tabClosed'], ['user_revoked', 'takenBack'],
        ['group_exit', 'stopped'], ['debugger_detached', 'stopped'],
    ])('reads the daemon\'s %s as %s', (reasonCode, end) => {
        expect(readChromeTabEnd(reduce(opened('userBrowserExtension'), ended('userBrowserExtension', reasonCode)))).toBe(end);
    });

    it('is live again once the daemon opens the same view, as Reopen in group and a reconnect do', () => {
        const view = reduce(opened('userBrowserExtension'), ended('userBrowserExtension', 'tab_closed'), opened('userBrowserExtension', 'reopened'));
        expect(readChromeTabEnd(view)).toBeNull();
        expect(view).toMatchObject({ loadingState: 'ready', lastError: null });
    });

    it('never speaks for a managed browser, whose own recovery already does', () => {
        expect(readChromeTabEnd(reduce(opened('chromiumSidecar'), ended('chromiumSidecar', 'tab_closed')))).toBeNull();
    });
});
