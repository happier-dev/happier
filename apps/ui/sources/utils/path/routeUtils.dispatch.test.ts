/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import { mountInstalledExpoRuntimeRouter } from '@/dev/testkit/runtime/installedExpoRuntimeRouter';
import { admitInternalRouteHref } from './routeUtils';

afterEach(standardCleanup);

describe('admitted dynamic destinations through installed Expo dispatch', () => {
    it('rejects unsafe paths before they can reach either internal navigation or external URL opening', async () => {
        const sdk = await mountInstalledExpoRuntimeRouter();
        for (const destination of ['https://example.test/session/42', '//example.test/session/42', '/session/%5c42', '/session/%0a42',
            { pathname: '//example.test/session/[id]', params: { id: '42' } }]) {
            expect(() => admitInternalRouteHref(destination)).toThrow();
        }
        expect(sdk.href).toBe('/');
        expect(sdk.route.name).toBe('index');
        expect(sdk.canGoBack).toBe(false);
        expect(sdk.openedUrls).toEqual([]);
    });

    it('navigates a dynamic path without decoding its already serialized query a second time', async () => {
        const sdk = await mountInstalledExpoRuntimeRouter();
        const href = '/session/42?returnTo=%2Fsettings%3Fx%3Da%26b&literal=%252F#anchor';
        await sdk.navigate('push', admitInternalRouteHref(href));
        await vi.waitFor(() => { expect(sdk.href).toBe(href); });
        // The address keeps the literal escape; Expo's own param reader decodes the value once more.
        expect(sdk.route.params).toMatchObject({ id: '42', returnTo: '/settings?x=a&b', literal: '/' });
    });

    it('keeps pathname parameters with their values until Expo serializes them once', async () => {
        const sdk = await mountInstalledExpoRuntimeRouter();
        await sdk.navigate('replace', admitInternalRouteHref({ pathname: '/session/[id]', params: {
            id: 'part/42', returnTo: 'https://home.test/settings?x=a&b', literal: '%2F',
        } }));
        await vi.waitFor(() => { expect(sdk.href).toBe('/session/part%2F42?returnTo=https%3A%2F%2Fhome.test%2Fsettings%3Fx%3Da%26b&literal=%252F'); });
        expect(sdk.route.params).toMatchObject({ id: 'part/42', returnTo: 'https://home.test/settings?x=a&b', literal: '/' });
    });
});
