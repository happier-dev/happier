import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

test('the release App token is minted on demand and renewed before expiry on both hosts', async (t) => {
  const { createReleaseAppTokenProvider } = await import('./mint-release-app-token.mjs');
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 14) });
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const env = { RELEASE_BOT_APP_ID: 'fixture', RELEASE_BOT_PRIVATE_KEY: privateKey };
  const minted = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/installation')) return Response.json({ id: 12 });
    minted.push(JSON.parse(options.body));
    return Response.json({ token: `token-${minted.length}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  });
  // GitHub refuses a tag on a source whose workflow files no branch still has without workflows:write.
  for (const [mode, permissions] of [
    ['hosted', { contents: 'read' }], ['local', { contents: 'write', workflows: 'write' }],
  ]) {
    const before = minted.length;
    const token = createReleaseAppTokenProvider('happier-dev/happier', () => env, mode);
    assert.equal(minted.length, before);
    const first = `token-${before + 1}`;
    assert.deepEqual(await Promise.all([token(), token()]), [first, first]);
    assert.deepEqual(minted.at(-1), {
      repositories: ['happier'], permissions: { actions: 'write', ...permissions },
    });
    t.mock.timers.tick(3_550_000);
    assert.notEqual(await token(), first, 'renew before the API expiry');
    const renewed = await token();
    t.mock.timers.tick(10_000);
    assert.equal(await token(), renewed);
    assert.equal(minted.length, before + 2);
  }
});
