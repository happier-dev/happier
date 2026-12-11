import { afterEach, expect, it, vi } from 'vitest';

import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { createPluginSurfaceHostApi } from './createPluginSurfaceHostApi';
import { createHostedExpressionHandlers } from './hostedExpressionHandlers';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach(cleanup => cleanup()));

it('resolves a posted Studio GIF only with the mounted Home consent and provider admission', async () => {
    const media = createGifMediaSourceFixture();
    cleanups.push(media.cleanup);
    const scope = { serverId: media.serverId, accountId: 'studio-viewer' };
    const exact: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const other: ServerAccountScopeLifetime = { ...exact, scope: { ...scope, accountId: 'different-viewer' } };
    saveAccountSettings(scope, { ...settingsDefaults, askBeforeLoadingExternalGifs: true }, 1);

    let mediaLifetime = other;
    const hosted = createHostedExpressionHandlers({
        accountLifetime: exact,
        isCurrent: () => true,
        readMediaContext: () => ({ ...media.context, accountLifetime: mediaLifetime }),
    });
    cleanups.push(hosted.dispose);
    const surface = { pluginId: 'happier.design', contributionId: 'design-studio', surfaceId: 'studio',
        placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const,
        resourceScope: [], diagnostics: [] };
    const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: hosted.handlers });
    const expression = { kind: 'linked_gif', providerId: media.sourceId, vendorId: 'party-parrot',
        label: 'Party parrot', attribution: 'Gifly' };
    const resolve = (consent: boolean) => api.handleRequest({
        version: 1, requestId: String(consent), surface, method: 'resolveExpression', payload: { expression, consent },
    });

    expect(await resolve(true)).toEqual({ kind: 'unavailable' });
    mediaLifetime = exact;
    expect(await resolve(false)).toEqual({ kind: 'consent_required' });
    expect(media.execute).not.toHaveBeenCalled();
    expect(await resolve(true)).toEqual({ kind: 'linked_gif', url: 'https://media.example/party-parrot.gif',
        alt: 'Party parrot', attribution: 'Gifly' });
    media.publishBuiltInContentServices(false);
    expect(await resolve(true)).toEqual({ kind: 'unavailable' });
    expect(media.execute).toHaveBeenCalledTimes(1);
});
