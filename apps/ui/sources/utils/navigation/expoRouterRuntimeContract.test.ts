/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import { mountInstalledExpoRuntimeRouter } from '@/dev/testkit/runtime/installedExpoRuntimeRouter';

afterEach(standardCleanup);

describe('installed Expo dynamic runtime navigation contract', () => {
    it.each(['push', 'navigate', 'replace'] as const)('keeps the SDK %s operation and unknown internal route handling', async (method) => {
        const sdk = await mountInstalledExpoRuntimeRouter();
        await sdk.navigate(method, '/future/route?value=a%26b#anchor');
        await vi.waitFor(() => { expect(sdk.href).toBe('/future/route?value=a%26b#anchor'); });
        expect(sdk.route).toMatchObject({ name: '+not-found', params: { value: 'a&b' } });
        expect(sdk.canGoBack).toBe(method !== 'replace');
    });

    it('keeps object parameter encoding in the installed serializer', async () => {
        const sdk = await mountInstalledExpoRuntimeRouter();
        await sdk.navigate('replace', { pathname: '/session/[id]', params: { id: 'part/42', returnTo: '/settings?x=a&b' } });
        await vi.waitFor(() => { expect(sdk.href).toBe('/session/part%2F42?returnTo=%2Fsettings%3Fx%3Da%26b'); });
        expect(sdk.route.params).toMatchObject({ id: 'part/42', returnTo: '/settings?x=a&b' });
    });

    it('keeps relative document resolution and parent-back semantics', async () => {
        const sdk = await mountInstalledExpoRuntimeRouter('/settings/old');
        await sdk.navigate('push', './new?value=a%26b');
        await vi.waitFor(() => { expect(sdk.href).toBe('/settings/new?value=a%26b'); });
        expect(sdk.route.params).toMatchObject({ section: 'new', value: 'a&b' });
        await sdk.navigate('replace', '..');
        await vi.waitFor(() => { expect(sdk.href).toBe('/settings/old'); });
        expect(sdk.route.params).toMatchObject({ section: 'old' });
        expect(sdk.canGoBack).toBe(false);
    });

    it('retains external URL handling without leaving the internal route', async () => {
        const sdk = await mountInstalledExpoRuntimeRouter();
        await sdk.navigate('push', 'https://example.test/path?value=a%26b');
        expect(sdk.openedUrls).toEqual(['https://example.test/path?value=a%26b']);
        expect(sdk.href).toBe('/');
        expect(sdk.route.name).toBe('index');
        expect(sdk.canGoBack).toBe(false);
    });
});
