import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllEnvs());

it.each([
    ['alpha', 'https://api-alpha.happier.dev'],
    ['preview', 'https://api.happier.dev'],
])('reads the Community catalog of the %s channel', async (channel, origin) => {
    // As the release builds do: one default profile for every channel.
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({ accountService: { url: 'https://api.happier.dev' } }));
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL', channel);
    vi.resetModules();
    const { APP_HAPPIER_COMMUNITY_SOURCE } = await import('./appRegistrySources');
    expect(APP_HAPPIER_COMMUNITY_SOURCE).toMatchObject({ url: `${origin}/v1/community-index/catalog.json` });
});
