import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { firstOpenAppUrl, requireFirstOpenFixtureHome, resolveFirstOpenExternalFixture, resolveFirstOpenExternalUrls, resolveFirstOpenFixtureTarget } from './firstOpenFixtureTarget.ts';

test('shared Expo uses the disposable server and retains it on later browser routes', () => {
    const sharedExpo = 'https://expo.example.test/?server=https%3A%2F%2Fshared-home.example.test&happier_hmr=1';
    const target = resolveFirstOpenFixtureTarget({
        HAPPIER_E2E_FIRST_OPEN_SHARED_EXPO_URL: sharedExpo,
        HAPPIER_QA_STACK_RUNTIME_JSON_PATH: '/fixtures/shared-stack.runtime.json',
    });
    assert.equal(target.kind, 'shared-expo');

    const fixtureServer = 'http://127.0.0.1:31123';
    const home = firstOpenAppUrl(target.uiUrl, '/', fixtureServer);
    const restore = new URL(firstOpenAppUrl(home, '/restore?view=link'));
    assert.equal(restore.origin, new URL(sharedExpo).origin);
    assert.equal(restore.pathname, '/restore');
    assert.equal(restore.searchParams.get('server'), fixtureServer);
    assert.equal(restore.searchParams.get('happier_hmr'), '0');
    assert.equal(restore.searchParams.get('view'), 'link');
    const staleRoute = new URL(firstOpenAppUrl(home, '/?server=https://shared-home.example.test', fixtureServer));
    assert.equal(staleRoute.searchParams.get('server'), fixtureServer);
});

test('existing disposable and external launch inputs keep their modes', () => {
    assert.equal(resolveFirstOpenFixtureTarget({}).kind, 'local');
    assert.deepEqual(resolveFirstOpenFixtureTarget({ HAPPIER_QA_FIRST_OPEN_UI_URL: 'https://expo.example.test/' }),
        { kind: 'external', uiUrl: 'https://expo.example.test/' });
});

test('a current-stack journey uses its explicit Home even when other journeys borrow Expo', () => {
    const configuredApp = new URL('https://app.example.test/');
    const home = 'https://disposable-home.example.test';
    configuredApp.searchParams.set('server', home);
    const target = resolveFirstOpenExternalFixture({
        HAPPIER_QA_FIRST_OPEN_UI_URL: configuredApp.href,
        HAPPIER_E2E_FIRST_OPEN_SHARED_EXPO_URL: 'https://other-expo.example.test/',
    });
    assert.ok(target);
    const { appUrl, homeUrl } = resolveFirstOpenExternalUrls(target);
    assert.equal(homeUrl, home);
    const restore = new URL(firstOpenAppUrl(appUrl, '/restore/manual'));
    assert.equal(restore.origin, configuredApp.origin);
    assert.equal(restore.searchParams.get('server'), home);
    assert.equal(restore.searchParams.get('happier_hmr'), '0');
    assert.throws(() => resolveFirstOpenExternalUrls({ kind: 'external', uiUrl: configuredApp.origin }), /fixture Home/);
});

test('a Home unreachable from the worker stops the fixture before signup', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    try {
        await assert.rejects(requireFirstOpenFixtureHome('https://retired-home.example.test:9480'),
            /fixture setup: test worker cannot reach Home https:\/\/retired-home\.example\.test:9480 at \/v1\/features/);
    } finally {
        fetch.mockRestore();
    }
});
