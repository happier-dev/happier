import { decodeJwt } from 'jose';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
});

it('issues OAuth state with the active key and accepts previous and legacy callbacks', async () => {
    const first = { id: 'auth-first', secret: 'oauth-first-signing-secret' };
    const second = { id: 'auth-second', secret: 'oauth-second-signing-secret' };
    const payload = { provider: 'github', flow: 'connect', sid: 'sid-rotation' } as const;
    vi.stubEnv('HANDY_MASTER_SECRET', 'oauth-state-legacy-secret');
    vi.stubEnv('HAPPIER_SERVER_STORAGE_KEYRING', undefined);
    vi.stubEnv('OAUTH_STATE_TTL_SECONDS', '90');

    async function boot(ring?: { active: typeof first; previous?: readonly typeof first[] }) {
        vi.stubEnv('HAPPIER_SERVER_AUTH_KEYRING', ring ? JSON.stringify(ring) : undefined);
        vi.resetModules();
        const { auth } = await import('./auth');
        await auth.init();
        return auth;
    }

    const legacy = await boot();
    const legacyState = await legacy.createOauthStateToken(payload);
    const { iat, exp } = decodeJwt(legacyState);
    expect(exp! - iat!).toBe(90);
    await expect(legacy.verifyToken(legacyState)).resolves.toBeNull();
    await expect(legacy.verifyOauthStateToken('malformed')).resolves.toBeNull();
    const firstHome = await boot({ active: first });
    const firstState = await firstHome.createOauthStateToken(payload);
    await expect(legacy.verifyOauthStateToken(firstState)).resolves.toBeNull();

    const secondHome = await boot({ active: second, previous: [first] });
    const secondState = await secondHome.createOauthStateToken(payload);
    for (const token of [legacyState, firstState, secondState]) {
        await expect(secondHome.verifyOauthStateToken(token)).resolves.toMatchObject(payload);
    }
    const withoutFirst = await boot({ active: second });
    await expect(withoutFirst.verifyOauthStateToken(firstState)).resolves.toBeNull();
}, 120_000);
