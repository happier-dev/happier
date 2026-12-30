import { describe, expect, it } from 'vitest';

import { readPageEditorAvailability, reopenConnectedPageInManagedBrowser } from './availability';
import type { PageEditorBrowserView } from './types';

const connected = {
    adapterKind: 'userBrowserExtension',
    engineKind: 'streamedSurface',
    target: { kind: 'streamedBrowser', targetId: 'target', streamId: 'stream' },
    platform: 'web',
    currentUrl: 'https://example.test/checkout?cart=1#delivery',
    pendingUrl: 'https://example.test/account',
} as const satisfies PageEditorBrowserView;

const managed = { ...connected, adapterKind: 'chromiumSidecar' } as const;

describe('page editor availability', () => {
    it('sends connected Chrome to the managed opener with the current page address', async () => {
        expect(readPageEditorAvailability(connected, 'env')).toEqual({ kind: 'connectedChrome' });

        const output = await reopenConnectedPageInManagedBrowser(connected, (target, options) => ({ target, options }));
        expect(output).toMatchObject({
            target: { kind: 'externalUrl', url: connected.currentUrl },
            options: { platform: 'web', engineOverride: 'managed' },
        });
    });

    it('uses the Environment match for a managed page only', () => {
        expect(readPageEditorAvailability(managed, null)).toEqual({ kind: 'noEnvironment' });
        expect(readPageEditorAvailability(managed, 'env')).toEqual({ kind: 'ready', environmentId: 'env' });
        expect(readPageEditorAvailability({ ...managed, engineKind: 'desktopWebView' }, 'env'))
            .toEqual({ kind: 'unsupportedTarget' });
    });
});
