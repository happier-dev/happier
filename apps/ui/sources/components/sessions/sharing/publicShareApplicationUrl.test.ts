import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildPublicShareApplicationUrl, resolvePublicShareApplicationBaseUrl } from './publicShareApplicationUrl';

const platform = vi.hoisted(() => ({ OS: 'web' }));
vi.mock('react-native', () => ({ Platform: platform }));

afterEach(() => {
    platform.OS = 'web';
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe('resolvePublicShareApplicationBaseUrl', () => {
    it.each([
        { base: '', path: '/share/token' },
        { base: '/app/', path: '/app/share/token' },
    ])('copies a public link from the web deployment at "$base"', ({ base, path }) => {
        const location = new URL('https://web.example.test' + base + '/projects/example');
        vi.stubGlobal('location', location);
        vi.stubGlobal('window', { location });
        vi.stubEnv('EXPO_BASE_URL', base);
        const applicationBaseUrl = resolvePublicShareApplicationBaseUrl();
        expect(buildPublicShareApplicationUrl({ applicationBaseUrl, token: 'token' })).toBe('https://web.example.test' + path);
        expect(applicationBaseUrl + '/projects/example').toBe('https://web.example.test' + path.replace('/share/token', '/projects/example'));
    });

    it('uses the configured public web address for links copied from native', () => {
        platform.OS = 'ios';
        vi.stubEnv('EXPO_BASE_URL', '/app');
        vi.stubEnv('EXPO_PUBLIC_HAPPY_WEBAPP_URL', ' https://public.example.test/custom ');
        expect(buildPublicShareApplicationUrl({
            applicationBaseUrl: resolvePublicShareApplicationBaseUrl(), token: 'token',
        })).toBe('https://public.example.test/custom/share/token');
    });
});

describe('buildPublicShareApplicationUrl', () => {
    it('routes a public capability to the exact shareable Home through the existing web bootstrap', () => {
        expect(buildPublicShareApplicationUrl({
            applicationBaseUrl: 'https://app.happier.dev/',
            token: 'public-token',
            serverUrl: 'https://home.example.test/',
        })).toBe('https://app.happier.dev/share/public-token?server=https%3A%2F%2Fhome.example.test');
    });

    it('keeps the released link shape when no publicly routable Home URL is available', () => {
        expect(buildPublicShareApplicationUrl({
            applicationBaseUrl: 'https://app.happier.dev',
            token: 'public-token',
            serverUrl: 'http://127.0.0.1:3005',
        })).toBe('https://app.happier.dev/share/public-token');
    });
});
